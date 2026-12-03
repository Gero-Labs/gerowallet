// The registration scan (registrationScan.ts) against a fake Nexus: every page of label 1854 read,
// each listed transaction proven from its own CBOR, a second source for what Nexus misses, progress
// kept between scans, and no answer at all when anything cannot be read.
import { describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519KeyHashHex } from '@cardano-sdk/crypto';
import type { VaultNetwork } from '@/shared/gerovault';
import {
  MAX_SCAN_PAGE,
  REGISTRATION_LABEL,
  RegistrationScanError,
  SAVE_EVERY_PAGES,
  SCAN_PAGE_SIZE,
  registeredKeyHashes,
  type RegistrationScanCache,
  type RegistrationScanProgress,
} from './registrationScan';

/** A transaction whose auxiliary data carries one `sig` script of `keyHash`; `n` makes each one unique. */
function registration(n: number, keyHash: string): { id: string; cbor: string } {
  const TX = '0'.repeat(64);
  const script: Cardano.NativeScript = { __type: Cardano.ScriptType.Native, kind: Cardano.NativeScriptKind.RequireSignature, keyHash: Ed25519KeyHashHex(keyHash) };
  const core = {
    id: TX,
    body: { inputs: [{ txId: TX, index: 0 }], outputs: [], fee: BigInt(200_000 + n) },
    witness: { signatures: new Map() },
    auxiliaryData: { scripts: [script] },
  } as unknown as Cardano.Tx;
  const tx = Serialization.Transaction.fromCore(core);
  return { id: String(tx.getId()), cbor: tx.toCbor() };
}

const keyOf = (n: number) => n.toString(16).padStart(56, '0');

/** A fake Nexus holding `txs` under label 1854, oldest first. `hide` ids it lists but will not serve. */
function fakeNexus(txs: { id: string; cbor: string }[], options: { hide?: ReadonlySet<string>; failPage?: number } = {}) {
  const get = vi.fn(async (path: string, config: { params: { network: string; page: number; pageSize: number } }): Promise<{ data: unknown }> => {
    expect(path).toBe(`/api/metadata/txs/labels/${REGISTRATION_LABEL}/cbor`);
    const { page, pageSize } = config.params;
    if (page === options.failPage) throw new Error('503');
    const rows = txs.slice((page - 1) * pageSize, page * pageSize).map(t => ({ txHash: t.id, cbor: 'a11907' }));
    return { data: rows };
  });
  const post = vi.fn(async (path: string, ids: string[], config: { params: { network: string } }): Promise<{ data: unknown }> => {
    expect(path).toBe('/api/transactions/cbor');
    expect(config.params.network).toBe('cardano-preprod');
    expect(ids.length).toBeLessThanOrEqual(SCAN_PAGE_SIZE);
    return { data: txs.filter(t => ids.includes(t.id) && !options.hide?.has(t.id)).map(t => ({ txHash: t.id, cbor: t.cbor })) };
  });
  return { http: { get, post }, get, post };
}

function memoryCache(): RegistrationScanCache & { value?: RegistrationScanProgress } {
  const cache: RegistrationScanCache & { value?: RegistrationScanProgress } = {
    get: async () => cache.value,
    set: async (_network: VaultNetwork, progress) => { cache.value = progress; },
  };
  return cache;
}

