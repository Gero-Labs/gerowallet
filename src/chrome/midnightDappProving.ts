// Midnight DApp Connector — background side of `getProvingProvider`.
//
// The page (`midnightProvingBridge.ts`) streams a proof's preimage and, for
// contract circuits, the dapp's key material here in base64 chunks, then
// asks for `/check` or `/prove`. This module owns the in-memory upload
// store and runs the proof against the user's configured proof server via
// the same `makeLocalProvingProvider` the wallet's own shielded sends use —
// so the dapp never learns the server URL or the user's zkPaaS credentials.
//
// PRIVACY: preimages carry the exact private inputs the proof hides. Never
// log a chunk, an assembled part, a payload, or a proof body — sizes,
// key locations, origins and durations only (matches midnightLocalProver's
// file-header rule).
//
// The browser prover (`isMidnightDappBrowserProvingEnabled`, injected as
// `deps.browser`) takes a DApp's proofs when the user chose "In this browser",
// or on Gero Cloud when the network's default local server does not answer.
// Flag off, or no `deps.browser`, routes exactly as before.
//
// Kept free of ledger/WASM imports (ledger types only; midnightDeviceProver
// loads no WASM in the worker) so it can be unit
// tested with a fake provider and so background.ts can import it lazily
// without pulling the ledger into the request path before it is needed.

import type * as ledger from '@midnight-ntwrk/ledger-v8';
import type { ProverRequestOptions } from '@/chains/midnight/midnightLocalProver';
import type { MidnightLedger } from '@/chains/midnight/midnightLedger';
import { DappBrowserProvingError, isRetryableDappBrowserError } from '@/chains/midnight/midnightDeviceProver';
import type { DappBrowserProvingProvider, DappKeyMaterial } from '@/chains/midnight/midnightDeviceProver';
import {
  DappProvingUnavailableError,
  canProveOnDevice,
  describeDappProvingFailure,
  describeDappProvingUnreachable,
  resolveDappProvingTarget,
} from '@/chains/midnight/midnightProvingTarget';
import type { DappProvingTarget, ProofServerPreference } from '@/chains/midnight/midnightProvingTarget';
import type { SiteFailureReason } from '@/chains/midnight/midnightSiteActivity';
import { MidnightErrorCode } from '@/chrome/config';
import { ProvingParkRevoked, type ProvingPark } from '@/chrome/midnightProvingPark';
import { PROVING_UPLOAD_PARTS, decodeBase64, encodeBase64 } from '@/chrome/midnightProvingWire';
import type {
  ProvingCheckReply,
  ProvingProveReply,
  ProvingUploadPart,
} from '@/chrome/midnightProvingWire';
import { debugLog } from '@/utils/debug';

/** An upload nobody has finished within this window is dropped. */
export const PROVING_UPLOAD_TTL_MS = 10 * 60_000;
/** Per-upload decoded-byte cap. The spec warns of 80 MB+ prover keys; leave headroom. */
export const PROVING_UPLOAD_MAX_BYTES = 256 * 1024 * 1024;
/** In-flight uploads one origin may hold (a tx proves several circuits concurrently). */
export const PROVING_UPLOAD_MAX_PER_ORIGIN = 16;
/** A single chunk message larger than this is malformed, not just big. */
export const PROVING_UPLOAD_MAX_CHUNK_CHARS = 8 * 1024 * 1024;
const MAX_CHUNKS_PER_PART = 100_000;
const UPLOAD_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/** Malformed or out-of-policy request from the page → `InvalidRequest`. */
export class ProvingUploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProvingUploadError';
  }
}

/** The proof server refused or failed → `InternalError` with a next-step hint. */
export class DappProvingFailedError extends Error {
  /** The browser prover dropped the job because its site lost access: no prover failed. */
  readonly siteDisconnected: boolean;

  constructor(message: string, options: { siteDisconnected?: boolean } = {}) {
    super(message);
    this.name = 'DappProvingFailedError';
    this.siteDisconnected = options.siteDisconnected === true;
  }
}

