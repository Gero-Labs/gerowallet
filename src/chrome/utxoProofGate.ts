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
 *
 * The user can spend an unconfirmed output before its proof ("Spend anyway", `accept`), so that no
 * Gero server being slow or down keeps anyone from their funds: the gate protects what the wallet
 * shows, and the chain already refuses a transaction that spends an output that does not exist.
 * An accepted output is spendable and is still proven in the background. The choice is the user's
 * alone and covers one exact report (`ref|digest`); a report its proof contradicted is never
 * accepted, and an accepted one is taken out again the moment its proof contradicts it. It ends
 * when the output is proven or contradicted, or when the user takes it back; it is not dropped
 * because one report left the output out.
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
  /** Where the user's choices to spend before a proof are kept (`accept`). Absent: memory only. */
  acceptedStore?: ProofStore;
}

/** A count of outputs and what they hold. */
export interface FundsSummary {
  count: number;
  /** Lovelace in them, decimal string. */
  lovelace: string;
  /** Token units in them. */
  units: string[];
}

/** What the pages are told about outputs still waiting for proof: the ones kept out. Display only. */
export interface UnconfirmedFunds extends FundsSummary {
  /** The part of them the user may choose to spend now: those no proof contradicted. Absent: none. */
  acceptable?: FundsSummary;
  /** Outputs the user chose to spend before their proof. They are in `utxos`, so not counted above. Absent: none. */
  accepted?: FundsSummary;
}

/**
 * How many acceptances are kept for outputs the latest report no longer names. A proof dropped
 * with its output comes back by itself if the output does; the user's choice would not, and one
 * stale or partial report (a lagging server, a rollback) must not undo it. Past this bound the
 * oldest go: the list stays small in a wallet that has spent what it accepted.
 */
export const MAX_ABSENT_ACCEPTED = 256;

export const NO_UNCONFIRMED_FUNDS: UnconfirmedFunds = Object.freeze({ count: 0, lovelace: '0', units: [] }) as UnconfirmedFunds;

/** Canonical address and value of an output: what a proof has to match. */
export function outputDigest(txOut: Cardano.TxOut): string {
  const tokens = tokenEntries(txOut.value?.assets)
    .filter(([, qty]) => qty !== 0n)
    .map(([unit, qty]) => `${unit}:${qty}`)
    .sort();
  return `${canonicalAddress(String(txOut.address))}|${BigInt(txOut.value?.coins ?? 0n)}|${tokens.join(',')}`;
}

export function summarizeUnconfirmed(utxos: readonly Cardano.Utxo[]): FundsSummary {
  if (utxos.length === 0) return NO_UNCONFIRMED_FUNDS;
  let lovelace = 0n;
  const units = new Set<string>();
  for (const [, txOut] of utxos) {
    lovelace += BigInt(txOut.value?.coins ?? 0n);
    for (const [unit, qty] of tokenEntries(txOut.value?.assets)) if (qty !== 0n) units.add(unit);
  }
  return { count: utxos.length, lovelace: lovelace.toString(), units: [...units].sort() };
}

/** Whether a value from outside the worker (a page's request) is exactly this summary. */
export function sameFunds(value: unknown, funds: FundsSummary): boolean {
  if (!value || typeof value !== 'object') return false;
  const { count, lovelace, units } = value as Partial<FundsSummary>;
  return count === funds.count && lovelace === funds.lovelace
    && Array.isArray(units) && units.length === funds.units.length
    && units.every((unit, i) => unit === funds.units[i]);
}

/** What the pages are told: the outputs kept out, the part of them that may be accepted, and the accepted ones. */
export function unconfirmedFundsOf(
  pending: readonly Cardano.Utxo[],
  acceptable: readonly Cardano.Utxo[],
  accepted: readonly Cardano.Utxo[],
): UnconfirmedFunds {
  const funds: UnconfirmedFunds = { ...summarizeUnconfirmed(pending) };
  if (acceptable.length > 0) funds.acceptable = summarizeUnconfirmed(acceptable);
  if (accepted.length > 0) funds.accepted = summarizeUnconfirmed(accepted);
  return funds;
}

export interface ProofPartition {
  proven: Cardano.Utxo[];
  /** Not proven yet, but the user chose to spend them (`accept`): spendable, and still being proven. */
  accepted: Cardano.Utxo[];
  pending: Cardano.Utxo[];
}

const entryOf = (utxo: Cardano.Utxo): string => `${outputRef(utxo[0])}|${outputDigest(utxo[1])}`;

function readEntries(entries: unknown): string[] {
  return (Array.isArray(entries) ? entries : []).filter((entry): entry is string => typeof entry === 'string' && entry.indexOf('|') > 0);
}

export class UtxoProofGate {
  /** ref -> digest of the proven output. */
  private proven = new Map<OutputRef, string>();
  /** `ref|digest` of reports a proof contradicted: never accepted, never asked about again. */
  private contradicted = new Set<string>();
  /** `ref|digest` of unproven reports the user chose to spend. */
  private accepted = new Set<string>();
  private loaded: Promise<void> | null = null;
  private inFlight: Promise<boolean> | null = null;

  constructor(private readonly deps: UtxoProofGateDeps) {}

  /**
   * Read the remembered proofs and the user's acceptances once. A store that cannot be read
   * starts empty (fail closed): nothing is proven, and nothing is accepted.
   */
  ready(): Promise<void> {
    if (!this.loaded) {
      const proofs = this.deps.store.load().then(
        (entries) => {
          for (const entry of readEntries(entries)) {
            const cut = entry.indexOf('|');
            this.proven.set(entry.slice(0, cut), entry.slice(cut + 1));
          }
        },
        (e) => debugLog('UTxO proofs: the remembered proofs could not be read', e),
      );
      const acceptances = this.deps.acceptedStore
        ? this.deps.acceptedStore.load().then(
          (entries) => { for (const entry of readEntries(entries)) this.accepted.add(entry); },
          (e) => debugLog('UTxO proofs: the accepted outputs could not be read', e),
        )
        : Promise.resolve();
      this.loaded = Promise.all([proofs, acceptances]).then(() => undefined);
    }
    return this.loaded;
  }

