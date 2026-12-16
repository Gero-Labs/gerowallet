import browserProcess from 'vite-plugin-node-polyfills/shims/process';
import { Buffer } from 'buffer';
import type { ArchiveWork } from './archiveJob';

Object.assign(globalThis, { Buffer, process: browserProcess, global: globalThis });
self.onmessage = async ({ data }: MessageEvent<ArchiveWork>) => {
  try {
    const { execute } = await import('./archiveJob');
    self.postMessage({ ok: true, value: await execute(data) });
  } catch {
    self.postMessage({ ok: false });
  }
};
