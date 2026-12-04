import { beforeEach, describe, it, expect, vi } from 'vitest';
import type * as ledger from '@midnight-ntwrk/ledger-v8';
import { Network } from '@/models/types';
import { MidnightErrorCode } from '@/chrome/config';
import { getMidnightEndpoints } from '@/chains/midnight/midnightConfig';
import { DappProvingUnavailableError } from '@/chains/midnight/midnightProvingTarget';
import type { ProofServerPreference } from '@/chains/midnight/midnightProvingTarget';
import type { ProverRequestOptions } from '@/chains/midnight/midnightLocalProver';
import { DappBrowserProvingError } from '@/chains/midnight/midnightDeviceProver';
import type { DappBrowserProvingProvider, DappKeyMaterial } from '@/chains/midnight/midnightDeviceProver';
import { decodeBase64, encodeBase64 } from '@/chrome/midnightProvingWire';
import {
  DAPP_PROVING_TIMEOUT_MS,
  DappProvingFailedError,
  PROVING_UPLOAD_MAX_BYTES,
  PROVING_UPLOAD_MAX_PER_ORIGIN,
  PROVING_UPLOAD_TTL_MS,
  ProvingUploadError,
  ProvingUploadStore,
  assertDappProvingAvailable,
  DAPP_PROVING_HEALTH_CACHE_MS,
  DAPP_PROVING_NOT_CONNECTED,
  dappProvingErrorCode,
  dappProvingFailure,
  dappProvingFailureReason,
  isParkableDappProvingError,
  preflightDappProving,
  resetDappProvingHealthCacheForTests,
  runDappProvingCheck,
  runDappProvingProve,
} from './midnightDappProving';
import type { DappProvingDeps } from './midnightDappProving';

vi.mock('@/utils/debug', () => ({ debugLog: vi.fn() }));

const ORIGIN = 'https://dapp.example';
const OTHER_ORIGIN = 'https://other.example';

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function text(u: Uint8Array | undefined): string | undefined {
  return u === undefined ? undefined : new TextDecoder().decode(u);
}

/**
 * Push `data` as `total` chunks (optionally in a shuffled order), slicing
 * on 4-char base64 quanta exactly like the page bridge does.
 */
function uploadPart(
  store: ProvingUploadStore,
  origin: string,
  uploadId: string,
  part: string,
  data: Uint8Array,
  total = 1,
  order?: number[],
): void {
  const encoded = encodeBase64(data);
  const size = Math.max(4, Math.ceil(encoded.length / total / 4) * 4);
  const indices = order ?? Array.from({ length: total }, (_, i) => i);
  for (const index of indices) {
    store.addChunk(origin, { uploadId, part, index, total, chunk: encoded.slice(index * size, (index + 1) * size) });
  }
}

const localPref: ProofServerPreference = {
  mode: 'local',
  localUrl: 'http://localhost:6300',
  zkpaasUrl: '',
  zkpaasApiKey: '',
  zkpaasApiSecret: '',
};

const ZKPAAS_CONSENT = { version: 4, provider: 'zkpaas', acceptedAt: 1 };
const ctx = { origin: ORIGIN, network: Network.PREPROD, sdkNetworkId: 'preprod', proofServer: localPref, provingConsent: null as unknown };

/** A fake prover that records how it was built and what it was asked. */
function fakeDeps(impl: {
  prove?: (preimage: Uint8Array, keyLocation: string, binding?: bigint) => Promise<Uint8Array>;
  check?: (preimage: Uint8Array, keyLocation: string) => Promise<(bigint | undefined)[]>;
} = {}) {
  const built: Array<{ url: string; options?: ProverRequestOptions }> = [];
  const deps: DappProvingDeps = {
    makeProvider: (url, options) => {
      built.push({ url, options });
      const provider: ledger.ProvingProvider = {
        check: impl.check ?? (async () => []),
        prove: impl.prove ?? (async () => new Uint8Array([9, 9])),
      };
      return provider;
    },
  };
  return { deps, built };
}

