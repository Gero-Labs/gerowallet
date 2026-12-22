import type { Cardano } from '@cardano-sdk/core';
import { debugLog } from '@/utils/debug';
import { canonicalAddress } from '@/shared/utils/txIntentGuard';
import { outputRef, proveOutputs, sameOutput, tokenEntries, type OutputRef, type TxCborSource } from '@/shared/utils/provenInputs';

/**
 * Checking synced UTxOs against the chain (issue 1515).
 *
 * gero-sync (or the REST sync) reports the wallet's UTxO set, and `applyUtxos` used to take every
 * output reported at an own address as fact. A compromised server, or someone altering its answers
 * in transit, could then show ADA or tokens that were never paid.
 *
 * An output is proven by the transaction that created it: its body hashes to the transaction id, so
 * whoever serves the CBOR, only the real transaction proves `txId#index`, with that address and
 * value (`provenInputs.ts`). Sources: the wallet's own transaction records first (a transaction this
 * wallet submitted carries its CBOR, so its change is proven at once), then gero-backend.
 *
 * A reported output is in one of three states:
 *   - proven: the transaction that created it has exactly that address and value;
 *   - confirming: no proof yet. It is SHOWN AND SPENDABLE meanwhile, and the pages mark it as
 *     being confirmed. A user's funds never leave their balance, their token table or their reach
 *     because a Gero server is slow or down; the chain already refuses a transaction that spends an
 *     output that does not exist;
 *   - refused: its own transaction contradicts the report (another value, other tokens, another
 *     address). It is left out of `utxos` and never used, and the pages say so.
 * The first version of this gate kept confirming outputs out until they were proven: at the first
 * sync after an update or a restore that emptied the balance, the token table and the portfolio
 * value at once. Never bring that back, and never hold an output back for want of an answer.
 *
 * What that accepts (product decision, 2026-12-15): until its proof arrives a report is shown at its
 * word, so this gate no longer guarantees that the displayed balance is proven. A server that
 * invents an output (a transaction that does not exist, so neither a proof nor a contradiction ever
 * comes) can make it show in the balance and the portfolio value, marked as confirming and, after
 * `CONFIRMING_OVERDUE_MS`, as not confirmed yet. That is the outcome the first version prevented,
 * accepted because its own failure (real funds gone from view while a server is slow) was worse.
 * What still holds: the invented output cannot be spent (the chain refuses the input, and the send
 * says so: `errors.inputsUnavailable`), a report its own transaction contradicts is never shown or
 * used, and a proven output is exactly what the chain has. So the pages never word "confirming" as
 * proof, and `utxos` is not a proven set: code that needs proof asks `partition()`.
 *
 * Proven outputs are remembered per wallet as `ref|digest` (the digest is the proven address and
 * value), in the extension's private store, so a login does not prove them again. The digest is
 * compared with every later report: a cache hit for a ref whose reported value changed is not proof.
 * When each confirming output was first reported is remembered the same way, so the pages can say
 * when a check has stayed unanswered for long, across the worker's restarts.
 */

/** Persisted list of strings for one wallet (`ref|digest` proofs, or `ref|digest|ms` first reports). */
export interface ProofStore {
  load(): Promise<string[]>;
  save(entries: string[]): Promise<void>;
}

export interface UtxoProofGateDeps {
  /** Where proofs come from, asked each time so the wallet's latest records are used. */
  sources: () => TxCborSource[];
  readOutput?: typeof import('@/shared/utils/provenInputs').provenOutput;
  store: ProofStore;
  /** Where the time each confirming output was first reported is kept. Absent: memory only. */
  seenStore?: ProofStore;
}

/** A count of outputs and what they hold. */
export interface FundsSummary {
  count: number;
  /** Lovelace in them, decimal string. */
  lovelace: string;
  /** Token units in them. */
  units: string[];
}

/** Outputs shown and spendable while their proof runs. */
export interface ConfirmingFunds extends FundsSummary {
  /** When the oldest of them was first reported, in ms since the epoch. */
  since: number;
}