/** The proving gate's refusal text for a site that is not (or no longer) connected. */
export const DAPP_PROVING_NOT_CONNECTED = 'Not connected. Call connect() first';

/**
 * How a failed `/check` or `/prove` is answered. `allowed` is the proving
 * gate's question asked again after the failure: a site that lost access
 * meanwhile (its job dropped, its prompt cancelled, its proof failing for
 * any reason) gets the gate's own `Disconnected` answer and no proof-server
 * hint, and the site-activity card records no proof-server failure.
 * `message` is set only then; otherwise the caller sends the error's own.
 */
export function dappProvingFailure(error: unknown, allowed: boolean): { code: string; activity: SiteFailureReason; message?: string } {
  if (!allowed) return { code: MidnightErrorCode.Disconnected, activity: 'other', message: DAPP_PROVING_NOT_CONNECTED };
  return { code: dappProvingErrorCode(error), activity: dappProvingFailureReason(error) };
}

/** What the site-activity card says a failed `/prove` stopped on. */
export function dappProvingFailureReason(error: unknown): SiteFailureReason {
  if (!(error instanceof DappProvingFailedError)) return 'other';
  return error.siteDisconnected ? 'other' : 'proof-server';
}

/** Connector error code for anything thrown by this module. */
export function dappProvingErrorCode(error: unknown): string {
  return error instanceof ProvingUploadError ? MidnightErrorCode.InvalidRequest : MidnightErrorCode.InternalError;
}

interface UploadPartState {
  chunks: Array<Uint8Array | undefined>;
  received: number;
  total: number;
}

interface UploadState {
  origin: string;
  parts: Map<ProvingUploadPart, UploadPartState>;
  bytes: number;
  touchedAt: number;
}

export type AssembledUpload = Partial<Record<ProvingUploadPart, Uint8Array>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isUploadPart(value: unknown): value is ProvingUploadPart {
  return typeof value === 'string' && (PROVING_UPLOAD_PARTS as readonly string[]).includes(value);
}

function requireUploadId(value: unknown): string {
  if (typeof value !== 'string' || !UPLOAD_ID_PATTERN.test(value)) {
    throw new ProvingUploadError('uploadId must be a short alphanumeric string');
  }
  return value;
}

/** Overridable for tests; production uses the module constants. */
export interface ProvingUploadStoreOptions {
  now?: () => number;
  ttlMs?: number;
  maxBytes?: number;
  maxPerOrigin?: number;
  maxChunkChars?: number;
}

/**
 * Origin-scoped, size- and time-bounded store for in-flight proof uploads.
 * Lives in the service worker's memory only: if the worker is restarted
 * mid-upload the next `check`/`prove` fails with a clear "upload not
 * found" and the dapp simply retries the proof.
 */
export class ProvingUploadStore {
  private readonly uploads = new Map<string, UploadState>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxBytes: number;
  private readonly maxPerOrigin: number;
  private readonly maxChunkChars: number;

  constructor(options: ProvingUploadStoreOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.ttlMs = options.ttlMs ?? PROVING_UPLOAD_TTL_MS;
    this.maxBytes = options.maxBytes ?? PROVING_UPLOAD_MAX_BYTES;
    this.maxPerOrigin = options.maxPerOrigin ?? PROVING_UPLOAD_MAX_PER_ORIGIN;
    this.maxChunkChars = options.maxChunkChars ?? PROVING_UPLOAD_MAX_CHUNK_CHARS;
  }

  get size(): number {
    return this.uploads.size;
  }

  private static key(origin: string, uploadId: string): string {
    return `${origin}\u0000${uploadId}`;
  }

  private countForOrigin(origin: string): number {
    let count = 0;
    for (const state of this.uploads.values()) if (state.origin === origin) count += 1;
    return count;
  }

