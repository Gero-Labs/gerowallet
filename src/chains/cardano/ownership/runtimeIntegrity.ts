import { bytesToHex } from '@noble/hashes/utils.js';

const RUNTIME_SHA256 = {
  'guard.js': 'e6b0ca7fed522f61b3278f8ae6ee9194222b1c1bf28d241d611333cdc6080df9',
  'prover-worker.js': 'c0dc56625cd93191afa3aa18f5205be061d88da1a5100b0f11364e37ff133027',
  'msm-worker.js': '743e73bfd3a2fa48301c5cd63a7e9e1c3258143041aad00a4d70e1787b78cee0',
  'wasm_exec.js': '0c949f4996f9a89698e4b5c586de32249c3b69b7baadb64d220073cc04acba14',
  'proof-destination.wasm': '19179eb5b9a0c69350dc7453a93632dd6ffc3fe1dd74eb6b9ffc109acb56e7b7',
  'msmworker.wasm': '5500d98529f9a57ba3e5bc8e47c6d4adf1d5dfff2505ea24f8786a7664daf512',
};
export const runtime = (file: string) => new URL('/ownership/runtime/' + file, self.location.href).href;
export const asset = (file: string) => new URL('/ownership/assets/' + file, self.location.href).href;
// Upstream's manifest.json and manifest.sig are packaged as key-manifest.*: the Chrome Web Store
// fails a package with a second file named manifest.json (scripts/ownership-assets.mjs). Every
// reader of the pair names it through this, and guard.js allows the same two names.
export const KEY_MANIFEST = 'key-manifest';

export const MANIFEST_PUBLIC_KEY = 'c117a7b62be8efc03f5c1d8c1f691118a80f89d42d3eb77ac28b73a8510a7f05';
export const CHUNK_MANIFEST_PUBLIC_KEY = '539513f3006ca5d33b2fbc9e6f1014c49cc8fbca4ad0926534229ae8a583274c';

export async function checkRuntime(signal?: AbortSignal) {
  await Promise.all(Object.entries(RUNTIME_SHA256).map(async ([name, pin]) => {
    const response = await fetch(runtime(name), { signal, credentials: 'omit', redirect: 'error' });
    if (!response.ok) throw new Error();
    const hash = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
    if (bytesToHex(new Uint8Array(hash)) !== pin) throw new Error();
  }));
}