describe('ProvingUploadStore', () => {
  it('reassembles out-of-order chunks byte-for-byte and removes the upload on take', () => {
    const store = new ProvingUploadStore();
    const data = new Uint8Array(1000);
    for (let i = 0; i < data.length; i += 1) data[i] = i & 0xff;
    uploadPart(store, ORIGIN, 'u1', 'proverKey', data, 4, [2, 0, 3, 1]);
    uploadPart(store, ORIGIN, 'u1', 'preimage', bytes('pre'));

    const assembled = store.take(ORIGIN, 'u1');

    expect(assembled.proverKey).toEqual(data);
    expect(text(assembled.preimage)).toBe('pre');
    expect(assembled.ir).toBeUndefined();
    expect(store.size).toBe(0);
    expect(() => store.take(ORIGIN, 'u1')).toThrow(/not found or expired/);
  });

  it('keeps uploads private to the origin that started them', () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'shared-id', 'preimage', bytes('mine'));
    expect(() => store.take(OTHER_ORIGIN, 'shared-id')).toThrow(ProvingUploadError);
    // Same id from another origin is a separate upload, not a collision.
    uploadPart(store, OTHER_ORIGIN, 'shared-id', 'preimage', bytes('theirs'));
    expect(text(store.take(ORIGIN, 'shared-id').preimage)).toBe('mine');
    expect(text(store.take(OTHER_ORIGIN, 'shared-id').preimage)).toBe('theirs');
  });

  it('drops every in-flight upload of a disconnected origin and nothing else', () => {
    const store = new ProvingUploadStore();
    store.addChunk(ORIGIN, { uploadId: 'a', part: 'proverKey', index: 0, total: 3, chunk: encodeBase64(bytes('x')) });
    uploadPart(store, ORIGIN, 'b', 'preimage', bytes('p'));
    uploadPart(store, OTHER_ORIGIN, 'c', 'preimage', bytes('q'));

    expect(store.origins().sort()).toEqual([ORIGIN, OTHER_ORIGIN].sort());

    store.dropOrigin(ORIGIN);

    expect(store.size).toBe(1);
    expect(store.origins()).toEqual([OTHER_ORIGIN]);
    expect(() => store.take(ORIGIN, 'b')).toThrow(/not found or expired/);
    expect(text(store.take(OTHER_ORIGIN, 'c').preimage)).toBe('q');
    // Idempotent on an origin with nothing in flight.
    expect(() => store.dropOrigin(ORIGIN)).not.toThrow();
  });

  it('refuses to hand back a part with missing chunks', () => {
    const store = new ProvingUploadStore();
    store.addChunk(ORIGIN, { uploadId: 'u', part: 'preimage', index: 0, total: 2, chunk: encodeBase64(bytes('a')) });
    expect(() => store.take(ORIGIN, 'u')).toThrow(/'preimage' is incomplete \(1\/2 chunks\)/);
  });

  it('rejects malformed chunk requests with ProvingUploadError', () => {
    const store = new ProvingUploadStore();
    const ok = { uploadId: 'u', part: 'preimage', index: 0, total: 1, chunk: encodeBase64(bytes('x')) };
    const bad: Array<[unknown, RegExp]> = [
      [null, /must be an object/],
      [{ ...ok, uploadId: '../etc' }, /uploadId/],
      [{ ...ok, uploadId: '' }, /uploadId/],
      [{ ...ok, part: 'secretKey' }, /unknown upload part/],
      [{ ...ok, total: 0 }, /total/],
      [{ ...ok, total: 1.5 }, /total/],
      [{ ...ok, index: 1 }, /index/],
      [{ ...ok, index: -1 }, /index/],
      [{ ...ok, chunk: 42 }, /chunk must be/],
      // 16 chars (a whole number of quanta) so the base64 check itself is what rejects it.
      [{ ...ok, chunk: '@@@@not-base64@@' }, /not valid base64/],
      // A mid-quantum split: atob would silently accept 'QUJ' → wrong bytes.
      [{ ...ok, chunk: 'QUJ' }, /multiple of 4/],
    ];
    for (const [data, pattern] of bad) {
      expect(() => store.addChunk(ORIGIN, data), JSON.stringify(data)).toThrow(ProvingUploadError);
      expect(() => store.addChunk(ORIGIN, data), JSON.stringify(data)).toThrow(pattern);
    }
    expect(store.size).toBe(0);
  });

  it('drops the upload on a duplicate chunk or a changed total', () => {
    const store = new ProvingUploadStore();
    const chunk = { uploadId: 'u', part: 'preimage', index: 0, total: 2, chunk: encodeBase64(bytes('a')) };
    store.addChunk(ORIGIN, chunk);
    expect(() => store.addChunk(ORIGIN, chunk)).toThrow(/duplicate chunk 0/);
    expect(store.size).toBe(0);

    store.addChunk(ORIGIN, chunk);
    expect(() => store.addChunk(ORIGIN, { ...chunk, index: 1, total: 3 })).toThrow(/changed mid-upload/);
    expect(store.size).toBe(0);
  });

  it('caps in-flight uploads per origin', () => {
    const store = new ProvingUploadStore({ maxPerOrigin: 3 });
    for (let i = 0; i < 3; i += 1) {
      uploadPart(store, ORIGIN, `u${i}`, 'preimage', bytes('p'));
    }
    expect(() => uploadPart(store, ORIGIN, 'one-too-many', 'preimage', bytes('p'))).toThrow(/too many in-flight proof uploads \(max 3/);
    // Another origin is unaffected by the first origin's quota.
    expect(() => uploadPart(store, OTHER_ORIGIN, 'u0', 'preimage', bytes('p'))).not.toThrow();
  });

  it('caps the decoded size of a single upload and drops it', () => {
    const store = new ProvingUploadStore({ maxBytes: 100 });
    uploadPart(store, ORIGIN, 'big', 'ir', new Uint8Array(60));
    expect(() => uploadPart(store, ORIGIN, 'big', 'proverKey', new Uint8Array(41))).toThrow(/exceeds 100 bytes/);
    expect(store.size).toBe(0);
  });

  it('rejects a single oversized chunk message outright', () => {
    const store = new ProvingUploadStore({ maxChunkChars: 8 });
    expect(() => store.addChunk(ORIGIN, { uploadId: 'u', part: 'preimage', index: 0, total: 1, chunk: 'QUJDREVGR0g=' }))
      .toThrow(/at most 8 characters/);
  });

  it('ships with production limits that fit the spec\'s 80 MB+ prover keys', () => {
    expect(PROVING_UPLOAD_MAX_BYTES).toBeGreaterThanOrEqual(128 * 1024 * 1024);
    expect(PROVING_UPLOAD_MAX_PER_ORIGIN).toBeGreaterThanOrEqual(8);
    expect(PROVING_UPLOAD_TTL_MS).toBeGreaterThanOrEqual(5 * 60_000);
  });

  it('sweeps uploads idle for longer than the TTL', () => {
    let now = 1_000_000;
    const store = new ProvingUploadStore({ now: () => now, ttlMs: 1_000 });
    uploadPart(store, ORIGIN, 'stale', 'preimage', bytes('p'));
    now += 999;
    uploadPart(store, ORIGIN, 'fresh', 'preimage', bytes('p'));
    now += 2;
    expect(() => store.take(ORIGIN, 'stale')).toThrow(/not found or expired/);
    expect(text(store.take(ORIGIN, 'fresh').preimage)).toBe('p');
  });
});