  /** Drop uploads idle for longer than the TTL ({@link PROVING_UPLOAD_TTL_MS} by default). */
  sweep(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [key, state] of this.uploads) {
      if (state.touchedAt < cutoff) this.uploads.delete(key);
    }
  }

  /**
   * Forget everything `origin` has in flight — called when the origin is no
   * longer connected, so a dapp the user just disconnected cannot keep
   * feeding an upload it started while approved.
   */
  dropOrigin(origin: string): void {
    for (const [key, state] of this.uploads) {
      if (state.origin === origin) this.uploads.delete(key);
    }
  }

  /** Origins with an upload in flight. */
  origins(): string[] {
    return [...new Set([...this.uploads.values()].map((state) => state.origin))];
  }

  /** Validate and store one chunk message from `origin`. */
  addChunk(origin: string, data: unknown): void {
    this.sweep();
    if (!isRecord(data)) throw new ProvingUploadError('chunk request must be an object');
    const uploadId = requireUploadId(data['uploadId']);
    const { part, index, total, chunk } = data;
    if (!isUploadPart(part)) throw new ProvingUploadError(`unknown upload part '${String(part)}'`);
    if (!Number.isInteger(total) || (total as number) < 1 || (total as number) > MAX_CHUNKS_PER_PART) {
      throw new ProvingUploadError('total must be an integer between 1 and 100000');
    }
    if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= (total as number)) {
      throw new ProvingUploadError('index must be an integer in [0, total)');
    }
    if (typeof chunk !== 'string' || chunk.length > this.maxChunkChars) {
      throw new ProvingUploadError(`chunk must be a base64 string of at most ${this.maxChunkChars} characters`);
    }
    // Whole quanta only — see the invariant on PROVING_UPLOAD_CHUNK_CHARS.
    if (chunk.length % 4 !== 0) {
      throw new ProvingUploadError('chunk length must be a multiple of 4 (whole base64 quanta)');
    }
    let bytes: Uint8Array;
    try {
      bytes = decodeBase64(chunk);
    } catch {
      throw new ProvingUploadError('chunk is not valid base64');
    }

    const key = ProvingUploadStore.key(origin, uploadId);
    let state = this.uploads.get(key);
    if (!state) {
      if (this.countForOrigin(origin) >= this.maxPerOrigin) {
        throw new ProvingUploadError(`too many in-flight proof uploads (max ${this.maxPerOrigin} per site)`);
      }
      state = { origin, parts: new Map(), bytes: 0, touchedAt: this.now() };
      this.uploads.set(key, state);
    }
    if (state.bytes + bytes.length > this.maxBytes) {
      this.uploads.delete(key);
      throw new ProvingUploadError(`proof upload exceeds ${this.maxBytes} bytes`);
    }

    let partState = state.parts.get(part);
    if (!partState) {
      partState = { chunks: new Array<Uint8Array | undefined>(total as number), received: 0, total: total as number };
      state.parts.set(part, partState);
    } else if (partState.total !== total) {
      this.uploads.delete(key);
      throw new ProvingUploadError(`chunk total for '${part}' changed mid-upload`);
    }
    if (partState.chunks[index as number] !== undefined) {
      this.uploads.delete(key);
      throw new ProvingUploadError(`duplicate chunk ${index} for '${part}'`);
    }
    partState.chunks[index as number] = bytes;
    partState.received += 1;
    state.bytes += bytes.length;
    state.touchedAt = this.now();
  }

  /**
   * Assemble and remove `uploadId` for `origin`. Throws if it is unknown
   * (never started, expired, swept, or owned by another origin — all
   * indistinguishable on purpose) or any part is still missing chunks.
   */
  take(origin: string, uploadId: unknown): AssembledUpload {
    this.sweep();
    const key = ProvingUploadStore.key(origin, requireUploadId(uploadId));
    const state = this.uploads.get(key);
    if (!state) throw new ProvingUploadError('proof upload not found or expired. Retry the proof');
    this.uploads.delete(key);
    const assembled: AssembledUpload = {};
    for (const [part, partState] of state.parts) {
      if (partState.received !== partState.total) {
        throw new ProvingUploadError(`'${part}' is incomplete (${partState.received}/${partState.total} chunks)`);
      }
      const size = partState.chunks.reduce((sum, c) => sum + (c?.length ?? 0), 0);
      const out = new Uint8Array(size);
      let offset = 0;
      for (const c of partState.chunks) {
        if (!c) continue;
        out.set(c, offset);
        offset += c.length;
      }
      assembled[part] = out;
    }
    return assembled;
  }
}