  /**
   * Split a reported set into outputs proven as reported, outputs the user chose to spend before
   * their proof, and outputs still waiting. Proven and accepted ones are spendable.
   */
  partition(utxos: readonly Cardano.Utxo[]): ProofPartition {
    const proven: Cardano.Utxo[] = [];
    const accepted: Cardano.Utxo[] = [];
    const pending: Cardano.Utxo[] = [];
    for (const utxo of utxos) {
      const ref = outputRef(utxo[0]);
      const digest = outputDigest(utxo[1]);
      const entry = `${ref}|${digest}`;
      if (this.proven.get(ref) === digest) proven.push(utxo);
      else if (this.accepted.has(entry) && !this.contradicted.has(entry)) accepted.push(utxo);
      else pending.push(utxo);
    }
    return { proven, accepted, pending };
  }

  /** Whether a report was contradicted by its proof (so retrying cannot help). */
  isContradicted(utxo: Cardano.Utxo): boolean {
    return this.contradicted.has(entryOf(utxo));
  }

  /** The outputs a proof could still settle: not proven and not contradicted, accepted or not. */
  unproven(utxos: readonly Cardano.Utxo[]): Cardano.Utxo[] {
    return utxos.filter((utxo) =>
      this.proven.get(outputRef(utxo[0])) !== outputDigest(utxo[1]) && !this.isContradicted(utxo));
  }

  /** The waiting outputs the user may choose to spend: every one no proof contradicted. */
  acceptable(utxos: readonly Cardano.Utxo[]): Cardano.Utxo[] {
    return this.partition(utxos).pending.filter((utxo) => !this.isContradicted(utxo));
  }

  /**
   * The user's choice to spend these outputs before their proof. Call it only for that choice.
   * A proven output needs none and a contradicted one is never accepted. Resolves how many were
   * accepted.
   */
  async accept(utxos: readonly Cardano.Utxo[]): Promise<number> {
    await this.ready();
    let added = 0;
    for (const utxo of utxos) {
      const entry = entryOf(utxo);
      if (this.proven.get(outputRef(utxo[0])) === outputDigest(utxo[1])) continue;
      if (this.contradicted.has(entry) || this.accepted.has(entry)) continue;
      this.accepted.add(entry);
      added++;
    }
    if (added > 0) await this.persistAccepted();
    return added;
  }

  /** Take back every acceptance: those outputs wait for their proof again. Resolves whether any was held. */
  async revokeAccepted(): Promise<boolean> {
    await this.ready();
    if (this.accepted.size === 0) return false;
    this.accepted.clear();
    await this.persistAccepted();
    return true;
  }

  /**
   * Try to prove `pending`, from `sources` (default: every source the gate was given). Resolves
   * true when the partition changed and has to be published again: an output was newly proven, or
   * a report was contradicted (it can no longer be accepted, and an accepted one is no longer
   * spendable). One proof round runs at a time; a call while one runs waits for it and then proves
   * what is still open.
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
    // An acceptance ends with the proof either way: the output is proven, or it is refused.
    let settledAccepted = false;
    for (const [txIn, txOut] of open) {
      const ref = outputRef(txIn);
      const actual = result.proven.get(ref);
      if (!actual) continue;
      const digest = outputDigest(txOut);
      if (this.accepted.delete(`${ref}|${digest}`)) settledAccepted = true;
      if (sameOutput(txOut, actual)) {
        this.proven.set(ref, digest);
        added = true;
      } else {
        this.contradicted.add(`${ref}|${digest}`);
        contradicted++;
      }
    }
    if (contradicted > 0) {
      // console.warn, not debugLog: the sync reported an output its own transaction does not have.
      console.warn(`UTxO proofs: ${contradicted} reported UTxO(s) differ from the transaction that created them and are not used`);
    }
    if (added) await this.persist();
    if (settledAccepted) await this.persistAccepted();
    return added || contradicted > 0;
  }

  /**
   * Forget proofs of outputs no longer in the wallet's set, so the store stays the set's size.
   * Acceptances of such outputs are kept, up to MAX_ABSENT_ACCEPTED (see there).
   */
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
    // Oldest first: a Set keeps insertion order, and the store is read back in saved order.
    const absent = [...this.accepted].filter((entry) => !keep.has(entry.slice(0, entry.indexOf('|'))));
    const surplus = absent.slice(0, Math.max(0, absent.length - MAX_ABSENT_ACCEPTED));
    for (const entry of surplus) this.accepted.delete(entry);
    if (dropped) await this.persist();
    if (surplus.length > 0) await this.persistAccepted();
  }

  private async persist(): Promise<void> {
    try {
      await this.deps.store.save([...this.proven].map(([ref, digest]) => `${ref}|${digest}`));
    } catch (e) {
      debugLog('UTxO proofs: could not remember the proofs', e);
    }
  }

  private async persistAccepted(): Promise<void> {
    try {
      await this.deps.acceptedStore?.save([...this.accepted]);
    } catch (e) {
      debugLog('UTxO proofs: could not remember the accepted outputs', e);
    }
  }
}

/** How long to wait before asking again for outputs no source could prove. */
export function proofRetryDelayMs(attempt: number): number {
  return Math.min(15_000 * 2 ** Math.max(0, attempt), 5 * 60_000);
}
