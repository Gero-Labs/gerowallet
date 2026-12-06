import { proveOwnership } from './prover';
import type { OwnershipJob, OwnershipJobReply } from './protocol';

// This worker has no wallet APIs. It gets exactly one payment credential and one transferred
// master key. The worker and its child workers are destroyed after the local check.
type WorkerJob = Omit<OwnershipJob, 'root'> & { root: Uint8Array };

function localChallenge(): string {
  // The circuit commits to 58 bytes. 0xff is deliberately outside the Reclaim address
  // encoding. Even a copied proof cannot authorize payment to a Cardano address.
  const bytes = crypto.getRandomValues(new Uint8Array(58));
  bytes[0] = 0xff;
  bytes.set(new TextEncoder().encode('GeroWallet/local-check/v1'), 1);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

const send = (message: OwnershipJobReply) => self.postMessage(message);

self.onmessage = async ({ data }: MessageEvent<WorkerJob>) => {
  self.onmessage = null;
  const { id, account, credential, root } = data;
  try {
    if (typeof SharedArrayBuffer !== 'function' || typeof Worker !== 'function'
      || typeof WebAssembly.instantiateStreaming !== 'function' || (navigator.hardwareConcurrency || 4) < 4) {
      send({ type: 'ownership-result', id, ok: false, error: 'unavailable' });
      return;
    }
    const destinationHex = localChallenge();
    const result = await proveOwnership({
      masterXPrv: root, credentialHex: credential, destinationHex,
      path: { account, role: 0, index: 0 },
      onProgress: (stage, fraction) => send({ type: 'progress', id, stage, fraction }),
    });
    if (result.credentialHex !== credential || result.destinationHex !== destinationHex) throw new Error();
    send({ type: 'ownership-result', id, ok: true, credential });
  } catch {
    send({ type: 'ownership-result', id, ok: false, error: 'failed' });
  } finally {
    if (root?.byteLength) root.fill(0);
  }
};
