/**
 * How far a wallet's stored transaction history is known to be complete (worker only).
 *
 * The tip the wallet holds is not that. gero-sync sends newer blocks and the batches of a
 * reconnect gap AHEAD of its answer to a SUBSCRIBE, and each moves the tip as it is applied; the
 * sync also moves its tip and its stored cursor past a block whose transactions could not be
 * written (`SyncService.setSync`), and a later SUBSCRIBE then asks from that cursor, so the lost
 * transactions never come again. Something that reads "not in my history" as "not on the chain"
 * (a payment proposal's settlement) needs to know when that reading holds.
 *
 * It holds through the slot of the latest stored block when:
 *   - the answer to the latest SUBSCRIBE is stored. gero-sync sends it only after everything up
 *     to its tip went out (`CatchUpService`), and it is the frame that names the subscription's
 *     `addresses`;
 *   - every block stored since had its history written;
 *   - no hole is on record. A hole is a block whose history could not be written, or a SUBSCRIBE
 *     that ended unanswered after blocks were stored (one of them may have been a newer block
 *     that moved the cursor past the gap). Only a rebuild of the history from the first block
 *     closes it. It is written to the private store, so a worker started later still knows, and
 *     so is a SUBSCRIBE left open by a worker that stopped before its answer.
 *
 * This module only records. The sync tells it what happened (`subscribed`, `applied`) and never
 * waits for it; nothing in the sync changes with it. In doubt it claims nothing.
 */
import { getPrivate, removePrivate, setPrivate } from '@/utils/privateStore';

/** `open`: blocks were stored for a SUBSCRIBE whose answer is not in. `broken`: a hole. */
type Mark = 'open' | 'broken';

interface State {
  /** The SUBSCRIBE, by count, whose answer is stored for this wallet; -1 for none. */
  answered: number;
  /** Blocks stored since the latest SUBSCRIBE went out, ahead of its answer. */
  early: number;
  /** A hole seen by this worker: set at once, before the note about it is written. */
  hole: boolean;
  /** The note in the private store as this worker knows it; undefined until it was read. */
  mark: Mark | null | undefined;
  through: number | null;
  /** Reads and writes of the note, one after another. */
  queue: Promise<void>;
}

export interface AppliedFrame {
  /** The slot of the frame's block, when it names one. */
  slot: number | undefined;
  /** Whether the frame's transactions are written (a frame with none has nothing to lose). */
  stored: boolean;
  /** The frame is gero-sync's answer to the SUBSCRIBE. */
  answer: boolean;
  /** The history was read again from the first block and replaced. */
  rebuilt: boolean;
}

/** Where a wallet's note is kept. */
export const historyMarkKey = (walletId: number): string => 'historyCheckpoint:' + walletId;

/** SUBSCRIBEs this worker has sent. */
let subscribes = 0;
const states = new Map<number, State>();
/** Which SUBSCRIBE was out when a frame came in: it may be applied after the next one went out. */
const receivedDuring = new WeakMap<object, number>();

function stateOf(walletId: number): State {
  let state = states.get(walletId);
  if (!state) {
    state = { answered: -1, early: 0, hole: false, mark: undefined, through: null, queue: Promise.resolve() };
    states.set(walletId, state);
  }
  return state;
}

const sound = (state: State): boolean => !state.hole && state.mark === null && state.answered === subscribes;

/**
 * Brings the note in line with what this worker knows, then lets `then` claim something. A note
 * that cannot be read or written leaves nothing claimed: `mark` stays unknown, or a hole stays.
 */
function settle(walletId: number, state: State, rebuilt: boolean, then?: () => void): Promise<void> {
  const step = async (): Promise<void> => {
    try {
      if (state.mark === undefined) {
        const found = await getPrivate<unknown>(historyMarkKey(walletId));
        // Whatever is there says the history may have a hole: `open` was left by a worker that
        // stopped before the answer, with its cursor wherever the last block put it.
        state.mark = found === undefined || found === null ? null : 'broken';
        if (found === 'open') await setPrivate(historyMarkKey(walletId), 'broken');
      }
      if (rebuilt && state.mark !== null) {
        await removePrivate(historyMarkKey(walletId));
        state.mark = null;
      }
      if (state.hole) {
        if (state.mark !== 'broken') {
          await setPrivate(historyMarkKey(walletId), 'broken');
          state.mark = 'broken';
        }
      } else if (state.mark === 'open' && state.answered === subscribes) {
        await removePrivate(historyMarkKey(walletId));
        state.mark = null;
      } else if (state.mark === null && state.early > 0 && state.answered !== subscribes) {
        await setPrivate(historyMarkKey(walletId), 'open');
        state.mark = 'open';
      }
      then?.();
    } catch {
      // Nothing is claimed for what could not be noted.
      state.through = null;
    }
  };
  state.queue = state.queue.then(step, step);
  return state.queue;
}

export const historyCheckpoint = {
  /** A SUBSCRIBE went out. Until its answer is stored nothing is known. */
  subscribed(): void {
    for (const [walletId, state] of states) {
      // The one before it ended unanswered after blocks were stored: the cursor this one asks
      // from may be past transactions that never came.
      if (state.answered !== subscribes && state.early > 0) {
        state.hole = true;
        void settle(walletId, state, false);
      }
      state.early = 0;
      state.through = null;
    }
    subscribes += 1;
  },

  /** A frame came in from the socket, before it waits its turn to be applied. */
  received(payload: object): void {
    receivedDuring.set(payload, subscribes);
  },

  /**
   * The sync applied a frame (`payload`: the object `received` was told of, when it came from the
   * socket). What takes trust away happens at once; what gives it waits for the note. Never
   * rejects.
   */
  applied(walletId: number, frame: AppliedFrame, payload?: object): Promise<void> {
    const state = stateOf(walletId);
    const during = (payload ? receivedDuring.get(payload) : undefined) ?? subscribes;
    if (!frame.stored) {
      state.hole = true;
      state.through = null;
    } else if (frame.rebuilt) {
      state.hole = false;
      state.answered = Math.max(state.answered, during);
      state.early = 0;
    } else if (frame.answer) {
      if (during > state.answered) state.answered = during;
      if (during === subscribes) state.early = 0;
    } else if (state.answered !== during) {
      // Ahead of an answer. Under a SUBSCRIBE that has since been replaced, that answer never
      // came, and this block moved the cursor all the same.
      if (during === subscribes) state.early += 1;
      else state.hole = true;
    }
    return settle(walletId, state, frame.stored && frame.rebuilt, () => {
      const slot = frame.slot;
      if (!frame.stored || during !== subscribes || !sound(state)) return;
      if (typeof slot === 'number' && Number.isFinite(slot)) state.through = Math.max(state.through ?? slot, slot);
    });
  },

  /** The slot through which the wallet's stored history is complete, or null when that is not known. */
  through(walletId: number | null | undefined): number | null {
    const state = typeof walletId === 'number' ? states.get(walletId) : undefined;
    return state && sound(state) ? state.through : null;
  },

  /** The wallet was deleted: the next one to take its id starts with no note. */
  async forget(walletId: number): Promise<void> {
    states.delete(walletId);
    await removePrivate(historyMarkKey(walletId));
  },
};
