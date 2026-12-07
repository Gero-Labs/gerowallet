/**
 * Offscreen prover document: a relay between the background's prover port
 * and the Worker that runs zkir (chains/midnight/midnightDeviceProverWorker.ts).
 * See chains/midnight/midnightDeviceProver.ts for why it exists.
 *
 * It opens the port itself (the background accepts only this document's URL)
 * and never listens to `runtime.onMessage`, so no other context can reach the
 * prover or read a preimage. While a proof runs it pings the background every
 * few seconds, which keeps the MV3 service worker from being suspended mid-send.
 */

import {
  MIDNIGHT_PROVER_PORT,
  type MidnightProverReply,
  type MidnightProverRequest,
} from '@/chains/midnight/midnightDeviceProverProtocol';
import type { OwnershipJob, OwnershipJobReply } from '@/chains/cardano/ownership/protocol';

const BUSY_PING_MS = 10_000;

let port: chrome.runtime.Port | undefined;
let worker: Worker | undefined;
let busyTimer: ReturnType<typeof setInterval> | undefined;
const inflight = new Set<number>();
/** One throwaway worker per DApp job, keyed by request id: its keys and heap die with it. */
const dappWorkers = new Map<number, Worker>();
let ownership: { id: number; worker: Worker } | undefined;

function send(message: MidnightProverReply | OwnershipJobReply): void {
  try { port?.postMessage(message); } catch { /* background gone; its proofs are gone too */ }
}

function updateBusy(): void {
  if (inflight.size > 0 && !busyTimer) {
    busyTimer = setInterval(() => send({ type: 'busy' }), BUSY_PING_MS);
  } else if (inflight.size === 0 && busyTimer) {
    clearInterval(busyTimer);
    busyTimer = undefined;
  }
}

/** Fail every running proof and drop the pinned-key worker and every DApp worker (and their wasm heaps). */
function stopWorker(reason: string): void {
  if (ownership) {
    send({ type: 'ownership-result', id: ownership.id, ok: false, error: 'failed' });
    stopOwnership(ownership.id);
  }
  for (const id of inflight) send({ type: 'result', id, ok: false, error: reason });
  inflight.clear();
  worker?.terminate();
  worker = undefined;
  for (const dapp of dappWorkers.values()) dapp.terminate();
  dappWorkers.clear();
  updateBusy();
}

function startDappWorker(id: number): Worker {
  const started = new Worker(new URL('../chains/midnight/midnightDappCircuitWorker.ts', import.meta.url), { type: 'module' });
  const finish = (): void => {
    // Only this job's worker goes; a stale event after stopWorker finds nothing to do.
    if (dappWorkers.get(id) === started) dappWorkers.delete(id);
    started.terminate();
    updateBusy();
  };
  started.onmessage = (event: MessageEvent<MidnightProverReply>) => {
    const message = event.data;
    if (message?.type === 'result') {
      inflight.delete(message.id);
      send(message);
      finish();
      return;
    }
    send(message);
    updateBusy();
  };
  started.onerror = (event) => {
    event.preventDefault();
    if (dappWorkers.get(id) !== started) return;
    if (inflight.delete(id)) {
      send({ type: 'result', id, ok: false, error: `the prover stopped (${event.message || 'worker error'})` });
    }
    finish();
  };
  return started;
}

function startWorker(): Worker {
  const started = new Worker(new URL('../chains/midnight/midnightDeviceProverWorker.ts', import.meta.url), { type: 'module' });
  started.onmessage = (event: MessageEvent<MidnightProverReply>) => {
    const message = event.data;
    if (message?.type === 'result') inflight.delete(message.id);
    send(message);
    updateBusy();
  };
  started.onerror = (event) => {
    event.preventDefault();
    stopWorker(`the prover stopped (${event.message || 'worker error'})`);
  };
  return started;
}

function stopOwnership(id: number): void {
  if (!ownership || ownership.id !== id) return;
  ownership.worker.terminate();
  ownership = undefined;
  inflight.delete(id);
  updateBusy();
}

