// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// vitest's worker leaves the global process.execPath undefined.
import { execPath } from 'node:process';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
// The test config resolves node:crypto to a browser polyfill; these scripts run on Node.
vi.mock('node:crypto', async () => (await import('node:module')).createRequire(import.meta.url)('node:crypto'));
import { comparePackages, isIdentical, loadPackage } from './compare-release.mjs';
import { readCrx, sha256, zipEntries } from './release-zip.mjs';
import {
  assertRsaKey, attestationArgs, checkReleaseZip, checkSignedCrx, generateSigningKey, insideDirectory, keyInfo,
  loadSigningKey, main, packCrx3, parseSha256,
} from './sign-release-crx.mjs';

// Every key here is a throwaway made for this test run; none is ever written outside a temp dir.
const PASSPHRASE = 'throwaway passphrase for tests';
const EPOCH = 1764800000;
const dirs = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }); });
const tempDir = () => { const dir = mkdtempSync(join(tmpdir(), 'sign-release-crx-')); dirs.push(dir); return dir; };

let signing; // { privatePem, publicPem, fingerprint, crxKeyId }
let identityId; // the extension ID the release ZIP's manifest key gives
let zip;
const manifestKey = () => {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { key: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), id: keyInfo(publicKey).crxKeyId };
};
const releaseZip = (key, version = '2.9.0') => zipEntries([
  ['assets/', null],
  ['assets/app.js', Buffer.from('console.log(1)')],
  ['build-inputs.json', Buffer.from('{}')],
  ['manifest.json', Buffer.from(`{\n  "key": "${key}",\n  "manifest_version": 3,\n  "version": "${version}"\n}\n`)],
], { epoch: EPOCH });

beforeAll(() => {
  signing = generateSigningKey({ bits: 2048, passphrase: PASSPHRASE });
  const identity = manifestKey();
  identityId = identity.id;
  zip = releaseZip(identity.key);
});

/** Writes the release ZIP and its .sha256 as the GitHub release carries them. */
function releaseFiles(dir = tempDir()) {
  const zipPath = join(dir, 'Gero-v2.9.0.zip');
  writeFileSync(zipPath, zip);
  writeFileSync(`${zipPath}.sha256`, `${sha256(zip)}  Gero-v2.9.0.zip\n`);
  const keyPath = join(tempDir(), 'signing.pem');
  writeFileSync(keyPath, signing.privatePem);
  return { dir, zipPath, keyPath };
}

const run = async (argv, { passphrases = [PASSPHRASE], gh = vi.fn(), repoRoot = resolve('.') } = {}) => {
  const lines = [];
  const queue = [...passphrases];
  await main(argv, { prompt: async () => queue.shift(), gh, log: line => lines.push(line), repoRoot });
  return { lines, gh };
};

