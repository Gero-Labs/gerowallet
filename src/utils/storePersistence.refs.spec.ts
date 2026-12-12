// Bulk fields by reference. The worker's startup snapshot used to carry every bulk field, so each
// page that opened was sent the whole walletStore (26M code units for a large wallet) and parsed it
// on top of the same data it hydrates from the store cache. Now the snapshot names a bulk field
// whose cached copy is exactly the worker's value (bulkRefs), and the page takes it from the cache
// (adoptBulkRefs). These cases pin when a field may be named, and that a page never ends up with an
// older value than the one the worker holds.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { BULK_REFS_WAIT_MS, StorePersister, jsonFingerprint, type BulkStorage, type CompactStorage } from './storePersistence';
import type { StoreCacheEntry } from './storeCache';

class MemoryCompact implements CompactStorage {
  data = new Map<string, unknown>();
  async get(key: string) {
    return this.data.get(key);
  }
  async set(key: string, value: unknown) {
    this.data.set(key, JSON.parse(JSON.stringify(value)));
  }
}

class MemoryBulk implements BulkStorage {
  data = new Map<string, StoreCacheEntry>();
  reads = 0;
  writes = 0;
  failWrite = 0;
  failRead = 0;
  /** While set, a read waits for it: an IndexedDB request that has not answered yet. */
  gate: Promise<void> | null = null;
  async read(keys: string[]) {
    this.reads++;
    if (this.gate) await this.gate;
    if (this.failRead > 0) {
      this.failRead--;
      throw new Error('IndexedDB unavailable');
    }
    const found = new Map<string, StoreCacheEntry>();
    keys.forEach((key) => {
      const entry = this.data.get(key);
      if (entry) found.set(key, entry);
    });
    return found;
  }
  async write(entries: StoreCacheEntry[]) {
    if (this.failWrite > 0) {
      this.failWrite--;
      throw new Error('IndexedDB transaction aborted');
    }
    this.writes++;
    entries.forEach((entry) => this.data.set(entry.key, entry));
  }
}

type Store = { session: { id: number } | null; items: { id: number }[]; index: Record<string, number> };
const fresh = (): Store => ({ session: { id: 1 }, items: [], index: {} });

function persisterFor(state: Store, compact: MemoryCompact, bulk: MemoryBulk, standIn?: (field: string, value: unknown) => unknown) {
  return new StorePersister(state as unknown as Record<string, unknown>, {
    storeName: 'testStore',
    bulkFields: ['items', 'index'],
    scope: (s) => {
      const id = (s['session'] as Store['session'])?.id;
      return id == null ? null : String(id);
    },
    compact,
    bulk,
    standIn,
  });
}

const items = (n: number, seed = 0) => Array.from({ length: n }, (_, i) => ({ id: i + seed }));

