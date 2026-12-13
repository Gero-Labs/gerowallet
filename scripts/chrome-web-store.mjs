/**
 * Chrome Web Store release steps for .github/workflows/chrome-web-store.yml.
 *
 *   verify   re-checks the package that "Chrome Extension CI/CD" built and tested earlier
 *            in the same run, and that its ZIP holds exactly the files that were tested.
 *   e2e-gate checks a gerowallet-e2e-tests qualification report for that ZIP.
 *   upgrade-gate checks the release rehearsal's report: the old release → this package →
 *            the forward recovery package, updated in place in one browser profile.
 *   recovery-version prints that recovery package's version for --version.
 *   release  uploads that ZIP through the Chrome Web Store API v2 and, if asked, submits
 *            it for review. (v1.1 stopped being supported on October 15, 2026.)
 *   preflight runs release's store checks and uploads nothing: for an item opted in to
 *            Verified CRX uploads, whose release owner signs and uploads the ZIP as a CRX on
 *            their own machine (scripts/sign-release-crx.mjs, GV-157).
 *
 * Neither step builds, edits or repacks anything: the bytes uploaded are the bytes the
 * release run tested. Only Node built-ins are used, so the job that holds the store
 * credentials installs no packages. See .github/runbooks/chrome-web-store.md.
 */
import { createSign } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extensionIdForKey, inspectReleaseArtifact } from './check-release-artifact.mjs';

export const API_ROOT = 'https://chromewebstore.googleapis.com';
export const TOKEN_URI = 'https://oauth2.googleapis.com/token';
export const SCOPE = 'https://www.googleapis.com/auth/chromewebstore';
/** What each `submission` choice asks the store to do once the upload succeeds. */
export const PUBLISH_TYPES = { 'upload-only': null, staged: 'STAGED_PUBLISH', publish: 'DEFAULT_PUBLISH' };
/** Submission states in which the store already holds another version in its queue. */
const BUSY_STATES = new Set(['PENDING_REVIEW', 'STAGED']);
const VERSION = /^\d+\.\d+\.\d+(?:\.\d+)?$/;

const base64url = value => Buffer.from(value).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

async function readJson(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text.slice(0, 500) };
  }
}

