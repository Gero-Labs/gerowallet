/**
 * On-device Midnight proving, background side.
 *
 * `makeDeviceProvingProvider()` is a `ledger.ProvingProvider` whose proofs are
 * made on this computer, with the pinned built-in keys of midnightZkKeys.ts,
 * instead of by Gero Cloud. Gero then receives only the finished, witness-free
 * transaction (`/tx/submit-proven`).
 *
 * Why an offscreen document: the background is an MV3 service worker. It
 * cannot start a Worker, and a 6-60 s proof on its own thread would stall
 * every message the wallet handles. So the proof runs in a Worker inside an
 * offscreen document (reason WORKERS), created on first use and closed after
 * a minute idle, which also returns the prover's wasm heap (76 MB for a DUST
 * proof, up to 670 MB for a Zswap spend: wasm memory never shrinks).
 *
 * Scope: the ledger 9 built-in circuits only (generation 10 DUST keys). `midnight/dust/spend` (the fee
 * of every send) always; the Zswap circuits only when the caller passes
 * `shielded: true` (an off-by-default flag, see midnight-tx.service.ts). Any
 * other key location is refused here, before a preimage leaves the
 * background.
 *
 * `makeDappBrowserProvingProvider()` is the same prover for a connected
 * DApp's transaction. Its built-in circuits (`midnight/...`) use the pinned
 * keys exactly as above; any other key location is the DApp's own contract
 * circuit, whose preimage and key material are staged in the extension's
 * IndexedDB (midnightDappProvingStaging.ts) and proved by a fresh worker per
 * job. Only the job id crosses the port.
 *
 * One proof runs at a time, in two lanes: the wallet's own proofs, then the
 * DApp's. A queued wallet proof always runs before a queued DApp proof; a
 * running proof is never cancelled.
 *
 * PRIVACY: the preimage carries the DUST secret key (and, for Zswap spends,
 * the coin secret key; for a DApp circuit, the DApp's private inputs). It
 * travels only over the dedicated port to our own offscreen document, or
 * through the extension-only staging store. Never log preimages, keys or
 * proofs; sizes and durations only.
 */

import type * as ledger from '@midnightntwrk/ledger-v9';
import { debugLog } from '@/utils/debug';
import { deleteDappJob, stageDappJob, sweepDappJobs } from './midnightDappProvingStaging';
import { allowedMidnightZkCircuits } from './midnightZkKeys';
import {
  DEVICE_SELF_TEST_BINDING_INPUT,
  DEVICE_SELF_TEST_KEY_LOCATION,
  DEVICE_SELF_TEST_PREIMAGE,
} from './midnightProverSelfTestFixture';
import {
  base64ToBytes,
  bytesToBase64,
  decodeCheckResult,
  MIDNIGHT_PROVER_DOCUMENT,
  MIDNIGHT_PROVER_PORT,
  type DappBrowserFailure,
  type MidnightDappProverRequest,
  type MidnightProverReply,
  type MidnightProverRequest,
} from './midnightDeviceProverProtocol';

/** How long the offscreen document has to connect back after it is created. */
const CONNECT_TIMEOUT_MS = 15_000;
const PROVER_DID_NOT_START = 'The Midnight prover did not start';
/** Close the offscreen document (and its heap) this long after the last proof. */
const IDLE_CLOSE_MS = 60_000;
/**
 * Per-proof deadline. A DUST proof takes about 6 s on an Apple M-series and
 * should stay under 30 s on slow laptops; Zswap spends take 30-60 s on a fast
 * one. The deadline is generous and only stops a prover that is truly stuck.
 */
const PROOF_TIMEOUT_MS = { dust: 180_000, shielded: 600_000 } as const;
/**
 * A DApp job's deadline from posting it until its worker says `started` (keys
 * and parameters loaded). The proving deadline (the provider's `timeoutMs`)
 * counts from `started`.
 */
