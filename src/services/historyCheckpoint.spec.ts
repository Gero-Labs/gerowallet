import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ data: new Map<string, unknown>(), fail: false }));
vi.mock('@/utils/privateStore', () => ({
  getPrivate: async (key: string) => {
    if (store.fail) throw new Error('private store unavailable');
    return store.data.get(key);
  },
  setPrivate: async (key: string, value: unknown) => {
    if (store.fail) throw new Error('private store unavailable');
    store.data.set(key, value);
  },
  removePrivate: async (key: string) => {
    if (store.fail) throw new Error('private store unavailable');
    store.data.delete(key);
  },
}));

const WALLET = 7;
const OTHER = 8;
/** A frame the sync stored: its block's slot, and whether it answers the SUBSCRIBE. */
const stored = (slot: number, answer = false) => ({ slot, stored: true, answer, rebuilt: false });

/** The module as a worker that has just started holds it: nothing in memory, the store as it was left. */
async function worker() {
  vi.resetModules();
  return (await import('./historyCheckpoint')).historyCheckpoint;
}

beforeEach(() => {
  store.data.clear();
  store.fail = false;
});

describe('how far a wallet\'s stored history is known to be complete', () => {
  it('knows nothing until the answer to a SUBSCRIBE is stored, then follows every stored block', async () => {
    const checkpoint = await worker();
    expect(checkpoint.through(WALLET)).toBeNull();
    checkpoint.subscribed();
    // A newer block, or a batch of the gap, comes ahead of the answer: it proves nothing yet.
    await checkpoint.applied(WALLET, stored(100));
    expect(checkpoint.through(WALLET)).toBeNull();
    await checkpoint.applied(WALLET, stored(120, true));
    expect(checkpoint.through(WALLET)).toBe(120);
    await checkpoint.applied(WALLET, stored(140));
    expect(checkpoint.through(WALLET)).toBe(140);
    // Never backwards, and never for another wallet.
    await checkpoint.applied(WALLET, stored(130));
    expect(checkpoint.through(WALLET)).toBe(140);
    expect(checkpoint.through(OTHER)).toBeNull();
    expect(store.data.size).toBe(0);
  });

  it('claims nothing between a new SUBSCRIBE and its own answer', async () => {
    const checkpoint = await worker();
    checkpoint.subscribed();
    await checkpoint.applied(WALLET, stored(120, true));
    checkpoint.subscribed();
    expect(checkpoint.through(WALLET)).toBeNull();
    await checkpoint.applied(WALLET, stored(200, true));
    expect(checkpoint.through(WALLET)).toBe(200);
  });

  it('counts a frame for the SUBSCRIBE it came in under, not the one out when it is applied', async () => {
    const checkpoint = await worker();
    checkpoint.subscribed();
    // The first SUBSCRIBE's answer arrives, and before it is applied the wallet subscribes again.
    const answer = { type: 'SYNC' };
    checkpoint.received(answer);
    checkpoint.subscribed();
    await checkpoint.applied(WALLET, stored(120, true), answer);
    // It answers the first, so the second is still unanswered.
    expect(checkpoint.through(WALLET)).toBeNull();
    await checkpoint.applied(WALLET, stored(200, true));
    expect(checkpoint.through(WALLET)).toBe(200);

    // A block that came ahead of an answer that never came, applied after the next SUBSCRIBE
    // went out: it moved the cursor like any other, so it is a hole all the same.
    const late = await worker();
    late.subscribed();
    const block = { type: 'SYNC' };
    late.received(block);
    late.subscribed();
    await late.applied(WALLET, stored(100), block);
    await late.applied(WALLET, stored(200, true));
    expect(late.through(WALLET)).toBeNull();
  });

  it('keeps a hole after a block whose history could not be stored, until a rebuild closes it', async () => {
    const checkpoint = await worker();
    checkpoint.subscribed();
    await checkpoint.applied(WALLET, stored(120, true));
    const failed = checkpoint.applied(WALLET, { slot: 160, stored: false, answer: false, rebuilt: false });
    // At once, before anything is written down.
    expect(checkpoint.through(WALLET)).toBeNull();
    await failed;
    // The sync moves its cursor past the block all the same, so later blocks and a later answer
    // do not bring the lost transactions back.
    await checkpoint.applied(WALLET, stored(180));
    checkpoint.subscribed();
    await checkpoint.applied(WALLET, stored(200, true));
    expect(checkpoint.through(WALLET)).toBeNull();

    // A worker started later still knows.
    const later = await worker();
    later.subscribed();
    await later.applied(WALLET, stored(220, true));
    expect(later.through(WALLET)).toBeNull();

    // The history read again from the first block, and stored: complete through its block.
    await later.applied(WALLET, { slot: 300, stored: true, answer: true, rebuilt: true });
    expect(later.through(WALLET)).toBe(300);
    expect(store.data.size).toBe(0);
  });

  it('distrusts a SUBSCRIBE that ended unanswered after blocks were stored: the cursor may have passed a gap', async () => {
    const checkpoint = await worker();
    checkpoint.subscribed();
    await checkpoint.applied(WALLET, stored(100));
    // The socket dropped; the wallet subscribes again from wherever its cursor is now.
    checkpoint.subscribed();
    await checkpoint.applied(WALLET, stored(200, true));
    expect(checkpoint.through(WALLET)).toBeNull();

    // One that ended unanswered with nothing stored moved no cursor.
    const calm = await worker();
    store.data.clear();
    calm.subscribed();
    calm.subscribed();
    await calm.applied(WALLET, stored(200, true));
    expect(calm.through(WALLET)).toBe(200);
  });

  it('remembers across a worker that stopped between a stored block and the answer', async () => {
    const stopped = await worker();
    stopped.subscribed();
    await stopped.applied(WALLET, stored(100));
    const next = await worker();
    next.subscribed();
    await next.applied(WALLET, stored(200, true));
    expect(next.through(WALLET)).toBeNull();

    // With the answer stored before it stopped, nothing was left open.
    store.data.clear();
    const whole = await worker();
    whole.subscribed();
    await whole.applied(WALLET, stored(100));
    await whole.applied(WALLET, stored(120, true));
    const after = await worker();
    after.subscribed();
    await after.applied(WALLET, stored(200, true));
    expect(after.through(WALLET)).toBe(200);
  });

  it('claims nothing while its own note cannot be read or written', async () => {
    const checkpoint = await worker();
    store.fail = true;
    checkpoint.subscribed();
    await checkpoint.applied(WALLET, stored(120, true));
    expect(checkpoint.through(WALLET)).toBeNull();
    store.fail = false;
    await checkpoint.applied(WALLET, stored(140));
    expect(checkpoint.through(WALLET)).toBe(140);
  });

  it('forgets a deleted wallet, whose id the next wallet may take', async () => {
    const checkpoint = await worker();
    checkpoint.subscribed();
    await checkpoint.applied(WALLET, stored(120, true));
    await checkpoint.applied(WALLET, { slot: 160, stored: false, answer: false, rebuilt: false });
    expect(store.data.size).toBe(1);
    await checkpoint.forget(WALLET);
    expect(store.data.size).toBe(0);
    checkpoint.subscribed();
    await checkpoint.applied(WALLET, stored(200, true));
    expect(checkpoint.through(WALLET)).toBe(200);
  });
});
