import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import {
  hasOwnershipAssets, OWNERSHIP_ASSET_BASE, OWNERSHIP_ASSET_BYTES, OWNERSHIP_CACHE, OWNERSHIP_FILES,
  type OwnershipAssetProgress,
} from './assetInventory';
import { asset, checkRuntime, CHUNK_MANIFEST_PUBLIC_KEY, KEY_MANIFEST, MANIFEST_PUBLIC_KEY } from './runtimeIntegrity';

type Progress = (progress: OwnershipAssetProgress) => void;
interface PublicFile {
  path: string;
  size: number;
  sha256: string;
}

async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

async function bundled(name: string, hash?: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(asset(name), { credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw new Error();
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (hash && await digest(bytes) !== hash) throw new Error();
  return bytes;
}

async function signed(name: string, hash: string, publicKey: string) {
  const raw = await bundled(name + '.json', hash);
  const signature = new TextDecoder().decode(await bundled(name + '.sig')).trim();
  if (!/^[0-9a-f]{128}$/.test(signature)) throw new Error();
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(hexToBytes(publicKey)), 'Ed25519', false, ['verify']);
  if (!await crypto.subtle.verify('Ed25519', key, Uint8Array.from(hexToBytes(signature)), raw)) throw new Error();
  return JSON.parse(new TextDecoder().decode(raw));
}

// These are the exact signed manifests shipped in this extension release.
// The signer cannot change our URLs, byte limits or build without new pins.
export async function publicFiles(): Promise<PublicFile[]> {
  await checkRuntime();
  await signed(KEY_MANIFEST, 'f8fbd655fafc371f7c431af93f7d76856998af9007e660c27856c1d5f0e34a02', MANIFEST_PUBLIC_KEY);
  const manifest = await signed('chunk-manifest',
    'f1cd2d1159dd56200815a43a2449d0deb5b65517842ae0f2c81b6b0b46d820db', CHUNK_MANIFEST_PUBLIC_KEY);
  await bundled('ownership.vk', '5e69f5519407d789c5bd9da6ec8b16cf00434df188f8a7162fa1363439631eb6');
  await bundled('ownership.pk.idx.json', '4b964a12c597757ee58ebd9a8929effb9d2c4e83d59b470745b0ec5bf1667ee9');
  await bundled('reclaim-deployment.json', '2f360931a2ef1ce72a0d0e0652b45828f41b99308f3b0a2b8b328e3a19b5e630');
  const files = [manifest.assets['ownership-destination.ccs'], ...manifest.proving_key.chunks];
  if (files.length !== OWNERSHIP_FILES.length || manifest.transport.base_url !== OWNERSHIP_ASSET_BASE) throw new Error();
  return OWNERSHIP_FILES.map(({ path, size }, index) => {
    const entry = files[index];
    if (entry.path !== path || entry.size !== size || !/^sha256:[0-9a-f]{64}$/.test(entry.sha256)) throw new Error();
    return { path, size, sha256: entry.sha256.slice(7) };
  });
}

// Allocate at most one known file at a time, never the full proving key.
// Content-Length is only a hint. Enforce the bound on the decoded stream.
async function verified(response: Response, file: PublicFile, received?: (bytes: number) => void) {
  const length = response.headers.get('content-length');
  const encoding = response.headers.get('content-encoding');
  if (response.status !== 200 || !response.body || (encoding && encoding !== 'identity') ||
      (length !== null && Number(length) !== file.size)) {
    await response.body?.cancel();
    throw new Error();
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(file.size);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > file.size) throw new Error();
      bytes.set(value, offset);
      offset += value.byteLength;
      received?.(offset);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  if (offset !== file.size || await digest(bytes) !== file.sha256) throw new Error();
  return bytes;
}

export async function cachePublicFile(cache: Cache, file: PublicFile, received: (bytes: number) => void, allowDownload: boolean) {
  const url = OWNERSHIP_ASSET_BASE + file.path;
  const cached = await cache.match(url);
  if (cached) {
    try {
      await verified(cached, file);
      return;
    } catch {
      await cache.delete(url);
    }
  }
  if (!allowDownload) throw new DOMException('Missing public data.', 'DataError');
  received(0);
  const response = await fetch(url, {
    method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
  });
  const bytes = await verified(response, file, received);
  // Do not persist transport-controlled headers, cookies, redirects or Vary.
  await cache.put(url, new Response(bytes, { headers: { 'Content-Length': String(file.size) } }));
}

export async function preparePublicCache(report: Progress, allowDownload: boolean) {
  const total = OWNERSHIP_ASSET_BYTES;
  let completed = 0;
  report({ phase: 'checking', completed, total });
  const files = await publicFiles();
  const cache = await caches.open(OWNERSHIP_CACHE);
  for (const file of files) {
    let last = -Infinity;
    await cachePublicFile(cache, file, bytes => {
      const now = performance.now();
      // Reserve the final byte until both the hash check and cache write complete.
      if (now - last >= 100 && bytes < file.size) {
        last = now;
        report({ phase: 'downloading', completed: completed + bytes, total });
      }
    }, allowDownload);
    completed += file.size;
    report({ phase: 'checking', completed, total });
  }
  if (completed !== total || !await hasOwnershipAssets()) throw new DOMException('Missing public data.', 'DataError');
}