export const DAPP_BROWSER_LOAD_TIMEOUT_MS = 120_000;
/**
 * Queued plus running browser jobs one DApp origin may hold. A queued job
 * keeps its preimage and keys (up to 256 MiB each) in worker memory until its
 * turn, so the queue is bounded like the uploads (PROVING_UPLOAD_MAX_PER_ORIGIN).
 */
export const DAPP_BROWSER_JOBS_MAX_PER_ORIGIN = 16;
/** How long staging a job in IndexedDB may take before the job counts as crashed. */
export const DAPP_STAGE_TIMEOUT_MS = 10_000;
/**
 * A staged row older than this belongs to no live job (a crash left it): swept before the next job stages.
 * A job is staged only when its turn comes, not while it waits in the queue, and its worker takes the row
 * within `DAPP_BROWSER_LOAD_TIMEOUT_MS`, so a live job's row is never this old.
 */
const DAPP_STALE_JOB_MS = 600_000;

/** On-device proving failed or is unavailable. The message is safe to show. */
export class DeviceProvingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeviceProvingError';
  }
}

/**
 * A connected DApp's proof failed in the browser. `kind` is the DApp worker's
 * own failure code, `timeout` for a deadline, `crashed` when the prover
 * stopped under the job (worker error, document closed, background restart),
 * or `disconnected` when the job was dropped because its site lost access
 * (disconnected, wallet locked or switched): never retried.
 */
export class DappBrowserProvingError extends DeviceProvingError {
  constructor(readonly kind: DappBrowserFailure | 'timeout' | 'crashed' | 'disconnected', message: string) {
    super(message);
    this.name = 'DappBrowserProvingError';
  }
}

/** A failure another attempt (or another prover) may not repeat: a deadline or a prover that stopped. */
export function isRetryableDappBrowserError(e: unknown): boolean {
  return e instanceof DappBrowserProvingError && (e.kind === 'timeout' || e.kind === 'crashed');
}

type OkReply = Extract<MidnightProverReply, { type: 'result'; ok: true }>;

type Outcome =
  | { kind: 'ok'; reply: OkReply }
  | { kind: 'failed'; error: string; code?: DappBrowserFailure }
  | { kind: 'closed'; reason: string };

type Pending = {
  settle: (outcome: Outcome) => void;
  /** A DApp job's worker loaded its keys and parameters. */
  started?: () => void;
};

/** How a request's failures read: the wallet's own proofs, a DApp's built-in circuit, a DApp's contract circuit. */
interface ErrorStyle {
  timeout(): Error;
  failed(error: string, code?: DappBrowserFailure): Error;
  closed(reason: string): Error;
}

const WALLET_ERRORS: ErrorStyle = {
  timeout: () => new DeviceProvingError('On-device proving took too long'),
  failed: (error) => new DeviceProvingError(`On-device proving failed: ${error}`),
  closed: (reason) => new DeviceProvingError(reason),
};

/** What the offscreen page reports (with no code) when the worker under a proof went away. */
function isStoppedProver(error: string): boolean {
  return error.startsWith('the prover stopped') || error === 'the background restarted' || error === 'released';
}

const DAPP_BUILTIN_ERRORS: ErrorStyle = {
  timeout: () => new DappBrowserProvingError('timeout', 'In-browser proving took too long'),
  failed: (error, code) => new DappBrowserProvingError(
    code ?? (isStoppedProver(error) ? 'crashed' : 'failed'),
    `In-browser proving failed: ${error}`,
  ),
  closed: (reason) => new DappBrowserProvingError('crashed', `In-browser proving stopped: ${reason}`),
};

/** The DApp worker always sends a code; a result without one comes from the offscreen page stopping it. */
const DAPP_CONTRACT_ERRORS: ErrorStyle = {
  ...DAPP_BUILTIN_ERRORS,
  failed: (error, code) => new DappBrowserProvingError(code ?? 'crashed', `In-browser proving failed: ${error}`),
};

type Lane = 'wallet' | 'dapp';

