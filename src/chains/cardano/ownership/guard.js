// Classic worker entry for both the prover and its nested MSM workers. The
// signed upstream scripts stay byte-for-byte intact, including their own
// range fallback and chunk authentication. No executable comes from the CDN.
(() => {
  'use strict';
  const resolve = name => new URL(name, self.location.href).href;
  const isShard = self.location.search === '?msm=1';
  const get = self.fetch.bind(self);
  const load = self.importScripts.bind(self);
  const cdn = 'https://proof-assets.reclaim-proof.com/proof-assets/mainnet-8471106-6eff/';
  // Only the public preparation worker downloads data. Both prover realms
  // resolve the signed URLs from the extension cache, with no network fallback.
  const cacheName = 'gero-ownership-mainnet-8471106-6eff-v1';
  const sizes = new Map([[cdn + 'ownership-destination.ccs', 101185815]]);
  for (let i = 0; i < 64; i++) sizes.set(cdn + 'ownership.pk.part' + String(i).padStart(4, '0'), i === 63 ? 8998123 : 16777216);
  const allowed = new Set([
    ...['manifest.json', 'manifest.sig', 'chunk-manifest.json', 'chunk-manifest.sig',
      'reclaim-deployment.json', 'ownership.vk', 'ownership.pk.idx.json'].map(name => resolve('../assets/' + name)),
    resolve('proof-destination.wasm'), resolve('msm-worker.js'), resolve('msmworker.wasm'),
    ...sizes.keys(),
  ]);

  // Never forward arbitrary headers, bodies, URL parameters or credentials.
  self.fetch = async (input, init = {}) => {
    const req = input instanceof Request ? input : undefined;
    const url = resolve(req ? req.url : String(input));
    const range = new Headers(init.headers ?? req?.headers).get('range');
    const wholeKey = url === cdn + 'ownership.pk';
    if ((init.method ?? req?.method ?? 'GET') !== 'GET' || init.body != null || req?.body != null ||
        (!allowed.has(url) && !wholeKey)) throw new Error('Disallowed proof asset request.');
    if (wholeKey) {
      const match = /^bytes=(\d{1,10})-(\d{1,10})$/.exec(range || '');
      if (isShard || !match || Number(match[1]) > Number(match[2]) || Number(match[2]) >= 1065962731) {
        throw new Error('Invalid proving key range.');
      }
      // Expose no remote range endpoint to the worker. A 200 (no range support)
      // makes proof-tool's rangeFallbackFetch read from its signed chunk list.
      // This also avoids downloading the same data twice during readahead.
      return new Response(null, { status: 200 });
    } else if (range) {
      throw new Error('Unexpected proof asset range.');
    }
    const expected = sizes.get(url);
    if (!expected) return get(url, {
      method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      cache: 'force-cache', headers: {},
      signal: init.signal ?? req?.signal,
    });
    const response = await self.caches.match(url, { cacheName });
    if (!response) throw new Error('Missing public proof data.');
    const length = response.headers.get('content-length');
    if (response.status !== 200 || !response.body || (length !== null && Number(length) !== expected)) {
      await response.body?.cancel();
      throw new Error('Unexpected public proof data.');
    }
    let received = 0;
    return new Response(response.body.pipeThrough(new TransformStream({
      transform(bytes, controller) {
        received += bytes.byteLength;
        if (received > expected) throw new Error('Oversized proof data.');
        controller.enqueue(bytes);
      },
      flush() {
        if (received !== expected) throw new Error('Incomplete proof data.');
      },
    })), { headers: response.headers });
  };
  const NativeWorker = self.Worker;
  const send = self.postMessage.bind(self);
  // Chrome extension workers can share memory even without extension-wide
  // COOP/COEP. Check a real round trip before enabling proof-tool's pool.
  if (self.location.search === '?probe=1') {
    self.onmessage = ({ data }) => {
      Atomics.store(data, 0, 1);
      send(true);
    };
    return;
  }
  function sharedWorkers() {
    if (self.crossOriginIsolated) return true;
    if (self.location.protocol !== 'chrome-extension:' || typeof SharedArrayBuffer !== 'function') return false;
    return new Promise(resolveProbe => {
      let probe;
      const finish = ok => { clearTimeout(timer); probe?.terminate(); resolveProbe(ok); };
      const timer = setTimeout(() => finish(false), 3000);
      try {
        const flag = new Int32Array(new SharedArrayBuffer(4));
        probe = new NativeWorker(resolve('guard.js?probe=1'));
        probe.onerror = probe.onmessageerror = () => finish(false);
        probe.onmessage = () => finish(Atomics.load(flag, 0) === 1);
        probe.postMessage(flag);
      } catch { finish(false); }
    });
  }

  let shared = false;
  self.importScripts = url => {
    if (resolve(url) !== resolve('wasm_exec.js')) throw new Error('Unrecognized proof script.');
    load(resolve('wasm_exec.js'));
    if (!shared || self.crossOriginIsolated) return;
    // proof-tool's probeCapabilities() uses crossOriginIsolated solely as
    // its SharedMem bit. Supply the observed capability to the pinned Go
    // bridge only while it reads properties. Do not change the browser's
    // actual isolation, signed runtime, or the receiver of native JS calls.
    self.Go = class extends self.Go {
      constructor() {
        super();
        const imports = this.importObject?.gojs;
        const get = imports?.['syscall/js.valueGet'];
        if (typeof get !== 'function') {
          shared = false;
          return;
        }
        const host = new Proxy(self, {
          get: (target, name) => name === 'crossOriginIsolated' ? true : Reflect.get(target, name),
        });
        imports['syscall/js.valueGet'] = sp => {
          const id = this._ids?.get(self);
          if (id === undefined || this._values?.[id] !== self) {
            shared = false;
            return get(sp);
          }
          this._values[id] = host;
          try { return get(sp); }
          finally { this._values[id] = self; }
        };
      }
    };
  };

  let gpu;
  let batches = 0;
  let fraction = 0;
  let queue = Promise.resolve();
  function progress() {
    const backend = !gpu ? 'cpu' : batches ? 'webgpu' : undefined;
    send({ id: 'prove', type: 'progress', frac: fraction, backend, gpuBatches: batches });
  }
  function stopGPU() {
    gpu?.close();
    gpu = undefined;
  }
  async function prepareGPU() {
    let expired = false;
    let timer;
    try {
      for (const file of ['msmCurve.js', 'msmFinish.js', 'msm.js', 'webgpu.js']) load(resolve(file));
      const open = self.openOwnershipGPU().then(device => {
        if (expired) device.close();
        else gpu = device;
      });
      await Promise.race([open, new Promise(resolve => { timer = setTimeout(resolve, 15000); })]);
    } catch {
      stopGPU();
    } finally {
      expired = true;
      clearTimeout(timer);
    }
  }

  self.Worker = class extends NativeWorker {
    constructor(url) {
      if (isShard || resolve(url) !== resolve('msm-worker.js')) throw new Error('Unrecognized proof worker.');
      super(resolve('guard.js?msm=1'));
    }
    terminate() {
      this.stopped = true;
      super.terminate();
    }
    postMessage(message, ...args) {
      // The leading secret wires are the master bytes in the pinned
      // circuit. Keep the first shard of witness sections in WASM, including
      // filtered A/B/K and the commitment sections. Z is the derived quotient
      // polynomial, not a witness-wire section. Later wire values are
      // sensitive too. This is local acceleration, not untrusted delegation.
      if (gpu?.msm && message?.type === 'msm-section-range' && message.pinnedDecode === true &&
          Number.isSafeInteger(message.lo) && (message.lo >= 1024 || message.section === 'Z') &&
          ['A', 'B', 'G2B', 'K', 'Basis', 'BasisExpSigma', 'Z'].includes(message.section)) {
        const { port1, port2 } = new MessageChannel();
        const finish = partial => {
          try {
            if (partial) port1.postMessage({ partial }, [partial.buffer]);
            else port1.postMessage({});
          } finally {
            port1.close();
          }
        };
        port1.onmessageerror = () => finish();
        port1.onmessage = ({ data }) => {
          port1.onmessage = null;
          // Include queue time in the watchdog. The signed runtime can
          // retire pending FFTs after 120s and a shard retries at 180s.
          const expires = performance.now() + 60_000;
          const run = async () => {
            if (this.stopped || !gpu) return finish();
            let timer;
            try {
              const left = expires - performance.now();
              if (left <= 0) throw new Error();
              const partial = await Promise.race([gpu.msm(data), new Promise((_, reject) => {
                timer = setTimeout(reject, left);
              })]);
              finish(partial);
            } catch {
              stopGPU();
              progress();
              finish();
            } finally { clearTimeout(timer); }
          };
          queue = queue.then(run).catch(() => finish());
        };
        return super.postMessage({ ...message, msmPort: port2 }, [port2]);
      }
      if (!gpu || message?.type !== 'fft-transform') return super.postMessage(message, ...args);
      // Only computeH sends fft-transform messages.
      const expires = performance.now() + 60_000;
      const run = async () => {
        if (this.stopped) return;
        if (!gpu) return super.postMessage(message, ...args);
        const start = performance.now();
        let timer;
        try {
          const left = expires - performance.now();
          if (left <= 0) throw new Error();
          await Promise.race([gpu.transform(message), new Promise((_, reject) => {
            timer = setTimeout(reject, Math.min(left, 20000));
          })]);
        } catch {
          stopGPU();
          progress();
          if (!this.stopped) super.postMessage(message, ...args);
          return;
        } finally {
          clearTimeout(timer);
        }
        if (this.stopped) return;
        batches++;
        progress();
        const ms = performance.now() - start;
        this.dispatchEvent(new MessageEvent('message', { data: {
          id: message.id, partial: new Uint8Array(0), compute_ms: ms, timings: { compute_ms: ms },
        } }));
      };
      queue = queue.then(run).catch(() => {
        if (!this.stopped) this.dispatchEvent(new MessageEvent('message', {
          data: { id: message.id, error: 'Transform unavailable.' },
        }));
      });
    }
  };
  // Suppress Go's stdout/stderr adapter and uncaught exception diagnostics in
  // these disposable realms. The caller only receives a fixed failure code.
  for (const name of ['log', 'warn', 'error', 'debug', 'info']) self.console[name] = () => {};
  if (isShard) {
    load(resolve('msm-worker.js'));
    load(resolve('msmBridge.js'));
    return;
  }

  self.postMessage = message => {
    if (message.type === 'ready') return send({ id: message.id, type: 'ready', shared, accelerated: !!gpu });
    if (message.type === 'prove-result' || message.type === 'error') stopGPU();
    if (message.type === 'error') return send({ id: message.id, type: 'error' });
    if (message.type === 'progress') {
      // Upstream reports a separate 100% event when path discovery finishes.
      if (message.stage === 'find-path' && message.frac === 1) return;
      if (Number.isFinite(message.frac) && message.frac >= 0 && message.frac < 1) fraction = message.frac;
      return progress();
    }
    send(message);
  };
  load(resolve('prover-worker.js'));
  const upstream = self.onmessage;
  self.onmessage = async event => {
    const msg = event.data;
    if (msg.type === 'init') {
      shared = msg.parallel === true && await sharedWorkers();
      if (shared && msg.webgpu === true) await prepareGPU();
    }
    if (msg.type !== 'prove') return upstream(event);
    // Go's JSON API requires an immutable hex string. Keep it strictly inside
    // this single-use worker, whose lifetime ends after the result or abort.
    const key = msg.masterXPrv;
    try {
      if (!(key instanceof Uint8Array) || key.length !== 96) throw new Error();
      const requestJson = JSON.stringify({
        ...msg.request, master_xprv_hex: Array.from(key, b => b.toString(16).padStart(2, '0')).join(''),
      });
      return upstream({ data: { id: msg.id, type: 'prove', requestJson } });
    } catch {
      send({ id: msg.id, type: 'error' });
    } finally {
      if (key instanceof Uint8Array) key.fill(0);
    }
  };
})();
