import { localChallenge } from './challenge';
import { proveOwnership } from './prover';
import { ownershipProgress, type OwnershipJob, type OwnershipJobReply } from './protocol';

// This worker has no wallet APIs. It gets exactly one payment credential and one transferred
// master key. The worker and its child workers are destroyed after the local check.
type WorkerJob = Omit<OwnershipJob, 'root'> & { root: Uint8Array };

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
      method: data.method, masterXPrv: root, credentialHex: credential, destinationHex,
      path: { account, role: 0, index: 0 },
      onProgress: (stage, fraction, backend, batches) => {
        const progress = ownershipProgress(stage, fraction, backend, batches);
        if (progress) send({ ...progress, id });
      },
    });
    if (result.credentialHex !== credential || result.destinationHex !== destinationHex) throw new Error();
    send({ type: 'ownership-result', id, ok: true, credential });
  } catch (error) {
    send({ type: 'ownership-result', id, ok: false, error: error instanceof Error && error.message === 'timeout' ? 'timeout' : 'failed' });
  } finally {
    if (root?.byteLength) root.fill(0);
  }
};