/** A queued proof. A DApp's carries its origin and the bytes it captured, so a disconnect can drop and wipe it. */
interface QueuedJob {
  run: () => Promise<void>;
  origin?: string;
  drop?: (error: Error) => void;
}

let proverPort: chrome.runtime.Port | undefined;
let portWaiters: Array<(port: chrome.runtime.Port) => void> = [];
let creating: Promise<void> | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let lanes: Record<Lane, QueuedJob[]> = { wallet: [], dapp: [] };
/** Queued plus running DApp jobs per origin. */
const dappJobsPerOrigin = new Map<string, number>();
/** A close in progress: the next document waits for it (Chrome allows one offscreen document). */
let closing: Promise<void> | undefined;
let running = false;
let generation = 0;
let nextId = 1;
const pending = new Map<number, Pending>();

function documentUrl(): string {
  return chrome.runtime.getURL(MIDNIGHT_PROVER_DOCUMENT);
}

function failPending(reason: string): void {
  const entries = [...pending.values()];
  pending.clear();
  entries.forEach((entry) => entry.settle({ kind: 'closed', reason }));
}

function onReply(message: MidnightProverReply): void {
  if (!message) return;
  if (message.type === 'started') {
    pending.get(message.id)?.started?.();
    return;
  }
  if (message.type !== 'result') return; // 'busy' only keeps the worker alive
  const entry = pending.get(message.id);
  if (!entry) return;
  pending.delete(message.id);
  if (message.ok === false) entry.settle({ kind: 'failed', error: message.error, code: message.code });
  else entry.settle({ kind: 'ok', reply: message });
}

/**
 * Background `runtime.onConnect` hook. Takes the port only when it is our own
 * offscreen prover document (exact URL, no tab: a content script shares the
 * extension id but never the URL). Returns whether the port was ours to take.
 */
export function acceptMidnightProverPort(port: chrome.runtime.Port): boolean {
  if (port.name !== MIDNIGHT_PROVER_PORT) return false;
  const sender = port.sender;
  if (!sender || sender.id !== chrome.runtime.id || sender.tab || sender.url !== documentUrl()) {
    try { port.disconnect(); } catch { /* already gone */ }
    return true;
  }
  if (proverPort && proverPort !== port) {
    try { proverPort.disconnect(); } catch { /* already gone */ }
  }
  proverPort = port;
  port.onMessage.addListener(onReply);
  port.onDisconnect.addListener(() => {
    if (proverPort !== port) return;
    proverPort = undefined;
    failPending('the proving document closed');
  });
  const waiters = portWaiters;
  portWaiters = [];
  waiters.forEach((resolve) => resolve(port));
  return true;
}

async function hasProverDocument(): Promise<boolean> {
  const runtime = chrome.runtime as unknown as {
    getContexts?: (filter: { contextTypes: string[]; documentUrls: string[] }) => Promise<unknown[]>;
  };
  if (!runtime.getContexts) return false;
  const contexts = await runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [documentUrl()] });
  return contexts.length > 0;
}

function closeProverDocument(): Promise<void> {
  proverPort = undefined;
  const previous = closing;
  const current: Promise<void> = (async () => {
    if (previous) await previous;
    try { await chrome.offscreen.closeDocument(); } catch { /* none open */ }
  })().finally(() => { if (closing === current) closing = undefined; });
  closing = current;
  return current;
}

/**
 * Waits for a close in progress, for at most `CONNECT_TIMEOUT_MS`: a
 * `closeDocument()` that never settles must not hold every later proof. Past
 * the deadline the close is forgotten; a document still there is then found
 * by `ensurePort`'s stale-document recovery. A close given up on may still
 * land later and close a newer document: the job running in it then fails
 * `crashed`, which is retryable.
 */
async function settleClosing(): Promise<void> {
  const current = closing;
  if (!current) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    current.then(() => false, () => false),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), CONNECT_TIMEOUT_MS); }),
  ]);
  clearTimeout(timer);
  if (timedOut && closing === current) closing = undefined;
}

