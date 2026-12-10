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
//
// A verified chain (a position FluidTokens re-created, followed back to its mint) is remembered
// in the same record as ancestors, `ref|fingerprint` -> proof name and output digest, so the next
// move of that position stops one hop back. Ancestors are kept while the wallet holds a UTxO
// with their proof token name (retainOnly), and never more than MAX_ANCESTORS (oldest dropped).
// A name is only the retention key: the walk accepts an ancestor by its out-ref and output (the
// stored digest must match the proven output).
//
// A chain longer than one call reads (MAX_TX_READS) is checked over several runs: the deepest
// proven holder reached (the frontier, `verdictKey` -> `ref|hops|digestHash`, plus
// `|scanned|scanDigest` when the run stopped inside that holder's move: how many of the move's
// inputs were read, see dappStakedPool.ts check 9) is kept in the same record and the next run
// resumes from it. Progress is ending past where the run started: a deeper holder, or more of
// the same move's inputs read (a refused frontier alone is not). A run that made progress
// retries at the first backoff step; a run that made none backs off further. Frontiers are kept while their
// position is held, at most MAX_FRONTIERS. The only final bound is MAX_HOPS moves in all.
//
// Within one run (the checks running together) a transaction is fetched once for every position
// that needs it, and at most MAX_CONCURRENT_FETCHES fetches are in flight.
import { Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { debugLog } from '@/utils/debug';
import { outputRef, type TxCborSource } from '@/shared/utils/provenInputs';
import type { DappStakingDeployment } from '@/utils/dappStakingDeployments';
import {
  checkPoolPosition, MAX_TX_READS, type ChainLink, type ParsedTxMemo, type PoolCheck, type ResumePoint,
} from './dappStakedPool';
import type { DappStakedPosition } from './dappStaked';
import { outputDigest, proofRetryDelayMs } from './utxoProofGate';
import type { Cardano } from '@cardano-sdk/core';

export type PoolVerdict = 'verified' | 'rejected';

/** What one wallet's gate keeps in the private store. */
export interface PoolGateRecord {
  /** Final verdicts, keyed by `ref|digest|fingerprint`. */
  verdicts: Record<string, PoolVerdict>;
  /** Out-refs on verified chains, keyed by `ref|fingerprint`: `proofName|digestHash`. */
  ancestors: Record<string, string>;
  /** Unfinished chains, keyed like the verdicts: `holderRef|hops|digestHash[|scanned|scanDigest]`. */
  frontiers: Record<string, string>;
}

export interface PoolVerdictStore {
  load(): Promise<unknown>;
  save(record: PoolGateRecord): Promise<void>;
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

/** Ancestors remembered per wallet: well above 16 hops for every position a wallet holds. */
export const MAX_ANCESTORS = 1024;
/** Unfinished chains remembered per wallet. */
export const MAX_FRONTIERS = 256;
/** Transaction fetches in flight at once, over every check of the gate. */
export const MAX_CONCURRENT_FETCHES = 2;
/** Fetched transactions shared by the checks of one run. */
const RUN_CACHE_LIMIT = 128;
/** Changes when the check's rules change, so no verdict of an older rule is reused. */
const CHECK_VERSION = 'trace-to-mint-2';
const ANCESTOR_VALUE = /^[0-9a-f]{64}\|[0-9a-f]{16}$/;
const FRONTIER_VALUE = /^([0-9a-f]{64}#\d+)\|(\d+)\|([0-9a-f]{16})(?:\|(\d+)\|([0-9a-f]{64}))?$/;
const PROOF_NAME = /^[0-9a-f]{64}$/;

function fingerprint(deployment: DappStakingDeployment): string {
  const pools = deployment.pools;
  const facts = [
    CHECK_VERSION,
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

/** A short hash of an output's address and value, to tell a stored output from another. */
function digestHash(output: Cardano.TxOut): string {
  return bytesToHex(sha256(utf8ToBytes(outputDigest(output)))).slice(0, 16);
}

function ancestorKey(ref: string, fp: string): string {
  return `${ref}|${fp}`;
}

/** The proof token names (64 hex asset names) `utxos` hold, whatever the policy. */
/** Drops the oldest entries of `map` beyond `cap`. */
function trim(map: Map<string, string>, cap: number): void {
  for (const key of map.keys()) {
    if (map.size <= cap) break;
    map.delete(key);
  }
}

function heldNames(utxos: readonly Cardano.Utxo[]): Set<string> {
  const names = new Set<string>();
  for (const [, txOut] of utxos) {
    for (const unit of txOut.value?.assets?.keys() ?? []) {
      const name = String(unit).slice(56).toLowerCase();
      if (PROOF_NAME.test(name)) names.add(name);
    }
  }
  return names;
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
  /** `ref|fingerprint` -> `proofName|digestHash`, oldest first. */
  private ancestors = new Map<string, string>();
  /** Position key -> `holderRef|hops|digestHash[|scanned|scanDigest]`, oldest first. */
  private frontiers = new Map<string, string>();
  /** Fetches shared by the checks running together; dropped when none runs. */
  private runCache = new Map<string, Promise<string | undefined>>();
  private fetching = 0;
  private fetchWaiters: (() => void)[] = [];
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
          (record) => {
            if (!record || typeof record !== 'object') return;
            const { verdicts, ancestors, frontiers } = record as Partial<Record<keyof PoolGateRecord, unknown>>;
            if (verdicts && typeof verdicts === 'object') {
              for (const [key, verdict] of Object.entries(verdicts as Record<string, unknown>)) {
                if (verdict === 'verified' || verdict === 'rejected') this.verdicts.set(key, verdict);
              }
            }
            if (ancestors && typeof ancestors === 'object') {
              for (const [key, value] of Object.entries(ancestors as Record<string, unknown>)) {
                if (typeof value === 'string' && ANCESTOR_VALUE.test(value)) this.ancestors.set(key, value);
              }
              trim(this.ancestors, MAX_ANCESTORS);
            }
            if (frontiers && typeof frontiers === 'object') {
              for (const [key, value] of Object.entries(frontiers as Record<string, unknown>)) {
                if (typeof value === 'string' && FRONTIER_VALUE.test(value)) this.frontiers.set(key, value);
              }
              trim(this.frontiers, MAX_FRONTIERS);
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

  /**
   * Forget verdicts of UTxOs no longer in the wallet's dApp-staked set, and ancestors of proof
   * tokens none of them holds (a moved position keeps its name, so its chain stays).
   */
  async retainOnly(utxos: readonly Cardano.Utxo[]): Promise<void> {
    await this.ready();
    const keep = new Set(utxos.map(([txIn]) => outputRef(txIn)));
    const names = heldNames(utxos);
    let dropped = false;
    for (const key of [...this.verdicts.keys()]) {
      if (!keep.has(refOfKey(key))) {
        this.verdicts.delete(key);
        dropped = true;
      }
    }
    for (const key of [...this.frontiers.keys()]) {
      if (!keep.has(refOfKey(key))) {
        this.frontiers.delete(key);
        dropped = true;
      }
    }
    for (const [key, value] of [...this.ancestors]) {
      if (!names.has(value.slice(0, 64))) {
        this.ancestors.delete(key);
        dropped = true;
      }
    }
    if (dropped) await this.persist();
  }

  private start(key: string, position: DappStakedPosition): void {
    this.pending.add(key);
    const run = this.verify(key, position).finally(() => {
      this.running.delete(run);
      if (this.running.size === 0) this.runCache.clear();
    });
    this.running.add(run);
  }

  private async verify(key: string, position: DappStakedPosition): Promise<void> {
    await this.ready();
    if (this.verdicts.has(key)) {
      this.pending.delete(key);
      return;
    }
    let verdict: PoolVerdict | null;
    let progressed = false;
    let changed = false;
    try {
      ({ verdict, progressed, changed } = await this.resolve(key, position));
    } catch (e) {
      debugLog('dApp staking: a pool check failed', e);
      verdict = null;
    }
    if (verdict === null) {
      // A run that got past where it started comes back soon; one that did not backs off further.
      if (progressed) this.attempts.delete(key);
      if (changed) await this.persist();
      this.scheduleRetry(key);
      return;
    }
    this.frontiers.delete(key);
    this.verdicts.set(key, verdict);
    this.pending.delete(key);
    this.attempts.delete(key);
    debugLog(`dApp staking: pool check settled (${verdict === 'verified' ? 1 : 0} verified, ${verdict === 'rejected' ? 1 : 0} rejected)`);
    await this.persist();
    if (this.deps.active()) this.deps.onVerdict();
  }

  /**
   * The verdict, or null when the bytes needed could not be had or the run's reads ran out (a
   * retry may get further). `progressed` when the run ended past the (hops, scanned) it started
   * from: a refused frontier alone is not progress, so a source whose witness set changes every
   * run backs off like one that stalls. `changed` when the stored frontier changed.
   */
  private async resolve(key: string, position: DappStakedPosition): Promise<{ verdict: PoolVerdict | null; progressed: boolean; changed: boolean }> {
    const check = this.deps.check ?? checkPoolPosition;
    const pools = position.deployment.pools;
    if (!pools) return { verdict: null, progressed: false, changed: false };
    const fp = fingerprint(position.deployment);
    const name = String(position.proofName).toLowerCase();
    const stored = FRONTIER_VALUE.exec(this.frontiers.get(key) ?? '');
    const [startHops, startScanned] = this.progressOf(key);
    let changed = false;
    const end = (verdict: PoolVerdict | null) => {
      const [hops, scanned] = this.progressOf(key);
      const progressed = hops > startHops || (hops === startHops && scanned > startScanned);
      return { verdict, progressed, changed };
    };
    // A frontier that is refused (its output no longer matches, or its scan does not) is dropped,
    // so the walk can store a new one (it could never store one past a frontier it cannot pass),
    // and the later calls of this run do not resume from it again.
    let resume: ResumePoint | undefined;
    resume = stored
      ? {
        ref: stored[1],
        hops: Number(stored[2]),
        ...(stored[4] ? { scanned: Number(stored[4]), scanDigest: stored[5] } : {}),
        matches: (output) => digestHash(output) === stored[3],
        refused: () => {
          if (this.frontiers.delete(key)) changed = true;
          resume = undefined;
        },
      }
      : undefined;
    const cbors = new Map<string, string>();
    const memo: ParsedTxMemo = new Map();
    for (let fetches = 0; ; fetches++) {
      const result = await check({
        position: position.utxo,
        proofName: position.proofName,
        pools,
        proofPolicy: position.deployment.proofPolicy,
        receiptPolicy: position.deployment.receiptPolicy,
        scriptHash: position.deployment.scriptHash,
        cbor: (txId) => cbors.get(txId),
        isAncestor: (link) => this.ancestors.get(ancestorKey(link.ref, fp)) === `${name}|${digestHash(link.output)}`,
        resume,
        memo,
      });
      if (result.verdict === 'verified') {
        const [txIn, txOut] = position.utxo;
        this.rememberChain([{ ref: outputRef(txIn), output: txOut }, ...(result.chain ?? [])], name, fp);
        return end('verified');
      }
      if (result.verdict === 'rejected') return end('rejected');
      const frontier = result.frontier;
      const [hops, scanned] = this.progressOf(key);
      if (frontier && (frontier.hops > hops || (frontier.hops === hops && (frontier.scanned ?? 0) > scanned))) {
        const scan = frontier.scanned && frontier.scanDigest ? `|${frontier.scanned}|${frontier.scanDigest}` : '';
        this.frontiers.delete(key);
        this.frontiers.set(key, `${frontier.ref}|${frontier.hops}|${digestHash(frontier.output)}${scan}`);
        trim(this.frontiers, MAX_FRONTIERS);
        changed = true;
      }
      if (result.verdict === 'paused') return end(null);
      // A call reads at most MAX_TX_READS transactions; this only guards a check that loops.
      if (fetches > MAX_TX_READS || cbors.has(result.txId)) return end(null);
      const cbor = await this.fetchShared(result.txId);
      if (!cbor) return end(null);
      cbors.set(result.txId, cbor);
    }
  }

  /** How far the stored frontier got: moves below the position, then inputs read in its move. */
  private progressOf(key: string): [number, number] {
    const stored = FRONTIER_VALUE.exec(this.frontiers.get(key) ?? '');
    return stored ? [Number(stored[2]), Number(stored[4] ?? 0)] : [0, 0];
  }

  /** Remember every out-ref of a verified chain as an ancestor (newest last), within the cap. */
  private rememberChain(chain: readonly ChainLink[] | undefined, proofName: string, fp: string): void {
    const name = String(proofName).toLowerCase();
    if (!PROOF_NAME.test(name)) return;
    for (const link of chain ?? []) {
      const key = ancestorKey(link.ref, fp);
      this.ancestors.delete(key);
      this.ancestors.set(key, `${name}|${digestHash(link.output)}`);
    }
    trim(this.ancestors, MAX_ANCESTORS);
  }

  /** `txId` fetched once for the checks running together, through the concurrency cap. */
  private fetchShared(txId: string): Promise<string | undefined> {
    const known = this.runCache.get(txId);
    if (known) return known;
    // A failure is not shared: the next check that needs it asks again.
    const forget = () => {
      if (this.runCache.get(txId) === fetched) this.runCache.delete(txId);
    };
    const fetched: Promise<string | undefined> = this.limited(() => this.fetchTransaction(txId)).then(
      (cbor) => {
        if (!cbor) forget();
        return cbor;
      },
      (e) => {
        debugLog('dApp staking: a transaction fetch failed', e);
        forget();
        return undefined;
      },
    );
    if (this.runCache.size < RUN_CACHE_LIMIT) this.runCache.set(txId, fetched);
    return fetched;
  }

  private async limited<T>(fn: () => Promise<T>): Promise<T> {
    while (this.fetching >= MAX_CONCURRENT_FETCHES) {
      await new Promise<void>((resolve) => this.fetchWaiters.push(resolve));
    }
    this.fetching++;
    try {
      return await fn();
    } finally {
      this.fetching--;
      this.fetchWaiters.shift()?.();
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
      await this.deps.store.save({
        verdicts: Object.fromEntries(this.verdicts),
        ancestors: Object.fromEntries(this.ancestors),
        frontiers: Object.fromEntries(this.frontiers),
      });
    } catch (e) {
      debugLog('dApp staking: could not remember the pool verdicts', e);
    }
  }
}