describe('the signing key', () => {
  it('is RSA, encrypted with its passphrase, with a public key for the dashboard', () => {
    expect(signing.privatePem).toContain('-----BEGIN ENCRYPTED PRIVATE KEY-----');
    expect(signing.publicPem).toContain('-----BEGIN PUBLIC KEY-----');
    expect(signing.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(signing.crxKeyId).toMatch(/^[a-p]{32}$/);
    const key = loadSigningKey(signing.privatePem, PASSPHRASE);
    expect(keyInfo(key)).toMatchObject({ fingerprint: signing.fingerprint, bits: 2048 });
    expect(() => loadSigningKey(signing.privatePem, 'wrong passphrase!!')).toThrow(/wrong passphrase/);
  });

  it('refuses a short passphrase, too few bits and keys that are not RSA', () => {
    expect(() => generateSigningKey({ bits: 2048, passphrase: 'short' })).toThrow(/at least 12/);
    expect(() => generateSigningKey({ bits: 1024, passphrase: PASSPHRASE })).toThrow(/at least 2048/);
    // A key's shape, not a key: no weak key is ever generated here.
    expect(() => assertRsaKey({ asymmetricKeyType: 'rsa', asymmetricKeyDetails: { modulusLength: 1024 } })).toThrow(/1024 bits; at least 2048/);
    expect(() => assertRsaKey({ asymmetricKeyType: 'rsa-pss', asymmetricKeyDetails: { modulusLength: 3072 } })).toThrow(/must be an RSA key/);
    expect(() => assertRsaKey({ asymmetricKeyType: 'rsa', asymmetricKeyDetails: { modulusLength: 2048 } })).not.toThrow();
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' });
    expect(() => loadSigningKey(ec)).toThrow(/must be an RSA key/);
  });

  it('also reads an unencrypted PKCS#1 key, as openssl writes one', () => {
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs1' });
    expect(keyInfo(loadSigningKey(pem)).bits).toBe(2048);
  });
});

describe('packCrx3', () => {
  it('wraps the release ZIP unchanged in a CRX3 signed by the key, which compare-release finds identical', () => {
    const crx = packCrx3(zip, loadSigningKey(signing.privatePem, PASSPHRASE));
    const { extensionId, zip: archive } = readCrx(crx); // verifies the signature of the key of its ID
    expect(extensionId).toBe(signing.crxKeyId);
    expect(archive.equals(zip)).toBe(true);
    expect(checkSignedCrx(crx, zip, { fingerprint: signing.fingerprint })).toMatchObject({ crxKeyId: signing.crxKeyId, fingerprint: signing.fingerprint });

    const dir = tempDir();
    writeFileSync(join(dir, 'a.zip'), zip);
    writeFileSync(join(dir, 'a.crx'), crx);
    expect(isIdentical(comparePackages(loadPackage(join(dir, 'a.zip')), loadPackage(join(dir, 'a.crx'))))).toBe(true);
  });

  it('is refused once a byte of the archive or the signature changes', () => {
    const crx = packCrx3(zip, loadSigningKey(signing.privatePem, PASSPHRASE));
    const archive = Buffer.from(crx); archive[archive.length - 30] ^= 1;
    expect(() => readCrx(archive)).toThrow(/does not verify/);
    expect(() => checkSignedCrx(archive, zip)).toThrow();
    const signature = Buffer.from(crx); signature[40] ^= 1;
    expect(() => checkSignedCrx(signature, zip)).toThrow();
  });

  it('is told apart from another ZIP and another key', () => {
    const crx = packCrx3(zip, loadSigningKey(signing.privatePem, PASSPHRASE));
    expect(() => checkSignedCrx(crx, releaseZip(manifestKey().key))).toThrow(/byte for byte/);
    expect(() => checkSignedCrx(crx, zip, { fingerprint: 'a'.repeat(64) })).toThrow(/not the recorded/);
  });
});

describe('checkReleaseZip', () => {
  const ok = () => ({ sha256: sha256(zip), expectedId: identityId });

  it('passes the ZIP the workflow verified, and names its version and extension', () => {
    expect(checkReleaseZip(zip, { ...ok(), version: '2.9.0' })).toEqual({ sha256: sha256(zip), version: '2.9.0', extensionId: identityId });
    expect(checkReleaseZip(zip, { ...ok(), sha256: `${sha256(zip).toUpperCase()}  Gero-v2.9.0.zip\n` }).version).toBe('2.9.0');
  });

  it('refuses another SHA-256, another extension or version, and a ZIP without a manifest key', () => {
    expect(() => checkReleaseZip(zip, { ...ok(), sha256: 'b'.repeat(64) })).toThrow(/not the package the workflow verified/);
    expect(() => checkReleaseZip(zip, { ...ok(), sha256: 'not hex' })).toThrow(/64 hexadecimal/);
    expect(() => checkReleaseZip(zip, { ...ok(), expectedId: 'a'.repeat(32) })).toThrow(/built for extension/);
    expect(() => checkReleaseZip(zip, { ...ok(), expectedId: undefined })).toThrow(/--expected-id/);
    expect(() => checkReleaseZip(zip, { ...ok(), version: '2.9.1' })).toThrow(/version 2\.9\.0, not 2\.9\.1/);
    const keyless = zipEntries([['manifest.json', Buffer.from('{"version":"2.9.0"}')]], { epoch: EPOCH });
    expect(() => checkReleaseZip(keyless, { sha256: sha256(keyless), expectedId: identityId })).toThrow(/no "key"/);
  });

  it('reads a bare SHA-256 or a .sha256 line', () => {
    expect(parseSha256(`${'c'.repeat(64)}  x.zip`)).toBe('c'.repeat(64));
    expect(() => parseSha256('c'.repeat(63))).toThrow();
  });
});

describe('the command line', () => {
  it('keygen writes an encrypted key and its public key, never over an existing file or inside the repository', async () => {
    const dir = join(tempDir(), 'not-made-yet');
    const out = join(dir, 'gero-crx-signing.pem');
    const { lines } = await run(['keygen', '--out', out, '--bits', '2048'], { passphrases: [PASSPHRASE, PASSPHRASE] });
    expect(readFileSync(out, 'utf8')).toContain('ENCRYPTED PRIVATE KEY');
    const publicPem = readFileSync(join(dir, 'gero-crx-signing.pub.pem'), 'utf8');
    const { fingerprint } = keyInfo(loadSigningKey(readFileSync(out, 'utf8'), PASSPHRASE));
    expect(lines.join('\n')).toContain(fingerprint);
    expect(lines.join('\n')).toContain(publicPem.trim());

    await expect(run(['keygen', '--out', out, '--bits', '2048'], { passphrases: [PASSPHRASE, PASSPHRASE] })).rejects.toThrow(/already exists/);
    await expect(run(['keygen', '--out', join(tempDir(), 'k.pem')], { passphrases: [PASSPHRASE, 'something else!!'] })).rejects.toThrow(/differ/);
    const inRepo = resolve('scripts', 'never-written.pem');
    await expect(run(['keygen', '--out', inRepo], { passphrases: [PASSPHRASE, PASSPHRASE] })).rejects.toThrow(/outside the repository/);
    expect(existsSync(inRepo)).toBe(false);
  });

  it('sign checks the SHA-256 and the provenance, then writes a CRX that check and compare-release accept', async () => {
    const { zipPath, keyPath } = releaseFiles();
    const { lines, gh } = await run(['sign', zipPath, '--sha256-file', `${zipPath}.sha256`, '--expected-id', identityId, '--key', keyPath, '--key-fingerprint', signing.fingerprint, '--version', '2.9.0']);
    expect(gh).toHaveBeenCalledWith(attestationArgs(zipPath));
    expect(attestationArgs(zipPath)).toEqual(['attestation', 'verify', zipPath, '--repo', 'Gero-Labs/gerowallet',
      '--signer-workflow', 'Gero-Labs/gerowallet/.github/workflows/chrome-web-store.yml', '--source-ref', 'refs/heads/development']);
    const crxPath = zipPath.replace(/\.zip$/, '.crx');
    expect(readCrx(readFileSync(crxPath)).zip.equals(zip)).toBe(true);
    expect(lines.join('\n')).toMatch(/byte for byte/);

    const checked = await run(['check', crxPath, zipPath, '--key-fingerprint', signing.fingerprint]);
    expect(checked.lines.join('\n')).toContain('identical');
    await expect(run(['check', crxPath, zipPath, '--key-fingerprint', 'd'.repeat(64)])).rejects.toThrow(/not the recorded/);

    // The repository's own comparison, as the runbook runs it on the signed upload.
    const compared = spawnSync(execPath, [resolve('scripts/compare-release.mjs'), zipPath, crxPath, '--expected-id', signing.crxKeyId], { encoding: 'utf8' });
    expect(compared.stdout).toContain(`CRX signed by the key of ${signing.crxKeyId}`);
    expect(compared.status).toBe(0);
  });

  it('sign refuses a ZIP whose SHA-256 is not the published one, before asking for the key', async () => {
    const { zipPath, keyPath } = releaseFiles();
    const gh = vi.fn();
    await expect(run(['sign', zipPath, '--sha256', 'e'.repeat(64), '--expected-id', identityId, '--key', keyPath], { passphrases: [], gh })).rejects.toThrow(/not the package/);
    expect(gh).not.toHaveBeenCalled();
    expect(existsSync(zipPath.replace(/\.zip$/, '.crx'))).toBe(false);
  });

  it('sign stops when the provenance check fails, or the key is not the recorded one', async () => {
    const { zipPath, keyPath } = releaseFiles();
    const crxPath = zipPath.replace(/\.zip$/, '.crx');
    const failing = vi.fn(() => { throw new Error('gh attestation verify did not accept the ZIP: do not sign it'); });
    await expect(run(['sign', zipPath, '--sha256', sha256(zip), '--expected-id', identityId, '--key', keyPath], { gh: failing })).rejects.toThrow(/do not sign/);
    await expect(run(['sign', zipPath, '--sha256', sha256(zip), '--expected-id', identityId, '--key', keyPath, '--key-fingerprint', 'f'.repeat(64)])).rejects.toThrow(/nothing was signed/);
    expect(existsSync(crxPath)).toBe(false);
    // The provenance check cannot be skipped, and names only a release branch.
    const gh = vi.fn();
    await expect(run(['sign', zipPath, '--sha256', sha256(zip), '--expected-id', identityId, '--key', keyPath, '--skip-attestation'], { gh })).rejects.toThrow(/needs a value/);
    await expect(run(['sign', zipPath, '--sha256', sha256(zip), '--expected-id', identityId, '--key', keyPath, '--source-ref', 'refs/heads/feature'], { gh })).rejects.toThrow(/release branches/);
    expect(gh).not.toHaveBeenCalled();
    expect(existsSync(crxPath)).toBe(false);
    await run(['sign', zipPath, '--sha256', sha256(zip), '--expected-id', identityId, '--key', keyPath, '--source-ref', 'refs/heads/main'], { gh });
    expect(gh).toHaveBeenCalledWith(attestationArgs(zipPath, { sourceRef: 'refs/heads/main' }));
  });

  it('refuses a key path that reaches the repository through a link', async () => {
    const repo = tempDir();
    const link = join(tempDir(), 'link');
    symlinkSync(repo, link, 'junction');
    await expect(run(['keygen', '--out', join(link, 'keys', 'k.pem')], { passphrases: [PASSPHRASE, PASSPHRASE], repoRoot: repo })).rejects.toThrow(/outside the repository/);
    expect(existsSync(join(repo, 'keys'))).toBe(false);
  });

  it('sign refuses a key kept inside the repository, and needs exactly one published SHA-256', async () => {
    const { zipPath } = releaseFiles();
    await expect(run(['sign', zipPath, '--sha256', sha256(zip), '--expected-id', identityId, '--key', resolve('package.json')])).rejects.toThrow(/outside the repository/);
    await expect(run(['sign', zipPath, '--expected-id', identityId, '--key', 'k.pem'])).rejects.toThrow(/--sha256/);
  });

  it('fingerprint reads the public key file and the private key alike', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'k.pub.pem'), signing.publicPem);
    writeFileSync(join(dir, 'k.pem'), signing.privatePem);
    expect((await run(['fingerprint', join(dir, 'k.pub.pem')], { passphrases: [] })).lines[0]).toContain(signing.fingerprint);
    expect((await run(['fingerprint', join(dir, 'k.pem')])).lines[0]).toContain(signing.fingerprint);
  });
});

describe('insideDirectory', () => {
  it('tells a path in a folder from one beside it', () => {
    expect(insideDirectory(join('a', 'b', 'c.pem'), join('a', 'b'))).toBe(true);
    expect(insideDirectory(join('a', 'b'), join('a', 'b'))).toBe(true);
    expect(insideDirectory(join('a', 'bc', 'c.pem'), join('a', 'b'))).toBe(false);
  });
});
