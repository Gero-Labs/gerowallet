/**
 * Download of the pinned Midnight proving-key files for the prover workers
 * (midnightDeviceProverWorker.ts and the dApp-browser prover). Worker-context
 * only: it resolves bundled files against `self.location.origin` and keeps
 * hosted files in Cache Storage.
 */

/// <reference lib="webworker" />

import { MidnightZkKeyError, readVerifiedZkFile } from './midnightZkKeyMaterial';
import { MIDNIGHT_ZK_BUNDLED_PATH, MIDNIGHT_ZK_KEY_VERSION, type MidnightZkFile } from './midnightZkKeys';

declare const self: DedicatedWorkerGlobalScope;

const HOSTED_CACHE = `gero-midnight-zk-${MIDNIGHT_ZK_KEY_VERSION}`;

export async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new MidnightZkKeyError(`Proving key download failed (HTTP ${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * The shielded key set is not shipped in the package (about 29 MB). It comes
 * from Gero's own key host, is verified against its pin and kept in Cache
 * Storage. A cached copy that no longer verifies is dropped and fetched again.
 */
async function fetchHosted(file: MidnightZkFile): Promise<Uint8Array> {
  // Dot access, so Vite inlines the build-time value (a worker bundle gets no env object).
  const base = (import.meta.env as { VITE_MIDNIGHT_ZK_KEYS_URL?: string }).VITE_MIDNIGHT_ZK_KEYS_URL?.replace(/\/+$/, '');
  if (!base) throw new MidnightZkKeyError('Shielded proving keys are not available in this build');
  const url = `${base}/${file.name}`;
  const cache = await caches.open(HOSTED_CACHE);
  const cached = await cache.match(url);
  if (cached) {
    try {
      return await readVerifiedZkFile(async () => new Uint8Array(await cached.arrayBuffer()), file);
    } catch {
      await cache.delete(url);
    }
  }
  const bytes = await readVerifiedZkFile(() => fetchBytes(url), file);
  await cache.put(url, new Response(new Uint8Array(bytes)));
  return bytes;
}

export function fetchZkFile(file: MidnightZkFile): Promise<Uint8Array> {
  if (file.source === 'bundled') {
    return fetchBytes(new URL(`${MIDNIGHT_ZK_BUNDLED_PATH}${file.name}`, self.location.origin).toString());
  }
  return fetchHosted(file);
}
