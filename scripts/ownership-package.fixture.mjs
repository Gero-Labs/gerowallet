// Independent expected file list for the release artifact and store ZIP tests.
export const browserFiles = [
  'guard.js', 'webgpu.js', 'msm.js', 'msmBridge.js', 'msmCurve.js', 'msmFinish.js', 'prover-worker.js', 'wasm_exec.js', 'msm-worker.js', 'msmworker.wasm', 'proof-destination.wasm',
].map(name => 'runtime/' + name).concat([
  'manifest.json', 'manifest.sig', 'chunk-manifest.json', 'chunk-manifest.sig',
  'reclaim-deployment.json', 'ownership.pk.idx.json', 'ownership.vk',
].map(name => 'assets/' + name), ['LICENSE', 'NOTICE', 'GO-LICENSE', 'THIRD-PARTY-NOTICES.txt']);
export const retiredNativeFiles = ['runtime/native-verify.wasm', 'runtime/nativeVerifyWorker.js', 'runtime/native-frame.html'];