describe('bulk fields by reference', () => {
  let compact: MemoryCompact;
  let bulk: MemoryBulk;

  beforeEach(() => {
    compact = new MemoryCompact();
    bulk = new MemoryBulk();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  describe('in the worker (bulkRefs)', () => {
    it('names a field once its write lands, with the fingerprint the entry carries', async () => {
      const state = fresh();
      const worker = persisterFor(state, compact, bulk);
      state.items = items(50);
      worker.markDirty(['items']);
      expect(worker.bulkRefs()).toEqual({});

      await worker.flush();
      const entry = bulk.data.get('testStore.items')!;
      expect(entry.fp).toEqual(expect.any(String));
      expect(worker.bulkRefs()).toEqual({ items: entry.fp });
    });

    it('drops a field a setter replaced until it is written, and a same-content write names it again without writing', async () => {
      const state = fresh();
      const worker = persisterFor(state, compact, bulk);
      state.items = items(50);
      worker.markDirty(['items']);
      await worker.flush();
      const fp = worker.bulkRefs()['items'];

      state.items = items(50, 1);
      worker.markDirty(['items']);
      expect(worker.bulkRefs()).toEqual({});
      await worker.flush();
      expect(worker.bulkRefs()['items']).not.toBe(fp);

      const writes = bulk.writes;
      state.items = items(50, 1);
      worker.markDirty(['items']);
      expect(worker.bulkRefs()).toEqual({});
      await worker.flush();
      expect(bulk.writes).toBe(writes);
      expect(worker.bulkRefs()).toEqual({ items: bulk.data.get('testStore.items')!.fp });
    });

    it('never names a field a setter replaced without telling the persister', async () => {
      const state = fresh();
      const worker = persisterFor(state, compact, bulk);
      state.items = items(5);
      worker.markDirty(['items']);
      await worker.flush();
      state.items = items(5, 9);
      expect(worker.bulkRefs()).toEqual({});
    });

    it('leaves out a field whose write failed', async () => {
      const state = fresh();
      const worker = persisterFor(state, compact, bulk);
      bulk.failWrite = 1;
      state.items = items(5);
      worker.markDirty(['items']);
      await worker.flush();
      expect(worker.bulkRefs()).toEqual({});
    });

    it('names what a restarted worker hydrated from the cache', async () => {
      const first = fresh();
      const worker = persisterFor(first, compact, bulk);
      first.items = items(20);
      first.index = { a: 1 };
      worker.markDirty(['session', 'items', 'index']);
      await worker.flush();

      const state = { session: null, items: [], index: {} } as Store;
      const restarted = persisterFor(state, compact, bulk);
      await restarted.hydrate({ migrate: true });
      expect(state.items).toHaveLength(20);
      expect(restarted.bulkRefs()).toEqual({
        items: bulk.data.get('testStore.items')!.fp,
        index: bulk.data.get('testStore.index')!.fp,
      });
    });

    it('tells a Vue store\'s value apart by identity, through its proxy', async () => {
      const state = reactive(fresh()) as Store;
      const worker = persisterFor(state, compact, bulk);
      state.items = items(5);
      worker.markDirty(['items']);
      await worker.flush();
      expect(Object.keys(worker.bulkRefs())).toEqual(['items']);
      state.items = items(5, 3);
      expect(worker.bulkRefs()).toEqual({});
    });

    it('never names a field whose cached copy is a stand-in for the store\'s value', async () => {
      const state = fresh();
      const worker = persisterFor(state, compact, bulk, (field, value) => (field === 'items' ? items(3, 100) : value));
      state.items = items(5);
      worker.markDirty(['items']);
      await worker.flush();
      expect(worker.bulkRefs()).toEqual({});
    });
  });

  // Login and every block set fields to what they already hold. Marked dirty, such a field stayed out of
  // bulkRefs until a write found nothing to do, and a page opening meanwhile was sent it whole.
  describe('a field set again to its cached content (adoptIfCached)', () => {
    const content = (value: unknown) => jsonFingerprint(JSON.stringify(value));

    it('takes the new value as the cached copy: still named, nothing written', async () => {
      const state = fresh();
      const worker = persisterFor(state, compact, bulk);
      state.items = items(20);
      worker.markDirty(['session', 'items']);
      await worker.flush();
      const refs = worker.bulkRefs();
      const writes = bulk.writes;

      state.items = items(20);
      expect(worker.adoptIfCached('items', content(state.items))).toBe(true);
      expect(worker.bulkRefs()).toEqual(refs);
      await worker.flush();
      expect(bulk.writes).toBe(writes);
    });

    it('refuses other content, another session, a field not cached yet, and a field being written', async () => {
      const state = fresh();
      const worker = persisterFor(state, compact, bulk);
      expect(worker.adoptIfCached('items', content([]))).toBe(false);
      state.items = items(20);
      worker.markDirty(['session', 'items']);
      await worker.flush();

      state.items = items(21);
      expect(worker.adoptIfCached('items', content(state.items))).toBe(false);

      state.items = items(20);
      state.session = { id: 2 };
      expect(worker.adoptIfCached('items', content(state.items))).toBe(false);
      state.session = { id: 1 };

      // A different value is on its way to the cache: the cached copy is about to change.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const write = bulk.write.bind(bulk);
      bulk.write = async (entries) => { await gate; return write(entries); };
      state.items = items(30);
      worker.markDirty(['items']);
      const flushing = worker.flush();
      await Promise.resolve();
      state.items = items(20);
      expect(worker.adoptIfCached('items', content(state.items))).toBe(false);
      release();
      await flushing;
    });
  });

  describe('on a page (adoptBulkRefs)', () => {
    async function workerWith(value: Store['items']) {
      const state = fresh();
      const worker = persisterFor(state, compact, bulk);
      state.items = value;
      worker.markDirty(['session', 'items']);
      await worker.flush();
      return { state, worker };
    }

    it('reads nothing more when its hydration holds the named copy', async () => {
      const { worker } = await workerWith(items(30));
      const page = fresh();
      const pagePersister = persisterFor(page, compact, bulk);
      const hydration = pagePersister.hydrate();
      const missing = await pagePersister.adoptBulkRefs(worker.bulkRefs(), hydration);
      expect(missing).toEqual([]);
      expect(bulk.reads).toBe(1);
      expect(page.items).toHaveLength(30);
    });

    it('takes the named copy from the cache when it holds an older one', async () => {
      const { state, worker } = await workerWith(items(30));
      const page = fresh();
      const pagePersister = persisterFor(page, compact, bulk);
      await pagePersister.hydrate();

      state.items = items(31);
      worker.markDirty(['items']);
      await worker.flush();
      expect(await pagePersister.adoptBulkRefs(worker.bulkRefs())).toEqual([]);
      expect(page.items).toEqual(items(31));
    });

    it('keeps a value the port delivered after the snapshot', async () => {
      const { worker } = await workerWith(items(30));
      const page = fresh();
      const pagePersister = persisterFor(page, compact, bulk);
      let hydrated!: () => void;
      const hydration = new Promise<void>((resolve) => { hydrated = resolve; });
      const adopted = pagePersister.adoptBulkRefs(worker.bulkRefs(), hydration);

      // A broadcast that left the worker after the snapshot arrives while the page waits.
      page.items = items(2, 500);
      pagePersister.noteDelivered('items');
      hydrated();
      expect(await adopted).toEqual([]);
      expect(page.items).toEqual(items(2, 500));
    });

    it('keeps a value the port delivered while the cache read was under way', async () => {
      const { worker } = await workerWith(items(30));
      const page = fresh();
      const pagePersister = persisterFor(page, compact, bulk);
      let answered!: () => void;
      bulk.gate = new Promise<void>((resolve) => { answered = resolve; });
      const adopted = pagePersister.adoptBulkRefs(worker.bulkRefs());
      await vi.waitFor(() => expect(bulk.reads).toBe(1));

      page.items = items(2, 500);
      pagePersister.noteDelivered('items');
      answered();
      expect(await adopted).toEqual([]);
      expect(page.items).toEqual(items(2, 500));
    });

    describe('a page whose own storage does not answer', () => {
      beforeEach(() => vi.useFakeTimers());
      afterEach(() => vi.useRealTimers());

      it('stops waiting for a hydration that never ends and asks the worker', async () => {
        const { worker } = await workerWith(items(30));
        const page = fresh();
        const pagePersister = persisterFor(page, compact, bulk);
        bulk.gate = new Promise<void>(() => {});
        let missing: string[] | undefined;
        void pagePersister.adoptBulkRefs(worker.bulkRefs(), new Promise<void>(() => {})).then((fields) => { missing = fields; });

        await vi.advanceTimersByTimeAsync(BULK_REFS_WAIT_MS - 1);
        expect(missing).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(missing).toEqual(['items']);
      });

      it('stops waiting for a cache read that never answers, and asks only for what the port has not sent since', async () => {
        const { state, worker } = await workerWith(items(30));
        const page = fresh();
        const pagePersister = persisterFor(page, compact, bulk);
        const ready = pagePersister.hydrate();
        await vi.advanceTimersByTimeAsync(0);
        await ready;
        state.items = items(31);
        worker.markDirty(['items']);
        const written = worker.flush();
        await vi.advanceTimersByTimeAsync(0);
        await written;
        // The snapshot names both fields at copies this page does not hold; the read then stalls.
        const refs = { items: worker.bulkRefs()['items'], index: '1|2|3' };
        let answered!: () => void;
        bulk.gate = new Promise<void>((resolve) => { answered = resolve; });
        let missing: string[] | undefined;
        void pagePersister.adoptBulkRefs(refs).then((fields) => { missing = fields; });
        await vi.advanceTimersByTimeAsync(0);
        expect(bulk.reads).toBe(2);
        const before = page.items;

        page.index = { fresh: 1 };
        pagePersister.noteDelivered('index');
        await vi.advanceTimersByTimeAsync(BULK_REFS_WAIT_MS);
        expect(missing).toEqual(['items']);

        // A read that answers after the deadline changes nothing: the worker's answer is on its way.
        answered();
        await vi.advanceTimersByTimeAsync(0);
        expect(page.items).toBe(before);
        expect(page.index).toEqual({ fresh: 1 });
      });
    });

    it('asks for a field the cache holds at another fingerprint, or cannot read', async () => {
      const { state, worker } = await workerWith(items(30));
      const refs = worker.bulkRefs();
      // The worker has written a newer copy since that snapshot.
      state.items = items(40);
      worker.markDirty(['items']);
      await worker.flush();

      const page = fresh();
      const pagePersister = persisterFor(page, compact, bulk);
      expect(await pagePersister.adoptBulkRefs(refs)).toEqual(['items']);
      expect(page.items).toEqual([]);

      bulk.failRead = 1;
      expect(await pagePersister.adoptBulkRefs(worker.bulkRefs())).toEqual(['items']);
    });

    it('ignores a name that is not one of its bulk fields', async () => {
      const page = fresh();
      const pagePersister = persisterFor(page, compact, bulk);
      expect(await pagePersister.adoptBulkRefs({ session: 'x', other: 'y' })).toEqual([]);
      expect(bulk.reads).toBe(0);
    });

    it('does not parse a cached field hydration will not apply', async () => {
      await workerWith(items(30));
      const page = fresh();
      const pagePersister = persisterFor(page, compact, bulk);
      const parse = vi.spyOn(JSON, 'parse');
      page.items = items(1, 7);
      await pagePersister.hydrate({ skip: new Set(['items']) });
      expect(page.items).toEqual(items(1, 7));
      expect(parse.mock.calls.some(([text]) => typeof text === 'string' && text === bulk.data.get('testStore.items')!.json)).toBe(false);
    });
  });
});