/** Compare two Chrome extension versions (up to four dot-separated integers). */
export function compareVersions(a, b) {
  const [x, y] = [a, b].map(version => String(version).split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const difference = (x[i] ?? 0) - (y[i] ?? 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

/** The extension ID a store public key belongs to, whether it comes as PEM or bare base64. */
export function extensionIdForPublicKey(publicKey) {
  return extensionIdForKey(String(publicKey).replace(/-----(?:BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, ''));
}

/**
 * Re-check the tested package before it goes anywhere near the store.
 *
 * `candidateDir` is the release run's artifact (extension/ and release-evidence/);
 * `unzippedDir` is its ZIP, extracted. Both trees must pass the release gate again and
 * hash to the checksums the release run recorded, so the ZIP is the tested tree.
 */
export function verifyStoreCandidate({ candidateDir, unzippedDir, version, channel, sourceSha, packageLockSha256 }) {
  const recorded = JSON.parse(readFileSync(join(candidateDir, 'release-evidence', 'artifact.json'), 'utf8'));
  const problems = [];
  if (recorded.ok !== true) problems.push('The release run did not record a passing artifact report');
  if (recorded.identityVerified !== true || !/^[a-p]{32}$/.test(recorded.extensionId ?? '')) problems.push('The release run did not verify the extension identity');
  if (recorded.version !== version) problems.push(`The tested package is ${recorded.version}, not ${version}`);
  if (recorded.channel !== channel) problems.push(`The tested package was built for the ${recorded.channel} channel, not ${channel}`);
  if (recorded.sourceSha !== sourceSha) problems.push('The tested package was not built from the commit being released');
  if (recorded.packageLockSha256 !== packageLockSha256) problems.push('The tested package was built from a different package-lock.json than the commit being released');
  const options = { expectedVersion: version, expectedId: recorded.extensionId };
  const checksums = JSON.stringify(recorded.checksums ?? {});
  for (const [label, directory] of [['extension directory', join(candidateDir, 'extension')], ['ZIP', unzippedDir]]) {
    const report = inspectReleaseArtifact(directory, options);
    for (const problem of report.problems) problems.push(`${label}: ${problem}`);
    if (JSON.stringify(report.checksums) !== checksums) problems.push(`The ${label} does not hold exactly the files the release run tested`);
  }
  return { ok: problems.length === 0, problems, extensionId: recorded.extensionId ?? null };
}

/**
 * Reasons an e2e suite's qualification.json does not clear the release.
 *
 * The report comes from gerowallet-e2e-tests' qualification reporter. It must be about this
 * wallet commit and this ZIP, must have run tests, and must have no failures. A test that
 * passed only on retry also blocks: the harness counts it as incomplete qualification.
 * Skips are allowed (each carries a reason and a category in the report).
 */
export function checkE2eQualification(report, { walletSha, archiveSha256 }) {
  const problems = [];
  const counts = report.counts ?? {};
  if (report.walletSha !== walletSha) problems.push('The e2e report is about another wallet commit');
  if (report.releaseArchiveSha256 !== archiveSha256) problems.push('The e2e report is about another release ZIP');
  if (!Array.isArray(report.tests) || report.tests.length === 0) problems.push('The e2e suite ran no tests');
  for (const status of ['failed', 'timedOut', 'interrupted']) {
    if (counts[status]) problems.push(`${counts[status]} e2e test(s) ${status === 'timedOut' ? 'timed out' : status}`);
  }
  if (counts.flaky) problems.push(`${counts.flaky} e2e test(s) passed only on retry`);
  if (report.status !== 'passed' && problems.length === 0) problems.push(`The e2e suite ended as "${report.status}"`);
  return problems;
}

/** Security methods the rehearsal must cover; one test each. */
export const UPGRADE_REHEARSAL_METHODS = ['Password', 'PassKey'];

/**
 * The forward recovery package's version: the release's last part plus one (2.8.0 →
 * 2.8.1, 2.8.0.4 → 2.8.0.5). The recovery build and the rehearsal both ask this one
 * function, so the version built is the version tested.
 */
export function recoveryVersion(version) {
  if (!VERSION.test(version ?? '')) throw new Error('--version must be a Chrome extension version such as 2.8.0');
  const parts = version.split('.');
  const last = Number(parts.at(-1)) + 1;
  // Chrome refuses a version part above 65535.
  if (last > 65535) throw new Error(`${version} has no next version: a Chrome version part is at most 65535`);
  parts[parts.length - 1] = String(last);
  return parts.join('.');
}

const COMMIT = /^[0-9a-f]{40}$/;

/**
 * The record upgrade-fixtures kept beside the old package (release-evidence/artifact.json):
 * it must be the release named at the top of the workflow, from its released commit,
 * under the store's extension ID. The rehearsal's own evidence names the old version and
 * ID, not its commit, so this is what ties the old stage to OLD_RELEASE_SHA.
 */
export function checkOldPackage(record, { oldSha, oldVersion, extensionId }) {
  if (!COMMIT.test(oldSha ?? '')) return ['The old release commit is not set'];
  if (!record) return ['The old package kept no record of where it came from'];
  const problems = [];
  if (record.sourceSha !== oldSha) problems.push(`The old package is from ${record.sourceSha ?? 'an unknown commit'}, not ${oldSha}`);
  if (record.version !== oldVersion) problems.push(`The old package is ${record.version ?? 'of an unknown version'}, not ${oldVersion}`);
  if (record.extensionId !== extensionId) problems.push('The old package is under another extension ID');
  return problems;
}

function playwrightTests(suite, out = []) {
  for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) out.push({ title: spec.title, test });
  for (const child of suite.suites ?? []) playwrightTests(child, out);
  return out;
}

function upgradeEvidence(test) {
  const result = test.results?.at(-1);
  const attachment = result?.attachments?.find(item => item.name === 'upgrade-evidence');
  if (!attachment?.body) return null;
  try { return JSON.parse(Buffer.from(attachment.body, 'base64').toString('utf8')); } catch { return null; }
}

/** Each rehearsal test of a Playwright JSON report: its title, outcome and decoded evidence. */
export function upgradeRehearsalTests(report) {
  return (report.suites ?? []).flatMap(suite => playwrightTests(suite))
    .map(({ title, test }) => ({ title, status: test.status, evidence: upgradeEvidence(test) }));
}

/**
 * Checks the Playwright JSON report of gerowallet-e2e-tests' release rehearsal
 * (tests/release/upgrade-recovery.spec.ts): a profile of the old release, made by the old package
 * itself, updated in place to this candidate and then to the forward recovery package.
 * Unlike the e2e suites nothing may be skipped, and each security method must have
 * passed on THIS candidate, under the store's extension ID, through all three stages.
 */
export function checkUpgradeRehearsal(report, { walletSha, extensionId, oldVersion, oldSha, version, recoveryVersion }) {
  const problems = [];
  const stats = report.stats ?? {};
  if (!VERSION.test(oldVersion ?? '')) problems.push('The old release version is not set');
  if (report.errors?.length) problems.push(`The rehearsal reported ${report.errors.length} error(s) outside its tests`);
  if (stats.unexpected) problems.push(`${stats.unexpected} rehearsal test(s) failed`);
  if (stats.flaky) problems.push(`${stats.flaky} rehearsal test(s) passed only on retry`);
  if (stats.skipped) problems.push(`${stats.skipped} rehearsal test(s) skipped`);
  const tests = upgradeRehearsalTests(report);
  for (const method of UPGRADE_REHEARSAL_METHODS) {
    const matching = tests.filter(({ title }) => title.includes(`Midnight ${method} `));
    if (matching.length !== 1) { problems.push(`Expected one ${method} rehearsal, found ${matching.length}`); continue; }
    const [{ status, evidence }] = matching;
    if (status !== 'expected') { problems.push(`The ${method} rehearsal ended as "${status}"`); continue; }
    if (!evidence) { problems.push(`The ${method} rehearsal kept no upgrade evidence`); continue; }
    const [old, candidate, recovery] = evidence.artifacts ?? [];
    if (evidence.identityVerified !== true) problems.push(`The ${method} rehearsal did not check the store extension ID`);
    if (old?.version !== oldVersion || candidate?.version !== version || recovery?.version !== recoveryVersion) {
      problems.push(`The ${method} rehearsal installed ${[old, candidate, recovery].map(item => item?.version ?? '?').join(' → ')}, not ${oldVersion} → ${version} → ${recoveryVersion}`);
    }
    if ([old, candidate, recovery].some(item => item?.id !== extensionId)) problems.push(`The ${method} rehearsal ran under another extension ID`);
    // The harness may not record the old package's commit; when it does, it must agree.
    if (old?.provenance?.sourceSha && old.provenance.sourceSha !== oldSha) problems.push(`The ${method} rehearsal started from another old release commit`);
    if (candidate?.provenance?.sourceSha !== walletSha) problems.push(`The ${method} rehearsal tested another wallet commit`);
    if (recovery?.provenance?.sourceSha !== walletSha) problems.push(`The ${method} rehearsal's recovery package is from another commit`);
    if ((evidence.stages ?? []).length !== 3) problems.push(`The ${method} rehearsal finished ${(evidence.stages ?? []).length} of 3 stages`);
  }
  return problems;
}

/**
 * An OAuth access token for the store API. In order: one the workflow already holds (from
 * Workload Identity Federation, keyless), a token signed for a service account JSON key,
 * or one from an OAuth refresh token.
 */
export async function accessToken(credentials, { fetch = globalThis.fetch, now = Date.now } = {}) {
  // google-github-actions/auth asked Google for it, with the store scope, earlier in the job.
  if (credentials.accessToken) return credentials.accessToken;
  let body;
  if (credentials.serviceAccountJson) {
    const account = JSON.parse(credentials.serviceAccountJson);
    if (!account.client_email || !account.private_key) throw new Error('The service account JSON needs client_email and private_key');
    const issuedAt = Math.floor(now() / 1000);
    const claims = { iss: account.client_email, scope: SCOPE, aud: TOKEN_URI, iat: issuedAt, exp: issuedAt + 3600 };
    const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}`;
    const signature = base64url(createSign('RSA-SHA256').update(unsigned).sign(account.private_key));
    body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` });
  } else {
    const { clientId, clientSecret, refreshToken } = credentials;
    if (!clientId || !clientSecret || !refreshToken) {
      throw new Error('No store credentials. Set the CWS_WIF_PROVIDER and CWS_WIF_SERVICE_ACCOUNT variables (Workload Identity Federation), '
        + 'or the CWS_SERVICE_ACCOUNT_JSON secret, or all of the CWS_CLIENT_ID, CWS_CLIENT_SECRET and CWS_REFRESH_TOKEN secrets');
    }
    body = new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken });
  }
  const response = await fetch(TOKEN_URI, { method: 'POST', body });
  const json = await readJson(response);
  if (!response.ok || typeof json.access_token !== 'string') {
    // Google's error codes (invalid_grant, …) name the problem without echoing credentials.
    const reason = [json.error, json.error_description].filter(value => typeof value === 'string').join(': ');
    throw new Error(`Could not get a Chrome Web Store access token: HTTP ${response.status}${reason ? ` (${reason})` : ''}`);
  }
  return json.access_token;
}

