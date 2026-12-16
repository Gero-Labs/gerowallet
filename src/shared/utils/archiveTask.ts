import type { ArchiveWork, Result } from './archiveJob';

// Terminate the per-operation worker on completion, lock, or navigation.
// Only whitelisted encrypted records, file bytes, or verified public metadata
// come back. Never propagate browser errors containing user input.
export async function runArchiveTask<T extends ArchiveWork>(job: T, signal: AbortSignal): Promise<Result<T>> {
  signal.throwIfAborted();
  if (import.meta.env.MODE === 'test') {
    const { execute } = await import('./archiveJob');
    return (await execute(job)) as Result<T>;
  }
  const worker = new Worker(new URL('./archive.worker.ts', import.meta.url), { type: 'module' });
  let abort: (() => void) | undefined;
  try {
    return await new Promise<Result<T>>((resolve, reject) => {
      const fail = () => reject(new Error('Archive operation failed'));
      abort = () => reject(new DOMException('Canceled', 'AbortError'));
      signal.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }) => (data?.ok ? resolve(data.value) : fail());
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.postMessage(job);
    });
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
    worker.terminate();
  }
}