/**
 * Upper bound for one `/prove` round-trip. Contract circuits are far larger
 * than the wallet's own transfer circuits, so this matches midnight-js's
 * proof-provider default rather than the prover client's 120 s.
 */
export const DAPP_PROVING_TIMEOUT_MS = 300_000;

/** Who is asking, on which network, with which stored proof-server preference. */
export interface DappProvingContext {
  origin: string;
  network: string;
  /** SDK network id (`mainnet` / `preprod` / `preview`). */
  sdkNetworkId: string;
  /** The ledger the chain runs, read by the caller: selects the ledger 8 vs 9 payload codec. */
  ledger?: MidnightLedger;
  proofServer: ProofServerPreference;
  /** The user's recorded remote-prover consent (`midnightStore.shieldedProvingConsent`). */
  provingConsent: unknown;
  /** Sender tab; needed to park a "proof server needed" prompt. Absent → no parking. */
  tabId?: number;
}

/** What the browser prover offers, as the background reads it (flags and the shielded key host). */
export interface DappBrowserProvingAvailability {
  /** `isMidnightDappBrowserProvingEnabled`. */
  offered: boolean;
  /** `isMidnightThreadedProvingEnabled`: "In this browser" is offered, and the threaded build may be used. */
  threadedOffered: boolean;
  /** `midnightShieldedKeysHosted()`: Zswap built-ins may be proved in the browser. */
  shieldedHosted: boolean;
}

export interface DappBrowserProvingDeps {
  offered(): Promise<DappBrowserProvingAvailability>;
  /** A new provider for ONE request; never cached or shared between requests or sites. */
  makeProvider(origin: string, threaded: boolean): DappBrowserProvingProvider;
}

/** Injected so tests can swap the transport. */
export interface DappProvingDeps {
  makeProvider: (baseUrl: string, options?: ProverRequestOptions) => ledger.ProvingProvider;
  /** The browser prover; absent means server proving only, exactly as before it existed. */
  browser?: DappBrowserProvingDeps;
  /**
   * Health check of a server target, used on Gero Cloud to decide whether
   * the network's default local server or the browser proves. Absent: the
   * default server is used without asking.
   */
  checkHealth?: (target: DappProvingTarget) => Promise<boolean>;
  /** When present (and the context has a tab), an unreachable server prompts instead of failing. */
  park?: ProvingPark;
  /**
   * Whether a parked prompt for `tabId` would actually be seen (its side
   * panel is connected). When it returns false the park is skipped and an
   * unreachable server fails the proof at once. Absent means "yes", so a
   * caller that injects a park without this keeps the park-always behaviour.
   */
  canPrompt?: (tabId: number) => boolean;
}

/** Health check for the resolved target; background wires `checkProofServerHealth`. */
export interface DappProvingPreflightDeps {
  checkHealth: (target: DappProvingTarget) => Promise<boolean>;
  browser?: Pick<DappBrowserProvingDeps, 'offered'>;
}

/**
 * How long the answer of the Gero Cloud default server's health check is
 * reused: a transaction proves several circuits, each its own request, and
 * the page-side provider has no handle the background could key one check
 * on. Keyed by network, mode and URL, so a changed preference asks again.
 * A server that stops mid-transaction can still read as up for the rest of
 * the window: that circuit then fails on the server and parks, and a parked
 * retry checks again without the cache, so it moves to the browser.
 */
export const DAPP_PROVING_HEALTH_CACHE_MS = 60_000;

const healthCache = new Map<string, { healthy: boolean; at: number }>();

export function resetDappProvingHealthCacheForTests(): void {
  healthCache.clear();
}