/** The three store API v2 calls a release needs, for one item. */
export function storeClient({ publisherId, itemId, token, fetch = globalThis.fetch }) {
  if (!/^[A-Za-z0-9._-]+$/.test(publisherId ?? '')) throw new Error('CWS_PUBLISHER_ID is missing or malformed');
  if (!/^[a-p]{32}$/.test(itemId ?? '')) throw new Error('CWS_ITEM_ID must be a 32-letter Chrome extension ID');
  const item = `publishers/${publisherId}/items/${itemId}`;
  const call = async (what, url, init) => {
    const response = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
    const json = await readJson(response);
    if (!response.ok) {
      const message = typeof json.error?.message === 'string' ? `: ${json.error.message}` : '';
      throw new Error(`Chrome Web Store ${what} failed: HTTP ${response.status}${message}`);
    }
    return json;
  };
  return {
    status: () => call('status check', `${API_ROOT}/v2/${item}:fetchStatus`, { method: 'GET' }),
    upload: zip => call('upload', `${API_ROOT}/upload/v2/${item}:upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip', 'X-Goog-Upload-Protocol': 'raw', 'X-Goog-Upload-File-Name': 'extension.zip' },
      body: zip,
    }),
    publish: (publishType, deployPercentage) => call('submission', `${API_ROOT}/v2/${item}:publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publishType, ...(deployPercentage ? { deployInfos: [{ deployPercentage }] } : {}) }),
    }),
  };
}

