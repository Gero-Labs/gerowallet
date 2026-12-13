/**
 * The vault's ledger: for every transaction the chain reader lists, the transaction itself and the
 * transactions that created its inputs are fetched (`reader.txCbor`, whose answers count only when
 * they hash to the id asked for) and read on this device (`ledger.ts`). A transaction that cannot
 * be read stays a row with its id and time, and no amount.
 */
import { readDustPolicyEvents, type DustPolicyEvent } from '../dust/historyEvents';
import { computed, getCurrentScope, onScopeDispose, shallowRef, watch, type ComputedRef, type Ref } from 'vue';
import type { Cardano } from '@cardano-sdk/core';
import type { VaultChainReader, VaultHistoryEntry } from '@/modules/gerovault/contracts';
import { proveOutputs, type OutputRef, type TxCborSource } from '@/shared/utils/provenInputs';
import { inputRefsOf, ledgerEntry, verifiedSigners, type LedgerContext, type LedgerEntry } from './ledger';

/** How often a transaction that could not be read is asked for again (a new block triggers the next try). */
export const LEDGER_MAX_ATTEMPTS = 3;

/** `signers`: checked once, when read (each witness is a signature check), not on every recompute. */
interface Raw {
  readonly dustEvent?: DustPolicyEvent;
  readonly needsRetry: boolean;
  readonly cbor: string;
  readonly proven: ReadonlyMap<OutputRef, Cardano.TxOut>;
  readonly signers: readonly string[];
}

export interface VaultLedger {
  /** Entries by transaction id, for the transactions read so far. */
  readonly entries: ComputedRef<ReadonlyMap<string, LedgerEntry>>;
  /** Transactions still being read: their rows show a placeholder, not "unreadable". */
  readonly reading: Ref<ReadonlySet<string>>;
}

async function provePage(
  refs: ReadonlyMap<string, OutputRef[]>, source: TxCborSource, cache: Map<string, string>,
): Promise<Map<OutputRef, Cardano.TxOut>> {
  try {
    return (await proveOutputs([...refs.values()].flat(), [source])).proven;
  } catch {
    // A decoding error in one transaction must not discard the whole page. Isolate
    // the affected rows using only bytes already fetched by the batch.
    const cached: TxCborSource = async () => cache;
    const proven = new Map<OutputRef, Cardano.TxOut>();
    for (const inputs of refs.values()) {
      const row = await proveOutputs(inputs, [cached]).catch(() => undefined);
      if (row) for (const [ref, output] of row.proven) proven.set(ref, output);
    }
    return proven;
  }
}

export function useVaultLedger(
  history: Ref<readonly VaultHistoryEntry[]>,
  reader: Ref<VaultChainReader | undefined>,
  context: Ref<LedgerContext | undefined>,
): VaultLedger {
  const raw = shallowRef<ReadonlyMap<string, Raw>>(new Map());
  const reading = shallowRef<ReadonlySet<string>>(new Set());
  const attempts = new Map<string, number>();
  let generation = 0;

  async function read(hashes: readonly string[], r: VaultChainReader, mine: number): Promise<void> {
    const found = new Map<string, Raw>();
    try {
      const cbors = await r.txCbor([...hashes]);
      const refs = new Map<string, OutputRef[]>();
      for (const hash of hashes) {
        const cbor = cbors.get(hash);
        const inputs = typeof cbor === 'string' ? inputRefsOf(cbor.toLowerCase(), hash) : undefined;
        if (inputs) refs.set(hash, inputs);
      }
      // The history, export and tax views share one verified ledger. Reuse the page and
      // its creating transactions when checking the mapping datum and the withdrawal.
      const vault = context.value?.dustVault;
      const cache = new Map(cbors);
      const source: TxCborSource = async ids => {
        const missing = ids.filter(id => !cache.has(id));
        if (missing.length) {
          // A failed fetch cannot invalidate a parent already present on this page.
          const extra = await r.txCbor(missing).catch(() => undefined);
          if (extra) for (const [id, bytes] of extra) cache.set(id, bytes);
        }
        return cache;
      };
      const proven = await provePage(refs, source, cache);
      // A policy read can require more proofs (e.g. collateral) than the ledger.
      // A missing proof must not erase amounts or fees that have already been verified.
      const events = vault
        ? await readDustPolicyEvents([...refs.keys()], vault, source).catch(() => new Map<string, DustPolicyEvent | null>())
        : undefined;
      if (mine !== generation) return;
      for (const [hash, inputs] of refs) {
        // A retry for missing inputs or a policy event can reuse earlier proofs for the same body.
        const previous = raw.value.get(hash);
        const own = new Map(previous?.proven);
        for (const ref of inputs) {
          const output = proven.get(ref);
          if (output) own.set(ref, output);
        }
        const cbor = (cbors.get(hash) as string).toLowerCase();
        const dustEvent = events?.get(hash) ?? previous?.dustEvent;
        const needsRetry = inputs.some(ref => !own.has(ref)) || (!!events && !events.has(hash) && !dustEvent);
        found.set(hash, { needsRetry, ...(dustEvent && { dustEvent }), cbor, proven: own, signers: verifiedSigners(cbor, hash) });
      }
    } catch {
      // Nothing read this time: the rows stay without an amount, and the next block asks again.
    }
    if (mine !== generation) return;
    if (found.size > 0) raw.value = new Map([...raw.value, ...found]);
    const left = new Set(reading.value);
    for (const hash of hashes) left.delete(hash);
    reading.value = left;
  }

  watch([history, reader] as const, ([rows, r], old) => {
    if (old !== undefined && r !== old[1]) {
      // Another vault or network: nothing read before belongs here.
      generation++;
      raw.value = new Map();
      reading.value = new Set();
      attempts.clear();
    }
    if (!r) return;
    const wanted = rows
      .map(row => row.txHash.toLowerCase())
      .filter(hash => (raw.value.get(hash)?.needsRetry ?? true) && !reading.value.has(hash) && (attempts.get(hash) ?? 0) < LEDGER_MAX_ATTEMPTS);
    if (wanted.length === 0) return;
    for (const hash of wanted) attempts.set(hash, (attempts.get(hash) ?? 0) + 1);
    reading.value = new Set([...reading.value, ...wanted]);
    void read(wanted, r, generation);
  }, { immediate: true });

  if (getCurrentScope()) onScopeDispose(() => { generation++; });

  const entries = computed<ReadonlyMap<string, LedgerEntry>>(() => {
    const out = new Map<string, LedgerEntry>();
    const current = context.value;
    if (!current) return out;
    for (const [hash, item] of raw.value) {
      const entry = ledgerEntry(item.cbor, hash, item.proven, current, item.dustEvent);
      if (entry) out.set(hash, { ...entry, signers: item.signers });
    }
    return out;
  });

  return { entries, reading };
}
