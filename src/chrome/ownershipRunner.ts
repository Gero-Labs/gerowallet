import { withIdleProverDocument } from '@/chains/midnight/midnightDeviceProver';
import type { OwnershipJob, OwnershipJobReply, OwnershipMethod, OwnershipStage, OwnershipVerifyJob } from '@/chains/cardano/ownership/protocol';
import { nativeProof } from '@/chains/cardano/ownership/nativeClient';

interface OwnershipInput {
  method?: OwnershipMethod;
  root: Uint8Array;
  account: number;
  credential: string;
  signal: AbortSignal;
  onProgress: (stage: OwnershipStage, fraction: number) => void;
}

const DEADLINE_MS = 15 * 60_000;

/** The public dashboard port never sees the witness or the proof. */
export async function runOwnershipProof(input: OwnershipInput): Promise<void> {
  const { root, signal, account, credential } = input;
  const wipe = () => { root.fill(0); };
  signal.addEventListener('abort', wipe, { once: true });
  try {
    if (signal.aborted || root.byteLength !== 96 || !/^[0-9a-f]{56}$/.test(credential)
      || !Number.isInteger(account) || account < 0 || account >= 0x80000000) throw new Error('invalid');
    let result: Pick<OwnershipVerifyJob, 'proof' | 'challenge'> | undefined;
    if (input.method === 'cpu' || input.method === 'cuda') {
      input.onProgress('native', 0.05);
      result = await nativeProof(input.method, input);
      if (signal.aborted) throw new Error('cancelled');
      input.onProgress('verify', 0.96);
    }
    await withIdleProverDocument(signal, (port, id) => new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(new Error('cancelled'));
      const finish = (error?: string) => {
        clearTimeout(timer);
        port.onMessage.removeListener(reply);
        port.onDisconnect.removeListener(disconnected);
        signal.removeEventListener('abort', cancel);
        if (error) reject(new Error(error));
        else resolve();
      };
      const cancel = () => {
        try { port.postMessage({ type: 'ownership-cancel', id }); } catch { /* port already gone */ }
        finish('cancelled');
      };
      const disconnected = () => finish('unavailable');
      const reply = (message: OwnershipJobReply) => {
        if (!message || message.id !== id) return;
        if (message.type === 'progress') {
          if (['init', 'preflight', 'prove', 'verified'].includes(message.stage)
            && Number.isFinite(message.fraction) && message.fraction >= 0 && message.fraction <= 1) {
            input.onProgress(message.stage, message.fraction);
          }
        } else if (message.type === 'ownership-result') {
          if (message.ok === true && message.credential === credential && !signal.aborted) finish();
          else finish(message.ok === false && message.error === 'unavailable' ? 'unavailable' : 'failed');
        }
      };
      const timer = setTimeout(cancel, DEADLINE_MS);
      port.onDisconnect.addListener(disconnected);
      port.onMessage.addListener(reply);
      signal.addEventListener('abort', cancel, { once: true });
      const request: OwnershipJob | OwnershipVerifyJob = result
        ? { type: 'ownership-verify', id, credential, ...result }
        : { type: 'ownership-prove', id, root: Array.from(root), account, credential };
      try {
        port.postMessage(request);
      } catch {
        finish('unavailable');
      } finally {
        if ('root' in request) request.root.fill(0);
        wipe();
      }
    }));
  } finally {
    signal.removeEventListener('abort', wipe);
    wipe();
  }
}
