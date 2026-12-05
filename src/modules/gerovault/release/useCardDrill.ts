/**
 * The first-spend drill (`firstSpendDrill.ts`, GV-21) of a vault on the vaults overview (GV-134):
 * whether its card may show the vault's address. As on the vault page, the address shows only once
 * the drill is known to be over: never while it is read, when it cannot be read, or while it is in force.
 *
 * Read through the same drill inputs as the wallet's Send (`walletDrillInputs`, or the ones a test
 * provides), never all at once:
 * - a drill found over stays over, so it is remembered (per drill inputs, by network and vault id) and
 *   that vault's history is not read again, on this visit or the next;
 * - a card is read once it comes near the screen (visible cards first), at most `MAX_READS` at a time;
 * - a drill not over is read again when the overview is come back to (it lives in `<keep-alive>`),
 *   and when the card asks (`refresh`: its balance moved), since the owners may have spent meanwhile;
 *   never just because the card shows the address again (the Details layer turned on).
 */
import { computed, getCurrentInstance, getCurrentScope, inject, onActivated, onDeactivated, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_DRILL_INPUTS } from '@/modules/gerovault/detail/contextKeys';
import { walletDrillInputs } from '@/modules/gerovault/detail/useDepositGuard';
import type { DrillInputs, DrillState } from './firstSpendDrill';

/** How many cards read their drill at the same time. */
export const MAX_READS = 2;

/** Drills found over, per drill inputs, by `network:vaultId`. */
const doneBy = new WeakMap<DrillInputs, Map<string, DrillState>>();
/** Reads under way, per drill inputs, by `network:vaultId`: a card mounted again joins the read already running. */
const runningBy = new WeakMap<DrillInputs, Map<string, Promise<DrillState>>>();

function memo<T>(by: WeakMap<DrillInputs, Map<string, T>>, inputs: DrillInputs): Map<string, T> {
  let map = by.get(inputs);
  if (!map) {
    map = new Map();
    by.set(inputs, map);
  }
  return map;
}

let reading = 0;
const waiting: (() => void)[] = [];

/** A turn to read: a released turn passes straight to the next card waiting, so never more than `MAX_READS` read. */
async function slot(): Promise<() => void> {
  if (reading < MAX_READS) reading++;
  else await new Promise<void>(resolve => waiting.push(resolve));
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = waiting.shift();
    if (next) next();
    else reading--;
  };
}

const keyOf = (record: Pick<VaultRecord, 'network' | 'vaultId'>): string => `${record.network}:${record.vaultId}`;

/**
 * The drill of `record` through `inputs`: a drill found over is answered from memory, a read already
 * running for the vault is joined, and a failed read is `unknown`. Null: the card stopped wanting it
 * before its turn came.
 */
async function readDrill(inputs: DrillInputs, record: VaultRecord, stillWanted: () => boolean): Promise<DrillState | null> {
  const key = keyOf(record);
  const done = memo(doneBy, inputs);
  const running = memo(runningBy, inputs);
  for (;;) {
    const known = done.get(key);
    if (known) return known;
    const joined = running.get(key);
    if (joined) return joined;
    if (!stillWanted()) return null;
    const release = await slot();
    // While this card waited for its turn, another one may have read this vault, or started to.
    if (done.has(key) || running.has(key) || !stillWanted()) {
      release();
      continue;
    }
    const read = Promise.resolve()
      .then(() => inputs.state(record))
      .catch((): DrillState => ({ kind: 'unknown' }));
    running.set(key, read);
    try {
      const state = await read;
      if (state.kind === 'done') done.set(key, state);
      return state;
    } finally {
      if (running.get(key) === read) running.delete(key);
      release();
    }
  }
}

export function useCardDrill(
  record: Ref<VaultRecord>,
  /** Whether the card would show the address now: only then is the drill read. */
  wanted: Ref<boolean>,
  /** The card's element: its drill is read once it comes near the screen. */
  element: Ref<Element | null | undefined>,
) {
  const inputs = inject(GEROVAULT_DRILL_INPUTS, null) ?? walletDrillInputs;
  /** Null while it is read (or not read yet). */
  const state = shallowRef<DrillState | null>(memo(doneBy, inputs).get(keyOf(record.value)) ?? null);
  const near = ref(typeof IntersectionObserver === 'undefined');
  /** Bumped when the overview is come back to, or on `refresh`: a drill not over is read again. */
  const visits = ref(0);
  let generation = 0;
  let observer: IntersectionObserver | undefined;

  const stopObserving = () => {
    observer?.disconnect();
    observer = undefined;
  };
  watch(element, el => {
    stopObserving();
    if (near.value || !el || typeof IntersectionObserver === 'undefined') return;
    observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      near.value = true;
      stopObserving();
    }, { rootMargin: '200px' });
    observer.observe(el);
  }, { immediate: true });

  watch(
    () => [keyOf(record.value), wanted.value, near.value, visits.value] as const,
    async ([key, on, seen, visit], previous) => {
      const sameVault = !!previous && previous[0] === key;
      if (previous && !sameVault) state.value = memo(doneBy, inputs).get(key) ?? null;
      // Wanted again (Details on, or the Alt peek) with an answer for this visit already: keep it.
      if (sameVault && previous[3] === visit && previous[1] !== on && state.value !== null) return;
      const mine = ++generation;
      if (state.value?.kind === 'done' || !on || !seen) return;
      const next = await readDrill(inputs, record.value, () => mine === generation);
      if (mine !== generation || next === null) return;
      state.value = next;
    },
    { immediate: true },
  );

  if (getCurrentInstance()) {
    // Not on the first activation (the mount itself): only when the overview is come back to.
    let left = false;
    onDeactivated(() => { left = true; });
    onActivated(() => {
      if (left) visits.value++;
    });
  }
  if (getCurrentScope()) {
    onScopeDispose(() => {
      generation++;
      stopObserving();
    });
  }

  /** Whether the card shows the vault's address: only once its drill is known to be over. */
  const addressShown = computed(() => state.value?.kind === 'done');
  /** Read a drill not over again (the vault's balance moved: the drill spend may have confirmed). */
  const refresh = () => { visits.value++; };
  return { state, addressShown, refresh };
}
