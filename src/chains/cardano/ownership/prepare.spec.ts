import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OWNERSHIP_CACHE, OWNERSHIP_FILES } from './assetInventory';
import {
  clearOwnershipAssets, hasOwnershipAssets, OWNERSHIP_ASSET_BASE, OWNERSHIP_ASSET_BYTES, prepareOwnershipAssets,
} from './prepare';
import { cachePublicFile, publicFiles } from './publicCache';
import { PACKAGED_AS } from '../../../../scripts/ownership-assets.mjs';

// The package as the build writes it: upstream's files under their packaged names, and nothing
// under a name the build renamed away.
const VENDORED: Record<string, string> = Object.fromEntries(Object.entries(PACKAGED_AS).map(([vendored, packagedAs]) => [packagedAs, vendored]));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function packaged(tamper = '') {
  const fetch = vi.fn(async (url: string) => {
    const { pathname } = new URL(url);
    if (!pathname.startsWith('/ownership/')) throw new Error('Unexpected external request');
    const file = pathname.slice('/ownership/'.length);
    if (Object.hasOwn(PACKAGED_AS, file)) return new Response(null, { status: 404 });
    const bytes = Uint8Array.from(readFileSync(file === 'runtime/guard.js'
      ? 'src/chains/cardano/ownership/guard.js' : 'src/vendor/ownership/' + (VENDORED[file] ?? file)));
    if (tamper && pathname.endsWith(tamper)) bytes[0] ^= 1;
    return new Response(bytes);
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('pinned public release', () => {
  it('authenticates both real signed manifests and all local proof dependencies before download', async () => {
    const fetch = packaged();
    const files = await publicFiles();
    expect(files).toHaveLength(65);
    expect(files.map(({ path, size }) => ({ path, size }))).toEqual(OWNERSHIP_FILES);
    expect(files.reduce((n, file) => n + file.size, 0)).toBe(OWNERSHIP_ASSET_BYTES);
    expect(files[0].sha256).toBe('bb0bc9891e4ed73c408f0f5d781040c542753540c6baad44b1419506451d209b');
    expect(fetch.mock.calls.every(([url]) => !url.startsWith('https://proof-assets.'))).toBe(true);
    // The store fails a package with a second manifest.json, so none is asked for.
    const asked = fetch.mock.calls.map(([url]) => new URL(url).pathname);
    expect(asked).toContain('/ownership/assets/key-manifest.json');
    expect(asked).toContain('/ownership/assets/key-manifest.sig');
    expect(asked.filter(path => path.endsWith('/manifest.json') || path.endsWith('/manifest.sig'))).toEqual([]);
  });

  it.each(['guard.js', 'chunk-manifest.sig', '/key-manifest.sig', '/key-manifest.json', 'ownership.vk', 'ownership.pk.idx.json'])(
    'fails on a substituted %s before external requests', async file => {
      const fetch = packaged(file);
      await expect(publicFiles()).rejects.toThrow();
      expect(fetch.mock.calls.every(([url]) => !url.startsWith('https://proof-assets.'))).toBe(true);
    });
});

describe('public file cache', () => {
  const bytes = Uint8Array.of(1, 2, 3, 4);
  const file = { path: 'ownership.pk.part0000', size: 4, sha256: createHash('sha256').update(bytes).digest('hex') };
  const url = OWNERSHIP_ASSET_BASE + file.path;
  function storage(cached?: Uint8Array<ArrayBuffer>) {
    const match = vi.fn(async () => cached && new Response(cached));
    const put = vi.fn(async (_url: string, _response: Response) => {});
    const remove = vi.fn();
    const cache = { match, put, delete: remove } as unknown as Cache;
    const fetch = vi.fn(async () => new Response(bytes, { headers: { 'X-Untrusted': 'discard' } }));
    vi.stubGlobal('fetch', fetch);
    return { cache, match, put, remove, fetch };
  }

  it('uses verified saved bytes without touching the network', async () => {
    const { cache, put, remove, fetch } = storage(bytes);
    await cachePublicFile(cache, file, vi.fn(), false);
    expect(fetch).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('requires new consent on a cache miss or a corrupt entry and removes only the corrupt entry', async () => {
    for (const cached of [undefined, new Uint8Array(4)]) {
      const { cache, remove, fetch, put } = storage(cached);
      await expect(cachePublicFile(cache, file, vi.fn(), false)).rejects.toMatchObject({ name: 'DataError' });
      expect(remove).toHaveBeenCalledTimes(cached ? 1 : 0);
      if (cached) expect(remove).toHaveBeenCalledWith(url);
      expect(fetch).not.toHaveBeenCalled();
      expect(put).not.toHaveBeenCalled();
    }
  });

  it('replaces a corrupt entry with only the verified bytes after explicit consent', async () => {
    const { cache, remove, fetch, put } = storage(new Uint8Array(4));
    const received = vi.fn();
    await cachePublicFile(cache, file, received, true);
    expect(remove).toHaveBeenCalledWith(url);
    expect(fetch).toHaveBeenCalledWith(url, {
      method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    });
    expect(received).toHaveBeenLastCalledWith(4);
    const [key, stored] = put.mock.calls[0];
    expect(key).toBe(url);
    expect(stored.headers.has('X-Untrusted')).toBe(false);
    expect(new Uint8Array(await stored.arrayBuffer())).toEqual(bytes);
  });

  it.each([
    [3, null], [5, '4'], [4, '99'], [4, null],
  ] as const)('rejects invalid bytes before storing (%i bytes, header %s)', async (length, header) => {
    const { cache, fetch, put } = storage();
    fetch.mockResolvedValueOnce(new Response(new Uint8Array(length), { headers: header ? { 'content-length': header } : {} }));
    await expect(cachePublicFile(cache, file, vi.fn(), true)).rejects.toThrow();
    expect(put).not.toHaveBeenCalled();
  });

  it('distinguishes partial and complete inventories and clears only this release offline', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const keys = OWNERSHIP_FILES.map(file => ({ url: OWNERSHIP_ASSET_BASE + file.path }));
    const remove = vi.fn();
    vi.stubGlobal('caches', { has: async () => true, open: async () => ({ keys: async () => keys }), delete: remove });
    expect(await hasOwnershipAssets()).toBe(true);
    keys.pop();
    expect(await hasOwnershipAssets()).toBe(false);
    expect(await hasOwnershipAssets(true)).toBe(true);
    keys.length = 0;
    expect(await hasOwnershipAssets(true)).toBe(false);
    await clearOwnershipAssets();
    expect(remove).toHaveBeenCalledWith(OWNERSHIP_CACHE);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('preparation worker lifetime', () => {
  function worker() {
    const instance = { terminate: vi.fn(), postMessage: vi.fn(), onmessage: null as ((e: { data: object }) => void) | null };
    vi.stubGlobal('Worker', class { constructor() { return instance; } });
    return instance;
  }

  it('uses the extension origin for the worker when the UI runs on localhost', async () => {
    vi.stubEnv('DEV_OWNERSHIP_WORKER', 'assets/ownership-prepare.js');
    const getURL = vi.fn((path: string) => 'chrome-extension://fixture/' + path);
    vi.stubGlobal('chrome', { runtime: { getURL } });
    const w = worker();
    const pending = prepareOwnershipAssets();
    expect(getURL).toHaveBeenCalledWith('assets/ownership-prepare.js');
    w.onmessage!({ data: { type: 'ready' } });
    await pending;
  });

  it('checks offline by default, sends no wallet data and forwards bounded progress', async () => {
    const w = worker();
    const onProgress = vi.fn();
    const pending = prepareOwnershipAssets({ onProgress });
    expect(w.postMessage).toHaveBeenCalledWith('check');
    w.onmessage!({ data: { type: 'progress', phase: 'checking', completed: 8, extra: 'ignored' } });
    expect(onProgress).toHaveBeenCalledWith({ phase: 'checking', completed: 8, total: OWNERSHIP_ASSET_BYTES });
    w.onmessage!({ data: { type: 'ready' } });
    await pending;
    expect(w.terminate).toHaveBeenCalledOnce();
  });

  it('stops the download worker on cancellation', async () => {
    const w = worker();
    const controller = new AbortController();
    const pending = prepareOwnershipAssets({ signal: controller.signal, allowDownload: true });
    expect(w.postMessage).toHaveBeenCalledWith('download');
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(w.terminate).toHaveBeenCalledOnce();
    expect(w.onmessage).toBeNull();
  });

  it('terminates a stalled worker without reporting success or asking for authentication', async () => {
    vi.useFakeTimers();
    const w = worker();
    const pending = prepareOwnershipAssets();
    vi.advanceTimersByTime(300_000);
    await expect(pending).rejects.toThrow('Could not prepare public proof data.');
    expect(w.terminate).toHaveBeenCalledOnce();
  });

  it('fails the worker capability check before any public request on low-memory devices', async () => {
    const fetch = vi.fn();
    const scope = { postMessage: vi.fn(), onmessage: null as ((event: { data: string }) => Promise<void>) | null };
    vi.stubGlobal('self', scope);
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('Worker', class {});
    vi.stubGlobal('caches', {});
    vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 2 });
    await import('./prepareWorker');
    await scope.onmessage!({ data: 'download' });
    expect(scope.postMessage).toHaveBeenCalledWith({ type: 'unsupported' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports a busy cache immediately without waiting or starting another download', async () => {
    vi.resetModules();
    const fetch = vi.fn();
    const scope = { postMessage: vi.fn(), onmessage: null as ((event: { data: string }) => Promise<void>) | null };
    const request = vi.fn(async (_name, _options, callback) => callback(null));
    vi.stubGlobal('self', scope);
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('Worker', class {});
    vi.stubGlobal('caches', {});
    vi.stubGlobal('navigator', { hardwareConcurrency: 4, locks: { request } });
    await import('./prepareWorker');
    await scope.onmessage!({ data: 'download' });
    expect(request).toHaveBeenCalledWith(OWNERSHIP_CACHE, { ifAvailable: true }, expect.any(Function));
    expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'busy' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([['busy', 'BusyError'], ['unsupported', 'NotSupportedError'], ['missing', 'DataError'], ['quota', 'QuotaExceededError']])(
    'returns the fixed error for %s', async (type, name) => {
      const w = worker();
      const pending = prepareOwnershipAssets();
      w.onmessage!({ data: { type, message: 'unexpected details' } });
      await expect(pending).rejects.toMatchObject({ name });
      expect(w.terminate).toHaveBeenCalledOnce();
    });
});
