import type { Cardano } from '@cardano-sdk/core';
import { debugLog } from '@/utils/debug';
import { canonicalAddress } from '@/shared/utils/txIntentGuard';
import { outputRef, proveOutputs, sameOutput, tokenEntries, type OutputRef, type TxCborSource } from '@/shared/utils/provenInputs';

/**
 * Synced UTxOs the wallet has proven exist on chain (issue 1515).
 *
 * gero-sync (or the REST sync) reports the wallet's UTxO set, and `applyUtxos` used to take every
 * output reported at an own address as fact. A compromised server, or someone altering its answers
 * in transit, could then show ADA or tokens that were never paid, and coin selection could pick them.
 *
 * An output is proven by the transaction that created it: its body hashes to the transaction id, so
 * whoever serves the CBOR, only the real transaction proves `txId#index`, with that address and
 * value (`provenInputs.ts`). Sources: the wallet's own transaction records first (a transaction this
 * wallet submitted carries its CBOR, so its change is proven at once), then gero-backend.
 *
 * Until an output is proven it is "unconfirmed": kept out of `utxos` (so out of coin selection, the
 * CIP-30 handlers and the balance summed from them) and out of the spendable `controlled_amount`,
 * and shown as unconfirmed. A reported output that differs from its proof (another value, other
 * tokens, another address) is never accepted. Proving does not show the output is still unspent; a
 * spent one cannot be spent again, the node refuses it.
 *
 * Proven outputs are remembered per wallet as `ref|digest` (the digest is the proven address and
 * value), in the extension's private store, so a login does not prove them again. The digest is
 * compared with every later report: a cache hit for a ref whose reported value changed is not proof.
 */

/** Persisted list of `ref|digest` for one wallet. */
export interface ProofStore {
  load(): Promise<string[]>;
  save(entries: string[]): Promise<void>;
}

export interface UtxoProofGateDeps {
  /** Where proofs come from, asked each time so the wallet's latest records are used. */
  sources: () => TxCborSource[];
  store: ProofStore;
}

/** What the pages are told about outputs still waiting for proof. Display only. */
export interface UnconfirmedFunds {
  count: number;
  /** Lovelace in them, decimal string. */
  lovelace: string;
  /** Token units in them. */
  units: string[];
}

export const NO_UNCONFIRMED_FUNDS: UnconfirmedFunds = Object.freeze({ count: 0, lovelace: '0', units: [] }) as UnconfirmedFunds;

/** Canonical address and value of an output: what a proof has to match. */
export function outputDigest(txOut: Cardano.TxOut): string {
  const tokens = tokenEntries(txOut.value?.assets)
    .filter(([, qty]) => qty !== 0n)
    .map(([unit, qty]) => `${unit}:${qty}`)
    .sort();
  return `${canonicalAddress(String(txOut.address))}|${BigInt(txOut.value?.coins ?? 0n)}|${tokens.join(',')}`;
}

export function summarizeUnconfirmed(utxos: readonly Cardano.Utxo[]): UnconfirmedFunds {
  if (utxos.length === 0) return NO_UNCONFIRMED_FUNDS;
  let lovelace = 0n;
  const units = new Set<string>();
  for (const [, txOut] of utxos) {
    lovelace += BigInt(txOut.value?.coins ?? 0n);
    for (const [unit, qty] of tokenEntries(txOut.value?.assets)) if (qty !== 0n) units.add(unit);
  }
  return { count: utxos.length, lovelace: lovelace.toString(), units: [...units].sort() };
}

export interface ProofPartition {
  proven: Cardano.Utxo[];
  pending: Cardano.Utxo[];
}

export class UtxoProofGate {
  /** ref -> digest of the proven output. */
  private proven = new Map<OutputRef, string>();
  /** `ref|digest` of reports a proof contradicted: never accepted, never asked about again. */
  private contradicted = new Set<string>();
  private loaded: Promise<void> | null = null;
  private inFlight: Promise<boolean> | null = null;

  constructor(private readonly deps: UtxoProofGateDeps) {}