/**
 * What the pages are told. The counts are the REFUSED outputs: the ones left out of `utxos`, whose
 * lovelace comes off the spendable total. Display only.
 */
export interface UnconfirmedFunds extends FundsSummary {
  /** Outputs in `utxos` that are not proven yet. Not in the counts above. Absent: none. */
  confirming?: ConfirmingFunds;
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

/** What the pages are told: the refused outputs, and the confirming ones with when the oldest was first reported. */
export function unconfirmedFundsOf(
  refused: readonly Cardano.Utxo[],
  confirming: readonly Cardano.Utxo[],
  since: number,
): UnconfirmedFunds {
  const funds: UnconfirmedFunds = { ...summarizeUnconfirmed(refused) };
  if (confirming.length > 0) funds.confirming = { ...summarizeUnconfirmed(confirming), since };
  return funds;
}

export interface ProofPartition {
  proven: Cardano.Utxo[];
  /** No proof yet: shown and spendable while it runs. */
  confirming: Cardano.Utxo[];
  /** Contradicted by their own transaction: left out, never used. */
  refused: Cardano.Utxo[];
}

const entryOf = (utxo: Cardano.Utxo): string => `${outputRef(utxo[0])}|${outputDigest(utxo[1])}`;
const refOfEntry = (entry: string): string => entry.slice(0, entry.indexOf('|'));

export class UtxoProofGate {
  /** ref -> digest of the proven output. */
  private proven = new Map<OutputRef, string>();
  /** `ref|digest` of reports a proof contradicted: never used, never asked about again. */
  private contradicted = new Set<string>();
  /** `ref|digest` of a confirming report -> when it was first reported (ms). */
  private firstSeen = new Map<string, number>();
  private loaded: Promise<void> | null = null;
  private inFlight: Promise<boolean> | null = null;

  constructor(private readonly deps: UtxoProofGateDeps) {}

  /**
   * Read the remembered proofs and first-report times once. A store that cannot be read starts
   * empty: nothing is proven (the outputs are confirming again), and the clocks start over.
   */
  ready(): Promise<void> {
    if (!this.loaded) {
      const proofs = this.deps.store.load().then(
        (entries) => {
          for (const entry of Array.isArray(entries) ? entries : []) {
            if (typeof entry !== 'string') continue;
            const cut = entry.indexOf('|');
            if (cut > 0) this.proven.set(entry.slice(0, cut), entry.slice(cut + 1));
          }
        },
        (e) => debugLog('UTxO proofs: the remembered proofs could not be read', e),
      );
      const seen = this.deps.seenStore
        ? this.deps.seenStore.load().then(
          (entries) => {
            for (const entry of Array.isArray(entries) ? entries : []) {
              if (typeof entry !== 'string') continue;
              // The digest holds `|` too: the time is what follows the last one.
              const cut = entry.lastIndexOf('|');
              const at = Number(entry.slice(cut + 1));
              if (cut > 0 && Number.isSafeInteger(at) && at > 0) this.firstSeen.set(entry.slice(0, cut), at);
            }
          },
          (e) => debugLog('UTxO proofs: the first-report times could not be read', e),
        )
        : Promise.resolve();
      this.loaded = Promise.all([proofs, seen]).then(() => undefined);
    }
    return this.loaded;
  }

  /**
   * Split a reported set into outputs proven as reported, outputs still being confirmed, and
   * outputs their own transaction contradicts. Everything but the refused ones is spendable.
   */
  partition(utxos: readonly Cardano.Utxo[]): ProofPartition {
    const proven: Cardano.Utxo[] = [];
    const confirming: Cardano.Utxo[] = [];
    const refused: Cardano.Utxo[] = [];
    for (const utxo of utxos) {
      const ref = outputRef(utxo[0]);
      const digest = outputDigest(utxo[1]);
      if (this.proven.get(ref) === digest) proven.push(utxo);
      else if (this.contradicted.has(`${ref}|${digest}`)) refused.push(utxo);
      else confirming.push(utxo);
    }
    return { proven, confirming, refused };
  }

