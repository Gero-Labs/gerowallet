// Loaded only in a proof-tool shard, after the pinned classic msm-worker.js.
// Its message handler already awaits runSectionRange. Keep the original signed
// chunk reader, progress signals, error classification and WASM kernel. Only
// an explicit, single-use port from the prover can select the GPU path.
(() => {
  'use strict';
  const cpu = self.runSectionRange;

  function requestPartial(port, points, scalars, g2) {
    return new Promise(resolve => {
      // Leave time for the local WASM retry before the Go pool's 5 min idle
      // limit. Every task has its own port, so late replies cannot be reused.
      const timer = setTimeout(() => finish(null), 180_000);
      function finish(partial) {
        clearTimeout(timer);
        port.onmessage = port.onmessageerror = null;
        resolve(partial);
      }
      port.onmessageerror = () => finish(null);
      port.onmessage = ({ data }) => {
        const result = data?.partial;
        const expected = g2 ? 192 : 96;
        finish(result instanceof Uint8Array && result.buffer instanceof ArrayBuffer &&
          result.byteLength === expected && result.buffer.byteLength === expected ? result : null);
      };
      try {
        // Clone the public points so an unsuccessful GPU request can still run
        // locally. The scalar view references the original shared allocation.
        port.postMessage({ points, scalars, g2 });
      } catch {
        finish(null);
      }
    });
  }

  self.runSectionRange = async message => {
    const port = message.msmPort;
    if (!port) return cpu(message);
    const scalars = new Uint8Array(message.scs);
    try {
      const { lo, hi, g2, section, pkPlan, chunkPrefetchWindow } = message;
      const count = hi - lo;
      if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || lo < 0 || hi <= lo ||
          typeof g2 !== 'boolean' || !(message.scs instanceof SharedArrayBuffer) ||
          scalars.byteLength !== count * 32) throw new Error('Invalid proof shard.');
      // Never weaken a request for full subgroup validation.
      if (message.pinnedDecode !== true) return await cpu(message);
      const plan = typeof pkPlan === 'string' ? JSON.parse(pkPlan) : pkPlan;
      const cached = message.optW7 === true;
      const progress = self.workerProgressState(message);
      let windows = 0;
      const { pointsRaw, timings, bytes } = await self.fetchSectionPointBytes(
        plan, section, lo, hi, g2, cached, chunkPrefetchWindow, done => {
          windows = done;
          self.markWorkerProgress(progress, done);
        },
      );
      self.markWorkerProgress(progress, windows + 1);
      const start = performance.now();
      let partial = await requestPartial(port, pointsRaw, scalars, g2);
      if (!partial) {
        self.markWorkerProgress(progress, windows + 2);
        const result = self.runKernel(g2, pointsRaw, scalars, true);
        partial = result.partial;
        self.copyTimingFields(timings, result.timings);
      }
      timings.compute_ms = performance.now() - start;
      self.copyTimingFields(timings, self.collectCandidateWorkerTelemetry(cached));
      timings.total_ms = timings.fetch_ms + timings.hash_ms + timings.slice_ms + timings.compute_ms;
      return { partial, timings, bytes };
    } finally {
      scalars.fill(0);
      port.close();
    }
  };
})();
