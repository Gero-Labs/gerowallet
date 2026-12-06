import { OWNERSHIP_CACHE } from './assetInventory';
import { preparePublicCache } from './publicCache';

// Nothing from a wallet, account or authentication request enters this worker.
self.onmessage = async ({ data }) => {
  self.onmessage = null;
  try {
    if (data !== 'download' && data !== 'check') throw new Error();
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    if (typeof SharedArrayBuffer !== 'function' || new SharedArrayBuffer(4).byteLength !== 4 ||
        typeof Worker !== 'function' || typeof WebAssembly.instantiateStreaming !== 'function' ||
        typeof caches === 'undefined' || (navigator.hardwareConcurrency || 4) < 4 || (memory ?? 4) < 4) {
      self.postMessage({ type: 'unsupported' });
      return;
    }
    const run = () => preparePublicCache(progress => self.postMessage({ type: 'progress', ...progress }), data === 'download');
    // Concurrent dashboard tabs share the same extension origin and cache.
    if (navigator.locks) {
      await navigator.locks.request(OWNERSHIP_CACHE, { ifAvailable: true }, lock => {
        if (!lock) throw new DOMException('Proof data is in use.', 'BusyError');
        return run();
      });
    } else await run();
    self.postMessage({ type: 'ready' });
  } catch (error) {
    const name = error instanceof DOMException ? error.name : '';
    const type = name === 'BusyError' ? 'busy' : name === 'DataError' ? 'missing' : name === 'QuotaExceededError' ? 'quota'
      : name === 'NotSupportedError' ? 'unsupported' : 'failed';
    self.postMessage({ type });
  }
};