const revision = status => (status ? {
  state: status.state ?? null,
  channels: (status.distributionChannels ?? []).map(channel => ({ crxVersion: channel.crxVersion ?? null, deployPercentage: channel.deployPercentage ?? null })),
} : null);

/** The parts of a fetchStatus answer worth keeping as evidence. */
export function summarizeStatus(status) {
  return {
    takenDown: status.takenDown === true,
    lastAsyncUploadState: status.lastAsyncUploadState ?? null,
    published: revision(status.publishedItemRevisionStatus),
    submitted: revision(status.submittedItemRevisionStatus),
  };
}

/** Reasons not to upload `version` over the store item's current state. */
export function checkBeforeUpload(status, { itemId, version }) {
  const problems = [];
  if (status.takenDown) problems.push('The store has taken this item down; resolve that in the Developer Dashboard first');
  if (status.publicKey) {
    let storeId = null;
    try { storeId = extensionIdForPublicKey(status.publicKey); } catch { /* reported below */ }
    if (storeId !== itemId) problems.push("The store item's public key does not belong to this extension ID");
  }
  const submitted = status.submittedItemRevisionStatus?.state;
  if (BUSY_STATES.has(submitted)) {
    problems.push(`Another version is already ${submitted === 'STAGED' ? 'approved and waiting to be published' : 'in review'}; publish or cancel it in the Developer Dashboard first`);
  }
  for (const channel of status.publishedItemRevisionStatus?.distributionChannels ?? []) {
    if (channel.crxVersion && compareVersions(channel.crxVersion, version) >= 0) {
      problems.push(`The store already serves ${channel.crxVersion}; ${version} must be higher`);
    }
  }
  return problems;
}

