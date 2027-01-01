/**
 * The note that an AI assistant asked for the lock (`lock_wallet`).
 *
 * A worker start finds the lock state as storage left it. On a wallet with no unlock method it
 * clears a lock it finds as a stray one (background.ts, `isStrayLock`): Gero itself offers no lock
 * for such a wallet. `lock_wallet` does, for any wallet, and that lock has to hold until the person
 * unlocks or logs out; without this note, closing and opening Chrome reopened the wallet and the
 * assistant read it again. Written before the lock, forgotten when the wallet is unlocked or logged
 * out (service.ts). Private store only.
 */
import type { AgentKv } from './pairings';

export const ASSISTANT_LOCK_KEY = 'agentAccess:lock';

function walletOf(note: unknown): number | null {
  if (!note || typeof note !== 'object' || Array.isArray(note)) return null;
  const { walletId } = note as { walletId?: unknown };
  return typeof walletId === 'number' && Number.isSafeInteger(walletId) ? walletId : null;
}

export function createAssistantLock(kv: Pick<AgentKv, 'get' | 'set' | 'remove'>) {
  // One at a time, in the order asked: a lock asked for right after an unlock must not lose its
  // note to that unlock's removal landing late.
  let queue: Promise<unknown> = Promise.resolve();
  function inOrder<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work);
    queue = run.catch(() => undefined);
    return run;
  }

  return {
    /** Before locking `walletId` (the logged wallet's id) for an assistant. */
    keep: (walletId: number): Promise<void> => inOrder(() => kv.set(ASSISTANT_LOCK_KEY, { walletId })),
    /** The wallet was unlocked or logged out: a lock found later is not the assistant's. */
    forget: (): Promise<void> => inOrder(() => kv.remove(ASSISTANT_LOCK_KEY)),
    /** Whether a lock on `walletId` is one an assistant asked for. Throws when the store cannot be read. */
    holds: (walletId: number): Promise<boolean> => inOrder(async () => walletOf(await kv.get<unknown>(ASSISTANT_LOCK_KEY)) === walletId),
  };
}

export type AssistantLock = ReturnType<typeof createAssistantLock>;
