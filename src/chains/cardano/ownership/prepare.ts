import { OWNERSHIP_ASSET_BYTES, type OwnershipAssetProgress } from './assetInventory';

export { hasOwnershipAssets, clearOwnershipAssets, OWNERSHIP_ASSET_BASE, OWNERSHIP_ASSET_BYTES } from './assetInventory';
export type { OwnershipAssetProgress } from './assetInventory';

interface PreparationOptions {
  signal?: AbortSignal;
  allowDownload?: boolean;
  onProgress?: (progress: OwnershipAssetProgress) => void;
}

// This worker has no proof or wallet inputs. Termination also stops any
// outstanding network reads and digest work.
export function prepareOwnershipAssets({ signal, onProgress, allowDownload = false }: PreparationOptions = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (worker) {
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        worker.terminate();
      }
      if (error) reject(error);
      else resolve();
    };
    const cancel = () => finish(new DOMException('Preparation cancelled.', 'AbortError'));
    const fail = () => finish(new Error('Could not prepare public proof data.'));
    const unsupported = () => finish(new DOMException('Browser proving unavailable.', 'NotSupportedError'));
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(fail, 300_000);
    };
    if (signal?.aborted) return cancel();
    if (typeof Worker !== 'function') return unsupported();
    try {
      // A localhost worker cannot share the extension's Cache Storage. Dev
      // serves the UI over Vite but packages the worker on the extension origin.
      const devWorker = import.meta.env.DEV_OWNERSHIP_WORKER;
      worker = devWorker
        ? new Worker(chrome.runtime.getURL(devWorker), { type: 'module' })
        : new Worker(new URL('./prepareWorker.ts', import.meta.url), { type: 'module' });
      signal?.addEventListener('abort', cancel, { once: true });
      worker.onerror = event => { event.preventDefault(); fail(); };
      worker.onmessageerror = fail;
      worker.onmessage = ({ data }) => {
        if (data?.type === 'ready') return finish();
        if (data?.type === 'unsupported') return unsupported();
        if (data?.type === 'busy') return finish(new DOMException('Another window is preparing proof data.', 'BusyError'));
        if (data?.type === 'missing') return finish(new DOMException('Saved proof data is incomplete.', 'DataError'));
        if (data?.type === 'quota') return finish(new DOMException('Insufficient cache storage.', 'QuotaExceededError'));
        if (data?.type !== 'progress' || !Number.isSafeInteger(data.completed) ||
            data.completed < 0 || data.completed > OWNERSHIP_ASSET_BYTES ||
            (data.phase !== 'checking' && data.phase !== 'downloading')) return fail();
        reset();
        try {
          onProgress?.({ phase: data.phase, completed: data.completed, total: OWNERSHIP_ASSET_BYTES });
        } catch { fail(); }
      };
      reset();
      worker.postMessage(allowDownload === true ? 'download' : 'check');
    } catch { fail(); }
  });
}