describe('registeredKeyHashes', () => {
  it('reads every page and every listed transaction', async () => {
    const txs = Array.from({ length: SCAN_PAGE_SIZE + 1 }, (_, n) => registration(n, keyOf(n)));
    const nexus = fakeNexus(txs);
    const found = await registeredKeyHashes('preprod', { http: nexus.http });
    expect(found.size).toBe(SCAN_PAGE_SIZE + 1);
    expect(found.has(keyOf(SCAN_PAGE_SIZE))).toBe(true);
    expect(nexus.get.mock.calls.map(c => c[1].params)).toEqual([
      { network: 'cardano-preprod', page: 1, pageSize: SCAN_PAGE_SIZE },
      { network: 'cardano-preprod', page: 2, pageSize: SCAN_PAGE_SIZE },
    ]);
  });

  it('takes a transaction Nexus does not return from the second source', async () => {
    const txs = [registration(1, keyOf(1)), registration(2, keyOf(2))];
    const fallback = vi.fn(async (ids: string[]) => new Map(ids.map(id => [id, txs.find(t => t.id === id)!.cbor])));
    const found = await registeredKeyHashes('preprod', { http: fakeNexus(txs, { hide: new Set([txs[1].id]) }).http, fallback });
    expect([...found].sort()).toEqual([keyOf(1), keyOf(2)]);
    expect(fallback).toHaveBeenCalledWith([txs[1].id]);
  });

  it('answers nothing when a listed transaction cannot be proven', async () => {
    const txs = [registration(1, keyOf(1)), registration(2, keyOf(2))];
    // The second source serves bytes of another transaction under that id.
    const fallback = async (ids: string[]) => new Map(ids.map(id => [id, txs[0].cbor]));
    const scan = registeredKeyHashes('preprod', { http: fakeNexus(txs, { hide: new Set([txs[1].id]) }).http, fallback });
    await expect(scan).rejects.toBeInstanceOf(RegistrationScanError);
    await expect(scan).rejects.toMatchObject({ code: 'UNREADABLE' });
  });

  it('answers nothing when a page cannot be read or is malformed', async () => {
    const txs = [registration(1, keyOf(1))];
    await expect(registeredKeyHashes('preprod', { http: fakeNexus(txs, { failPage: 1 }).http })).rejects.toMatchObject({ code: 'UNREADABLE' });
    const malformed = { get: async () => ({ data: [{ txHash: 'nope' }] }), post: async () => ({ data: [] }) };
    await expect(registeredKeyHashes('preprod', { http: malformed })).rejects.toMatchObject({ code: 'UNREADABLE' });
    const notAList = { get: async () => ({ data: { error: 'x' } }), post: async () => ({ data: [] }) };
    await expect(registeredKeyHashes('preprod', { http: notAList })).rejects.toMatchObject({ code: 'UNREADABLE' });
  });

  it('starts the next scan at the last page it read (and the one before), and reads only what is new', async () => {
    const txs = Array.from({ length: SCAN_PAGE_SIZE + 2 }, (_, n) => registration(n, keyOf(n)));
    const cache = memoryCache();
    await registeredKeyHashes('preprod', { http: fakeNexus(txs).http, cache });
    expect(cache.value?.rows).toBe(SCAN_PAGE_SIZE + 2);

    txs.push(registration(500, keyOf(500)));
    const nexus = fakeNexus(txs);
    const found = await registeredKeyHashes('preprod', { http: nexus.http, cache });
    expect(found.has(keyOf(500))).toBe(true);
    expect(found.has(keyOf(0))).toBe(true);
    // Page 1 again only to see that nothing on it is new, then page 2 onwards.
    expect(nexus.get.mock.calls.map(c => c[1].params.page)).toEqual([1, 2]);
    expect(nexus.post.mock.calls.map(c => c[1])).toEqual([[txs[txs.length - 1].id]]);
  });

  it('starts again from the first page when the kept progress is not readable', async () => {
    const cache = memoryCache();
    cache.value = { v: 1, rows: 'many', processed: [], keyHashes: [] } as unknown as RegistrationScanProgress;
    const nexus = fakeNexus([registration(1, keyOf(1))]);
    expect([...await registeredKeyHashes('preprod', { http: nexus.http, cache })]).toEqual([keyOf(1)]);
    expect(nexus.get.mock.calls[0][1].params.page).toBe(1);
  });

  // 201 rows read; a rollback takes back rows 200 and 201, and a new registration lands as row 200,
  // on page 2: resuming at page 3 alone would never see it.
  it('reads back across a page boundary after a rollback near the tip', async () => {
    const txs = Array.from({ length: 2 * SCAN_PAGE_SIZE + 1 }, (_, n) => registration(n, keyOf(n)));
    const cache = memoryCache();
    await registeredKeyHashes('preprod', { http: fakeNexus(txs).http, cache });
    expect(cache.value?.rows).toBe(2 * SCAN_PAGE_SIZE + 1);

    const after = [...txs.slice(0, 2 * SCAN_PAGE_SIZE - 1), registration(900, keyOf(900))];
    const nexus = fakeNexus(after);
    const found = await registeredKeyHashes('preprod', { http: nexus.http, cache });
    expect(found.has(keyOf(900))).toBe(true);
    expect(nexus.get.mock.calls.map(c => c[1].params.page)).toEqual([2, 1, 3]);
    expect(cache.value?.rows).toBe(2 * SCAN_PAGE_SIZE);
  });

  it('keeps walking back while the page before still holds rows it has not read', async () => {
    const txs = Array.from({ length: 3 * SCAN_PAGE_SIZE + 5 }, (_, n) => registration(n, keyOf(n)));
    const cache = memoryCache();
    // As if the scan had read the first page and the start of the second, then rows moved.
    cache.value = { v: 1, rows: 3 * SCAN_PAGE_SIZE + 5, processed: txs.slice(0, SCAN_PAGE_SIZE + 10).map(t => t.id), keyHashes: [] };
    const nexus = fakeNexus(txs);
    const found = await registeredKeyHashes('preprod', { http: nexus.http, cache });
    expect(found.size).toBe(3 * SCAN_PAGE_SIZE + 5 - (SCAN_PAGE_SIZE + 10));
    expect(nexus.get.mock.calls.map(c => c[1].params.page)).toEqual([3, 2, 1, 4]);
  });

  it('says trying again cannot help when a listed transaction does not decode', async () => {
    const txs = [registration(1, keyOf(1)), registration(2, keyOf(2))];
    const nexus = fakeNexus(txs);
    nexus.post.mockImplementation(async (_path: string, ids: string[]) => ({ data: ids.map(id => ({ txHash: id, cbor: '84a0' })) }));
    await expect(registeredKeyHashes('preprod', { http: nexus.http })).rejects.toMatchObject({ code: 'UNDECODABLE' });
  });

  it('says trying again cannot help past the deepest page Nexus serves', async () => {
    const page = Array.from({ length: SCAN_PAGE_SIZE }, (_, n) => registration(n, keyOf(n)));
    const get = vi.fn(async () => ({ data: page.map(t => ({ txHash: t.id })) }));
    const post = vi.fn(async (_path: string, ids: string[]) => ({ data: page.filter(t => ids.includes(t.id)).map(t => ({ txHash: t.id, cbor: t.cbor })) }));
    await expect(registeredKeyHashes('preprod', { http: { get, post } })).rejects.toMatchObject({ code: 'TOO_MANY' });
    expect(get).toHaveBeenCalledTimes(MAX_SCAN_PAGE);
  });

  it('stops when the scan runs out of time, and the next one goes on from there', async () => {
    const txs = Array.from({ length: 3 * SCAN_PAGE_SIZE }, (_, n) => registration(n, keyOf(n)));
    const cache = memoryCache();
    let clock = 0;
    const nexus = fakeNexus(txs);
    nexus.get.mockImplementation(async (_path: string, config: { params: { page: number; pageSize: number } }) => {
      clock += 1_000;
      const { page, pageSize } = config.params;
      return { data: txs.slice((page - 1) * pageSize, page * pageSize).map(t => ({ txHash: t.id })) };
    });
    const scan = registeredKeyHashes('preprod', { http: nexus.http, cache, budgetMs: 1_500, now: () => clock });
    await expect(scan).rejects.toMatchObject({ code: 'UNREADABLE' });
    expect(cache.value?.processed.length).toBe(2 * SCAN_PAGE_SIZE);

    const next = fakeNexus(txs);
    expect((await registeredKeyHashes('preprod', { http: next.http, cache })).size).toBe(3 * SCAN_PAGE_SIZE);
    expect(next.post.mock.calls.flatMap(c => c[1])).toHaveLength(SCAN_PAGE_SIZE);
  });

  it('writes progress every few pages, not after each one', async () => {
    const txs = Array.from({ length: 2 * SAVE_EVERY_PAGES * SCAN_PAGE_SIZE + 1 }, (_, n) => registration(n, keyOf(n)));
    const cache = memoryCache();
    const set = vi.spyOn(cache, 'set');
    await registeredKeyHashes('preprod', { http: fakeNexus(txs).http, cache });
    expect(set).toHaveBeenCalledTimes(3);
    expect(cache.value?.rows).toBe(txs.length);
  });

  it('takes what Nexus cannot list from the second source', async () => {
    const txs = [registration(1, keyOf(1))];
    const nexus = fakeNexus(txs);
    nexus.post.mockImplementation(async () => ({ data: { error: 'busy' } }));
    const fallback = vi.fn(async (ids: string[]) => new Map(ids.map(id => [id, txs[0].cbor])));
    expect([...await registeredKeyHashes('preprod', { http: nexus.http, fallback })]).toEqual([keyOf(1)]);
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('refuses a network it does not know', async () => {
    await expect(registeredKeyHashes('sanchonet' as VaultNetwork, { http: fakeNexus([]).http })).rejects.toMatchObject({ code: 'UNREADABLE' });
  });
});