const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });

const FINISHED_UPLOAD = new Set(['SUCCEEDED', 'FAILED']);

/**
 * Upload the ZIP and wait until the store has finished reading it.
 *
 * The store reads a large package after the upload call has returned (`IN_PROGRESS`), and the only
 * sign that it is done is `lastAsyncUploadState` in fetchStatus. That field also keeps the result of
 * the upload BEFORE this one, so a `SUCCEEDED` there can be the last release's. The 2.8.2 run
 * reported success through that: the store went on to refuse the package, but five seconds after
 * the upload the old `SUCCEEDED` was read as its own, and publish then submitted the draft the
 * store still held, 2.8.1.
 *
 * `previous` is that field as it stood before this upload. A finished state is this upload's once
 * the store has shown `IN_PROGRESS` in between, or when it is not what `previous` was. The same
 * state as before, never seen in progress, has to stand for `settleMs` first. Nothing here can see
 * the draft's version (fetchStatus has no such field): `confirmSubmitted` checks what went to review.
 */
export async function uploadPackage(client, zip, { version, previous = null, sleep = wait, pollMs = 5000, timeoutMs = 10 * 60_000, settleMs = 2 * 60_000 }) {
  const uploaded = await client.upload(zip);
  if (uploaded.crxVersion && uploaded.crxVersion !== version) {
    throw new Error(`The store read version ${uploaded.crxVersion} from the package, not ${version}`);
  }
  // A finished state in the upload's own answer is this upload's: `previous` is only for the wait.
  let state = uploaded.uploadState;
  if (state === 'IN_PROGRESS') {
    let seenInProgress = false;
    for (let waited = pollMs; ; waited += pollMs) {
      if (waited > timeoutMs) throw new Error('The store is still processing the upload; check the Developer Dashboard before running this again');
      await sleep(pollMs);
      state = (await client.status()).lastAsyncUploadState;
      if (state === 'IN_PROGRESS') seenInProgress = true;
      // Anything but a finished state (none yet, NOT_FOUND) is the store not having caught up.
      if (!FINISHED_UPLOAD.has(state)) continue;
      if (seenInProgress || state !== previous || waited >= settleMs) break;
    }
  }
  if (state !== 'SUCCEEDED') throw new Error(`The store did not accept the upload (${state ?? 'no upload state'})`);
  // `answered` is what the upload call itself said, kept so the run's report shows whether the
  // final state was the upload's own answer or came from the wait.
  return { uploadState: state, crxVersion: uploaded.crxVersion ?? null, answered: uploaded.uploadState ?? null };
}

const versionsOf = revisionStatus => (revisionStatus?.distributionChannels ?? []).map(channel => channel.crxVersion).filter(Boolean);

/**
 * After a submission, the revision the store put in review must be `version` (or the published
 * one, where no review was needed). The store submits whatever its draft holds: if that was still
 * the package from before this upload, the wrong version is in review and only a person can cancel
 * it.
 *
 * A listed revision is a submission only while its state says so: `PENDING_REVIEW` or `STAGED`. The
 * store keeps a submission it rejected, or one that was cancelled, listed with its version, and that
 * can be this very version from an earlier try. So the version alone is not the answer.
 *
 * Nor is what stands there right after publish: the status can lag. So this waits `confirmMs` for
 * `version` to show as submitted or published, and only then reads what stands there. Returns the
 * status that showed it; an error carries the last status as `status`.
 */
export async function confirmSubmitted(client, { version, sleep = wait, pollMs = 5000, confirmMs = 60_000 }) {
  for (let waited = 0; ; waited += pollMs) {
    const status = await client.status();
    const state = status.submittedItemRevisionStatus?.state;
    const submitted = versionsOf(status.submittedItemRevisionStatus);
    const live = BUSY_STATES.has(state);
    if ((live && submitted.includes(version)) || versionsOf(status.publishedItemRevisionStatus).includes(version)) return status;
    if (waited >= confirmMs) {
      let problem = `The store shows no submission of ${version}; check the Developer Dashboard before running this again`;
      if (live && submitted.length > 0) {
        problem = `The store put ${submitted.join(', ')} in review, not ${version}: it submitted the draft it held before this upload was read. `
          + `Cancel that review in the Developer Dashboard before anything else; ${version} is not in review`;
      } else if (submitted.includes(version)) {
        problem = `The store lists ${version} as ${state ?? 'a revision with no state'}, not as in review; check the Developer Dashboard before running this again`;
      }
      throw Object.assign(new Error(problem), { status });
    }
    await sleep(pollMs);
  }
}