describe('runDappProvingProve', () => {
  it('proves a builtin circuit with no key material and returns the proof as base64', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('preimage-bytes'));
    const prove = vi.fn(async () => bytes('proof-bytes'));
    const { deps, built } = fakeDeps({ prove });

    const reply = await runDappProvingProve(store, deps, ctx, { uploadId: 'u', keyLocation: 'midnight/zswap/spend', overwriteBindingInput: '42' });

    expect(text(decodeBase64(reply.proof))).toBe('proof-bytes');
    expect(built).toHaveLength(1);
    expect(built[0].url).toBe('http://localhost:6300');
    expect(built[0].options?.headers).toBeUndefined();
    // The prover picks its ledger-8 vs ledger-9 codec from this, and contract
    // circuits get the longer midnight-js-style timeout.
    expect(built[0].options?.sdkNetworkId).toBe('preprod');
    expect(built[0].options?.timeoutMs).toBe(DAPP_PROVING_TIMEOUT_MS);
    await expect(built[0].options!.resolveKeyMaterial!('midnight/zswap/spend')).resolves.toBeUndefined();
    expect(prove).toHaveBeenCalledTimes(1);
    const [preimage, keyLocation, binding] = prove.mock.calls[0] as unknown as [Uint8Array, string, bigint | undefined];
    expect(text(preimage)).toBe('preimage-bytes');
    expect(keyLocation).toBe('midnight/zswap/spend');
    expect(binding).toBe(42n);
    expect(store.size).toBe(0);
  });

  it('hands the dapp\'s full key material to the prover for a contract circuit', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    uploadPart(store, ORIGIN, 'u', 'ir', bytes('IR'), 3);
    uploadPart(store, ORIGIN, 'u', 'proverKey', bytes('PK'), 2);
    uploadPart(store, ORIGIN, 'u', 'verifierKey', bytes('VK'));
    const { deps, built } = fakeDeps();

    await runDappProvingProve(store, deps, ctx, { uploadId: 'u', keyLocation: 'increment' });

    const material = await built[0].options!.resolveKeyMaterial!('increment');
    expect(text(material?.ir)).toBe('IR');
    expect(text(material?.proverKey)).toBe('PK');
    expect(text(material?.verifierKey)).toBe('VK');
  });

  it('rejects partial key material instead of proving without it', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    uploadPart(store, ORIGIN, 'u', 'proverKey', bytes('PK'));
    const { deps, built } = fakeDeps();
    await expect(runDappProvingProve(store, deps, ctx, { uploadId: 'u', keyLocation: 'increment' }))
      .rejects.toThrow(/incomplete key material for circuit 'increment'/);
    expect(built).toHaveLength(0);
  });

  it('passes zkPaaS auth headers to the prover and never exposes them in the reply', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    const { deps, built } = fakeDeps();
    const zkpaasCtx = { ...ctx, proofServer: { ...localPref, mode: 'zkpaas' as const, zkpaasApiKey: 'KEY' }, provingConsent: ZKPAAS_CONSENT };

    const reply = await runDappProvingProve(store, deps, zkpaasCtx, { uploadId: 'u', keyLocation: 'midnight/zswap/sign' });

    expect(built[0].options?.headers).toEqual({ 'x-api-key': 'KEY' });
    expect(JSON.stringify(reply)).not.toContain('KEY');
  });

  it('refuses to send proving data to Arkhia without the user\'s zkPaaS consent (PRIV-01)', async () => {
    const { deps, built } = fakeDeps();
    for (const provingConsent of [null, { version: 4, provider: 'cloud', acceptedAt: 1 }]) {
      const store = new ProvingUploadStore();
      uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
      const zkpaasCtx = { ...ctx, proofServer: { ...localPref, mode: 'zkpaas' as const, zkpaasApiKey: 'KEY' }, provingConsent };
      await expect(runDappProvingProve(store, deps, zkpaasCtx, { uploadId: 'u', keyLocation: 'midnight/zswap/sign' }))
        .rejects.toThrow(/not been allowed to send proving data to Arkhia/);
    }
    expect(built).toHaveLength(0);
  });

  it('refuses a "local" prover that is not on this machine (PRIV-01)', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    const { deps, built } = fakeDeps();
    const tunnelCtx = { ...ctx, proofServer: { ...localPref, localUrl: 'https://abc.trycloudflare.com' } };
    await expect(runDappProvingProve(store, deps, tunnelCtx, { uploadId: 'u', keyLocation: 'midnight/zswap/sign' }))
      .rejects.toThrow(/must run on this computer/);
    expect(built).toHaveLength(0);
  });

  it('validates the request shape before touching the upload', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    const { deps } = fakeDeps();
    await expect(runDappProvingProve(store, deps, ctx, { uploadId: 'u', keyLocation: '' })).rejects.toThrow(/keyLocation/);
    await expect(runDappProvingProve(store, deps, ctx, { uploadId: 'u', keyLocation: 'x', overwriteBindingInput: 'abc' })).rejects.toThrow(/decimal string/);
    await expect(runDappProvingProve(store, deps, ctx, { uploadId: 'u', keyLocation: 'x', overwriteBindingInput: 5 })).rejects.toThrow(/decimal string/);
    // The upload is still there for a corrected retry.
    expect(store.size).toBe(1);
    await expect(runDappProvingProve(store, deps, ctx, { uploadId: 'missing', keyLocation: 'x' })).rejects.toThrow(/not found/);
  });

  it('fails with a missing preimage', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'ir', bytes('IR'));
    await expect(runDappProvingProve(store, fakeDeps().deps, ctx, { uploadId: 'u', keyLocation: 'x' })).rejects.toThrow(/preimage was not uploaded/);
  });

  it('turns a proof-server failure into an actionable DappProvingFailedError', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    const { deps } = fakeDeps({ prove: async () => { throw new Error('proof server /prove: HTTP 500'); } });
    const err = await runDappProvingProve(store, deps, ctx, { uploadId: 'u', keyLocation: 'increment' }).catch((e) => e);
    expect(err).toBeInstanceOf(DappProvingFailedError);
    expect(err.message).toContain('http://localhost:6300');
    expect(err.message).toContain('HTTP 500');
    expect(dappProvingErrorCode(err)).toBe(MidnightErrorCode.InternalError);
  });

  it('rejects when zkPaaS is selected but unconfigured, before consuming the upload', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    const zkpaasCtx = { ...ctx, proofServer: { ...localPref, mode: 'zkpaas' as const } };
    await expect(runDappProvingProve(store, fakeDeps().deps, zkpaasCtx, { uploadId: 'u', keyLocation: 'x' }))
      .rejects.toBeInstanceOf(DappProvingUnavailableError);
  });
});

describe('runDappProvingCheck', () => {
  it('proves with ZKIR-only material and serialises the result for the wire', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    uploadPart(store, ORIGIN, 'u', 'ir', bytes('IR'));
    const check = vi.fn(async () => [1n, undefined, 123456789012345678901234567890n]);
    const { deps, built } = fakeDeps({ check });

    const reply = await runDappProvingCheck(store, deps, ctx, { uploadId: 'u', keyLocation: 'increment' });

    expect(reply).toEqual({ result: ['1', null, '123456789012345678901234567890'] });
    const material = await built[0].options!.resolveKeyMaterial!('increment');
    expect(text(material?.ir)).toBe('IR');
    expect(material?.proverKey).toBeUndefined();
  });

  it('sends no material for a builtin', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    const { deps, built } = fakeDeps();
    await runDappProvingCheck(store, deps, ctx, { uploadId: 'u', keyLocation: 'midnight/dust/spend' });
    await expect(built[0].options!.resolveKeyMaterial!('midnight/dust/spend')).resolves.toBeUndefined();
  });
});

