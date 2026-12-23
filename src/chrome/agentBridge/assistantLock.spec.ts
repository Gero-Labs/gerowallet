// `lock_wallet` locks a wallet that may have no unlock method. A worker start clears a lock on such
// a wallet as a stray one (background.ts), unless this note says an assistant asked for it.
import { describe, expect, it } from 'vitest';
import { ASSISTANT_LOCK_KEY, createAssistantLock } from './assistantLock';
import { memoryKv } from './testKit';

describe('the note that an assistant asked for the lock', () => {
  it('holds for the wallet it was written for, until it is forgotten', async () => {
    const lock = createAssistantLock(memoryKv());
    expect(await lock.holds(7)).toBe(false);
    await lock.keep(7);
    expect(await lock.holds(7)).toBe(true);
    expect(await lock.holds(8)).toBe(false);
    await lock.forget();
    expect(await lock.holds(7)).toBe(false);
  });

  it('is read by the next worker start from the same store', async () => {
    const kv = memoryKv();
    await createAssistantLock(kv).keep(7);
    expect(await createAssistantLock(kv).holds(7)).toBe(true);
  });

  it('takes nothing but its own note as one', async () => {
    const kv = memoryKv();
    const lock = createAssistantLock(kv);
    for (const value of [true, 7, 'x', null, {}, { walletId: '7' }, [7]]) {
      kv.data.set(ASSISTANT_LOCK_KEY, value);
      expect(await lock.holds(7)).toBe(false);
    }
  });

  it('keeps a lock asked for while an earlier forget is still being written', async () => {
    const kv = memoryKv();
    const lock = createAssistantLock({
      ...kv,
      async remove(key) {
        await new Promise(resolve => setTimeout(resolve, 20));
        await kv.remove(key);
      },
    });
    await lock.keep(7);
    await Promise.all([lock.forget(), lock.keep(7)]);
    expect(await lock.holds(7)).toBe(true);
  });

  it('fails when the store cannot be read, so the caller can leave the wallet locked', async () => {
    const lock = createAssistantLock({
      ...memoryKv(),
      async get() {
        throw new Error('unreadable');
      },
    });
    await expect(lock.holds(7)).rejects.toThrow('unreadable');
  });
});
