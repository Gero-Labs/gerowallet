// Disposable classic worker. Only packaged code and the wallet's pinned
// verification key participate in checking the companion's response.
(() => {
  'use strict';
  const local = name => new URL(name, self.location.href).href;
  const read = async name => {
    const response = await fetch(local(name), { credentials: 'omit', redirect: 'error' });
    if (!response.ok) throw new Error();
    return response.arrayBuffer();
  };

  self.onmessage = async ({ data }) => {
    self.onmessage = null;
    const id = Number.isSafeInteger(data?.id) ? data.id : null;
    try {
      if (id === null || data.type !== 'ownership-verify') throw new Error();
      const { credential, challenge, proof } = data;
      if (typeof credential !== 'string' || !/^[0-9a-f]{56}$/.test(credential)
        || typeof challenge !== 'string' || !/^ff4765726f57616c6c65742f6c6f63616c2d636865636b2f7631[0-9a-f]{64}$/.test(challenge)
        || typeof proof !== 'string' || !/^[0-9a-f]{584}$/.test(proof)) throw new Error();

      self.importScripts(local('wasm_exec.js'));
      const [wasm, key] = await Promise.all([read('native-verify.wasm'), read('../assets/ownership.vk')]);
      if (key.byteLength !== 784) throw new Error();
      const keyHex = Array.from(new Uint8Array(key), byte => byte.toString(16).padStart(2, '0')).join('');
      const go = new self.Go();
      go.argv = ['native-verify', credential, challenge, proof, keyHex];
      let exitCode;
      go.exit = code => { exitCode = code; };
      const { instance } = await WebAssembly.instantiate(wasm, go.importObject);
      await go.run(instance);
      if (exitCode !== 0) throw new Error();
      self.postMessage({ type: 'ownership-result', id, ok: true, credential });
    } catch {
      self.postMessage({ type: 'ownership-result', id, ok: false, error: 'failed' });
    }
  };
})();
