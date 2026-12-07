import { withIdleProverDocument } from '@/chains/midnight/midnightDeviceProver';
import { NATIVE_OWNERSHIP_ENABLED } from '@/chains/cardano/ownership/buildFlags';
import { OWNERSHIP_TIMEOUT_MS, type OwnershipJob, type OwnershipJobReply, type OwnershipMethod, type OwnershipStage, type OwnershipVerifyJob } from '@/chains/cardano/ownership/protocol';
import { nativeProof } from '@/chains/cardano/ownership/nativeClient';

interface OwnershipInput {
  method?: OwnershipMethod;
  /** The pairing the user consented to. Required for a native method. */
  pairing?: string;
  relayPort?: chrome.runtime.Port;
  root: Uint8Array;
  account: number;
  credential: string;
  signal: AbortSignal;
  onProgress: (stage: OwnershipStage, fraction: number) => void;
}

/** The public dashboard port never sees the witness or the proof. */
export async function runOwnershipProof(input: OwnershipInput): Promise<void> {
  const { root, account, credential, method } = input;
  const controller = new AbortController();
  const { signal } = controller;
  const wipe = () => { root.fill(0); };
  const cancel = () => controller.abort('cancelled');
  const deadline = setTimeout(() => controller.abort('timeout'), OWNERSHIP_TIMEOUT_MS);
  input.signal.addEventListener('abort', cancel, { once: true });
  signal.addEventListener('abort', wipe, { once: true });
  try {
    if (input.signal.aborted || root.byteLength !== 96 || !/^[0-9a-f]{56}$/.test(credential)
      || !Number.isInteger(account) || account < 0 || account >= 0x80000000) throw new Error('invalid');
    // Reserve the shared document before any transfer to a helper. Keep it
    // reserved through local verification and abort if the document goes away.
    await withIdleProverDocument(signal, async (port, id) => {
      const disconnected = () => controller.abort('unavailable');
      port.onDisconnect.addListener(disconnected);
      try {
        let result: Pick<OwnershipVerifyJob, 'proof' | 'challenge'> | undefined;
        if (method === 'cpu' || method === 'cuda') {
          if (!NATIVE_OWNERSHIP_ENABLED) throw new Error('disabled');
          if (!input.pairing) throw new Error('nativeChanged');
          input.onProgress('native', 0.05);
          result = await nativeProof(method, { root, account, credential, signal, relayPort: input.relayPort, pairing: input.pairing });
          if (signal.aborted) throw new Error('cancelled');
          input.onProgress('verify', 0.96);
        }
        const request: OwnershipJob | OwnershipVerifyJob = result
          ? { type: 'ownership-verify', id, credential, ...result }
          : { type: 'ownership-prove', id, root: Array.from(root), account, credential };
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
  port: chrome.runtime.Port, request: OwnershipJob | OwnershipVerifyJob,
  signal: AbortSignal, onProgress: OwnershipInput['onProgress'],
): Promise<void> {
  const { id, credential } = request;
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      if ('root' in request) request.root.fill(0);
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
        if (['init', 'preflight', 'prove', 'verified'].includes(message.stage)
          && Number.isFinite(message.fraction) && message.fraction >= 0 && message.fraction <= 1) {
          onProgress(message.stage, message.fraction);
        }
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
      if ('root' in request) request.root.fill(0);
    }
  });
}
