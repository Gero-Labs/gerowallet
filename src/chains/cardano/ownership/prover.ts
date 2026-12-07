import { blake2b } from '@noble/hashes/blake2.js';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { OWNERSHIP_TIMEOUT_MS, type OwnershipBackend, type OwnershipMethod, type OwnershipStage } from './protocol';
import { hasOwnershipAssets, OWNERSHIP_ASSET_BASE as CDN } from './assetInventory';
import { asset, checkRuntime, CHUNK_MANIFEST_PUBLIC_KEY, MANIFEST_PUBLIC_KEY, runtime } from './runtimeIntegrity';

export type { OwnershipStage } from './protocol';

export interface OwnershipProofInput {
  /** Consumed and wiped on every exit. Pass a dedicated copy, never the wallet store's buffer. */
  masterXPrv: Uint8Array;
  credentialHex: string;
  destinationHex: string;
  path: { account: number; role: 0 | 1 | 2; index: number };
  signal?: AbortSignal;
  method?: OwnershipMethod;
  onProgress?: (stage: OwnershipStage, fraction: number, backend?: OwnershipBackend, gpuBatches?: number) => void;
}

export interface OwnershipProofResult {
  credentialHex: string;
  destinationHex: string;
  proofHex: string;
  publicInputDigestHex: string;
  vkHash: string;
  circuitId: string;
}

// The circuit and browser prover come from Midgard Labs' Anastasia-Labs/proof-tool.
// Its README credits Charles Hoskinson and the proof-zk-recovery contributors
// for the earlier design and implementation. See THIRD-PARTY-NOTICES.txt.
// GeroWallet binds this check to a local challenge instead of a recovery address.
// These are application pins. Never accept a URL, key, or deployment from the caller.
const CIRCUIT = 'root-ownership-destination-v3/bls12-381/groth16';
const VK = 'blake2b256:6eff516979c0563834254a14640ca9206d28bc53118f599d9bbbd5695ea040a2';
const DEPLOYMENT = 'mainnet:963e7ccb6af75e957ed1a56b8b5fd4927b0177ace9ddfd045175fa83:963360f6e4cf71046d40be50b1b923fc7f22c991';

function configuration() {
  const threads = navigator.hardwareConcurrency || 4;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  // W8 needs eight MSM workers. On larger machines leave two logical
  // processors for the browser and cap the pool at proof-tool's limit.
  // The shared-memory probe below still gates the entire pool.
  const workers = threads >= 8 && memory >= 8
    ? Math.min(16, Math.max(8, threads - 2))
    : Math.min(6, Math.max(2, threads - 2));
  return {
    artifacts: {
      manifest_url: asset('manifest.json'), manifest_sig_url: asset('manifest.sig'),
      manifest_public_key_hex: MANIFEST_PUBLIC_KEY,
      chunk_manifest_url: asset('chunk-manifest.json'), chunk_manifest_sig_url: asset('chunk-manifest.sig'),
      chunk_manifest_public_key_hex: CHUNK_MANIFEST_PUBLIC_KEY,
      deployment_manifest_url: asset('reclaim-deployment.json'),
      vk_url: asset('ownership.vk'), pk_index_url: asset('ownership.pk.idx.json'),
      pk_url: CDN + 'ownership.pk', ccs_url: CDN + 'ownership-destination.ccs',
      ccs_blake2b256: 'blake2b256:d1215047c4e53cba141fa1b25debd2b060330baf893ba90a6ac75fac19ca302c',
      proof_wasm_url: runtime('proof-destination.wasm'), worker_js_url: runtime('msm-worker.js'),
      msm_worker_wasm_url: runtime('msmworker.wasm'),
    },
    tuning: {
      force_cpu: true, worker_count: workers, shard_count: workers, range_fetch_concurrency: 2, chunk_prefetch_window: 2,
      // Enable W1 and W8 only after the guard proves that nested workers can share data.
      // The entire signed release is already local. HTTP cache warm-up would reread it for no benefit.
      chunk_readahead: 0, pinned_decode: true, opt_w1: false, opt_w2: true, opt_w3: true,
      // W7 pins shards to individual workers for cache reuse. With all
      // public files local, let the next free worker take each uneven MSM
      // shard instead. Every worker still authenticates the chunks it reads.
      opt_w5: true, opt_w6: true, opt_w7: false, opt_w8: false,
    },
  };
}

type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
  return value as RecordValue;
}

