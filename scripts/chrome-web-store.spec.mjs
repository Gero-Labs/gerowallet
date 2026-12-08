import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
// The test config resolves node:crypto to a browser polyfill. The workflow runs this
// script on Node itself, so test it against Node's own crypto.
vi.mock('node:crypto', async () => (await import('node:module')).createRequire(import.meta.url)('node:crypto'));
const { createVerify, generateKeyPairSync } = createRequire(import.meta.url)('node:crypto');
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { extensionIdForKey, inspectReleaseArtifact } from './check-release-artifact.mjs';
import { browserFiles, ownershipFixture } from './ownership-package.fixture.mjs';
import {
  API_ROOT, SCOPE, TOKEN_URI, accessToken, checkBeforeUpload, checkE2eQualification, checkOldPackage, checkUpgradeRehearsal, compareVersions, recoveryVersion, upgradeRehearsalTests,
  extensionIdForPublicKey, preflightStore, releaseToStore, storeClient, verifyStoreCandidate,
} from './chrome-web-store.mjs';

const KEY = Buffer.from('synthetic-public-manifest-key').toString('base64');
const ITEM = extensionIdForKey(KEY);
const PEM = `-----BEGIN PUBLIC KEY-----\n${KEY.match(/.{1,16}/g).join('\n')}\n-----END PUBLIC KEY-----\n`;
const TOKEN = 'ya29.synthetic-access-token';

const reply = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });

/** A fake store: records every request and answers from per-endpoint queues. */
const inReview = crxVersion => ({ submittedItemRevisionStatus: { state: 'PENDING_REVIEW', distributionChannels: [{ crxVersion, deployPercentage: 100 }] } });

/**
 * `polls` are the fetchStatus answers in order (then `status`), until publish is called; after it
 * `afterPublish` are (then `submitted`, by default this release's version in review).
 */
function fakeStore({ status = {}, upload = { uploadState: 'SUCCEEDED', crxVersion: '2.8.0' }, publish = { state: 'PENDING_REVIEW' }, polls = [], submitted = inReview('2.8.0'), afterPublish = [] } = {}) {
  const calls = [];
  let published = false;
  const fetch = vi.fn(async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (url.endsWith(':fetchStatus') && published) return reply(200, afterPublish.length ? afterPublish.shift() : submitted);
    if (url.endsWith(':fetchStatus')) return reply(200, polls.length ? polls.shift() : status);
    if (url.endsWith(':upload')) return reply(200, upload);
    if (url.endsWith(':publish')) { published = true; return reply(200, publish); }
    return reply(404, { error: { message: 'unexpected endpoint' } });
  });
  return { calls, client: storeClient({ publisherId: 'publisher-1', itemId: ITEM, token: TOKEN, fetch }) };
}

describe('compareVersions', () => {
  it('orders Chrome versions numerically, missing parts as zero', () => {
    expect(compareVersions('2.8.0', '2.7.2')).toBe(1);
    expect(compareVersions('2.10.0', '2.9.9')).toBe(1);
    expect(compareVersions('2.8', '2.8.0.0')).toBe(0);
    expect(compareVersions('2.7.2', '2.8.0')).toBe(-1);
  });
});

describe('extensionIdForPublicKey', () => {
  it('accepts the store key as PEM or bare base64', () => {
    expect(extensionIdForPublicKey(PEM)).toBe(ITEM);
    expect(extensionIdForPublicKey(KEY)).toBe(ITEM);
  });
});