async function createProverDocument(): Promise<void> {
  // A document still closing (a timed-out proof) would be seen as open, or refuse a second one.
  await settleClosing();
  if (!chrome.offscreen?.createDocument) {
    throw new DeviceProvingError('This browser cannot run the Midnight prover (offscreen documents are unavailable)');
  }
  // A document left over from a previous service-worker life reconnects by
  // itself; one that does not within the deadline is replaced below.
  if (!await hasProverDocument()) {
    await chrome.offscreen.createDocument({
      url: MIDNIGHT_PROVER_DOCUMENT,
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification: 'Generates local Midnight and Cardano zero-knowledge proofs in isolated workers.',
    });
  }
}

function waitForPort(timeoutMs: number): Promise<chrome.runtime.Port | undefined> {
  if (proverPort) return Promise.resolve(proverPort);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      portWaiters = portWaiters.filter((w) => w !== onPort);
      resolve(undefined);
    }, timeoutMs);
    const onPort = (port: chrome.runtime.Port) => { clearTimeout(timer); resolve(port); };
    portWaiters.push(onPort);
  });
}

async function ensurePort(): Promise<chrome.runtime.Port> {
  await settleClosing();
  if (proverPort) return proverPort;
  if (!creating) {
    creating = createProverDocument().finally(() => { creating = undefined; });
  }
  await creating;
  let port = await waitForPort(CONNECT_TIMEOUT_MS);
  if (!port) {
    // A stale document that never reconnected: start over once. Its close is waited on
    // for at most the same deadline as any close (createProverDocument's settleClosing).
    void closeProverDocument();
    await createProverDocument();
    port = await waitForPort(CONNECT_TIMEOUT_MS);
  }
  if (!port) throw new DeviceProvingError(PROVER_DID_NOT_START);
  return port;
}

function scheduleIdleClose(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = undefined;
    if (pending.size === 0) void closeProverDocument();
  }, IDLE_CLOSE_MS);
}

type ProofRequest = Extract<MidnightProverRequest, { type: 'prove' } | { type: 'check' }>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * One proof at a time: one proof already uses every thread the prover has.
 * The next job is the oldest wallet job, else the oldest DApp job.
 */
function enqueue<T>(lane: Lane, job: () => Promise<T>, owner?: { origin: string; preimage: Uint8Array }): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    lanes[lane].push({
      run: () => job().then(resolve, reject),
      ...(owner ? {
        origin: owner.origin,
        drop: (error: Error) => {
          // Only the job's own preimage: its key material belongs to the provider and may
          // serve another job of it (the caller's runner wipes its upload on this rejection).
          owner.preimage.fill(0);
          reject(error);
        },
      } : {}),
    });
    pump();
  });
}

/**
 * A DApp job, counted against its origin while queued or running. Above
 * `DAPP_BROWSER_JOBS_MAX_PER_ORIGIN` it is refused before anything is staged.
 */
function enqueueDapp<T>(origin: string, preimage: Uint8Array, job: () => Promise<T>): Promise<T> {
  const count = dappJobsPerOrigin.get(origin) ?? 0;
  if (count >= DAPP_BROWSER_JOBS_MAX_PER_ORIGIN) {
    return Promise.reject(new DappBrowserProvingError('failed', 'Too many proofs waiting from this site'));
  }
  dappJobsPerOrigin.set(origin, count + 1);
  const runGeneration = generation;
  return enqueue('dapp', job, { origin, preimage }).finally(() => {
    if (runGeneration !== generation) return; // reset under the job
    const left = (dappJobsPerOrigin.get(origin) ?? 1) - 1;
    if (left > 0) dappJobsPerOrigin.set(origin, left);
    else dappJobsPerOrigin.delete(origin);
  });
}

/**
 * The origin lost access (disconnected, wallet locked or switched): its
 * QUEUED browser jobs are removed, rejected as `disconnected` (no retry) and
 * their preimages zero-filled. A running job is left to finish or time out.
 * Returns how many were dropped.
 */