describe('assertDappProvingAvailable / dappProvingErrorCode', () => {
  it('reports the resolved source and rejects an unusable preference', () => {
    expect(assertDappProvingAvailable(ctx)).toBe('local');
    expect(assertDappProvingAvailable({ ...ctx, proofServer: { ...localPref, mode: 'remote' } })).toBe('default');
    expect(() => assertDappProvingAvailable({ ...ctx, proofServer: { ...localPref, mode: 'zkpaas' } }))
      .toThrow(DappProvingUnavailableError);
  });

  it('maps upload errors to InvalidRequest and everything else to InternalError', () => {
    expect(dappProvingErrorCode(new ProvingUploadError('x'))).toBe(MidnightErrorCode.InvalidRequest);
    expect(dappProvingErrorCode(new DappProvingFailedError('x'))).toBe(MidnightErrorCode.InternalError);
    expect(dappProvingErrorCode(new Error('x'))).toBe(MidnightErrorCode.InternalError);
  });
});

describe('runDappProvingProve with a proving park', () => {
  it('retries an unreachable prover after the user says retry', async () => {
    const { ProvingPark } = await import('./midnightProvingPark');
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u1', 'preimage', bytes('pre'));
    let calls = 0;
    const { deps } = fakeDeps({
      prove: async () => {
        calls += 1;
        if (calls === 1) throw new Error('down');
        return new Uint8Array([7]);
      },
    });
    const prompts: number[] = [];
    deps.park = new ProvingPark({ allowed: () => true,
      preflight: async () => true,
      prompt: async (_c, payload) => { prompts.push(payload.attempt); return 'retry'; },
      isUnreachable: (e) => e instanceof Error && e.message === 'down',
      now: Date.now,
    });

    const reply = await runDappProvingProve(store, deps, { ...ctx, tabId: 5 }, { uploadId: 'u1', keyLocation: 'midnight/x' });

    expect(decodeBase64(reply.proof)).toEqual(new Uint8Array([7]));
    expect(prompts).toEqual([1]);
  });

  it('cancel fails with the same message a dapp sees today and wipes the upload', async () => {
    const { ProvingPark } = await import('./midnightProvingPark');
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u1', 'preimage', bytes('pre'));
    const seen: Uint8Array[] = [];
    const { deps } = fakeDeps({
      prove: async (preimage) => { seen.push(preimage); throw new Error('network error contacting proof server /prove'); },
    });
    deps.park = new ProvingPark({ allowed: () => true,
      preflight: async () => true,
      prompt: async () => 'cancel',
      isUnreachable: () => true,
      now: Date.now,
    });

    const err = await runDappProvingProve(store, deps, { ...ctx, tabId: 5 }, { uploadId: 'u1', keyLocation: 'midnight/x' }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(DappProvingFailedError);
    expect((err as Error).message).toMatch(/could not generate the proof \(network error contacting proof server \/prove\)/);
    expect((err as Error).message).toMatch(/Make sure the proof server is running/);
    expect(seen).toHaveLength(1);
    expect(Array.from(seen[0])).toEqual([0, 0, 0]);
  });

  it('is bypassed without a tab id', async () => {
    const { ProvingPark } = await import('./midnightProvingPark');
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u1', 'preimage', bytes('pre'));
    const { deps } = fakeDeps({ prove: async () => { throw new Error('down'); } });
    const prompt = vi.fn(async (): Promise<'retry'> => 'retry');
    deps.park = new ProvingPark({ allowed: () => true, preflight: async () => true, prompt, isUnreachable: () => true, now: Date.now });

    await expect(runDappProvingProve(store, deps, ctx, { uploadId: 'u1', keyLocation: 'midnight/x' })).rejects.toBeInstanceOf(DappProvingFailedError);
    expect(prompt).not.toHaveBeenCalled();
  });
});

describe('preflightDappProving', () => {
  const remotePref: ProofServerPreference = { ...localPref, mode: 'remote' };
  const zkpaasPref: ProofServerPreference = { ...localPref, mode: 'zkpaas', zkpaasApiKey: 'KEY' };

  it('resolves with the source when the proof server answers its health check', async () => {
    const checkHealth = vi.fn(async () => true);
    await expect(preflightDappProving(ctx, { checkHealth })).resolves.toBe('local');
    expect(checkHealth).toHaveBeenCalledWith(expect.objectContaining({ url: 'http://localhost:6300', source: 'local' }));
  });

  it('fails fast on Gero Cloud when no local proof server answers, naming the URL and the fix', async () => {
    const err = await preflightDappProving({ ...ctx, proofServer: remotePref }, { checkHealth: async () => false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DappProvingUnavailableError);
    expect((err as Error).message).toMatch(/Gero Cloud, which only proves transactions the wallet builds itself/);
    expect((err as Error).message).toContain('http://localhost:6300');
    expect((err as Error).message).toMatch(/midnightntwrk\/proof-server/);
    expect(dappProvingErrorCode(err)).toBe(MidnightErrorCode.InternalError);
  });

  it('names the configured local server when it does not answer', async () => {
    await expect(preflightDappProving(ctx, { checkHealth: async () => false }))
      .rejects.toThrow(/local proof server at http:\/\/localhost:6300 did not answer/);
  });

  it('points at the Arkhia key and endpoint when zkPaaS does not answer', async () => {
    const checkHealth = vi.fn(async () => false);
    const err = await preflightDappProving({ ...ctx, proofServer: zkpaasPref, provingConsent: ZKPAAS_CONSENT }, { checkHealth }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DappProvingUnavailableError);
    expect((err as Error).message).toMatch(/Arkhia zkPaaS did not answer.*API key and endpoint/);
    // The auth headers reach the health check, never the message.
    expect(checkHealth).toHaveBeenCalledWith(expect.objectContaining({ source: 'zkpaas', headers: { 'x-api-key': 'KEY' } }));
    expect((err as Error).message).not.toContain('KEY');
  });

  it('still rejects an unusable preference before any health check', async () => {
    const checkHealth = vi.fn(async () => true);
    await expect(preflightDappProving({ ...ctx, proofServer: { ...localPref, mode: 'zkpaas' } }, { checkHealth }))
      .rejects.toBeInstanceOf(DappProvingUnavailableError);
    expect(checkHealth).not.toHaveBeenCalled();
  });
});

describe('runDappProvingProve consent on a parked retry', () => {
  it('a consent revoked while parked stops the retry from reaching zkPaaS', async () => {
    const { ProvingPark } = await import('./midnightProvingPark');
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u1', 'preimage', bytes('pre'));
    const { deps, built } = fakeDeps({ prove: async () => { throw new Error('network error contacting proof server /prove'); } });
    // The request starts on the local server with a zkPaaS grant on record.
    const live = { ...ctx, provingConsent: ZKPAAS_CONSENT as unknown, tabId: 5 };
    deps.park = new ProvingPark({ allowed: () => true,
      preflight: async () => true,
      // While the prompt is up the user revokes the grant and switches to zkPaaS.
      prompt: async () => {
        live.provingConsent = null;
        live.proofServer = { ...localPref, mode: 'zkpaas', zkpaasApiKey: 'KEY' };
        return 'retry';
      },
      isUnreachable: () => true,
      now: Date.now,
    });

    const err = await runDappProvingProve(store, deps, live, { uploadId: 'u1', keyLocation: 'midnight/x' }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(DappProvingUnavailableError);
    expect((err as Error).message).toMatch(/Arkhia/);
    // Only the first (local) attempt built a prover: nothing was sent to Arkhia.
    expect(built.map((b) => b.url)).toEqual(['http://localhost:6300']);
  });
});

describe('runDappProvingProve park gating (canPrompt)', () => {
  it('fails at once without prompting when the tab has no visible side panel', async () => {
    const { ProvingPark } = await import('./midnightProvingPark');
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u1', 'preimage', bytes('pre'));
    const { deps } = fakeDeps({ prove: async () => { throw new Error('network error contacting proof server /prove'); } });
    const prompt = vi.fn(async (): Promise<'retry'> => 'retry');
    const preflight = vi.fn(async () => false);
    deps.park = new ProvingPark({ allowed: () => true, preflight, prompt, isUnreachable: () => true, now: Date.now });
    const canPrompt = vi.fn(() => false);
    deps.canPrompt = canPrompt;

    const err = await runDappProvingProve(store, deps, { ...ctx, tabId: 5 }, { uploadId: 'u1', keyLocation: 'midnight/x' }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(DappProvingFailedError);
    expect((err as Error).message).toMatch(/http:\/\/localhost:6300 could not generate the proof \(network error contacting proof server \/prove\)/);
    expect(canPrompt).toHaveBeenCalledWith(5);
    expect(prompt).not.toHaveBeenCalled();
    expect(preflight).not.toHaveBeenCalled();
  });

  it('keeps the retry prompt when the tab\'s side panel is open', async () => {
    const { ProvingPark } = await import('./midnightProvingPark');
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u1', 'preimage', bytes('pre'));
    let calls = 0;
    const { deps } = fakeDeps({
      prove: async () => {
        calls += 1;
        if (calls === 1) throw new Error('down');
        return new Uint8Array([7]);
      },
    });
    const prompt = vi.fn(async (): Promise<'retry'> => 'retry');
    deps.park = new ProvingPark({ allowed: () => true, preflight: async () => true, prompt, isUnreachable: () => true, now: Date.now });
    deps.canPrompt = () => true;

    const reply = await runDappProvingProve(store, deps, { ...ctx, tabId: 5 }, { uploadId: 'u1', keyLocation: 'midnight/x' });

    expect(decodeBase64(reply.proof)).toEqual(new Uint8Array([7]));
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});

// ── The browser prover (isMidnightDappBrowserProvingEnabled) ────────────────

type BrowserOffer = { offered: boolean; threadedOffered: boolean; shieldedHosted: boolean };
type ProveImpl = (preimage: Uint8Array, keyLocation: string, binding?: bigint) => Promise<Uint8Array>;

/** A fake browser prover: records each provider made and the key material it was given. */
function fakeBrowser(opts: { offer?: Partial<BrowserOffer>; prove?: ProveImpl; check?: ledger.ProvingProvider['check'] } = {}) {
  const made: Array<{ origin: string; threaded: boolean; materials: Array<[string, Record<string, string | undefined> | undefined]> }> = [];
  const browser = {
    offered: vi.fn(async (): Promise<BrowserOffer> => ({ offered: true, threadedOffered: false, shieldedHosted: false, ...opts.offer })),
    makeProvider: vi.fn((origin: string, threaded: boolean): DappBrowserProvingProvider => {
      const record: (typeof made)[number] = { origin, threaded, materials: [] };
      made.push(record);
      return {
        setKeyMaterial: (keyLocation: string, m: DappKeyMaterial | undefined) => {
          record.materials.push([keyLocation, m && { ir: text(m.ir), proverKey: text(m.proverKey), verifierKey: text(m.verifierKey) }]);
        },
        check: opts.check ?? (async () => []),
        prove: opts.prove ?? (async () => bytes('browser-proof')),
      } as unknown as DappBrowserProvingProvider;
    }),
  };
  return { browser, made };
}

// The browser prover proves ledger 9 chains only (canProveOnDevice): Preview here.
const bLocalPref: ProofServerPreference = { ...localPref, localUrlLedger9: 'http://localhost:6301' };
const remotePrefB: ProofServerPreference = { ...bLocalPref, mode: 'remote' };
const bctx = { ...ctx, network: Network.PREVIEW, sdkNetworkId: 'preview', proofServer: bLocalPref };
const DEFAULT_URL = getMidnightEndpoints(Network.PREVIEW)!.defaultProofServerUrl;

function contractUpload(store: ProvingUploadStore, uploadId = 'u') {
  uploadPart(store, ORIGIN, uploadId, 'preimage', bytes('pre'));
  uploadPart(store, ORIGIN, uploadId, 'ir', bytes('IR'));
  uploadPart(store, ORIGIN, uploadId, 'proverKey', bytes('PK'));
  uploadPart(store, ORIGIN, uploadId, 'verifierKey', bytes('VK'));
}

describe('runDappProvingProve with the browser prover', () => {
  beforeEach(() => resetDappProvingHealthCacheForTests());

  it('flag off: proves on the server exactly as before and never checks health', async () => {
    const store = new ProvingUploadStore();
    contractUpload(store);
    const { deps, built } = fakeDeps();
    const { browser, made } = fakeBrowser({ offer: { offered: false } });
    const checkHealth = vi.fn(async () => false);
    deps.browser = browser;
    deps.checkHealth = checkHealth;

    await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB }, { uploadId: 'u', keyLocation: 'increment' });

    expect(built.map((b) => b.url)).toEqual([DEFAULT_URL]);
    expect(made).toEqual([]);
    expect(checkHealth).not.toHaveBeenCalled();
  });

  it('Gero Cloud with a healthy default server proves on that server', async () => {
    const store = new ProvingUploadStore();
    contractUpload(store);
    const { deps, built } = fakeDeps();
    const { browser, made } = fakeBrowser();
    deps.browser = browser;
    deps.checkHealth = vi.fn(async () => true);

    await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB }, { uploadId: 'u', keyLocation: 'increment' });

    expect(built.map((b) => b.url)).toEqual([DEFAULT_URL]);
    expect(made).toEqual([]);
  });

  it('Gero Cloud with no default server proves in the browser with the uploaded keys, then forgets them', async () => {
    const store = new ProvingUploadStore();
    contractUpload(store);
    const prove = vi.fn<ProveImpl>(async () => bytes('browser-proof'));
    const { deps, built } = fakeDeps();
    const { browser, made } = fakeBrowser({ offer: { threadedOffered: true }, prove });
    deps.browser = browser;
    deps.checkHealth = vi.fn(async () => false);

    const reply = await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB }, { uploadId: 'u', keyLocation: 'increment', overwriteBindingInput: '3' });

    expect(text(decodeBase64(reply.proof))).toBe('browser-proof');
    expect(built).toEqual([]);
    expect(made).toHaveLength(1);
    expect(made[0].origin).toBe(ORIGIN);
    expect(made[0].threaded).toBe(true);
    expect(made[0].materials).toEqual([
      ['increment', { ir: 'IR', proverKey: 'PK', verifierKey: 'VK' }],
      ['increment', undefined],
    ]);
    expect(text(prove.mock.calls[0][0])).toBe('pre');
    expect(prove.mock.calls[0][2]).toBe(3n);
  });

  it('makes a new browser provider for every request, never one per site', async () => {
    const store = new ProvingUploadStore();
    contractUpload(store, 'a');
    contractUpload(store, 'b');
    const { deps } = fakeDeps();
    const { browser, made } = fakeBrowser();
    deps.browser = browser;
    deps.checkHealth = vi.fn(async () => false);

    await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB }, { uploadId: 'a', keyLocation: 'increment' });
    await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB }, { uploadId: 'b', keyLocation: 'increment' });

    expect(made).toHaveLength(2);
  });

  it('checks the Gero Cloud default server once per network within the cache window', async () => {
    vi.useFakeTimers();
    try {
      const store = new ProvingUploadStore();
      const { deps } = fakeDeps();
      const { browser } = fakeBrowser();
      const checkHealth = vi.fn(async () => false);
      deps.browser = browser;
      deps.checkHealth = checkHealth;
      const prove = (id: string) => runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB }, { uploadId: id, keyLocation: 'midnight/dust/spend' });

      for (const id of ['a', 'b']) uploadPart(store, ORIGIN, id, 'preimage', bytes('pre'));
      await prove('a');
      await prove('b');
      expect(checkHealth).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(DAPP_PROVING_HEALTH_CACHE_MS + 1);
      uploadPart(store, ORIGIN, 'c', 'preimage', bytes('pre'));
      await prove('c');
      expect(checkHealth).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not reuse a cached answer after the user changes the proof-server mode', async () => {
    const store = new ProvingUploadStore();
    const { deps, built } = fakeDeps();
    const { browser, made } = fakeBrowser();
    deps.browser = browser;
    deps.checkHealth = vi.fn(async () => false);
    uploadPart(store, ORIGIN, 'a', 'preimage', bytes('pre'));
    uploadPart(store, ORIGIN, 'b', 'preimage', bytes('pre'));

    await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB }, { uploadId: 'a', keyLocation: 'midnight/dust/spend' });
    await runDappProvingProve(store, deps, bctx, { uploadId: 'b', keyLocation: 'midnight/dust/spend' });

    expect(made).toHaveLength(1);
    expect(built.map((b) => b.url)).toEqual(['http://localhost:6301']);
  });

  it('keeps a Zswap built-in on today\'s route when the shielded keys are not hosted', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    const { deps, built } = fakeDeps();
    const { browser, made } = fakeBrowser({ offer: { shieldedHosted: false } });
    const checkHealth = vi.fn(async () => false);
    deps.browser = browser;
    deps.checkHealth = checkHealth;

    await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB }, { uploadId: 'u', keyLocation: 'midnight/zswap/spend' });

    expect(made).toEqual([]);
    expect(built.map((b) => b.url)).toEqual([DEFAULT_URL]);
    expect(checkHealth).not.toHaveBeenCalled();
  });

  it('proves a Zswap built-in in the browser when the shielded keys are hosted', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    const { deps, built } = fakeDeps();
    const { browser, made } = fakeBrowser({ offer: { shieldedHosted: true } });
    deps.browser = browser;
    deps.checkHealth = vi.fn(async () => false);

    await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB }, { uploadId: 'u', keyLocation: 'midnight/zswap/spend' });

    expect(built).toEqual([]);
    expect(made).toHaveLength(1);
    // A built-in has no DApp key material.
    expect(made[0].materials).toEqual([]);
  });

  it('proves in the browser when the user chose it under This computer, with no health check', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    const { deps, built } = fakeDeps();
    const { browser, made } = fakeBrowser({ offer: { threadedOffered: true } });
    const checkHealth = vi.fn(async () => true);
    deps.browser = browser;
    deps.checkHealth = checkHealth;

    await runDappProvingProve(store, deps, { ...bctx, proofServer: { ...bLocalPref, localEngine: 'browser' } }, { uploadId: 'u', keyLocation: 'midnight/dust/spend' });

    expect(built).toEqual([]);
    expect(made).toHaveLength(1);
    expect(checkHealth).not.toHaveBeenCalled();
  });

  it.each(['too-large', 'unsupported-format', 'missing-keys', 'failed'] as const)('a %s failure fails at once, with no prompt', async (kind) => {
    const { ProvingPark } = await import('./midnightProvingPark');
    const store = new ProvingUploadStore();
    contractUpload(store);
    const { deps } = fakeDeps();
    const { browser } = fakeBrowser({ prove: async () => { throw new DappBrowserProvingError(kind, `In-browser proving failed: ${kind}`); } });
    deps.browser = browser;
    deps.checkHealth = vi.fn(async () => false);
    const prompt = vi.fn(async (): Promise<'retry'> => 'retry');
    deps.park = new ProvingPark({ allowed: () => true, preflight: async () => true, prompt, isUnreachable: (e) => isParkableDappProvingError(e, () => false), now: Date.now });

    const err = await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB, tabId: 5 }, { uploadId: 'u', keyLocation: 'increment' }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(DappProvingFailedError);
    expect((err as Error).message).toMatch(/could not make the proof in this browser/);
    expect((err as Error).message).not.toContain('http');
    expect(prompt).not.toHaveBeenCalled();
  });

  it('a job dropped because its site disconnected fails at once, wipes the upload and is no proof-server failure', async () => {
    const { ProvingPark } = await import('./midnightProvingPark');
    const store = new ProvingUploadStore();
    contractUpload(store);
    const seen: Uint8Array[] = [];
    const { deps } = fakeDeps();
    const { browser, made } = fakeBrowser({
      prove: async (preimage) => {
        seen.push(preimage);
        throw new DappBrowserProvingError('disconnected', 'In-browser proving stopped: the site disconnected');
      },
    });
    deps.browser = browser;
    deps.checkHealth = vi.fn(async () => false);
    const prompt = vi.fn(async (): Promise<'retry'> => 'retry');
    deps.park = new ProvingPark({ allowed: () => true, preflight: async () => true, prompt, isUnreachable: (e) => isParkableDappProvingError(e, () => false), now: Date.now });

    const err = await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB, tabId: 5 }, { uploadId: 'u', keyLocation: 'increment' }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(DappProvingFailedError);
    expect(dappProvingErrorCode(err)).toBe(MidnightErrorCode.InternalError);
    expect((err as Error).message).toMatch(/the site disconnected/);
    expect(prompt).not.toHaveBeenCalled();
    expect(made).toHaveLength(1);
    // The runner's own wipe ran on this rejection.
    expect(Array.from(seen[0]).every((b) => b === 0)).toBe(true);
    expect(dappProvingFailureReason(err)).toBe('other');
  });

  it('a crashed job of a site that lost access is not parked and fails as disconnected', async () => {
    const { ProvingPark } = await import('./midnightProvingPark');
    const store = new ProvingUploadStore();
    contractUpload(store);
    const { deps } = fakeDeps();
    const { browser } = fakeBrowser({ prove: async () => { throw new DappBrowserProvingError('crashed', 'In-browser proving stopped: missing job'); } });
    deps.browser = browser;
    deps.checkHealth = vi.fn(async () => false);
    const prompt = vi.fn(async (): Promise<'retry'> => 'retry');
    deps.park = new ProvingPark({
      allowed: () => false, preflight: async () => true, prompt, isUnreachable: (e) => isParkableDappProvingError(e, () => false), now: Date.now,
    });

    const err = await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB, tabId: 5 }, { uploadId: 'u', keyLocation: 'increment' }).catch((e: unknown) => e);

    expect(prompt).not.toHaveBeenCalled();
    expect(err).toBeInstanceOf(DappProvingFailedError);
    expect((err as DappProvingFailedError).siteDisconnected).toBe(true);
    expect(dappProvingFailureReason(err)).toBe('other');
  });

  it.each(['timeout', 'crashed'] as const)('a %s parks, and the retry resolves the target again from the new preference', async (kind) => {
    const { ProvingPark } = await import('./midnightProvingPark');
    const store = new ProvingUploadStore();
    contractUpload(store);
    const { deps, built } = fakeDeps();
    const { browser, made } = fakeBrowser({ prove: async () => { throw new DappBrowserProvingError(kind, 'In-browser proving took too long'); } });
    deps.browser = browser;
    deps.checkHealth = vi.fn(async () => false);
    const live = { ...bctx, proofServer: remotePrefB, tabId: 5 };
    const prompts: Array<{ source: string; url: string }> = [];
    deps.park = new ProvingPark({ allowed: () => true,
      preflight: async () => true,
      // The user switches to a local proof server while the prompt is up.
      prompt: async (_c, payload) => { prompts.push({ source: payload.source, url: payload.url }); live.proofServer = bLocalPref; return 'retry'; },
      isUnreachable: (e) => isParkableDappProvingError(e, () => false),
      now: Date.now,
    });

    await runDappProvingProve(store, deps, live, { uploadId: 'u', keyLocation: 'increment' });

    expect(prompts).toEqual([{ source: 'browser', url: '' }]);
    expect(made).toHaveLength(1);
    expect(made[0].materials.at(-1)).toEqual(['increment', undefined]);
    expect(built.map((b) => b.url)).toEqual(['http://localhost:6301']);
    const material = await built[0].options!.resolveKeyMaterial!('increment');
    expect(text(material?.proverKey)).toBe('PK');
  });

  it('a retry in the browser makes a new provider with the keys again, so the proof is staged afresh', async () => {
    // The DApp worker deletes a staged job when it takes it, so a retry must
    // never reuse the first attempt's job: each attempt gets its own provider.
    const { ProvingPark } = await import('./midnightProvingPark');
    const store = new ProvingUploadStore();
    contractUpload(store);
    const { deps, built } = fakeDeps();
    let calls = 0;
    const prove = vi.fn<ProveImpl>(async () => {
      calls += 1;
      if (calls === 1) throw new DappBrowserProvingError('timeout', 'In-browser proving took too long');
      return bytes('second-proof');
    });
    const { browser, made } = fakeBrowser({ prove });
    deps.browser = browser;
    deps.checkHealth = vi.fn(async () => false);
    const prompt = vi.fn(async (): Promise<'retry'> => 'retry');
    deps.park = new ProvingPark({ allowed: () => true, preflight: async () => true, prompt, isUnreachable: (e) => isParkableDappProvingError(e, () => false), now: Date.now });

    const reply = await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB, tabId: 5 }, { uploadId: 'u', keyLocation: 'increment' });

    expect(text(decodeBase64(reply.proof))).toBe('second-proof');
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(built).toEqual([]);
    expect(made).toHaveLength(2);
    for (const provider of made) {
      expect(provider.materials).toEqual([
        ['increment', { ir: 'IR', proverKey: 'PK', verifierKey: 'VK' }],
        ['increment', undefined],
      ]);
    }
  });

  it('a retry on Gero Cloud asks the default server again instead of trusting the cached answer', async () => {
    const { ProvingPark } = await import('./midnightProvingPark');
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    const { deps, built } = fakeDeps();
    const { browser } = fakeBrowser({ prove: async () => { throw new DappBrowserProvingError('crashed', 'In-browser proving stopped: released'); } });
    const answers = [false, true];
    deps.browser = browser;
    deps.checkHealth = vi.fn(async () => answers.shift() ?? true);
    deps.park = new ProvingPark({ allowed: () => true,
      preflight: async () => true,
      prompt: async () => 'retry',
      isUnreachable: (e) => isParkableDappProvingError(e, () => false),
      now: Date.now,
    });

    await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB, tabId: 5 }, { uploadId: 'u', keyLocation: 'midnight/dust/spend' });

    expect(deps.checkHealth).toHaveBeenCalledTimes(2);
    expect(built.map((b) => b.url)).toEqual([DEFAULT_URL]);
  });
});