/** Check the item, upload the ZIP, submit it as `submission` asks, then check the store submitted this version. */
export async function releaseToStore({ client, zip, itemId, version, submission, deployPercentage, ...timing }) {
  if (!Object.hasOwn(PUBLISH_TYPES, submission)) throw new Error(`Unknown submission "${submission}"`);
  const before = await client.status();
  const problems = checkBeforeUpload(before, { itemId, version });
  if (problems.length) throw new Error(problems.join('\n'));
  const upload = await uploadPackage(client, zip, { version, previous: before.lastAsyncUploadState ?? null, ...timing });
  const publishType = PUBLISH_TYPES[submission];
  const submitted = publishType ? await client.publish(publishType, deployPercentage) : null;
  let after;
  try {
    if (publishType) {
      after = await confirmSubmitted(client, { version, ...timing });
    } else {
      // An upload-only draft cannot be checked by version: the store reports none for a draft. What
      // it can still say is that the upload failed. After a wait, the result taken for this upload's
      // can have been the one before it (see uploadPackage), and the store's own answer comes later.
      after = await client.status();
      if (upload.answered === 'IN_PROGRESS' && after.lastAsyncUploadState === 'FAILED') {
        throw Object.assign(new Error('The store reported the upload as FAILED after it had looked finished; check the Developer Dashboard before running this again'), { status: after });
      }
    }
  } catch (error) {
    // What the store answered is the only record of what it submitted instead: keep it with the failure.
    error.evidence = {
      itemId, version, submission, upload, submissionState: submitted?.state ?? null,
      before: summarizeStatus(before), ...(error.status ? { after: summarizeStatus(error.status) } : {}),
    };
    throw error;
  }
  return {
    itemId,
    version,
    submission,
    upload,
    submissionState: submitted?.state ?? null,
    before: summarizeStatus(before),
    after: summarizeStatus(after),
  };
}

/**
 * The store checks of `releaseToStore`, without the upload: for an item opted in to Verified CRX
 * uploads, which refuses the ZIP. The status is read only; nothing is uploaded or submitted.
 */
export async function preflightStore({ client, itemId, version }) {
  const before = await client.status();
  const problems = checkBeforeUpload(before, { itemId, version });
  if (problems.length) throw new Error(problems.join('\n'));
  return { itemId, version, signedUpload: true, before: summarizeStatus(before) };
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i].startsWith('--')) throw new Error(`Unexpected argument ${rest[i]}`);
    options[rest[i].slice(2)] = rest[i + 1];
  }
  return { command, options };
}

function percentage(value) {
  if (value === undefined || value === '') return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 100) throw new Error('--deploy-percentage must be a whole number from 1 to 100');
  return number;
}