  /** Whether a report was contradicted by its proof (so retrying cannot help). */
  isContradicted(utxo: Cardano.Utxo): boolean {
    return this.contradicted.has(entryOf(utxo));
  }

  /** The outputs a proof could still settle: the confirming ones. */
  unproven(utxos: readonly Cardano.Utxo[]): Cardano.Utxo[] {
    return utxos.filter((utxo) =>
      this.proven.get(outputRef(utxo[0])) !== outputDigest(utxo[1]) && !this.isContradicted(utxo));
  }

  /**
   * Note when these confirming outputs were first reported (now, for one not seen before), and
   * resolve the earliest of those times, or 0 for none. The time is the wallet's own clock.
   * It does not wait for the times to be stored: once the gate is ready it answers in the same
   * turn, so a caller that publishes the result is not interleaved with another.
   */
  async noteConfirming(confirming: readonly Cardano.Utxo[], now: number = Date.now()): Promise<number> {
    await this.ready();
    let earliest = 0;
    let added = false;
    for (const utxo of confirming) {
      const entry = entryOf(utxo);
      let at = this.firstSeen.get(entry);
      if (at === undefined) {
        at = now;
        this.firstSeen.set(entry, at);
        added = true;
      }
      if (earliest === 0 || at < earliest) earliest = at;
    }
    if (added) void this.persistSeen();
    return earliest;
  }

  /**
   * Try to prove `pending`, from `sources` (default: every source the gate was given). Resolves
   * true when the partition changed and has to be published again: an output was newly proven, or
   * a report was contradicted and is no longer spendable. One proof round runs at a time; a call
   * while one runs waits for it and then proves what is still open.
   */
  async prove(pending: readonly Cardano.Utxo[], sources?: TxCborSource[]): Promise<boolean> {
    while (this.inFlight) await this.inFlight.catch(() => false);
    const open = this.unproven(pending);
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
      result = await proveOutputs(open.map((utxo) => outputRef(utxo[0])), sources, this.deps.readOutput);
    } catch (e) {
      debugLog('UTxO proofs: a proof round failed', e);
      return false;
    }
    let added = false;
    let contradicted = 0;
    let settledSeen = false;
    for (const [txIn, txOut] of open) {
      const ref = outputRef(txIn);
      const actual = result.proven.get(ref);
      if (!actual) continue;
      const digest = outputDigest(txOut);
      // Settled either way: its clock is no longer needed.
      if (this.firstSeen.delete(`${ref}|${digest}`)) settledSeen = true;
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
    if (settledSeen) await this.persistSeen();
    return added || contradicted > 0;
  }

  /** Forget what is known about outputs no longer in the wallet's set, so the stores stay the set's size. */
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
      if (!keep.has(refOfEntry(entry))) this.contradicted.delete(entry);
    }
    let droppedSeen = false;
    for (const entry of [...this.firstSeen.keys()]) {
      if (!keep.has(refOfEntry(entry))) {
        this.firstSeen.delete(entry);
        droppedSeen = true;
      }
    }
    if (dropped) await this.persist();
    if (droppedSeen) await this.persistSeen();
  }

  private async persist(): Promise<void> {
    try {
      await this.deps.store.save([...this.proven].map(([ref, digest]) => `${ref}|${digest}`));
    } catch (e) {
      debugLog('UTxO proofs: could not remember the proofs', e);
    }
  }

  private async persistSeen(): Promise<void> {
    try {
      await this.deps.seenStore?.save([...this.firstSeen].map(([entry, at]) => `${entry}|${at}`));
    } catch (e) {
      debugLog('UTxO proofs: could not remember the first-report times', e);
    }
  }
}

/** How long to wait before asking again for outputs no source could prove. */
export function proofRetryDelayMs(attempt: number): number {
  return Math.min(15_000 * 2 ** Math.max(0, attempt), 5 * 60_000);
}
