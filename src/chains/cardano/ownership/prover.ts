import { blake2b } from '@noble/hashes/blake2.js';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import type { OwnershipStage } from './protocol';

export type { OwnershipStage } from './protocol';

export interface OwnershipProofInput {
  /** Consumed and wiped on every exit. Pass a dedicated copy, never the wallet store's buffer. */
  masterXPrv: Uint8Array;
  credentialHex: string;
  destinationHex: string;
  path: { account: number; role: 0 | 1 | 2; index: number };
  signal?: AbortSignal;
  onProgress?: (stage: OwnershipStage, fraction: number) => void;
}

export interface OwnershipProofResult {
  credentialHex: string;
  destinationHex: string;
  proofHex: string;
  publicInputDigestHex: string;
  vkHash: string;
  circuitId: string;
}

// Anastasia-Labs/proof-tool, proof-assets-ownership-v3-mainnet-8471106-6eff.
// These are application pins. Never accept a URL, key, or deployment from the caller.
const CIRCUIT = 'root-ownership-destination-v3/bls12-381/groth16';
const VK = 'blake2b256:6eff516979c0563834254a14640ca9206d28bc53118f599d9bbbd5695ea040a2';
const DEPLOYMENT = 'mainnet:963e7ccb6af75e957ed1a56b8b5fd4927b0177ace9ddfd045175fa83:963360f6e4cf71046d40be50b1b923fc7f22c991';
const CDN = 'https://proof-assets.reclaim-proof.com/proof-assets/mainnet-8471106-6eff/';
const RUNTIME_SHA256 = {
  'prover-worker.js': 'c0dc56625cd93191afa3aa18f5205be061d88da1a5100b0f11364e37ff133027',
  'msm-worker.js': '743e73bfd3a2fa48301c5cd63a7e9e1c3258143041aad00a4d70e1787b78cee0',
  'wasm_exec.js': '0c949f4996f9a89698e4b5c586de32249c3b69b7baadb64d220073cc04acba14',
  'proof-destination.wasm': '19179eb5b9a0c69350dc7453a93632dd6ffc3fe1dd74eb6b9ffc109acb56e7b7',
  'msmworker.wasm': '5500d98529f9a57ba3e5bc8e47c6d4adf1d5dfff2505ea24f8786a7664daf512',
};
const runtime = (file: string) => new URL('/ownership/runtime/' + file, self.location.href).href;
const asset = (file: string) => new URL('/ownership/assets/' + file, self.location.href).href;

function configuration() {
  const threads = navigator.hardwareConcurrency || 4;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  const workers = self.crossOriginIsolated && memory >= 8 ? Math.min(16, Math.max(2, threads - 2)) : 8;
  return {
    artifacts: {
      manifest_url: asset('manifest.json'), manifest_sig_url: asset('manifest.sig'),
      manifest_public_key_hex: 'c117a7b62be8efc03f5c1d8c1f691118a80f89d42d3eb77ac28b73a8510a7f05',
      chunk_manifest_url: asset('chunk-manifest.json'), chunk_manifest_sig_url: asset('chunk-manifest.sig'),
      chunk_manifest_public_key_hex: '539513f3006ca5d33b2fbc9e6f1014c49cc8fbca4ad0926534229ae8a583274c',
      deployment_manifest_url: asset('reclaim-deployment.json'),
      vk_url: asset('ownership.vk'), pk_index_url: asset('ownership.pk.idx.json'),
      pk_url: CDN + 'ownership.pk', ccs_url: CDN + 'ownership-destination.ccs',
      ccs_blake2b256: 'blake2b256:d1215047c4e53cba141fa1b25debd2b060330baf893ba90a6ac75fac19ca302c',
      proof_wasm_url: runtime('proof-destination.wasm'), worker_js_url: runtime('msm-worker.js'),
      msm_worker_wasm_url: runtime('msmworker.wasm'),
    },
    tuning: {
      worker_count: workers, shard_count: workers, range_fetch_concurrency: 2, chunk_prefetch_window: 2,
      // In an extension SharedArrayBuffer can exist without cross-origin isolation. Go
      // selects its CPU engine in that case, which cannot dispatch W1 asynchronously.
      chunk_readahead: 2, pinned_decode: true, opt_w1: self.crossOriginIsolated === true, opt_w2: true, opt_w3: true,
      opt_w5: true, opt_w6: true, opt_w7: true, opt_w8: true,
    },
  };
}

async function checkRuntime(signal: AbortSignal) {
  await Promise.all(Object.entries(RUNTIME_SHA256).map(async ([name, pin]) => {
    const response = await fetch(runtime(name), { signal, credentials: 'omit', redirect: 'error' });
    if (!response.ok) throw new Error();
    const hash = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
    if (bytesToHex(new Uint8Array(hash)) !== pin) throw new Error();
  }));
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
    const timer = setTimeout(fail, { init: 120_000, preflight: 300_000, prove: 1_800_000 }[type]);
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
          if (Number.isFinite(data.frac) && data.frac >= 0 && data.frac < 1) progress?.('prove', data.frac);
          return;
        }
        if (data.type !== (type === 'init' ? 'ready' : type + '-result')) return fail();
        cleanup();
        resolve(type === 'init' ? {} : record(data.result));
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
  const deadline = setTimeout(cancel, 120_000);
  try {
    const { account, role, index } = input.path;
    if (signal?.aborted || !(masterXPrv instanceof Uint8Array) || masterXPrv.length !== 96 ||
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
    await checkRuntime(controller.signal);
    clearTimeout(deadline);
    if (controller.signal.aborted) throw new Error();
    worker = new Worker(runtime('guard.js'));
    const config = configuration();
    await request(worker, controller.signal, 'init', {
      wasmUrl: config.artifacts.proof_wasm_url, wasmExecUrl: runtime('wasm_exec.js'),
      msmWorkerWasmUrl: config.artifacts.msm_worker_wasm_url, gogc: 15, gomemlimit: '3200MiB',
    });
    onProgress?.('preflight', 0);
    const preflight = await request(worker, controller.signal, 'preflight', { requestJson: JSON.stringify(config) });
    if (preflight['ok'] !== true || preflight['vk_hash'] !== VK || preflight['chunk_manifest'] !== true ||
        preflight['deployment_id'] !== DEPLOYMENT || preflight['chunks'] !== 64 ||
        preflight['constraints'] !== 1444667 || preflight['signature_key_id'] !== 'mainnet-8471106-6eff') {
      throw new Error();
    }
    onProgress?.('prove', 0);
    const result = await request(worker, controller.signal, 'prove', {
      request: {
        ...config, target_credential_hex: credentialHex, destination_address_hex: destinationHex,
        path: { account, role, index }, include_debug_path: false,
      },
    }, onProgress, key);
    if (controller.signal.aborted) throw new Error();
    const checked = checkedResult(result, credentialHex, destinationHex);
    onProgress?.('verified', 1);
    return checked;
  } catch {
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