function startOwnership(request: OwnershipJob): void {
  const { id, credential, root, method = 'browser', account } = request;
  let bytes: Uint8Array | undefined;
  try {
    // This offscreen entry must stay standalone. Importing a shared flags
    // module can make Rollup pull dashboard stores into the document.
    if (import.meta.env.VITE_OWNERSHIP_ENABLED !== 'true' || ownership
      || (method !== 'browser' && method !== 'browser-cpu') || 'pairing' in request || 'relayPort' in request
      || !Number.isInteger(account) || account < 0 || account >= 0x80000000 || !/^[0-9a-f]{56}$/.test(credential)
      || !Array.isArray(root) || root.length !== 96
      || root.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw new Error();
    const started = new Worker(new URL('../chains/cardano/ownership/ownershipWorker.ts', import.meta.url), { type: 'module' });
    ownership = { id, worker: started };
    inflight.add(id);
    updateBusy();
    started.onmessage = ({ data }: MessageEvent<OwnershipJobReply>) => {
      if (ownership?.worker !== started || data?.id !== id) return;
      if (data.type === 'progress') {
        // This document has no shared runtime imports. Project only public fields
        // here. The service worker validates the event before dispatching it.
        const { stage, fraction, backend, gpuBatches } = data;
        if (!['init', 'preflight', 'prove', 'verified'].includes(stage)
          || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) return;
        const progress: OwnershipJobReply = { type: 'progress', id, stage, fraction };
        if (backend === 'cpu') progress.backend = backend;
        if (method === 'browser' && backend === 'webgpu' && gpuBatches !== undefined
          && Number.isSafeInteger(gpuBatches) && gpuBatches > 0) {
          progress.backend = backend;
          progress.gpuBatches = gpuBatches;
        }
        send(progress);
      } else if (data.type === 'ownership-result') {
        stopOwnership(id);
        if (data.ok === true && data.credential === credential) send({ type: 'ownership-result', id, ok: true, credential });
        else send({ type: 'ownership-result', id, ok: false, error: data.ok === false && (data.error === 'unavailable' || data.error === 'timeout') ? data.error : 'failed' });
      }
    };
    started.onerror = event => {
      event.preventDefault();
      if (ownership?.worker !== started) return;
      stopOwnership(id);
      send({ type: 'ownership-result', id, ok: false, error: 'failed' });
    };
    bytes = new Uint8Array(root);
    started.postMessage({ type: 'ownership-prove', id, method, root: bytes, account, credential }, [bytes.buffer]);
  } catch {
    if (bytes?.byteLength) bytes.fill(0);
    stopOwnership(id);
    send({ type: 'ownership-result', id, ok: false, error: 'unavailable' });
  } finally {
    if (Array.isArray(root)) root.fill(0);
  }
}

function onRequest(request: MidnightProverRequest | OwnershipJob | { type: 'ownership-cancel'; id: number }): void {
  if (request?.type === 'ownership-prove') return startOwnership(request);
  if (request?.type === 'ownership-cancel') return stopOwnership(request.id);
  if (request?.type === 'release') {
    stopWorker('released');
    return;
  }
  if (request?.type === 'dapp-prove' || request?.type === 'dapp-check') {
    inflight.add(request.id);
    const dapp = startDappWorker(request.id);
    dappWorkers.set(request.id, dapp);
    dapp.postMessage(request);
    updateBusy();
    return;
  }
  if (request?.type !== 'prove' && request?.type !== 'check') return;
  inflight.add(request.id);
  worker ??= startWorker();
  worker.postMessage(request);
  updateBusy();
}

function connect(): void {
  try {
    port = chrome.runtime.connect({ name: MIDNIGHT_PROVER_PORT });
  } catch {
    return; // extension reloaded: this document is about to go away
  }
  port.onMessage.addListener(onRequest);
  port.onDisconnect.addListener(() => {
    port = undefined;
    // The background restarted (or closed us): nobody waits for these proofs.
    stopWorker('the background restarted');
    setTimeout(connect, 1_000);
  });
}

connect();
