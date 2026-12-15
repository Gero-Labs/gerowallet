import { readFileSync } from 'node:fs';

// Independent expected file list for the release artifact and store ZIP tests.
export const browserFiles = [
  'guard.js', 'prover-worker.js', 'wasm_exec.js', 'msm-worker.js', 'msmworker.wasm', 'proof-destination.wasm', 'runtime-manifest.json',
].map(name => 'runtime/' + name).concat([
  'key-manifest.json', 'key-manifest.sig', 'chunk-manifest.json', 'chunk-manifest.sig',
  'manifest-public-key.hex', 'chunk-manifest-public-key.hex',
  'reclaim-deployment.json', 'ownership.pk.idx.json', 'ownership.vk',
].map(name => 'assets/' + name), ['LICENSE', 'NOTICE', 'GO-LICENSE', 'THIRD-PARTY-NOTICES.txt']);
export const ownershipFixture = file => file === 'runtime/guard.js' ? readFileSync('src/chains/cardano/ownership/guard.js') : 'fixture';
export const retiredGpuFiles = ['webgpu.js', 'msm.js', 'msmBridge.js', 'msmCurve.js', 'msmFinish.js'].map(name => 'runtime/' + name);
export const retiredNativeFiles = ['runtime/native-verify.wasm', 'runtime/nativeVerifyWorker.js', 'runtime/native-frame.html'];