export function dropDappJobsForOrigin(origin: string): number {
  const dropped = lanes.dapp.filter((job) => job.origin === origin);
  if (dropped.length === 0) return 0;
  lanes.dapp = lanes.dapp.filter((job) => job.origin !== origin);
  dropped.forEach((job) => job.drop?.(new DappBrowserProvingError('disconnected', 'In-browser proving stopped: the site disconnected')));
  return dropped.length;
}

/** Origins with a browser job queued or running. */
export function dappJobOrigins(): string[] {
  return [...dappJobsPerOrigin.keys()];
}

/** Stages a job, or fails as crashed when the store does not answer in time (a late row is deleted). */
function stageWithTimeout(job: Parameters<typeof stageDappJob>[0]): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      reject(new DappBrowserProvingError('crashed', 'In-browser proving stopped: the job could not be staged'));
    }, DAPP_STAGE_TIMEOUT_MS);
    stageDappJob(job).then((jobId) => {
      clearTimeout(timer);
      if (timedOut) void deleteDappJob(jobId).catch(() => undefined);
      else resolve(jobId);
    }, (e: unknown) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

function pump(): void {
  if (running) return;
  const next = lanes.wallet.shift() ?? lanes.dapp.shift();
  if (!next) return;
  running = true;
  const runGeneration = generation;
  void next.run().finally(() => {
    if (runGeneration !== generation) return; // reset under a running job
    running = false;
    pump();
  });
}

/**
 * Posts one request and waits for its result. With `loadTimeoutMs` the
 * request is a DApp job: that deadline runs until `started`, then `timeoutMs`.
 */
function exchange(
  port: chrome.runtime.Port,
  request: DistributiveOmit<ProofRequest | MidnightDappProverRequest, 'id'>,
  timing: { timeoutMs: number; loadTimeoutMs?: number },
  errors: ErrorStyle,
): Promise<OkReply> {
  const id = nextId;
  nextId += 1;
  return new Promise<OkReply>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = false;
    const arm = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        pending.delete(id);
        reject(errors.timeout());
        // A stuck proof cannot be interrupted any other way.
        void closeProverDocument();
      }, ms);
    };
    pending.set(id, {
      settle(outcome) {
        clearTimeout(timer);
        if (outcome.kind === 'ok') resolve(outcome.reply);
        else if (outcome.kind === 'failed') reject(errors.failed(outcome.error, outcome.code));
        else reject(errors.closed(outcome.reason));
      },
      started: timing.loadTimeoutMs === undefined ? undefined : () => {
        if (started) return;
        started = true;
        arm(timing.timeoutMs);
      },
    });
    arm(timing.loadTimeoutMs ?? timing.timeoutMs);
    try {
      port.postMessage({ ...request, id } as MidnightProverRequest);
    } catch {
      clearTimeout(timer);
      pending.delete(id);
      reject(errors.closed('the proving document closed'));
    }
  });
}

function beginRun(): void {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
}

/**
 * Chrome allows one offscreen document. Share its authenticated connection and scheduling
 * with the Cardano worker. Never queue an unlocked root behind a long-running Midnight job.
 */
export function withIdleProverDocument(
  signal: AbortSignal,
  job: (port: chrome.runtime.Port, id: number) => Promise<void>,
): Promise<void> {
  if (running) return Promise.reject(new Error('busy'));
  if (!chrome.offscreen?.createDocument) return Promise.reject(new Error('unavailable'));
  return enqueue('wallet', async () => {
    beginRun();
    try {
      // Bound the browser APIs themselves. Losing the race must never post a
      // delayed job or keep the unlocked wallet waiting for a hung document.
      const port = await new Promise<chrome.runtime.Port>((resolve, reject) => {
        if (signal.aborted) return reject(new Error('unavailable'));
        const timer = setTimeout(cancel, CONNECT_TIMEOUT_MS * 2);
        const cleanup = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
        };
        function cancel() { cleanup(); reject(new Error('unavailable')); }
        signal.addEventListener('abort', cancel, { once: true });
        ensurePort().then(port => { cleanup(); resolve(port); }, cancel);
      });
      if (signal.aborted) throw new Error('unavailable');
      await job(port, nextId++);
    } finally {
      scheduleIdleClose();
    }
  });
}

