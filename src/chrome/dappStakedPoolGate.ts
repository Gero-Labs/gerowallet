// Background verification that dApp-staked positions come from the dApp's own pools
// (dappStakedPool.ts), for the deployments that name their pools.
//
// applyUtxos never waits for it: it reduces with the verdicts already known, and a position of a
// deployment with `pools` and no verdict yet is not shown. Unknown positions are checked here in
// the background from the wallet's own records, then gero-backend's `POST /api/transactions/cbor`
// (both through the TxCborSource interface of provenInputs.ts; no other host). Nothing a source
// returns is trusted until it hashes to the id asked for.
//
// Verdicts are final for one reported UTxO under one pools list, so they are remembered per
// wallet in the extension's private store (never chrome.storage.local: a content script could
// write "verified" there). The key is `ref|digest|fingerprint`: the digest is the reported
// address and value (a report that changes is checked again) and the fingerprint is the
// deployment's reviewed facts (a build with another pools list checks again). A source that
// fails or has no answer is NOT a verdict: the position stays hidden, and is asked about again
// with backoff, while the wallet is still the one served.
import { Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { debugLog } from '@/utils/debug';
import { outputRef, type TxCborSource } from '@/shared/utils/provenInputs';
import type { DappStakingDeployment } from '@/utils/dappStakingDeployments';
import { checkPoolPosition, type PoolCheck } from './dappStakedPool';
import type { DappStakedPosition } from './dappStaked';
import { outputDigest, proofRetryDelayMs } from './utxoProofGate';
import type { Cardano } from '@cardano-sdk/core';

export type PoolVerdict = 'verified' | 'rejected';

/** Persisted verdicts of one wallet, keyed by `ref|digest|fingerprint`. */
export interface PoolVerdictStore {
  load(): Promise<unknown>;
  save(entries: Record<string, PoolVerdict>): Promise<void>;
}

export interface DappStakedPoolGateDeps {
  /** Where transaction bytes come from, asked each time so the wallet's latest records are used. */
  sources: () => TxCborSource[];
  store: PoolVerdictStore;
  /** Called when a verdict lands while `active()`: the caller re-runs its reduction. */
  onVerdict: () => void;
  /** Whether the wallet this gate belongs to is still the one served (logged in, unlocked). */
  active: () => boolean;
  /** Overridable in specs (which may answer asynchronously). */
  check?: (args: Parameters<typeof checkPoolPosition>[0]) => PoolCheck | Promise<PoolCheck>;
  setTimer?: (fn: () => void, ms: number) => unknown;
}

/** The transactions a check can ask for: the stake, then the config input's creating transaction. */
const MAX_FETCHES = 2;

function fingerprint(deployment: DappStakingDeployment): string {
  const pools = deployment.pools;
  const facts = [
    deployment.id,
    deployment.scriptHash,
    deployment.proofPolicy,
    deployment.receiptPolicy ?? '',
    pools?.configScriptHash ?? '',
    pools?.poolNftPolicy ?? '',
    ...[...(pools?.poolNftNames ?? [])].sort(),
  ].join('|');
  return bytesToHex(sha256(utf8ToBytes(facts))).slice(0, 16);
}

function verdictKey(position: DappStakedPosition): string {
  const [txIn, txOut] = position.utxo;
  return `${outputRef(txIn)}|${outputDigest(txOut)}|${fingerprint(position.deployment)}`;
}

function refOfKey(key: string): string {
  return key.slice(0, key.indexOf('|'));
}

/** Whether `cbor` is transaction `txId` (its body hashes to the id). */
function isTransaction(cbor: unknown, txId: string): cbor is string {
  if (typeof cbor !== 'string' || !cbor) return false;
  try {
    return String(Serialization.Transaction.fromCbor(HexBlob(cbor)).getId()).toLowerCase() === txId;
  } catch {
    return false;
  }
}

export class DappStakedPoolGate {
  private verdicts = new Map<string, PoolVerdict>();
  private loaded: Promise<void> | null = null;
  /** Positions of the latest request, by key: what a retry checks again. */
  private wanted = new Map<string, DappStakedPosition>();
  /** Keys being checked or waiting for a retry. */
  private pending = new Set<string>();
  private attempts = new Map<string, number>();
  private running = new Set<Promise<void>>();

  constructor(private readonly deps: DappStakedPoolGateDeps) {}

  /** Read the remembered verdicts once. A store that cannot be read starts empty (fail closed). */
  ready(): Promise<void> {
    if (!this.loaded) {
      this.loaded = Promise.resolve()
        .then(() => this.deps.store.load())
        .then(
          (entries) => {
            if (!entries || typeof entries !== 'object') return;
            for (const [key, verdict] of Object.entries(entries as Record<string, unknown>)) {
              if (verdict === 'verified' || verdict === 'rejected') this.verdicts.set(key, verdict);
            }
          },
          (e) => debugLog('dApp staking: the remembered pool verdicts could not be read', e),
        );
    }
    return this.loaded;
  }

  /** Whether `position` is known to come from one of its deployment's reviewed pools. */
  isVerified(position: DappStakedPosition): boolean {
    return this.verdicts.get(verdictKey(position)) === 'verified';
  }

  /**
   * Check, in the background, every position of a deployment with `pools` that has no verdict
   * and is not already being checked. Replaces the set a later retry checks again.
   */
  request(positions: readonly DappStakedPosition[]): void {
    this.wanted = new Map(positions.filter((p) => p.deployment.pools).map((p) => [verdictKey(p), p]));
    for (const [key, position] of this.wanted) {
      if (this.pending.has(key)) continue;
      this.start(key, position);
    }
  }

  /** Resolves once no check is running (specs, and nothing else waits on it). */
  async settled(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running]);
  }

  /** Forget verdicts of UTxOs no longer in the wallet's dApp-staked set. */
  async retainOnly(utxos: readonly Cardano.Utxo[]): Promise<void> {
    await this.ready();
    const keep = new Set(utxos.map(([txIn]) => outputRef(txIn)));
    let dropped = false;
    for (const key of [...this.verdicts.keys()]) {
      if (!keep.has(refOfKey(key))) {
        this.verdicts.delete(key);
        dropped = true;
      }
    }
    if (dropped) await this.persist();
  }

  private start(key: string, position: DappStakedPosition): void {
    this.pending.add(key);
    const run = this.verify(key, position).finally(() => this.running.delete(run));
    this.running.add(run);
  }

  private async verify(key: string, position: DappStakedPosition): Promise<void> {
    await this.ready();
    if (this.verdicts.has(key)) {
      this.pending.delete(key);
      return;
    }
    let verdict: PoolVerdict | null;
    try {
      verdict = await this.resolve(position);
    } catch (e) {
      debugLog('dApp staking: a pool check failed', e);
      verdict = null;
    }
    if (verdict === null) {
      this.scheduleRetry(key);
      return;
    }
    this.verdicts.set(key, verdict);
    this.pending.delete(key);
    this.attempts.delete(key);
    debugLog(`dApp staking: pool check settled (${verdict === 'verified' ? 1 : 0} verified, ${verdict === 'rejected' ? 1 : 0} rejected)`);
    await this.persist();
    if (this.deps.active()) this.deps.onVerdict();
  }

  /** The verdict, or null when the bytes needed could not be had (a retry may get them). */
  private async resolve(position: DappStakedPosition): Promise<PoolVerdict | null> {
    const check = this.deps.check ?? checkPoolPosition;
    const pools = position.deployment.pools;
    if (!pools) return null;
    const cbors = new Map<string, string>();
    for (let fetches = 0; ; fetches++) {
      const result = await check({
        position: position.utxo,
        proofName: position.proofName,
        pools,
        proofPolicy: position.deployment.proofPolicy,
        receiptPolicy: position.deployment.receiptPolicy,
        scriptHash: position.deployment.scriptHash,
        cbor: (txId) => cbors.get(txId),
      });
      if (result.verdict !== 'need') return result.verdict;
      if (fetches >= MAX_FETCHES || cbors.has(result.txId)) return null;
      const cbor = await this.fetchTransaction(result.txId);
      if (!cbor) return null;
      cbors.set(result.txId, cbor);
    }
  }

  /** The bytes of `txId` from the first source whose answer hashes to it. */
  private async fetchTransaction(txId: string): Promise<string | undefined> {
    for (const source of this.deps.sources()) {
      try {
        const found = (await source([txId])).get(txId);
        if (isTransaction(found, txId)) return found;
      } catch (e) {
        debugLog('dApp staking: a transaction source failed', e);
      }
    }
    return undefined;
  }

  private scheduleRetry(key: string): void {
    if (!this.deps.active()) {
      this.pending.delete(key);
      return;
    }
    const attempt = this.attempts.get(key) ?? 0;
    this.attempts.set(key, attempt + 1);
    const setTimer = this.deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    setTimer(() => {
      this.pending.delete(key);
      const position = this.wanted.get(key);
      if (!position || !this.deps.active() || this.verdicts.has(key)) return;
      this.start(key, position);
    }, proofRetryDelayMs(attempt));
  }

  private async persist(): Promise<void> {
    try {
      await this.deps.store.save(Object.fromEntries(this.verdicts));
    } catch (e) {
      debugLog('dApp staking: could not remember the pool verdicts', e);
    }
  }
}