describe('runDappProvingCheck with the browser prover', () => {
  beforeEach(() => resetDappProvingHealthCacheForTests());

  it('hands the ZKIR alone to the browser provider', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    uploadPart(store, ORIGIN, 'u', 'ir', bytes('IR'));
    const { deps } = fakeDeps();
    const { browser, made } = fakeBrowser({ check: async () => [1n, undefined] });
    deps.browser = browser;
    deps.checkHealth = vi.fn(async () => false);

    const reply = await runDappProvingCheck(store, deps, { ...bctx, proofServer: remotePrefB }, { uploadId: 'u', keyLocation: 'increment' });

    expect(reply.result).toEqual(['1', null]);
    expect(made[0].materials).toEqual([
      ['increment', { ir: 'IR', proverKey: undefined, verifierKey: undefined }],
      ['increment', undefined],
    ]);
  });
});

describe('isParkableDappProvingError', () => {
  it('parks an unreachable server and a browser prover that timed out or stopped, nothing else', () => {
    const server = new Error('network');
    const isNetwork = (e: unknown) => e === server;
    expect(isParkableDappProvingError(server, isNetwork)).toBe(true);
    expect(isParkableDappProvingError(new DappBrowserProvingError('timeout', 'x'), isNetwork)).toBe(true);
    expect(isParkableDappProvingError(new DappBrowserProvingError('crashed', 'x'), isNetwork)).toBe(true);
    for (const kind of ['too-large', 'unsupported-format', 'missing-keys', 'missing-job', 'failed', 'disconnected'] as const) {
      expect(isParkableDappProvingError(new DappBrowserProvingError(kind, 'x'), isNetwork)).toBe(false);
    }
    expect(isParkableDappProvingError(new Error('HTTP 400'), isNetwork)).toBe(false);
  });
});