async function cachedHealth(
  network: string,
  mode: ProofServerPreference['mode'],
  target: DappProvingTarget,
  checkHealth: (target: DappProvingTarget) => Promise<boolean>,
  fresh: boolean,
): Promise<boolean> {
  const key = `${network}\u0000${mode}\u0000${target.url}`;
  const now = Date.now();
  const hit = healthCache.get(key);
  if (!fresh && hit && now - hit.at <= DAPP_PROVING_HEALTH_CACHE_MS) return hit.healthy;
  const healthy = await checkHealth(target);
  healthCache.set(key, { healthy, at: Date.now() });
  return healthy;
}

/**
 * Whether a proof failure should park behind the retry prompt: the server
 * did not answer (`isServerUnreachable`, the background's
 * `isProverNetworkError`), or the browser prover timed out or stopped. A
 * browser failure another attempt would repeat (too large, a format it
 * cannot read, missing keys) fails at once.
 */
export function isParkableDappProvingError(error: unknown, isServerUnreachable: (error: unknown) => boolean): boolean {
  return isServerUnreachable(error) || isRetryableDappBrowserError(error);
}

/**
 * `getProvingProvider()` preflight: throws {@link DappProvingUnavailableError}
 * when the stored preference cannot serve dapp proofs at all. Returns the
 * resolved source for logging; the page never receives the URL/headers.
 */
export function assertDappProvingAvailable(ctx: DappProvingContext): DappProvingTarget['source'] {
  return resolveDappProvingTarget(ctx.network, ctx.proofServer, ctx.provingConsent).source;
}

/**
 * Async `getProvingProvider()` preflight: everything
 * {@link assertDappProvingAvailable} checks (same resolution, same errors), plus a health check of the
 * resolved server. Without it a Gero Cloud user with no local server got a
 * provider that silently parked every proof behind a prompt the user often
 * could not see, so the dapp waited for minutes with no error. Throws
 * {@link DappProvingUnavailableError} naming the URL and the fix.
 */
export async function preflightDappProving(
  ctx: DappProvingContext,
  deps: DappProvingPreflightDeps,
): Promise<DappProvingTarget['source']> {
  const offer = deps.browser ? await deps.browser.offered() : undefined;
  const browserOffered = offer?.offered === true && canProveOnDevice(ctx.network);
  if (offer && browserOffered) {
    // The user chose the browser: there is no server to check.
    const chosen = resolveDappProvingTarget(ctx.network, ctx.proofServer, ctx.provingConsent, offer);
    if (chosen.source === 'browser') return chosen.source;
  }
  const target = resolveDappProvingTarget(ctx.network, ctx.proofServer, ctx.provingConsent);
  const healthy = browserOffered && target.source === 'default'
    // Shared with the proofs that follow (cachedHealth).
    ? await cachedHealth(ctx.network, ctx.proofServer.mode, target, deps.checkHealth, true)
    : await deps.checkHealth(target);
  if (!healthy) {
    if (offer && browserOffered) {
      const fallback = resolveDappProvingTarget(ctx.network, ctx.proofServer, ctx.provingConsent, { ...offer, localServerAnswers: false });
      if (fallback.source === 'browser') {
        debugLog('🌙 connector getProvingProvider: no local proof server, proving in the browser', { origin: ctx.origin });
        return fallback.source;
      }
    }
    debugLog('🌙 connector getProvingProvider: proof server did not answer', { origin: ctx.origin, source: target.source });
    throw new DappProvingUnavailableError(describeDappProvingUnreachable(target));
  }
  return target.source;
}

function requireKeyLocation(data: Record<string, unknown>): string {
  const { keyLocation } = data;
  if (typeof keyLocation !== 'string' || keyLocation.length === 0 || keyLocation.length > 512) {
    throw new ProvingUploadError('keyLocation must be a non-empty string');
  }
  return keyLocation;
}

function requireRequest(data: unknown): Record<string, unknown> {
  if (!isRecord(data)) throw new ProvingUploadError('request must be an object');
  return data;
}