// VerifyProof runs in the pinned Go worker. Separately bind the returned
// Cardano serialization and public field element to this exact local challenge.
function checkedResult(result: RecordValue, credentialHex: string, destinationHex: string): OwnershipProofResult {
  const artifact = record(result['artifact']);
  const cardano = record(artifact['cardano']);
  const proofHex = cardano['proof_hex'];
  const digest = blake2b(concatBytes(utf8ToBytes('ROOT-OWNERSHIP-DESTINATION-v1'),
    hexToBytes(credentialHex), hexToBytes(destinationHex)), { dkLen: 32 });
  const publicInputDigestHex = bytesToHex(digest);
  const fr = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
  const scalar = BigInt('0x' + bytesToHex(digest.reverse())) % fr;
  if (result['verified_locally'] !== true || 'path' in artifact || 'paths' in artifact ||
      artifact['schema'] !== 'root-ownership-proof-artifact-v1' || artifact['circuit_id'] !== CIRCUIT ||
      artifact['vk_hash'] !== VK || artifact['target_credential'] !== credentialHex ||
      artifact['destination_address_encoding'] !== 'destination-address-v1' ||
      artifact['destination_address'] !== destinationHex ||
      artifact['public_input_encoding'] !== 'single-credential-destination-v1' ||
      artifact['public_input'] !== '0x' + scalar.toString(16) ||
      cardano['format'] !== 'groth16-bls12-381-bsb22' ||
      cardano['public_input_digest_hex'] !== publicInputDigestHex ||
      typeof proofHex !== 'string' || !/^[0-9a-f]{672}$/.test(proofHex)) throw new Error();
  return { proofHex, publicInputDigestHex, credentialHex, destinationHex, vkHash: VK, circuitId: CIRCUIT };
}

// The worker accepts exactly one outstanding request. Never surface worker
// messages, traces or exception text to extension state or error reporters.
function request(
  worker: Worker, signal: AbortSignal, type: 'init' | 'preflight' | 'prove',
  body: RecordValue, progress?: OwnershipProofInput['onProgress'], key?: Uint8Array<ArrayBuffer>,
): Promise<RecordValue> {
  return new Promise((resolve, reject) => {
    const fail = () => { cleanup(); reject(new Error()); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')); },
      { init: 120_000, preflight: 300_000, prove: OWNERSHIP_TIMEOUT_MS }[type]);
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener('abort', fail);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
    }
    worker.onerror = event => { event.preventDefault(); fail(); };
    worker.onmessageerror = fail;
    worker.onmessage = ({ data }) => {
      if (data?.id !== type) return;
      try {
        if (type === 'prove' && data.type === 'progress') {
          if (Number.isFinite(data.frac) && data.frac >= 0 && data.frac < 1) {
            if (data.backend === 'webgpu' && Number.isSafeInteger(data.gpuBatches) && data.gpuBatches > 0) {
              progress?.('prove', data.frac, 'webgpu', data.gpuBatches);
            } else if (data.backend === 'cpu') progress?.('prove', data.frac, 'cpu');
            else progress?.('prove', data.frac);
          }
          return;
        }
        if (data.type !== (type === 'init' ? 'ready' : type + '-result')) return fail();
        cleanup();
        resolve(type === 'init' ? { shared: data.shared === true, accelerated: data.accelerated === true } : record(data.result));
      } catch { fail(); }
    };
    if (signal.aborted) return fail();
    signal.addEventListener('abort', fail, { once: true });
    try {
      worker.postMessage({ id: type, type, ...body, ...(key && { masterXPrv: key }) }, key ? [key.buffer] : []);
    } catch { fail(); }
  });
}