describe('preflightDappProving with the browser prover', () => {
  beforeEach(() => resetDappProvingHealthCacheForTests());

  it('on Gero Cloud, a default server that does not answer gives way to the browser when it is offered', async () => {
    const { browser } = fakeBrowser();
    await expect(preflightDappProving({ ...bctx, proofServer: remotePrefB }, { checkHealth: async () => false, browser })).resolves.toBe('browser');
  });

  it('still throws when the browser is not offered', async () => {
    const { browser } = fakeBrowser({ offer: { offered: false } });
    await expect(preflightDappProving({ ...bctx, proofServer: remotePrefB }, { checkHealth: async () => false, browser }))
      .rejects.toBeInstanceOf(DappProvingUnavailableError);
  });

  it('keeps the default server when it answers', async () => {
    const { browser } = fakeBrowser();
    await expect(preflightDappProving({ ...bctx, proofServer: remotePrefB }, { checkHealth: async () => true, browser })).resolves.toBe('default');
  });

  it('shares its answer with the proofs that follow, so a transaction checks once', async () => {
    const store = new ProvingUploadStore();
    uploadPart(store, ORIGIN, 'u', 'preimage', bytes('pre'));
    const { deps } = fakeDeps();
    const { browser, made } = fakeBrowser();
    const checkHealth = vi.fn(async () => false);
    deps.browser = browser;
    deps.checkHealth = checkHealth;

    await preflightDappProving({ ...bctx, proofServer: remotePrefB }, { checkHealth, browser });
    await runDappProvingProve(store, deps, { ...bctx, proofServer: remotePrefB }, { uploadId: 'u', keyLocation: 'midnight/dust/spend' });

    expect(checkHealth).toHaveBeenCalledTimes(1);
    expect(made).toHaveLength(1);
  });
});