/** The dapp either sends all three contract artifacts or none (builtin circuit). */
function keyMaterialFor(upload: AssembledUpload, keyLocation: string): Partial<ledger.ProvingKeyMaterial> | undefined {
  const { ir, proverKey, verifierKey } = upload;
  if (!ir && !proverKey && !verifierKey) return undefined;
  if (ir && proverKey && verifierKey) return { ir, proverKey, verifierKey };
  throw new ProvingUploadError(`incomplete key material for circuit '${keyLocation}' (prover key, verifier key and ZKIR are all required)`);
}

/** Zero the assembled buffers when a proof is given up (a parked retry may have held them for minutes): preimages are the private inputs. */
function wipeUpload(upload: AssembledUpload): void {
  for (const part of PROVING_UPLOAD_PARTS) upload[part]?.fill(0);
}

/** Zswap built-ins prove in the browser only where the shielded key set is hosted. */
function isZswapKeyLocation(keyLocation: string): boolean {
  return keyLocation.startsWith('midnight/zswap/');
}

/**
 * Resolves where one request proves, again on every attempt (a parked retry
 * follows the preference as it is then). `ctx.proofServer` is read each time,
 * so a caller that passes a live getter gets the current choice.
 */
function dappTargetResolver(ctx: DappProvingContext, deps: DappProvingDeps, keyLocation: string) {
  let resolutions = 0;
  let threaded = false;
  return {
    threaded: () => threaded,
    async resolve(): Promise<DappProvingTarget> {
      // A retry asks the default server again rather than trusting the cache.
      const fresh = resolutions > 0;
      resolutions += 1;
      const ps = ctx.proofServer;
      const offer = deps.browser ? await deps.browser.offered() : undefined;
      if (!offer?.offered || (isZswapKeyLocation(keyLocation) && !offer.shieldedHosted)) {
        return resolveDappProvingTarget(ctx.network, ps, ctx.provingConsent);
      }
      threaded = offer.threadedOffered;
      let localServerAnswers: boolean | undefined;
      if (ps.mode === 'remote' && deps.checkHealth && canProveOnDevice(ctx.network)) {
        const fallback = resolveDappProvingTarget(ctx.network, ps, ctx.provingConsent);
        localServerAnswers = await cachedHealth(ctx.network, ps.mode, fallback, deps.checkHealth, fresh);
      }
      return resolveDappProvingTarget(ctx.network, ps, ctx.provingConsent, { ...offer, localServerAnswers });
    },
  };
}

