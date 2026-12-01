// The vault-room client: a rate-limited POST holds back further POSTs to that room only, never a
// read and never another room; answers are read strictly; pages may come in any order.
import { describe, expect, it } from 'vitest';
import { vaultProposalHooks, joiningRooms } from './vaultProposalHooks';
import { ProposalApiError, createProposalApi, type RoomTransport } from './proposalApi';

const ROOM_A = 'a1'.repeat(16);
const ROOM_B = 'b2'.repeat(16);
const ITEM = { proposalId: 'c3'.repeat(16), kind: 'sign' as const, frame: 'AAAA' };

function harness(answer: (method: string, path: string) => unknown) {
  const calls: string[] = [];
  let clock = 1_000;
  const transport: RoomTransport = {
    send: async <T>(method: string, path: string): Promise<T> => {
      calls.push(`${method} ${path}`);
      const result = answer(method, path);
      if (result instanceof Error) throw result;
      return result as T;
    },
  };
  return { api: createProposalApi(transport, { now: () => clock }), calls, advance: (ms: number) => { clock += ms; } };
}

const limited = (retryAfterMs?: number) => Object.assign(new Error('rate_limited'), { name: 'NotifyError', status: 429, code: 'rate_limited', retryAfterMs });
const codeOf = async (p: Promise<unknown>) => p.then(() => 'ok', e => (e instanceof ProposalApiError ? e.code : 'other'));

describe('vault room api', () => {
  it('holds back posts to a rate-limited room only, for as long as gero-sync asked', async () => {
    const h = harness((method, path) => {
      if (method === 'POST' && path.includes(ROOM_A)) return limited(30_000);
      if (method === 'POST') return { seq: 7 };
      return { items: [], more: false };
    });
    expect(await codeOf(h.api.post(ROOM_A, ITEM))).toBe('rate_limited');
    // Held: not even sent.
    expect(await codeOf(h.api.post(ROOM_A, ITEM))).toBe('rate_limited');
    expect(h.calls.filter(c => c.startsWith('POST') && c.includes(ROOM_A))).toHaveLength(1);
    // Another room posts, and the same room is still read.
    expect(await h.api.post(ROOM_B, ITEM)).toBe(7);
    expect(await h.api.after(ROOM_A, 0)).toEqual({ items: [], more: false });
    h.advance(30_001);
    expect(await codeOf(h.api.post(ROOM_A, ITEM))).toBe('rate_limited');
    expect(h.calls.filter(c => c.startsWith('POST') && c.includes(ROOM_A))).toHaveLength(2);
  });

  it('does not hold reads back after a rate-limited read', async () => {
    let first = true;
    const h = harness(() => {
      if (first) {
        first = false;
        return limited();
      }
      return { items: [], more: false };
    });
    expect(await codeOf(h.api.after(ROOM_A, 0))).toBe('rate_limited');
    expect(await codeOf(h.api.after(ROOM_A, 0))).toBe('ok');
  });

  it('takes a page in any order, each seq once, nothing at or before the cursor', async () => {
    const row = (seq: number) => ({ seq, proposalId: ITEM.proposalId, kind: 'sign', frame: 'AAAA', createdAt: 1 });
    const h = harness(() => ({ items: [row(9), row(7), row(9), row(5), { seq: 8 }, row(6)], more: true }));
    const page = await h.api.after(ROOM_A, 5);
    expect(page.items.map(i => i.seq)).toEqual([9, 7, 6]);
    expect(page.more).toBe(true);
  });

  it('reads `createdAt` where gero-sync sends it, and refuses an answer for another room', async () => {
    const h = harness((method) => (method === 'PUT' ? { roomId: ROOM_A, lastSeq: 3, createdAt: 99 } : { rooms: [{ roomId: ROOM_A, lastSeq: 3, createdAt: 99 }, { roomId: 'zz', lastSeq: 1 }, { roomId: ROOM_B, lastSeq: 0 }] }));
    expect(await h.api.join(ROOM_A, 'ab'.repeat(32))).toEqual({ roomId: ROOM_A, lastSeq: 3, createdAt: 99 });
    expect(await codeOf(h.api.join(ROOM_B, 'ab'.repeat(32)))).toBe('invalid_response');
    expect(await h.api.rooms()).toEqual([{ roomId: ROOM_A, lastSeq: 3, createdAt: 99 }, { roomId: ROOM_B, lastSeq: 0 }]);
    expect(h.calls[0]).toBe(`PUT /vault-rooms/${ROOM_A}/member`);
  });
});

describe('joining a room when a vault is saved', () => {
  it('runs after a candidate is added, a vault accepted or its record updated, and never fails the write', async () => {
    let resumed = 0;
    const store = {
      list: async () => ['listed'],
      addCandidate: async (walletId: number) => `added ${walletId}`,
      accept: async (walletId: number, vaultId: string) => `accepted ${walletId} ${vaultId}`,
      update: async () => 'updated',
    };
    const joining = joiningRooms(store, async () => {
      resumed++;
      throw new Error('gero-sync is down');
    });
    expect(await joining.addCandidate(1)).toBe('added 1');
    expect(await joining.accept(2, 'v')).toBe('accepted 2 v');
    expect(await joining.update()).toBe('updated');
    expect(resumed).toBe(3);
    // Reading joins nothing.
    expect(await joining.list()).toEqual(['listed']);
    expect(resumed).toBe(3);
  });

  it('uses the worker\'s own resume unless told otherwise', async () => {
    const before = vaultProposalHooks.resume;
    let resumed = 0;
    vaultProposalHooks.resume = async () => { resumed++; };
    try {
      await joiningRooms({ addCandidate: async () => 1, accept: async () => 2, update: async () => 3 }).update();
      expect(resumed).toBe(1);
    } finally {
      vaultProposalHooks.resume = before;
    }
  });
});