export async function proveOwnership(input: OwnershipProofInput): Promise<OwnershipProofResult> {
  const { masterXPrv, credentialHex, destinationHex, onProgress, signal } = input;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  let worker: Worker | undefined;
  let key: Uint8Array<ArrayBuffer> | undefined;
  const deadline = setTimeout(() => controller.abort('timeout'), 120_000);
  try {
    const { account, role, index } = input.path;
    if ((input.method !== undefined && input.method !== 'browser' && input.method !== 'browser-cpu')
        || signal?.aborted || !(masterXPrv instanceof Uint8Array) || masterXPrv.length !== 96 ||
        !/^[0-9a-f]{56}$/.test(credentialHex) || !/^ff[0-9a-f]{114}$/.test(destinationHex) ||
        ![account, index].every(n => Number.isInteger(n) && n >= 0 && n < 0x80000000) ||
        ![0, 1, 2].includes(role)) throw new Error();
    signal?.addEventListener('abort', cancel, { once: true });
    // Some extension contexts expose usable shared memory without COOP/COEP.
    if (typeof WebAssembly.instantiateStreaming !== 'function' || typeof Worker === 'undefined' ||
        typeof SharedArrayBuffer === 'undefined' || new SharedArrayBuffer(4).byteLength !== 4 ||
        (navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency < 4)) throw new Error();
    key = new Uint8Array(masterXPrv);
    masterXPrv.fill(0);
    onProgress?.('init', 0);
    if (!await hasOwnershipAssets()) throw new Error();
    await checkRuntime(controller.signal);
    clearTimeout(deadline);
    if (controller.signal.aborted) throw new Error();
    for (let attempt = 0; ; attempt++) {
      worker = new Worker(runtime('guard.js'));
      const config = configuration();
      const parallel = attempt === 0 && config.tuning.worker_count >= 8;
      const webgpu = parallel && input.method !== 'browser-cpu';
      let ready;
      try {
        ready = await request(worker, controller.signal, 'init', {
          wasmUrl: config.artifacts.proof_wasm_url, wasmExecUrl: runtime('wasm_exec.js'),
          msmWorkerWasmUrl: config.artifacts.msm_worker_wasm_url, gogc: 15, gomemlimit: '3200MiB',
          parallel, webgpu,
        });
      } catch (error) {
        if (!parallel || controller.signal.aborted || (error instanceof Error && error.message === 'timeout')) throw error;
        worker.terminate();
        worker = undefined;
        onProgress?.('init', 0, 'cpu');
        continue;
      }
      const shared = parallel && ready['shared'] === true;
      config.tuning.force_cpu = !shared;
      config.tuning.opt_w1 = config.tuning.opt_w8 = shared;
      const accelerated = shared && webgpu && ready['accelerated'] === true;
      onProgress?.('preflight', 0);
      const preflight = await request(worker, controller.signal, 'preflight', { requestJson: JSON.stringify(config) });
      if (preflight['ok'] !== true || preflight['vk_hash'] !== VK || preflight['chunk_manifest'] !== true ||
          preflight['deployment_id'] !== DEPLOYMENT || preflight['chunks'] !== 64 ||
          preflight['constraints'] !== 1444667 || preflight['signature_key_id'] !== 'mainnet-8471106-6eff') {
        throw new Error();
      }
      onProgress?.('prove', 0);
      let batches = 0;
      // A device error normally falls back in-place with the unmodified vector.
      // If the driver instead returned invalid arithmetic, use a fresh CPU-only
      // worker and repeat all verification for this same local challenge once.
      const transferred = shared ? key.slice() : key;
      let gpuActive = accelerated;
      let returnedProof = false;
      try {
        const result = await request(worker, controller.signal, 'prove', {
          request: {
            ...config, target_credential_hex: credentialHex, destination_address_hex: destinationHex,
            path: { account, role, index }, include_debug_path: false,
          },
        }, (stage, fraction, backend, count) => {
          if (accelerated && backend === 'webgpu' && count) batches = count;
          if (backend === 'cpu') gpuActive = false;
          if (gpuActive && batches) onProgress?.(stage, fraction, 'webgpu', batches);
          else if (backend) onProgress?.(stage, fraction, 'cpu');
          else onProgress?.(stage, fraction);
        }, transferred);
        if (controller.signal.aborted) throw new Error();
        returnedProof = true;
        const checked = checkedResult(result, credentialHex, destinationHex);
        const usedGPU = gpuActive && batches > 0;
        onProgress?.('verified', 1, usedGPU ? 'webgpu' : 'cpu', usedGPU ? batches : undefined);
        return checked;
      } catch (error) {
        if (!shared || (returnedProof && !batches) || controller.signal.aborted ||
            (error instanceof Error && error.message === 'timeout')) throw error;
        worker.terminate();
        worker = undefined;
        onProgress?.('init', 0, 'cpu');
      } finally {
        if (transferred.byteLength) transferred.fill(0);
      }
    }
  } catch (error) {
    if (controller.signal.reason === 'timeout' || (error instanceof Error && error.message === 'timeout')) throw new Error('timeout');
    if (signal?.aborted) throw new DOMException('Proof cancelled.', 'AbortError');
    throw new Error('Ownership proof failed.');
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', cancel);
    controller.abort();
    worker?.terminate();
    if (key?.byteLength) key.fill(0);
    if (masterXPrv instanceof Uint8Array && masterXPrv.byteLength) masterXPrv.fill(0);
  }
}