describe('dappProvingFailureReason', () => {
  it('names a proving failure a proof-server failure, a dropped site\'s job and anything else other', () => {
    expect(dappProvingFailureReason(new DappProvingFailedError('x'))).toBe('proof-server');
    expect(dappProvingFailureReason(new DappProvingFailedError('x', { siteDisconnected: true }))).toBe('other');
    expect(dappProvingFailureReason(new ProvingUploadError('x'))).toBe('other');
    expect(dappProvingFailureReason(new Error('x'))).toBe('other');
  });
});

describe('dappProvingFailure', () => {
  it('a site that still has access gets the failure as before', () => {
    expect(dappProvingFailure(new DappProvingFailedError('x'), true)).toEqual({ code: MidnightErrorCode.InternalError, activity: 'proof-server' });
    expect(dappProvingFailure(new ProvingUploadError('x'), true)).toEqual({ code: MidnightErrorCode.InvalidRequest, activity: 'other' });
  });

  it('a site that lost access gets the gate\'s Disconnected answer, whatever failed, and no proof-server failure', () => {
    for (const error of [new DappProvingFailedError('x'), new DappProvingFailedError('x', { siteDisconnected: true }), new Error('boom')]) {
      expect(dappProvingFailure(error, false)).toEqual({
        code: MidnightErrorCode.Disconnected, activity: 'other', message: DAPP_PROVING_NOT_CONNECTED,
      });
    }
    expect(DAPP_PROVING_NOT_CONNECTED).toBe('Not connected. Call connect() first');
  });
});