/** A built-in circuit with the pinned keys. `lane` is whose proof it is: the wallet's or a DApp's. */
function send(
  request: DistributiveOmit<ProofRequest, 'id'>,
  lane: Lane,
  dapp?: { origin: string; preimage: Uint8Array },
): Promise<OkReply> {
  const errors = lane === 'wallet' ? WALLET_ERRORS : DAPP_BUILTIN_ERRORS;
  const job = async () => {
    beginRun();
    try {
      let port: chrome.runtime.Port;
      try {
        port = await ensurePort();
      } catch (e) {
        throw lane === 'wallet' ? e : asDappError(e);
      }
      const timeoutMs = request.shielded ? PROOF_TIMEOUT_MS.shielded : PROOF_TIMEOUT_MS.dust;
      return await exchange(port, request, { timeoutMs }, errors);
    } finally {
      scheduleIdleClose();
    }
  };
  return dapp ? enqueueDapp(dapp.origin, dapp.preimage, job) : enqueue(lane, job);
}

/**
 * A failure before the job reached a prover. A prover page that never
 * connected is `crashed` (another attempt starts it again); anything else
 * (no offscreen API, a staging failure) is `failed`.
 */
function asDappError(e: unknown): DappBrowserProvingError {
  if (e instanceof DappBrowserProvingError) return e;
  if (e instanceof DeviceProvingError && e.message === PROVER_DID_NOT_START) return new DappBrowserProvingError('crashed', e.message);
  return new DappBrowserProvingError('failed', e instanceof DeviceProvingError ? e.message : 'In-browser proving is unavailable');
}

/** A DApp's contract circuit: staged, then proved by a fresh worker that takes the job by id. */
function sendDappJob(
  request: DistributiveOmit<MidnightDappProverRequest, 'id' | 'jobId'>,
  job: { origin: string; preimage: Uint8Array; ir: Uint8Array; proverKey?: Uint8Array; verifierKey?: Uint8Array },
  timeoutMs: number,
): Promise<OkReply> {
  return enqueueDapp(job.origin, job.preimage, async () => {
    beginRun();
    try {
      let port: chrome.runtime.Port;
      let jobId: string;
      try {
        port = await ensurePort();
        // Rows a crashed job left behind go before a new one is written.
        void sweepDappJobs(DAPP_STALE_JOB_MS).catch(() => undefined);
        // Staged only when its turn comes, so a queued job's inputs wait in memory, not on disk.
        jobId = await stageWithTimeout(job);
      } catch (e) {
        throw asDappError(e);
      }
      let done = false;
      try {
        const reply = await exchange(
          port,
          { ...request, jobId },
          { loadTimeoutMs: DAPP_BROWSER_LOAD_TIMEOUT_MS, timeoutMs },
          DAPP_CONTRACT_ERRORS,
        );
        done = true;
        return reply;
      } finally {
        // The worker deletes the row when it takes it; one never taken (timeout, crash) is ours to drop.
        if (!done) void deleteDappJob(jobId).catch(() => undefined);
      }
    } finally {
      scheduleIdleClose();
    }
  });
}

function assertAllowed(keyLocation: string, shielded: boolean): void {
  if (!allowedMidnightZkCircuits(shielded).some((c) => c.keyLocation === keyLocation)) {
    throw new DeviceProvingError(`Circuit ${keyLocation} cannot be proven on this device`);
  }
}

/**
 * A `ProvingProvider` for `tx.prove(provider, costModel)` on a ledger 9
 * chain. `shielded` admits the Zswap circuits; without it a transaction
 * that needs any proof other than its DUST fee fails here, before any
 * preimage is sent anywhere.
 */
