import { OWNERSHIP_ENABLED } from '@/chains/cardano/ownership/buildFlags';
import { withIdleProverDocument } from '@/chains/midnight/midnightDeviceProver';
import {
  OWNERSHIP_TIMEOUT_MS, ownershipProgress, type OwnershipBackend, type OwnershipJob, type OwnershipJobReply,
  type OwnershipMethod, type OwnershipStage,
} from '@/chains/cardano/ownership/protocol';

interface OwnershipInput {
  method?: OwnershipMethod;
  root: Uint8Array;
  account: number;
  credential: string;
  signal: AbortSignal;
  onProgress: (stage: OwnershipStage, fraction: number, backend?: OwnershipBackend, gpuBatches?: number) => void;
}

/** The public dashboard port never sees the witness or the proof. */
export async function runOwnershipProof(input: OwnershipInput): Promise<void> {
  const { root, account, credential, method = 'browser' } = input;
  const controller = new AbortController();
  const { signal } = controller;
  const wipe = () => { root.fill(0); };
  const cancel = () => controller.abort('cancelled');
  const deadline = setTimeout(() => controller.abort('timeout'), OWNERSHIP_TIMEOUT_MS);
  input.signal.addEventListener('abort', cancel, { once: true });
  signal.addEventListener('abort', wipe, { once: true });
  try {
    if (!OWNERSHIP_ENABLED) throw new Error('disabled');
    if (input.signal.aborted || (method !== 'browser' && method !== 'browser-cpu')
      || 'pairing' in input || 'relayPort' in input || root.byteLength !== 96 || !/^[0-9a-f]{56}$/.test(credential)
      || !Number.isInteger(account) || account < 0 || account >= 0x80000000) throw new Error('invalid');
    // Keep the authenticated extension document reserved through local verification.
    await withIdleProverDocument(signal, async (port, id) => {
      const disconnected = () => controller.abort('unavailable');
      port.onDisconnect.addListener(disconnected);
      try {
        const request: OwnershipJob = { type: 'ownership-prove', id, method, root: Array.from(root), account, credential };
        wipe();
        await runInDocument(port, request, signal, input.onProgress);
      } finally {
        port.onDisconnect.removeListener(disconnected);
      }
    });
  } catch (error) {
    if (signal.reason === 'timeout' || signal.reason === 'unavailable') throw new Error(signal.reason);
    throw error;
  } finally {
    clearTimeout(deadline);
    input.signal.removeEventListener('abort', cancel);
    signal.removeEventListener('abort', wipe);
    wipe();
  }
}

function runInDocument(
  port: chrome.runtime.Port, request: OwnershipJob,
  signal: AbortSignal, onProgress: OwnershipInput['onProgress'],
): Promise<void> {
  const { id, credential } = request;
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      request.root.fill(0);
      return reject(new Error('cancelled'));
    }
    const finish = (error?: string) => {
      port.onMessage.removeListener(reply);
      signal.removeEventListener('abort', cancel);
      if (error) reject(new Error(error));
      else resolve();
    };
    const cancel = () => {
      if (signal.reason !== 'unavailable') {
        try { port.postMessage({ type: 'ownership-cancel', id }); } catch { /* port already gone */ }
      }
      finish('cancelled');
    };
    const reply = (message: OwnershipJobReply) => {
      if (!message || message.id !== id) return;
      if (message.type === 'progress') {
        const progress = ownershipProgress(message.stage, message.fraction, message.backend, message.gpuBatches);
        if (progress) onProgress(progress.stage, progress.fraction, progress.backend, progress.gpuBatches);
      } else if (message.type === 'ownership-result') {
        if (message.ok === true && message.credential === credential && !signal.aborted) finish();
        else finish(message.ok === false && (message.error === 'unavailable' || message.error === 'timeout') ? message.error : 'failed');
      }
    };
    port.onMessage.addListener(reply);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      port.postMessage(request);
    } catch {
      finish('unavailable');
    } finally {
      request.root.fill(0);
    }
  });
}