async function withProvingTarget<T>(
  ctx: DappProvingContext,
  deps: DappProvingDeps,
  op: 'check' | 'prove',
  keyLocation: string,
  material: Partial<ledger.ProvingKeyMaterial> | undefined,
  run: (provider: ledger.ProvingProvider) => Promise<T>,
): Promise<T> {
  const resolver = dappTargetResolver(ctx, deps, keyLocation);
  let target: DappProvingTarget | undefined;
  const resolveTarget = async () => {
    target = await resolver.resolve();
    debugLog(`🌙 connector ${op}: target`, { origin: ctx.origin, keyLocation, source: target.source });
    return target;
  };
  const attempt = async (t: DappProvingTarget): Promise<T> => {
    if (t.source === 'browser' && deps.browser) {
      // One provider per request: the DApp's keys never outlive it.
      const provider = deps.browser.makeProvider(ctx.origin, resolver.threaded());
      const browserMaterial: DappKeyMaterial | undefined = material?.ir
        ? {
          ir: material.ir,
          ...(material.proverKey ? { proverKey: material.proverKey } : {}),
          ...(material.verifierKey ? { verifierKey: material.verifierKey } : {}),
        }
        : undefined;
      if (browserMaterial) provider.setKeyMaterial(keyLocation, browserMaterial);
      try {
        return await run(provider);
      } finally {
        if (browserMaterial) provider.setKeyMaterial(keyLocation, undefined);
      }
    }
    return run(deps.makeProvider(t.url, {
      headers: t.headers,
      sdkNetworkId: ctx.sdkNetworkId,
      ledger: ctx.ledger,
      timeoutMs: DAPP_PROVING_TIMEOUT_MS,
      resolveKeyMaterial: async () => material,
    }));
  };
  const startedAt = Date.now();
  debugLog(`🌙 connector ${op}: start`, { origin: ctx.origin, keyLocation });
  try {
    // With a park and a tab whose side panel is open, an unreachable server
    // (or a browser prover that timed out or stopped) prompts the user
    // (retry / cancel) instead of failing; ProvingParkCancelled carries the
    // last failure detail as its message, so the wording below stays the
    // same. Without a visible panel a parked prompt nobody can see is just a
    // hang from the dapp's point of view, so fail at once instead; the dapp
    // can re-request proving once the user has started a server.
    const tabId = ctx.tabId;
    const park = typeof tabId === 'number' && (deps.canPrompt?.(tabId) ?? true) ? deps.park : undefined;
    const result = park && typeof tabId === 'number'
      ? await park.run({ origin: ctx.origin, tabId, resolveTarget }, attempt)
      : await attempt(await resolveTarget());
    debugLog(`🌙 connector ${op}: ok (${Date.now() - startedAt}ms)`, { origin: ctx.origin, keyLocation });
    return result;
  } catch (error) {
    if (error instanceof ProvingUploadError || error instanceof DappProvingUnavailableError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    debugLog(`🌙 connector ${op}: failed (${Date.now() - startedAt}ms)`, { origin: ctx.origin, keyLocation, detail });
    const siteDisconnected = error instanceof ProvingParkRevoked
      || (error instanceof DappBrowserProvingError && error.kind === 'disconnected');
    throw new DappProvingFailedError(target ? describeDappProvingFailure(target, detail) : detail, { siteDisconnected });
  }
}

/** `/check`: which of the proof's public inputs the circuit leaves unconstrained. */
export async function runDappProvingCheck(
  store: ProvingUploadStore,
  deps: DappProvingDeps,
  ctx: DappProvingContext,
  data: unknown,
): Promise<ProvingCheckReply> {
  const request = requireRequest(data);
  const keyLocation = requireKeyLocation(request);
  const upload = store.take(ctx.origin, request['uploadId']);
  if (!upload.preimage) throw new ProvingUploadError('preimage was not uploaded');
  const ir = upload.ir;
  return withProvingTarget(ctx, deps, 'check', keyLocation, ir ? { ir } : undefined, async (provider) => {
    const result = await provider.check(upload.preimage!, keyLocation);
    return { result: result.map((value) => (value === undefined ? null : value.toString())) };
  }).catch((error: unknown) => {
    wipeUpload(upload);
    throw error;
  });
}

/** `/prove`: generate the proof for one preimage. */
export async function runDappProvingProve(
  store: ProvingUploadStore,
  deps: DappProvingDeps,
  ctx: DappProvingContext,
  data: unknown,
): Promise<ProvingProveReply> {
  const request = requireRequest(data);
  const keyLocation = requireKeyLocation(request);
  let overwriteBindingInput: bigint | undefined;
  const rawBindingInput = request['overwriteBindingInput'];
  if (rawBindingInput !== undefined) {
    if (typeof rawBindingInput !== 'string' || !/^-?\d+$/.test(rawBindingInput)) {
      throw new ProvingUploadError('overwriteBindingInput must be a decimal string');
    }
    overwriteBindingInput = BigInt(rawBindingInput);
  }
  const upload = store.take(ctx.origin, request['uploadId']);
  if (!upload.preimage) throw new ProvingUploadError('preimage was not uploaded');
  const keyMaterial = keyMaterialFor(upload, keyLocation);
  return withProvingTarget(ctx, deps, 'prove', keyLocation, keyMaterial, async (provider) => {
    const proof = await provider.prove(upload.preimage!, keyLocation, overwriteBindingInput);
    return { proof: encodeBase64(proof) };
  }).catch((error: unknown) => {
    wipeUpload(upload);
    throw error;
  });
}