export function makeDeviceProvingProvider(options: {
  shielded: boolean;
  /**
   * Ask for the multi-threaded build of the prover (midnightZkirThreads.ts).
   * The same prover and keys; the worker uses it when this browser can run it
   * and proves with the standard build otherwise.
   */
  threaded?: boolean;
}): ledger.ProvingProvider {
  const threaded = options.threaded === true;
  return {
    // The built-in keys are loaded and verified in the worker (midnightZkKeyMaterial.ts).
    lookupKey: async () => undefined,
    async check(serializedPreimage, keyLocation) {
      assertAllowed(keyLocation, options.shielded);
      const reply = await send({
        type: 'check', keyLocation, shielded: options.shielded, threaded, preimage: bytesToBase64(serializedPreimage),
      }, 'wallet');
      if (!reply.check) throw new DeviceProvingError('On-device proving returned no check result');
      return decodeCheckResult(reply.check);
    },
    async prove(serializedPreimage, keyLocation, overwriteBindingInput) {
      assertAllowed(keyLocation, options.shielded);
      const started = Date.now();
      const reply = await send({
        type: 'prove',
        keyLocation,
        shielded: options.shielded,
        threaded,
        preimage: bytesToBase64(serializedPreimage),
        overwriteBindingInput: overwriteBindingInput === undefined ? undefined : overwriteBindingInput.toString(),
      }, 'wallet');
      if (!reply.proof) throw new DeviceProvingError('On-device proving returned no proof');
      const proof = base64ToBytes(reply.proof);
      debugLog(`🌙 device prove ${keyLocation}: ${proof.length}B in ${Date.now() - started}ms (worker ${reply.proveMs ?? '?'}ms, ${reply.threads ?? 1} thread(s))`);
      return proof;
    },
  };
}

/** A DApp contract circuit's keys, as the DApp supplied them. */
export interface DappKeyMaterial {
  ir: Uint8Array;
  proverKey?: Uint8Array;
  verifierKey?: Uint8Array;
}

export type DappBrowserProvingProvider = ledger.ProvingProvider & {
  /** The key material `prove`/`check` use for `keyLocation`; `undefined` forgets it. */
  setKeyMaterial(keyLocation: string, material: DappKeyMaterial | undefined): void;
};

/** `midnight/...` is the ledger's own circuits, proved with the pinned keys; anything else is the DApp's contract. */
function isBuiltinKeyLocation(keyLocation: string): boolean {
  return keyLocation.startsWith('midnight/');
}

function builtinShielded(keyLocation: string): boolean {
  if (!allowedMidnightZkCircuits(true).some((c) => c.keyLocation === keyLocation)) {
    throw new DappBrowserProvingError('unsupported-format', `Circuit ${keyLocation} cannot be proven in the browser`);
  }
  return !allowedMidnightZkCircuits(false).some((c) => c.keyLocation === keyLocation);
}

/**
 * A `ProvingProvider` for a connected DApp's transaction, proved in this
 * browser. `ledger.ProvingProvider` passes no key material, so the caller
 * hands each contract circuit's keys to `setKeyMaterial` before `prove` or
 * `check`. `timeoutMs` is a contract circuit's proving deadline, counted from
 * its worker's `started`. Failures are `DappBrowserProvingError`s.
 */