async function main({ command, options }, env) {
  if (command === 'e2e-gate') {
    const report = JSON.parse(readFileSync(options.qualification, 'utf8'));
    const problems = checkE2eQualification(report, { walletSha: options['wallet-sha'], archiveSha256: options['archive-sha256'] });
    if (problems.length) throw new Error(problems.join('\n'));
    const { passed = 0, skipped = 0 } = report.counts ?? {};
    return `${passed} passed, ${skipped} skipped, none failed or passed only on retry`;
  }
  if (command === 'upgrade-gate') {
    const report = JSON.parse(readFileSync(options.results, 'utf8'));
    const expected = recoveryVersion(options.version);
    const scope = {
      walletSha: options['wallet-sha'], extensionId: options['expected-id'], oldVersion: options['old-version'],
      oldSha: options['old-sha'], version: options.version, recoveryVersion: expected,
    };
    let oldPackage = null;
    try { oldPackage = JSON.parse(readFileSync(options['old-package'], 'utf8')); } catch { /* reported as missing */ }
    const problems = [...checkOldPackage(oldPackage, scope), ...checkUpgradeRehearsal(report, scope)];
    // The evidence the run keeps, written whether or not the gate passes.
    if (options.summary) {
      writeFileSync(options.summary, `${JSON.stringify({ stats: report.stats ?? null, problems, tests: upgradeRehearsalTests(report) }, null, 2)}\n`);
    }
    if (problems.length) throw new Error(problems.join('\n'));
    return `${options['old-version']} → ${options.version} → ${expected} passed in place for ${UPGRADE_REHEARSAL_METHODS.join(' and ')}`;
  }
  if (!['verify', 'release', 'preflight'].includes(command)) throw new Error('Usage: chrome-web-store.mjs verify|e2e-gate|upgrade-gate|recovery-version|release|preflight …');
  if (!VERSION.test(options.version ?? '')) throw new Error('--version must be a Chrome extension version such as 2.8.0');
  if (command === 'verify') {
    const result = verifyStoreCandidate({
      candidateDir: options.candidate,
      unzippedDir: options.unzipped,
      version: options.version,
      channel: options.channel,
      sourceSha: options['source-sha'],
      packageLockSha256: options['lock-sha256'],
    });
    if (!result.ok) throw new Error(result.problems.join('\n'));
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `extension_id=${result.extensionId}\n`);
    return `package ${options.version} for ${result.extensionId} matches what was tested`;
  }
  if (options['expected-id'] !== env.CWS_ITEM_ID) throw new Error("CWS_ITEM_ID is not the extension ID the tested package was built for; check this channel's environment");
  const deployPercentage = command === 'release' ? percentage(options['deploy-percentage']) : undefined;
  if (deployPercentage && options.submission === 'upload-only') throw new Error('A rollout percentage needs a submission');
  const zip = command === 'release' ? readFileSync(options.zip) : null;
  const token = await accessToken({
    accessToken: env.CWS_ACCESS_TOKEN,
    serviceAccountJson: env.CWS_SERVICE_ACCOUNT_JSON,
    clientId: env.CWS_CLIENT_ID,
    clientSecret: env.CWS_CLIENT_SECRET,
    refreshToken: env.CWS_REFRESH_TOKEN,
  });
  // GitHub hides any later occurrence of a masked value in the job log.
  if (env.GITHUB_ACTIONS === 'true') console.log(`::add-mask::${token}`);
  const client = storeClient({ publisherId: env.CWS_PUBLISHER_ID, itemId: env.CWS_ITEM_ID, token });
  if (command === 'preflight') {
    const result = await preflightStore({ client, itemId: env.CWS_ITEM_ID, version: options.version });
    if (options.report) writeFileSync(options.report, `${JSON.stringify({ ok: true, ...result, completedAt: new Date().toISOString() }, null, 2)}\n`);
    return `${env.CWS_ITEM_ID} is ready for ${options.version}; nothing uploaded (Verified CRX uploads: the release owner signs and uploads it)`;
  }
  const result = await releaseToStore({ client, zip, itemId: env.CWS_ITEM_ID, version: options.version, submission: options.submission, deployPercentage });
  if (options.report) writeFileSync(options.report, `${JSON.stringify({ ok: true, ...result, completedAt: new Date().toISOString() }, null, 2)}\n`);
  return `${options.version} uploaded to ${env.CWS_ITEM_ID}; submission: ${options.submission}${result.submissionState ? ` (${result.submissionState})` : ''}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2);
  let parsed = { command: argv[0], options: {} };
  try {
    parsed = parseArgs(argv);
    // Prints the bare version, for `$(…)` in the workflow.
    if (parsed.command === 'recovery-version') console.log(recoveryVersion(parsed.options.version));
    else console.log(`chrome-web-store ${parsed.command}: OK — ${await main(parsed, process.env)}`);
  } catch (error) {
    if ((parsed.command === 'release' || parsed.command === 'preflight') && parsed.options.report) {
      writeFileSync(parsed.options.report, `${JSON.stringify({ ok: false, error: error.message, ...error.evidence, failedAt: new Date().toISOString() }, null, 2)}\n`);
    }
    console.error(`chrome-web-store ${parsed.command}: FAIL\n${error.message}`);
    process.exitCode = 1;
  }
}