  /** Read the remembered proofs once. A store that cannot be read starts empty (fail closed). */
  ready(): Promise<void> {
    if (!this.loaded) {
      this.loaded = this.deps.store.load().then(
        (entries) => {
          for (const entry of Array.isArray(entries) ? entries : []) {
            if (typeof entry !== 'string') continue;
            const cut = entry.indexOf('|');
            if (cut > 0) this.proven.set(entry.slice(0, cut), entry.slice(cut + 1));
          }
        },
        (e) => debugLog('UTxO proofs: the remembered proofs could not be read', e),
      );
    }
    return this.loaded;
  }

  /** Split a reported set into outputs proven as reported and outputs still waiting. */
  partition(utxos: readonly Cardano.Utxo[]): ProofPartition {
    const proven: Cardano.Utxo[] = [];
    const pending: Cardano.Utxo[] = [];
    for (const utxo of utxos) {
      (this.proven.get(outputRef(utxo[0])) === outputDigest(utxo[1]) ? proven : pending).push(utxo);
    }
    return { proven, pending };
  }

  /** Whether a report was contradicted by its proof (so retrying cannot help). */
  isContradicted(utxo: Cardano.Utxo): boolean {
    return this.contradicted.has(`${outputRef(utxo[0])}|${outputDigest(utxo[1])}`);
  }

  /**
   * Try to prove `pending`, from `sources` (default: every source the gate was given). Resolves
   * true when at least one output was newly proven. One proof round runs at a time; a call while
   * one runs waits for it and then proves what is still open.
   */
  async prove(pending: readonly Cardano.Utxo[], sources?: TxCborSource[]): Promise<boolean> {
    while (this.inFlight) await this.inFlight.catch(() => false);
    const open = pending.filter((utxo) =>
      this.proven.get(outputRef(utxo[0])) !== outputDigest(utxo[1]) && !this.isContradicted(utxo));
    if (open.length === 0) return false;
    const run = this.proveOpen(open, sources ?? this.deps.sources());
    this.inFlight = run;
    try {
      return await run;
    } finally {
      this.inFlight = null;
    }
  }

  private async proveOpen(open: readonly Cardano.Utxo[], sources: TxCborSource[]): Promise<boolean> {
    await this.ready();
    let result;
    try {
      result = await proveOutputs(open.map((utxo) => outputRef(utxo[0])), sources);
    } catch (e) {
      debugLog('UTxO proofs: a proof round failed', e);
      return false;
    }
    let added = false;
    let contradicted = 0;
    for (const [txIn, txOut] of open) {
      const ref = outputRef(txIn);
      const actual = result.proven.get(ref);
      if (!actual) continue;
      if (sameOutput(txOut, actual)) {
        this.proven.set(ref, outputDigest(txOut));
        added = true;
      } else {
        this.contradicted.add(`${ref}|${outputDigest(txOut)}`);
        contradicted++;
      }
    }
    if (contradicted > 0) {
      // console.warn, not debugLog: the sync reported an output its own transaction does not have.
      console.warn(`UTxO proofs: ${contradicted} reported UTxO(s) differ from the transaction that created them and are not used`);
    }
    if (added) await this.persist();
    return added;
  }

  /** Forget proofs of outputs no longer in the wallet's set, so the store stays the set's size. */
  async retainOnly(utxos: readonly Cardano.Utxo[]): Promise<void> {
    await this.ready();
    const keep = new Set(utxos.map((utxo) => outputRef(utxo[0])));
    let dropped = false;
    for (const ref of [...this.proven.keys()]) {
      if (!keep.has(ref)) {
        this.proven.delete(ref);
        dropped = true;
      }
    }
    for (const entry of [...this.contradicted]) {
      if (!keep.has(entry.slice(0, entry.indexOf('|')))) this.contradicted.delete(entry);
    }
    if (dropped) await this.persist();
  }

  private async persist(): Promise<void> {
    try {
      await this.deps.store.save([...this.proven].map(([ref, digest]) => `${ref}|${digest}`));
    } catch (e) {
      debugLog('UTxO proofs: could not remember the proofs', e);
    }
  }
}

/** How long to wait before asking again for outputs no source could prove. */
export function proofRetryDelayMs(attempt: number): number {
  return Math.min(15_000 * 2 ** Math.max(0, attempt), 5 * 60_000);
}