export function makeDappBrowserProvingProvider(options: {
  origin: string;
  threaded?: boolean;
  timeoutMs: number;
}): DappBrowserProvingProvider {
  const threaded = options.threaded === true;
  const materials = new Map<string, DappKeyMaterial>();
  const job = (preimage: Uint8Array, material: DappKeyMaterial) => ({
    origin: options.origin,
    preimage,
    ir: material.ir,
    ...(material.proverKey ? { proverKey: material.proverKey } : {}),
    ...(material.verifierKey ? { verifierKey: material.verifierKey } : {}),
  });
  return {
    lookupKey: async () => undefined,
    setKeyMaterial(keyLocation, material) {
      if (material) materials.set(keyLocation, material);
      else materials.delete(keyLocation);
    },
    async check(serializedPreimage, keyLocation) {
      let reply: OkReply;
      if (isBuiltinKeyLocation(keyLocation)) {
        const shielded = builtinShielded(keyLocation);
        reply = await send(
          { type: 'check', keyLocation, shielded, threaded, preimage: bytesToBase64(serializedPreimage) },
          'dapp',
          { origin: options.origin, preimage: serializedPreimage },
        );
      } else {
        const material = materials.get(keyLocation);
        if (!material?.ir) throw new DappBrowserProvingError('missing-keys', `No circuit for ${keyLocation}`);
        reply = await sendDappJob({ type: 'dapp-check', keyLocation, threaded }, job(serializedPreimage, material), options.timeoutMs);
      }
      if (!reply.check) throw new DappBrowserProvingError('failed', 'In-browser proving returned no check result');
      return decodeCheckResult(reply.check);
    },
    async prove(serializedPreimage, keyLocation, overwriteBindingInput) {
      const startedAt = Date.now();
      const binding = overwriteBindingInput === undefined ? undefined : overwriteBindingInput.toString();
      let reply: OkReply;
      if (isBuiltinKeyLocation(keyLocation)) {
        const shielded = builtinShielded(keyLocation);
        reply = await send({
          type: 'prove', keyLocation, shielded, threaded, preimage: bytesToBase64(serializedPreimage), overwriteBindingInput: binding,
        }, 'dapp', { origin: options.origin, preimage: serializedPreimage });
      } else {
        const material = materials.get(keyLocation);
        if (!material?.ir || !material.proverKey) throw new DappBrowserProvingError('missing-keys', `No proving key for ${keyLocation}`);
        reply = await sendDappJob(
          { type: 'dapp-prove', keyLocation, overwriteBindingInput: binding, threaded },
          job(serializedPreimage, material),
          options.timeoutMs,
        );
      }
      if (!reply.proof) throw new DappBrowserProvingError('failed', 'In-browser proving returned no proof');
      const proof = base64ToBytes(reply.proof);
      debugLog(`🌙 DApp browser prove ${keyLocation}: ${proof.length}B in ${Date.now() - startedAt}ms (worker ${reply.proveMs ?? '?'}ms, ${reply.threads ?? 1} thread(s))`);
      return proof;
    },
  };
}

/** What a test proof in the browser prover found. */
export interface DeviceSelfTest {
  /** Time the prover took for the proof, key loading excluded once the keys are in memory. */
  proveMs: number;
  /** Processor threads it used: 1 for the standard build. */
  threads: number;
  /** Why the threaded build was asked for and not used. */
  threadsUnavailable?: string;
}

/**
 * Proves the bundled DUST test preimage (midnightProverSelfTestFixture.ts: a
 * throwaway key, no wallet data) with the standard or the multi-threaded
 * build, and says how long it took and on how many threads. For "Run a test
 * proof" and the speed comparison on the Proof server page.
 */
export async function runDeviceSelfTest(threaded: boolean): Promise<DeviceSelfTest> {
  const reply = await send({
    type: 'prove',
    keyLocation: DEVICE_SELF_TEST_KEY_LOCATION,
    shielded: false,
    threaded,
    preimage: DEVICE_SELF_TEST_PREIMAGE,
    overwriteBindingInput: DEVICE_SELF_TEST_BINDING_INPUT,
  }, 'wallet');
  if (!reply.proof || typeof reply.proveMs !== 'number') throw new DeviceProvingError('On-device proving returned no proof');
  return {
    proveMs: reply.proveMs,
    threads: reply.threads ?? 1,
    ...(reply.threadsUnavailable ? { threadsUnavailable: reply.threadsUnavailable } : {}),
  };
}

/** Test seam: forget the port and every queued proof. */
export function resetDeviceProverForTests(): void {
  failPending('reset');
  proverPort = undefined;
  portWaiters = [];
  creating = undefined;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = undefined;
  lanes = { wallet: [], dapp: [] };
  dappJobsPerOrigin.clear();
  closing = undefined;
  running = false;
  generation += 1;
  nextId = 1;
}