describe('accessToken', () => {
  it('returns a token from Workload Identity Federation as is, without calling Google', async () => {
    const fetch = vi.fn();
    expect(await accessToken({ accessToken: TOKEN }, { fetch })).toBe(TOKEN);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('prefers that token over a service account key and a refresh token', async () => {
    const fetch = vi.fn(async () => reply(200, { access_token: 'ya29.other-token' }));
    const credentials = {
      accessToken: TOKEN,
      serviceAccountJson: JSON.stringify({ client_email: 'release@gero.iam.gserviceaccount.com', private_key: 'not-used' }),
      clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh',
    };
    expect(await accessToken(credentials, { fetch })).toBe(TOKEN);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('falls back to the other credentials when the federation step was skipped', async () => {
    const fetch = vi.fn(async () => reply(200, { access_token: TOKEN }));
    expect(await accessToken({ accessToken: '', clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh' }, { fetch })).toBe(TOKEN);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe(TOKEN_URI);
  });

  it('exchanges a refresh token', async () => {
    const fetch = vi.fn(async () => reply(200, { access_token: TOKEN }));
    expect(await accessToken({ clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh' }, { fetch })).toBe(TOKEN);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(TOKEN_URI);
    expect(Object.fromEntries(init.body)).toEqual({ grant_type: 'refresh_token', client_id: 'id', client_secret: 'secret', refresh_token: 'refresh' });
  });

  it('signs a service account assertion for the store scope', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const account = { client_email: 'release@gero.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
    const fetch = vi.fn(async () => reply(200, { access_token: TOKEN }));
    await accessToken({ serviceAccountJson: JSON.stringify(account) }, { fetch, now: () => 1_700_000_000_000 });

    const form = Object.fromEntries(fetch.mock.calls[0][1].body);
    expect(form.grant_type).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [header, claims, signature] = form.assertion.split('.');
    expect(JSON.parse(Buffer.from(claims.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString())).toEqual({
      iss: account.client_email, scope: SCOPE, aud: TOKEN_URI, iat: 1_700_000_000, exp: 1_700_003_600,
    });
    expect(createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, signature, 'base64url')).toBe(true);
  });

  it('names the failure without echoing the credentials', async () => {
    const fetch = vi.fn(async () => reply(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }));
    const failure = accessToken({ clientId: 'id', clientSecret: 'top-secret', refreshToken: 'refresh-secret' }, { fetch });
    await expect(failure).rejects.toThrow('HTTP 400 (invalid_grant: Token has been expired or revoked.)');
    await failure.catch(error => {
      expect(error.message).not.toContain('top-secret');
      expect(error.message).not.toContain('refresh-secret');
    });
  });

  it('refuses incomplete credentials before calling Google', async () => {
    const fetch = vi.fn();
    const failure = accessToken({ clientId: 'id', refreshToken: 'refresh' }, { fetch });
    await expect(failure).rejects.toThrow('CWS_CLIENT_SECRET');
    await expect(failure).rejects.toThrow(/^No store credentials\. Set the CWS_WIF_PROVIDER and CWS_WIF_SERVICE_ACCOUNT variables/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('storeClient', () => {
  it.each([
    ['a publisher ID that changes the path', { publisherId: '../other', itemId: ITEM }],
    ['an item ID that is not an extension ID', { publisherId: 'publisher-1', itemId: 'not-an-id' }],
  ])('rejects %s', (_name, ids) => {
    expect(() => storeClient({ ...ids, token: TOKEN, fetch: vi.fn() })).toThrow();
  });

  it('reports the store error without the access token', async () => {
    const fetch = vi.fn(async () => reply(403, { error: { message: 'The caller does not have permission' } }));
    const failure = storeClient({ publisherId: 'publisher-1', itemId: ITEM, token: TOKEN, fetch }).status();
    await expect(failure).rejects.toThrow('Chrome Web Store status check failed: HTTP 403: The caller does not have permission');
    await failure.catch(error => expect(error.message).not.toContain(TOKEN));
  });
});

describe('checkBeforeUpload', () => {
  const version = '2.8.0';
  const published = crxVersion => ({ publishedItemRevisionStatus: { state: 'PUBLISHED', distributionChannels: [{ crxVersion, deployPercentage: 100 }] } });

  it('passes a newer version over a published item whose key is ours', () => {
    expect(checkBeforeUpload({ publicKey: PEM, ...published('2.7.2') }, { itemId: ITEM, version })).toEqual([]);
  });

  it.each([
    ['a taken-down item', { takenDown: true }, 'taken this item down'],
    ["another extension's key", { publicKey: Buffer.from('other-key').toString('base64') }, 'public key'],
    ['a version already in review', { submittedItemRevisionStatus: { state: 'PENDING_REVIEW' } }, 'in review'],
    ['an approved version waiting to be published', { submittedItemRevisionStatus: { state: 'STAGED' } }, 'waiting to be published'],
    ['the same version already published', published('2.8.0'), 'must be higher'],
    ['a newer version already published', published('2.9.0'), 'must be higher'],
  ])('refuses %s', (_name, status, reason) => {
    expect(checkBeforeUpload(status, { itemId: ITEM, version }).join('\n')).toContain(reason);
  });
});

describe('releaseToStore', () => {
  const zip = Buffer.from('PK synthetic zip');
  const release = (client, overrides = {}) => releaseToStore({
    client, zip, itemId: ITEM, version: '2.8.0', submission: 'staged', sleep: async () => {}, ...overrides,
  });

  it('uploads the exact bytes, then submits for a staged publish', async () => {
    const { calls, client } = fakeStore({ publish: { state: 'PENDING_REVIEW' } });
    const result = await release(client);

    expect(calls.map(call => call.url)).toEqual([
      `${API_ROOT}/v2/publishers/publisher-1/items/${ITEM}:fetchStatus`,
      `${API_ROOT}/upload/v2/publishers/publisher-1/items/${ITEM}:upload`,
      `${API_ROOT}/v2/publishers/publisher-1/items/${ITEM}:publish`,
      `${API_ROOT}/v2/publishers/publisher-1/items/${ITEM}:fetchStatus`,
    ]);
    expect(calls[1].body).toBe(zip);
    expect(calls[1].headers).toMatchObject({ Authorization: `Bearer ${TOKEN}`, 'X-Goog-Upload-Protocol': 'raw' });
    expect(JSON.parse(calls[2].body)).toEqual({ publishType: 'STAGED_PUBLISH' });
    expect(result).toMatchObject({ submission: 'staged', upload: { uploadState: 'SUCCEEDED', crxVersion: '2.8.0', answered: 'SUCCEEDED' }, submissionState: 'PENDING_REVIEW' });
  });

  it('publishes on approval by default, to everyone when no percentage is given', async () => {
    const { calls, client } = fakeStore();
    await release(client, { submission: 'publish' });
    expect(JSON.parse(calls[2].body)).toEqual({ publishType: 'DEFAULT_PUBLISH' });
  });

  it('publishes on approval, to a percentage when one is given', async () => {
    const { calls, client } = fakeStore();
    await release(client, { submission: 'publish', deployPercentage: 10 });
    expect(JSON.parse(calls[2].body)).toEqual({ publishType: 'DEFAULT_PUBLISH', deployInfos: [{ deployPercentage: 10 }] });
  });

  it('leaves an upload-only release as a draft', async () => {
    const { calls, client } = fakeStore();
    const result = await release(client, { submission: 'upload-only' });
    expect(calls.some(call => call.url.endsWith(':publish'))).toBe(false);
    expect(result.submissionState).toBeNull();
  });

  it('waits for an upload the store is still processing', async () => {
    const { calls, client } = fakeStore({
      upload: { uploadState: 'IN_PROGRESS', crxVersion: '2.8.0' },
      polls: [{}, { lastAsyncUploadState: 'IN_PROGRESS' }, { lastAsyncUploadState: 'SUCCEEDED' }],
    });
    const result = await release(client);
    expect(result.upload.uploadState).toBe('SUCCEEDED');
    expect(calls.filter(call => call.url.endsWith(':publish'))).toHaveLength(1);
  });

  it('gives up on an upload that never finishes, without submitting', async () => {
    const { calls, client } = fakeStore({ upload: { uploadState: 'IN_PROGRESS' }, status: { lastAsyncUploadState: 'IN_PROGRESS' } });
    await expect(release(client, { pollMs: 1, timeoutMs: 3 })).rejects.toThrow('still processing');
    expect(calls.some(call => call.url.endsWith(':publish'))).toBe(false);
  });

  it.each([
    ['a failed upload', { uploadState: 'FAILED' }, 'did not accept the upload (FAILED)'],
    ['a package the store reads as another version', { uploadState: 'SUCCEEDED', crxVersion: '2.7.9' }, 'read version 2.7.9'],
  ])('stops at %s', async (_name, upload, reason) => {
    const { calls, client } = fakeStore({ upload });
    await expect(release(client)).rejects.toThrow(reason);
    expect(calls.some(call => call.url.endsWith(':publish'))).toBe(false);
  });

  it('uploads nothing when the item is not ready for this version', async () => {
    const { calls, client } = fakeStore({ status: { submittedItemRevisionStatus: { state: 'PENDING_REVIEW' } } });
    await expect(release(client)).rejects.toThrow('in review');
    expect(calls).toHaveLength(1);
  });

  // lastAsyncUploadState keeps the result of the upload before this one.
  describe('after an earlier upload that succeeded', () => {
    const earlier = { lastAsyncUploadState: 'SUCCEEDED' };
    const stillReading = { uploadState: 'IN_PROGRESS' };
    const statusCallsBeforePublish = calls => calls.findIndex(call => call.url.endsWith(':publish')) - 1;

    it('does not take the earlier result for this upload', async () => {
      const { calls, client } = fakeStore({
        upload: stillReading,
        polls: [earlier, earlier, { lastAsyncUploadState: 'IN_PROGRESS' }, { lastAsyncUploadState: 'IN_PROGRESS' }, { lastAsyncUploadState: 'SUCCEEDED' }],
      });
      const result = await release(client);
      // Before the upload, the stale answer, two in progress, then this upload's own.
      expect(statusCallsBeforePublish(calls)).toBe(5);
      expect(result.upload).toEqual({ uploadState: 'SUCCEEDED', crxVersion: null, answered: 'IN_PROGRESS' });
    });

    it('lets an unchanged result stand for the settle time before it counts', async () => {
      const { calls, client } = fakeStore({ upload: stillReading, status: earlier });
      await release(client, { pollMs: 1, settleMs: 6 });
      // One before the upload, then six polls a millisecond apart.
      expect(statusCallsBeforePublish(calls)).toBe(7);
    });

    it('takes a result that changed as this upload\'s', async () => {
      const { calls, client } = fakeStore({ upload: stillReading, polls: [earlier, { lastAsyncUploadState: 'FAILED' }] });
      await expect(release(client)).rejects.toThrow('did not accept the upload (FAILED)');
      expect(calls.some(call => call.url.endsWith(':publish'))).toBe(false);
    });

    // An upload-only release has no submission to check, so the store's last word on the upload
    // is the check: the unchanged result that stood for the settle time can still be the earlier one.
    it('fails an upload-only release when the store then reports the upload as failed', async () => {
      const { calls, client } = fakeStore({ upload: stillReading, polls: [earlier, earlier, earlier], status: { lastAsyncUploadState: 'FAILED' } });
      const failure = await release(client, { submission: 'upload-only', pollMs: 1, settleMs: 2 }).catch(error => error);
      expect(failure.message).toContain('reported the upload as FAILED');
      expect(failure.evidence).toMatchObject({
        submission: 'upload-only', upload: { uploadState: 'SUCCEEDED', answered: 'IN_PROGRESS' }, submissionState: null,
        before: { lastAsyncUploadState: 'SUCCEEDED' }, after: { lastAsyncUploadState: 'FAILED' },
      });
      expect(calls.some(call => call.url.endsWith(':publish'))).toBe(false);
    });
  });

  it('does not read an earlier failure into an upload the store answered at once', async () => {
    // The upload call itself said SUCCEEDED, so lastAsyncUploadState is an earlier upload's.
    const { client } = fakeStore({ status: { lastAsyncUploadState: 'FAILED' } });
    await expect(release(client, { submission: 'upload-only' })).resolves.toMatchObject({ submissionState: null });
  });

  it('keeps asking while the store has no state for the upload yet', async () => {
    const { calls, client } = fakeStore({
      upload: { uploadState: 'IN_PROGRESS' },
      polls: [{}, {}, { lastAsyncUploadState: 'NOT_FOUND' }, { lastAsyncUploadState: 'IN_PROGRESS' }, { lastAsyncUploadState: 'SUCCEEDED' }],
    });
    const result = await release(client);
    expect(result.upload.uploadState).toBe('SUCCEEDED');
    expect(calls.filter(call => call.url.endsWith(':publish'))).toHaveLength(1);
  });

  describe('what the store put in review', () => {
    // 2.8.2, 8 Dec 2026: the upload was still being read, the earlier SUCCEEDED was all the store
    // showed, and publish submitted the draft it still held. The run printed OK.
    it('fails when the store submitted the draft from before this upload', async () => {
      const { client } = fakeStore({
        status: { lastAsyncUploadState: 'SUCCEEDED', publishedItemRevisionStatus: { state: 'PUBLISHED', distributionChannels: [{ crxVersion: '2.7.2', deployPercentage: 100 }] } },
        upload: { uploadState: 'IN_PROGRESS' },
        submitted: { lastAsyncUploadState: 'SUCCEEDED', ...inReview('2.7.2') },
      });
      const failure = await release(client, { pollMs: 1, settleMs: 2, confirmMs: 3 }).catch(error => error);
      expect(failure.message).toContain('The store put 2.7.2 in review, not 2.8.0');
      // The failure keeps what the store answered, for the run's evidence.
      expect(failure.evidence).toMatchObject({
        version: '2.8.0', upload: { uploadState: 'SUCCEEDED', crxVersion: null, answered: 'IN_PROGRESS' }, submissionState: 'PENDING_REVIEW',
        before: { lastAsyncUploadState: 'SUCCEEDED' },
        after: { submitted: { state: 'PENDING_REVIEW', channels: [{ crxVersion: '2.7.2', deployPercentage: 100 }] } },
      });
    });

    it('does not take another version right after publish for the answer', async () => {
      // The status lags: it still lists the earlier submission, then this one.
      const { calls, client } = fakeStore({ afterPublish: [inReview('2.7.2'), inReview('2.7.2')] });
      const result = await release(client);
      expect(calls.filter(call => call.url.endsWith(':fetchStatus'))).toHaveLength(4);
      expect(result.after.submitted.channels).toEqual([{ crxVersion: '2.8.0', deployPercentage: 100 }]);
    });

    it('does not call an earlier submission that was rejected a review', async () => {
      const rejected = { submittedItemRevisionStatus: { state: 'REJECTED', distributionChannels: [{ crxVersion: '2.7.2', deployPercentage: 100 }] } };
      const { client } = fakeStore({ submitted: rejected });
      const failure = await release(client, { pollMs: 1, confirmMs: 3 }).catch(error => error);
      expect(failure.message).toContain('shows no submission of 2.8.0');
      expect(failure.message).not.toContain('in review, not');
    });

    // The store lists a revision with its state. This version listed as rejected or cancelled is
    // not in review, whatever the publish call answered.
    const listedAs = state => ({ submittedItemRevisionStatus: { state, distributionChannels: [{ crxVersion: '2.8.0', deployPercentage: 100 }] } });

    it.each(['REJECTED', 'CANCELLED'])('does not take this version listed as %s for a submission', async state => {
      const { client } = fakeStore({ submitted: listedAs(state) });
      const failure = await release(client, { pollMs: 1, confirmMs: 3 }).catch(error => error);
      expect(failure.message).toContain(`The store lists 2.8.0 as ${state}`);
      expect(failure.evidence).toMatchObject({ after: { submitted: { state, channels: [{ crxVersion: '2.8.0', deployPercentage: 100 }] } } });
    });

    it('keeps waiting while this version is still listed as cancelled from an earlier try', async () => {
      const { calls, client } = fakeStore({ afterPublish: [listedAs('CANCELLED'), listedAs('CANCELLED')] });
      const result = await release(client);
      expect(calls.filter(call => call.url.endsWith(':fetchStatus'))).toHaveLength(4);
      expect(result.after.submitted.state).toBe('PENDING_REVIEW');
    });

    it('accepts this version approved and waiting to be published', async () => {
      const { client } = fakeStore({ submitted: listedAs('STAGED') });
      await expect(release(client)).resolves.toMatchObject({ after: { submitted: { state: 'STAGED' } } });
    });

    it('waits for the submission to show', async () => {
      const { calls, client } = fakeStore({ afterPublish: [{}, {}] });
      const result = await release(client);
      expect(calls.filter(call => call.url.endsWith(':fetchStatus'))).toHaveLength(4);
      expect(result.after.submitted).toEqual({ state: 'PENDING_REVIEW', channels: [{ crxVersion: '2.8.0', deployPercentage: 100 }] });
    });

    it('fails when no submission of this version ever shows', async () => {
      const { client } = fakeStore({ submitted: {} });
      await expect(release(client, { pollMs: 1, confirmMs: 3 })).rejects.toThrow('shows no submission of 2.8.0');
    });

    it('accepts a version the store published without a review', async () => {
      const { client } = fakeStore({ submitted: { publishedItemRevisionStatus: { state: 'PUBLISHED', distributionChannels: [{ crxVersion: '2.8.0', deployPercentage: 100 }] } } });
      await expect(release(client, { submission: 'publish' })).resolves.toMatchObject({ version: '2.8.0' });
    });

    it('does not ask about a draft that was only uploaded', async () => {
      const { calls, client } = fakeStore({ submitted: inReview('2.7.2') });
      await expect(release(client, { submission: 'upload-only' })).resolves.toMatchObject({ submissionState: null });
      expect(calls.filter(call => call.url.endsWith(':fetchStatus'))).toHaveLength(2);
    });
  });
});

describe('preflightStore', () => {
  it('reads the status only, for an item that takes signed CRX uploads', async () => {
    const { calls, client } = fakeStore({ status: { publicKey: PEM, publishedItemRevisionStatus: { state: 'PUBLISHED', distributionChannels: [{ crxVersion: '2.7.2' }] } } });
    const result = await preflightStore({ client, itemId: ITEM, version: '2.8.0' });
    expect(calls.map(call => call.url)).toEqual([`${API_ROOT}/v2/publishers/publisher-1/items/${ITEM}:fetchStatus`]);
    expect(result).toMatchObject({ itemId: ITEM, version: '2.8.0', signedUpload: true, before: { published: { state: 'PUBLISHED' } } });
  });

  it('stops for the same reasons as a release', async () => {
    const { calls, client } = fakeStore({ status: { submittedItemRevisionStatus: { state: 'PENDING_REVIEW' } } });
    await expect(preflightStore({ client, itemId: ITEM, version: '2.8.0' })).rejects.toThrow('in review');
    expect(calls.some(call => !call.url.endsWith(':fetchStatus'))).toBe(false);
  });
});

describe('verifyStoreCandidate', () => {
  let root;
  const SHA = 'a'.repeat(40);
  const LOCK = 'b'.repeat(64);
  const write = (base, name, contents) => { mkdirSync(dirname(join(base, name)), { recursive: true }); writeFileSync(join(base, name), contents); };
  const extension = () => join(root, 'candidate', 'extension');
  const unzipped = () => join(root, 'unzipped');
  const record = changes => {
    const report = inspectReleaseArtifact(extension(), { expectedVersion: '2.8.0', expectedId: ITEM });
    write(join(root, 'candidate'), 'release-evidence/artifact.json', JSON.stringify({
      ...report, packageLockSha256: LOCK, sourceSha: SHA, channel: 'production', ...changes,
    }));
  };
  const verify = overrides => verifyStoreCandidate({
    candidateDir: join(root, 'candidate'), unzippedDir: unzipped(), version: '2.8.0', channel: 'production',
    sourceSha: SHA, packageLockSha256: LOCK, ...overrides,
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gero-store-'));
    write(extension(), 'manifest.json', JSON.stringify({
      manifest_version: 3, version: '2.8.0', key: KEY,
      background: { service_worker: 'background/index.js' },
      options_page: 'index.html', side_panel: { default_path: 'sidepanel/index.html' },
      optional_permissions: ['nativeMessaging'],
      content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; form-action 'none'; base-uri 'none';" },
    }));
    for (const file of browserFiles) write(extension(), 'ownership/' + file, ownershipFixture(file));
    write(extension(), 'background/index.js', 'export {};');
    write(extension(), 'assets/crypto.wasm', Buffer.from([0, 97, 115, 109]));
    write(extension(), 'index.html', '<p>dashboard</p>');
    write(extension(), 'sidepanel/index.html', '<p>side panel</p>');
    record();
    cpSync(extension(), unzipped(), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('rejects a ZIP that lost the parallel CPU runtime', () => {
    rmSync(join(unzipped(), 'ownership/runtime/msmworker.wasm'));
    expect(verify().problems.join('\n')).toContain('ZIP: Missing or empty ownership asset: ownership/runtime/msmworker.wasm');
  });

  it('rejects a stale GPU bridge and a replaced CPU guard even when their checksums were recorded', () => {
    for (const tree of [extension(), unzipped()]) {
      write(tree, 'ownership/runtime/webgpu.js', 'stale');
      write(tree, 'ownership/runtime/guard.js', 'changed');
    }
    record({ ok: true });
    const { problems } = verify();
    for (const label of ['extension directory', 'ZIP']) {
      expect(problems).toContain(label + ': Unexpected ownership asset: ownership/runtime/webgpu.js');
      expect(problems).toContain(label + ': Unrecognized ownership CPU worker: ownership/runtime/guard.js');
    }
    expect(problems).toHaveLength(4);
  });

  it('accepts the tested package and reports its extension ID', () => {
    expect(verify()).toEqual({ ok: true, problems: [], extensionId: ITEM });
  });

  it.each([
    ['another version', { version: '2.8.1' }],
    ['another channel', { channel: 'beta' }],
    ['another commit', { sourceSha: 'c'.repeat(40) }],
    ['another lockfile', { packageLockSha256: 'd'.repeat(64) }],
  ])('rejects a package tested for %s', (_name, overrides) => {
    expect(verify(overrides).ok).toBe(false);
  });

  it('rejects a package whose identity the release run did not verify', () => {
    record({ identityVerified: false });
    expect(verify().problems.join('\n')).toContain('extension identity');
  });

  it('rejects a file changed in the extension directory after testing', () => {
    write(extension(), 'background/index.js', 'export const changed = true;');
    expect(verify().problems.join('\n')).toContain('extension directory does not hold exactly');
  });

  it('rejects a ZIP that does not hold the tested files', () => {
    write(unzipped(), 'assets/extra.js', 'export {};');
    expect(verify().problems.join('\n')).toContain('ZIP does not hold exactly');
  });
});

describe('checkE2eQualification', () => {
  const walletSha = 'a'.repeat(40);
  const archiveSha256 = 'b'.repeat(64);
  const report = changes => ({
    walletSha, releaseArchiveSha256: archiveSha256, status: 'passed',
    counts: { passed: 2, failed: 0, timedOut: 0, skipped: 1, interrupted: 0, flaky: 0 },
    tests: [{ status: 'passed' }, { status: 'passed' }, { status: 'skipped', category: 'device-required' }],
    ...changes,
  });
  const check = changes => checkE2eQualification(report(changes), { walletSha, archiveSha256 }).join('\n');

  it('clears a passing run of this commit and ZIP, skips included', () => {
    expect(check()).toBe('');
  });

  it.each([
    ['another wallet commit', { walletSha: 'c'.repeat(40) }, 'another wallet commit'],
    ['another ZIP', { releaseArchiveSha256: null }, 'another release ZIP'],
    ['no tests', { tests: [] }, 'ran no tests'],
    ['a failure', { status: 'failed', counts: { passed: 1, failed: 1 } }, '1 e2e test(s) failed'],
    ['a timeout', { status: 'timedout', counts: { passed: 1, timedOut: 1 } }, 'timed out'],
    ['a pass on retry', { counts: { passed: 2, flaky: 1 } }, 'passed only on retry'],
    ['an unfinished run', { status: 'interrupted', counts: { passed: 2 } }, 'ended as "interrupted"'],
  ])('blocks %s', (_name, changes, reason) => {
    expect(check(changes)).toContain(reason);
  });
});

describe('checkUpgradeRehearsal', () => {
  const walletSha = 'a'.repeat(40);
  const id = ITEM;
  const oldSha = 'b'.repeat(40);
  const options = { walletSha, extensionId: id, oldVersion: '2.7.2', oldSha, version: '2.8.0', recoveryVersion: '2.8.1' };
  const evidence = (changes = {}) => ({
    identityVerified: true,
    artifacts: [
      { version: '2.7.2', id },
      { version: '2.8.0', id, provenance: { sourceSha: walletSha } },
      { version: '2.8.1', id, provenance: { sourceSha: walletSha } },
    ],
    stages: [{}, {}, {}],
    ...changes,
  });
  const test = (method, { status = 'expected', body = evidence() } = {}) => ({
    title: `v2.7.2 profile with Midnight ${method} survives upgrade, encrypted-secret migration and forward recovery without uninstalling`,
    tests: [{ status, results: [{ status: 'passed', attachments: body === null ? [] : [
      { name: 'worker-2.8.0', contentType: 'application/json', body: Buffer.from('{}').toString('base64') },
      { name: 'upgrade-evidence', contentType: 'application/json', body: Buffer.from(JSON.stringify(body)).toString('base64') },
    ] }] }],
  });
  const report = ({ password = {}, passkey = {}, stats = {}, errors = [] } = {}) => ({
    errors,
    stats: { expected: 2, unexpected: 0, flaky: 0, skipped: 0, ...stats },
    suites: [{ title: 'upgrade-recovery.spec.ts', specs: [], suites: [{ title: 'nested', specs: [test('Password', password), test('PassKey', passkey)] }] }],
  });
  const check = changes => checkUpgradeRehearsal(report(changes), options).join('\n');

  it('clears both security methods through all three packages on this commit and ID', () => {
    expect(check()).toBe('');
  });

  it.each([
    ['a failure', { stats: { unexpected: 1 }, passkey: { status: 'unexpected' } }, '1 rehearsal test(s) failed'],
    ['a pass on retry', { stats: { flaky: 1 }, password: { status: 'flaky' } }, 'passed only on retry'],
    ['a skip', { stats: { skipped: 1 }, passkey: { status: 'skipped' } }, '1 rehearsal test(s) skipped'],
    ['an error outside the tests', { errors: [{ message: 'config' }] }, '1 error(s) outside its tests'],
    ['missing evidence', { password: { body: null } }, 'Password rehearsal kept no upgrade evidence'],
    ['an unchecked store ID', { passkey: { body: evidence({ identityVerified: false }) } }, 'did not check the store extension ID'],
    ['another commit', { password: { body: evidence({ artifacts: [
      { version: '2.7.2', id }, { version: '2.8.0', id, provenance: { sourceSha: 'c'.repeat(40) } }, { version: '2.8.1', id, provenance: { sourceSha: walletSha } },
    ] }) } }, 'tested another wallet commit'],
    ['another recovery commit', { password: { body: evidence({ artifacts: [
      { version: '2.7.2', id }, { version: '2.8.0', id, provenance: { sourceSha: walletSha } }, { version: '2.8.1', id, provenance: { sourceSha: 'c'.repeat(40) } },
    ] }) } }, 'recovery package is from another commit'],
    ['another ID', { passkey: { body: evidence({ artifacts: [
      { version: '2.7.2', id: 'b'.repeat(32) }, { version: '2.8.0', id, provenance: { sourceSha: walletSha } }, { version: '2.8.1', id, provenance: { sourceSha: walletSha } },
    ] }) } }, 'ran under another extension ID'],
    ['other versions', { passkey: { body: evidence({ artifacts: [
      { version: '2.7.1', id }, { version: '2.8.0', id, provenance: { sourceSha: walletSha } }, { version: '2.8.1', id, provenance: { sourceSha: walletSha } },
    ] }) } }, 'installed 2.7.1 → 2.8.0 → 2.8.1'],
    ['another old commit, when the harness names one', { password: { body: evidence({ artifacts: [
      { version: '2.7.2', id, provenance: { sourceSha: 'c'.repeat(40) } }, { version: '2.8.0', id, provenance: { sourceSha: walletSha } }, { version: '2.8.1', id, provenance: { sourceSha: walletSha } },
    ] }) } }, 'started from another old release commit'],
    ['an unfinished stage', { password: { body: evidence({ stages: [{}, {}] }) } }, 'finished 2 of 3 stages'],
  ])('blocks %s', (_name, changes, reason) => {
    expect(check(changes)).toContain(reason);
  });

  it('takes the old release version from the caller', () => {
    expect(checkUpgradeRehearsal(report(), { ...options, oldVersion: '2.8.0' })).toContain(
      'The Password rehearsal installed 2.7.2 → 2.8.0 → 2.8.1, not 2.8.0 → 2.8.0 → 2.8.1');
    expect(checkUpgradeRehearsal(report(), { ...options, oldVersion: undefined })).toContain('The old release version is not set');
  });

  it('lists each test with its outcome and decoded evidence for the kept summary', () => {
    const tests = upgradeRehearsalTests(report({ passkey: { body: null } }));
    expect(tests.map(({ status }) => status)).toEqual(['expected', 'expected']);
    expect(tests[0].evidence.artifacts[1].version).toBe('2.8.0');
    expect(tests[1].evidence).toBeNull();
  });

  it('blocks a report missing one of the security methods', () => {
    const only = report();
    only.suites[0].suites[0].specs.pop();
    expect(checkUpgradeRehearsal(only, options).join('\n')).toContain('Expected one PassKey rehearsal, found 0');
  });
});

describe('checkOldPackage', () => {
  const oldSha = 'b'.repeat(40);
  const scope = { oldSha, oldVersion: '2.7.2', extensionId: ITEM };
  const record = { ok: true, version: '2.7.2', extensionId: ITEM, sourceSha: oldSha, origin: 'rebuilt from ' + oldSha };

  it('accepts the release named in the workflow, from its commit, under the store ID', () => {
    expect(checkOldPackage(record, scope)).toEqual([]);
  });

  it.each([
    ['another commit', { sourceSha: 'c'.repeat(40) }, `not ${oldSha}`],
    ['another version', { version: '2.7.1' }, 'is 2.7.1, not 2.7.2'],
    ['another ID', { extensionId: 'b'.repeat(32) }, 'under another extension ID'],
  ])('blocks %s', (_name, changes, reason) => {
    expect(checkOldPackage({ ...record, ...changes }, scope).join('\n')).toContain(reason);
  });

  it('blocks a missing record or an unset commit', () => {
    expect(checkOldPackage(null, scope)).toEqual(['The old package kept no record of where it came from']);
    expect(checkOldPackage(record, { ...scope, oldSha: '' })).toEqual(['The old release commit is not set']);
  });
});

describe('recoveryVersion', () => {
  it('adds one to the last part', () => {
    expect(recoveryVersion('2.8.0')).toBe('2.8.1');
    expect(recoveryVersion('2.8.9')).toBe('2.8.10');
    expect(recoveryVersion('2.8.0.4')).toBe('2.8.0.5');
  });

  it('refuses anything that is not a Chrome version', () => {
    expect(() => recoveryVersion('v2.8.0')).toThrow('Chrome extension version');
    expect(() => recoveryVersion(undefined)).toThrow('Chrome extension version');
  });

  it('refuses a release whose last part has no successor', () => {
    expect(recoveryVersion('2.8.65534')).toBe('2.8.65535');
    expect(() => recoveryVersion('2.8.65535')).toThrow('at most 65535');
  });
});
