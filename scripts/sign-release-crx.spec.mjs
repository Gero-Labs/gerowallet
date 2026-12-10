// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// vitest's worker leaves the global process.execPath undefined.
import { execPath } from 'node:process';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
// The test config resolves node:crypto to a browser polyfill; these scripts run on Node.
vi.mock('node:crypto', async () => (await import('node:module')).createRequire(import.meta.url)('node:crypto'));
import { comparePackages, isIdentical, loadPackage } from './compare-release.mjs';
import { readCrx, sha256, zipEntries } from './release-zip.mjs';
import {
  KEYGEN_PBKDF2_ITERATIONS, applyTypedChunk, assertRsaKey, assertStrongKeyFile, attestationArgs, checkReleaseZip, checkSignedCrx,
  encryptPrivateKey, generateSigningKey, insideDirectory, keyEncryption, keyInfo, loadEncryptedSigningKey, loadSigningKey, main, packCrx3, parseArgs, parseSha256, runGh, trustedGhPath,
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

/** The file name the GitHub CLI has on this platform. */
const GH_NAME = process.platform === 'win32' ? 'gh.exe' : 'gh';
let ghDir; // holds a stand-in "installed" gh outside any git work tree; the tests' gh mock never runs it
let ghPath;
beforeAll(() => {
  signing = generateSigningKey({ bits: 2048, passphrase: PASSPHRASE });
  const identity = manifestKey();
  identityId = identity.id;
  zip = releaseZip(identity.key);
  ghDir = mkdtempSync(join(tmpdir(), 'sign-release-crx-gh-'));
  ghPath = join(ghDir, GH_NAME);
  writeFileSync(ghPath, 'stand-in');
});
afterAll(() => rmSync(ghDir, { recursive: true, force: true }));

/** Writes the release ZIP and its .sha256 as the GitHub release carries them, and the key. */
function releaseFiles({ keyPem = signing.privatePem } = {}) {
  const dir = tempDir();
  const zipPath = join(dir, 'Gero-v2.9.0.zip');
  writeFileSync(zipPath, zip);
  writeFileSync(`${zipPath}.sha256`, `${sha256(zip)}  Gero-v2.9.0.zip\n`);
  const keyPath = join(tempDir(), 'signing.pem');
  writeFileSync(keyPath, keyPem);
  return { dir, zipPath, keyPath, crxPath: zipPath.replace(/\.zip$/, '.crx') };
}

const run = async (argv, { passphrases = [PASSPHRASE], gh = vi.fn(), repoRoot = resolve('.') } = {}) => {
  const lines = [];
  const queue = [...passphrases];
  await main(argv, { prompt: async () => queue.shift(), gh, log: line => lines.push(line), repoRoot });
  return { lines, gh };
};
const signArgs = ({ zipPath, keyPath }, extra = []) => ['sign', zipPath, '--sha256', sha256(zip), '--version', '2.9.0', '--expected-id', identityId,
  '--key', keyPath, '--key-fingerprint', signing.fingerprint, '--gh', ghPath, ...extra];

describe('the signing key', () => {
  it('is RSA, encrypted with PBKDF2 at keygen strength, with a public key for the dashboard', () => {
    expect(signing.privatePem).toContain('-----BEGIN ENCRYPTED PRIVATE KEY-----');
    expect(signing.publicPem).toContain('-----BEGIN PUBLIC KEY-----');
    expect(signing.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(signing.crxKeyId).toMatch(/^[a-p]{32}$/);
    expect(keyEncryption(signing.privatePem)).toEqual({ encrypted: true, kdf: 'pbkdf2', iterations: KEYGEN_PBKDF2_ITERATIONS, prf: 'hmacWithSHA256', cipher: 'aes-256-cbc' });
    expect(() => assertStrongKeyFile(signing.privatePem)).not.toThrow();
    const key = loadSigningKey(signing.privatePem, PASSPHRASE);
    expect(keyInfo(key)).toMatchObject({ fingerprint: signing.fingerprint, bits: 2048 });
    expect(() => loadSigningKey(signing.privatePem, 'wrong passphrase!!')).toThrow(/wrong passphrase/);
  });

  it('refuses for signing a key file that is unencrypted or encrypted with few iterations', () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    // Node's own encrypted export: PBKDF2 with OpenSSL's default of 2048 iterations.
    const weak = privateKey.export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: PASSPHRASE });
    expect(keyEncryption(weak)).toMatchObject({ kdf: 'pbkdf2', iterations: 2048 });
    expect(() => assertStrongKeyFile(weak)).toThrow(/2048 iterations and AES-256-CBC: too weak/);
    const plain = privateKey.export({ format: 'pem', type: 'pkcs1' });
    expect(keyInfo(loadSigningKey(plain)).bits).toBe(2048); // readable, for fingerprint
    expect(() => assertStrongKeyFile(plain)).toThrow(/not encrypted/);
  });

  it('refuses for signing anything but keygen\'s scheme: fewer iterations, another PRF or another cipher', () => {
    const key = loadSigningKey(signing.privatePem, PASSPHRASE);
    // The former floor (600,000) is no longer enough: sign takes what the runbook promises, 1,000,000.
    const fewer = encryptPrivateKey(key, PASSPHRASE, { iterations: KEYGEN_PBKDF2_ITERATIONS - 1 });
    expect(keyEncryption(fewer)).toMatchObject({ iterations: KEYGEN_PBKDF2_ITERATIONS - 1, prf: 'hmacWithSHA256', cipher: 'aes-256-cbc' });
    expect(() => assertStrongKeyFile(fewer)).toThrow(/999999 iterations.*too weak, or not keygen's scheme/);

    /** keygen's file with one OID swapped: only its parameters are read, it is never decrypted. */
    const withOid = (from, to) => {
      const der = Buffer.from(signing.privatePem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
      const at = der.indexOf(Buffer.from(from, 'hex'));
      expect(at).toBeGreaterThan(0);
      Buffer.from(to, 'hex').copy(der, at);
      return `-----BEGIN ENCRYPTED PRIVATE KEY-----\n${der.toString('base64')}\n-----END ENCRYPTED PRIVATE KEY-----\n`;
    };
    // hmacWithSHA256 (1.2.840.113549.2.9) to hmacWithSHA1 (1.2.840.113549.2.7).
    const sha1 = withOid('2a864886f70d0209', '2a864886f70d0207');
    expect(keyEncryption(sha1)).toMatchObject({ iterations: KEYGEN_PBKDF2_ITERATIONS, prf: 'other', cipher: 'aes-256-cbc' });
    expect(() => assertStrongKeyFile(sha1)).toThrow(/another PRF.*not keygen's scheme/);
    // aes256-CBC (2.16.840.1.101.3.4.1.42) to aes128-CBC (2.16.840.1.101.3.4.1.2).
    const aes128 = withOid('60864801650304012a', '608648016503040102');
    expect(keyEncryption(aes128)).toMatchObject({ prf: 'hmacWithSHA256', cipher: 'other' });
    expect(() => assertStrongKeyFile(aes128)).toThrow(/another cipher.*not keygen's scheme/);
  });

  it('takes for signing only a file that is one ENCRYPTED PRIVATE KEY block, and hands back the bytes it checked', () => {
    const key = loadSigningKey(signing.privatePem, PASSPHRASE);
    const der = assertStrongKeyFile(signing.privatePem);
    expect(keyInfo(loadEncryptedSigningKey(der, PASSPHRASE)).fingerprint).toBe(signing.fingerprint);
    expect(() => loadEncryptedSigningKey(der, 'wrong passphrase!!')).toThrow(/wrong passphrase/);
    // keygen's file saved again with Windows line endings is still that one block.
    expect(assertStrongKeyFile(signing.privatePem.replace(/\n/g, '\r\n')).equals(der)).toBe(true);

    const weak = encryptPrivateKey(generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey, PASSPHRASE, { iterations: 2048 });
    const plainPkcs8 = key.export({ format: 'pem', type: 'pkcs8' });
    const plainPkcs1 = key.export({ format: 'pem', type: 'pkcs1' });
    // The strong key under a label OpenSSL skips, then a weak key: OpenSSL would decrypt the weak one.
    const relabelled = signing.privatePem.replace(/ENCRYPTED PRIVATE KEY/g, 'X509 CRL');
    const mixed = {
      'two encrypted blocks, strong first': signing.privatePem + weak,
      'two encrypted blocks, weak first': weak + signing.privatePem,
      'an encrypted block and a plaintext PKCS#8 key': signing.privatePem + plainPkcs8,
      'a plaintext PKCS#1 key and an encrypted block': plainPkcs1 + signing.privatePem,
      'the strong key relabelled, then a weak key': relabelled + weak,
      'an encrypted block and a public key block': signing.privatePem + signing.publicPem,
      'an encrypted block after a certificate-labelled block': `-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n${signing.privatePem}`,
      'text outside the block': `Bag Attributes\n${signing.privatePem}`,
    };
    for (const [name, text] of Object.entries(mixed)) {
      expect(() => assertStrongKeyFile(text), name).toThrow(/exactly one ENCRYPTED PRIVATE KEY block and nothing else/);
      expect(keyEncryption(text), name).toEqual({ encrypted: true, kdf: 'other' });
    }
  });

  it('refuses a short passphrase, too few bits and keys that are not RSA', () => {
    expect(() => generateSigningKey({ bits: 2048, passphrase: 'fifteen chars..' })).toThrow(/at least 16/);
    expect(() => generateSigningKey({ bits: 1024, passphrase: PASSPHRASE })).toThrow(/at least 2048/);
    // A key's shape, not a key: no weak key is ever generated here.
    expect(() => assertRsaKey({ asymmetricKeyType: 'rsa', asymmetricKeyDetails: { modulusLength: 1024 } })).toThrow(/1024 bits; at least 2048/);
    expect(() => assertRsaKey({ asymmetricKeyType: 'rsa-pss', asymmetricKeyDetails: { modulusLength: 3072 } })).toThrow(/must be an RSA key/);
    expect(() => assertRsaKey({ asymmetricKeyType: 'rsa', asymmetricKeyDetails: { modulusLength: 2048 } })).not.toThrow();
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' });
    expect(() => loadSigningKey(ec)).toThrow(/must be an RSA key/);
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

  it('is refused once a byte of the archive, the signature or the public key changes', () => {
    const crx = packCrx3(zip, loadSigningKey(signing.privatePem, PASSPHRASE));
    const headerEnd = 12 + crx.readUInt32LE(8);
    const flip = at => { const copy = Buffer.from(crx); copy[at] ^= 1; return copy; };
    expect(() => readCrx(flip(crx.length - 30))).toThrow(/does not verify/); // archive
    // The header ends with signed_header_data (3-byte tag, length, 18 bytes); the signature ends just before it.
    expect(() => readCrx(flip(headerEnd - 23))).toThrow(/does not verify/); // last byte of the RSA signature
    expect(() => readCrx(flip(40))).toThrow(/no proof by the key of its ID/); // inside the public key
    expect(() => checkSignedCrx(flip(headerEnd - 23), zip)).toThrow();
  });

  it('is told apart from another ZIP and another key', () => {
    const crx = packCrx3(zip, loadSigningKey(signing.privatePem, PASSPHRASE));
    expect(() => checkSignedCrx(crx, releaseZip(manifestKey().key))).toThrow(/byte for byte/);
    expect(() => checkSignedCrx(crx, zip, { fingerprint: 'a'.repeat(64) })).toThrow(/not the recorded/);
  });
});

describe('checkReleaseZip', () => {
  const ok = () => ({ sha256: sha256(zip), expectedId: identityId, version: '2.9.0' });

  it('passes the ZIP the workflow verified, and names its version and extension', () => {
    expect(checkReleaseZip(zip, ok())).toEqual({ sha256: sha256(zip), version: '2.9.0', extensionId: identityId });
    expect(checkReleaseZip(zip, { ...ok(), sha256: `${sha256(zip).toUpperCase()}  Gero-v2.9.0.zip\n` }).version).toBe('2.9.0');
  });

  it('refuses another SHA-256, another extension or version, no version, and a ZIP without a manifest key', () => {
    expect(() => checkReleaseZip(zip, { ...ok(), sha256: 'b'.repeat(64) })).toThrow(/not the package the workflow verified/);
    expect(() => checkReleaseZip(zip, { ...ok(), sha256: 'not hex' })).toThrow(/64 hexadecimal/);
    expect(() => checkReleaseZip(zip, { ...ok(), expectedId: 'a'.repeat(32) })).toThrow(/built for extension/);
    expect(() => checkReleaseZip(zip, { ...ok(), expectedId: undefined })).toThrow(/--expected-id/);
    expect(() => checkReleaseZip(zip, { ...ok(), version: '2.9.1' })).toThrow(/version 2\.9\.0, not 2\.9\.1/);
    expect(() => checkReleaseZip(zip, { ...ok(), version: undefined })).toThrow(/--version/);
    const keyless = zipEntries([['manifest.json', Buffer.from('{"version":"2.9.0"}')]], { epoch: EPOCH });
    expect(() => checkReleaseZip(keyless, { ...ok(), sha256: sha256(keyless) })).toThrow(/no "key"/);
  });

  it('reads a bare SHA-256 or a .sha256 line', () => {
    expect(parseSha256(`${'c'.repeat(64)}  x.zip`)).toBe('c'.repeat(64));
    expect(() => parseSha256('c'.repeat(63))).toThrow();
  });
});

describe('parseArgs', () => {
  const sign = ['x.zip', '--sha256', 'a'.repeat(64), '--version', '1.0.0', '--expected-id', 'a'.repeat(32), '--key', 'k.pem', '--key-fingerprint', 'b'.repeat(64), '--gh', 'g'];

  it('takes the options of its command', () => {
    expect(parseArgs('sign', sign).options['key-fingerprint']).toBe('b'.repeat(64));
  });

  it('refuses an unknown, misspelt or repeated option, and a missing required one', () => {
    expect(() => parseArgs('sign', [...sign, '--key-fingerprnt', 'c'])).toThrow(/no option --key-fingerprnt/);
    expect(() => parseArgs('sign', [...sign, '--skip-attestation', 'x'])).toThrow(/no option --skip-attestation/);
    expect(() => parseArgs('sign', [...sign, '--version', '1.0.1'])).toThrow(/given twice/);
    expect(() => parseArgs('sign', sign.filter((_, i) => i < 9 || i > 10))).toThrow(/needs --key-fingerprint/);
    expect(() => parseArgs('sign', sign.filter((_, i) => i !== 3 && i !== 4))).toThrow(/needs --version/);
    expect(() => parseArgs('sign', sign.slice(0, -2))).toThrow(/needs --gh/);
    expect(() => parseArgs('check', ['a.crx', 'a.zip'])).toThrow(/needs --key-fingerprint/);
    expect(() => parseArgs('fingerprint', ['k.pem', '--out', 'x'])).toThrow(/no option --out/);
    expect(() => parseArgs('nope', [])).toThrow(/Usage/);
  });
});

describe('the command line', () => {
  it('keygen writes an encrypted key and its public key, never over an existing file', async () => {
    const dir = join(tempDir(), 'not-made-yet');
    const out = join(dir, 'gero-crx-signing.pem');
    const { lines } = await run(['keygen', '--out', out, '--bits', '2048'], { passphrases: [PASSPHRASE, PASSPHRASE] });
    const privatePem = readFileSync(out, 'utf8');
    expect(keyEncryption(privatePem)).toMatchObject({ kdf: 'pbkdf2', iterations: KEYGEN_PBKDF2_ITERATIONS });
    const { fingerprint } = keyInfo(loadSigningKey(privatePem, PASSPHRASE));
    expect(readFileSync(join(dir, 'gero-crx-signing.pub.pem'), 'utf8')).toContain('BEGIN PUBLIC KEY');
    expect(lines.join('\n')).toContain(fingerprint);
    expect(lines.join('\n')).not.toContain('PRIVATE KEY');

    await expect(run(['keygen', '--out', out, '--bits', '2048'], { passphrases: [PASSPHRASE, PASSPHRASE] })).rejects.toThrow(/already exists/);
    await expect(run(['keygen', '--out', join(tempDir(), 'k.pem')], { passphrases: [PASSPHRASE, 'something else, longer'] })).rejects.toThrow(/differ/);
    await expect(run(['keygen', '--out', join(tempDir(), 'k.key')], { passphrases: [] })).rejects.toThrow(/\.pem file/);
    await expect(run(['keygen', '--out', join(tempDir(), 'k.pub.pem')], { passphrases: [] })).rejects.toThrow(/not a \.pub\.pem/);
  });

  it('keeps keys out of the repository and of any git work tree, links resolved', async () => {
    const inRepo = resolve('scripts', 'never-written.pem');
    await expect(run(['keygen', '--out', inRepo], { passphrases: [] })).rejects.toThrow(/outside any git repository/);
    expect(existsSync(inRepo)).toBe(false);

    const repo = tempDir();
    const link = join(tempDir(), 'link');
    symlinkSync(repo, link, 'junction');
    await expect(run(['keygen', '--out', join(link, 'keys', 'k.pem')], { passphrases: [], repoRoot: repo })).rejects.toThrow(/outside any git repository/);
    expect(existsSync(join(repo, 'keys'))).toBe(false);

    const otherCheckout = tempDir();
    mkdirSync(join(otherCheckout, '.git'));
    await expect(run(['keygen', '--out', join(otherCheckout, 'keys', 'k.pem')], { passphrases: [] })).rejects.toThrow(/outside any git repository/);
    const privateInCheckout = join(otherCheckout, 'k.pem');
    writeFileSync(privateInCheckout, signing.privatePem);
    await expect(run(['fingerprint', privateInCheckout])).rejects.toThrow(/outside any git repository/);
    const publicInCheckout = join(otherCheckout, 'k.pub.pem');
    writeFileSync(publicInCheckout, signing.publicPem);
    expect((await run(['fingerprint', publicInCheckout], { passphrases: [] })).lines[0]).toContain(signing.fingerprint);
    // A public block beside a private one does not make the file a public key file.
    const bothInCheckout = join(otherCheckout, 'both.pem');
    writeFileSync(bothInCheckout, `${signing.publicPem}${signing.privatePem}`);
    await expect(run(['fingerprint', bothInCheckout])).rejects.toThrow(/outside any git repository/);
    await expect(run(['public-key', bothInCheckout])).rejects.toThrow(/outside any git repository/);
  });

  it('sign checks the SHA-256 and the provenance of the exact bytes, then writes a CRX that check and compare-release accept', async () => {
    const files = releaseFiles();
    const attested = [];
    const gh = vi.fn(args => { attested.push({ path: args[2], sha256: sha256(readFileSync(args[2])) }); });
    const { lines } = await run(signArgs(files), { gh });
    expect(gh).toHaveBeenCalledTimes(1);
    expect(attested[0].sha256).toBe(sha256(zip));
    expect(attested[0].path).not.toBe(files.zipPath); // a private copy, deleted afterwards
    expect(existsSync(attested[0].path)).toBe(false);
    expect(gh.mock.calls[0][0]).toEqual(attestationArgs(attested[0].path));
    expect(gh.mock.calls[0][1]).toBe(trustedGhPath(ghPath, resolve('.'))); // run by its absolute path
    expect(lines).toContain(`GitHub CLI: ${gh.mock.calls[0][1]}`);
    expect(readCrx(readFileSync(files.crxPath)).zip.equals(zip)).toBe(true);
    expect(lines.join('\n')).toMatch(/byte for byte/);

    const checked = await run(['check', files.crxPath, files.zipPath, '--key-fingerprint', signing.fingerprint]);
    expect(checked.lines.join('\n')).toContain('identical');
    await expect(run(['check', files.crxPath, files.zipPath, '--key-fingerprint', 'd'.repeat(64)])).rejects.toThrow(/not the recorded/);

    // The repository's own comparison, as the runbook runs it on the signed upload.
    const compared = spawnSync(execPath, [resolve('scripts/compare-release.mjs'), files.zipPath, files.crxPath, '--expected-id', signing.crxKeyId], { encoding: 'utf8' });
    expect(compared.stdout).toContain(`CRX signed by the key of ${signing.crxKeyId}`);
    expect(compared.status).toBe(0);
  });

  it('sign never signs a file that changed on disk after its checks, and deletes a CRX that fails its final check', async () => {
    const files = releaseFiles();
    const gh = vi.fn(() => writeFileSync(files.zipPath, releaseZip(manifestKey().key)));
    // Its final check compares the CRX on disk with the ZIP on disk, which no longer match.
    await expect(run(signArgs(files), { gh })).rejects.toThrow(/compare-release finds differences[\s\S]*failed its final check and was deleted/);
    expect(existsSync(files.crxPath)).toBe(false);
  });

  it('sign takes only keygen\'s scheme, checked before the passphrase is asked for, and a passphrase of 16 characters', async () => {
    const key = loadSigningKey(signing.privatePem, PASSPHRASE);
    const fewer = releaseFiles({ keyPem: encryptPrivateKey(key, PASSPHRASE, { iterations: 600_000 }) });
    const prompted = vi.fn();
    await expect(main(signArgs(fewer), { prompt: prompted, gh: vi.fn(), log: () => {}, repoRoot: resolve('.') })).rejects.toThrow(/600000 iterations.*too weak/);
    expect(prompted).not.toHaveBeenCalled();
    expect(existsSync(fewer.crxPath)).toBe(false);

    // A strong key under another label in front of a weak one: refused before any passphrase.
    const weakPem = encryptPrivateKey(generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey, PASSPHRASE, { iterations: 2048 });
    const mixed = releaseFiles({ keyPem: signing.privatePem.replace(/ENCRYPTED PRIVATE KEY/g, 'X509 CRL') + weakPem });
    await expect(main(signArgs(mixed), { prompt: prompted, gh: vi.fn(), log: () => {}, repoRoot: resolve('.') })).rejects.toThrow(/exactly one ENCRYPTED PRIVATE KEY block/);
    expect(prompted).not.toHaveBeenCalled();
    expect(existsSync(mixed.crxPath)).toBe(false);

    const shortPassphrase = 'fifteen chars..';
    const short = releaseFiles({ keyPem: encryptPrivateKey(key, shortPassphrase) });
    await expect(run(signArgs(short), { passphrases: [shortPassphrase] })).rejects.toThrow(/passphrase needs at least 16/);
    expect(existsSync(short.crxPath)).toBe(false);
  });

  it('sign refuses a ZIP whose SHA-256 is not the published one, before the provenance check or the key', async () => {
    const files = releaseFiles();
    const gh = vi.fn();
    const args = signArgs(files);
    args[3] = 'e'.repeat(64);
    await expect(run(args, { passphrases: [], gh })).rejects.toThrow(/not the package/);
    expect(gh).not.toHaveBeenCalled();
    expect(existsSync(files.crxPath)).toBe(false);
  });

  it('sign stops when the provenance check fails, the key is not the recorded one, or the key file is weak', async () => {
    const files = releaseFiles();
    const failing = vi.fn(() => { throw new Error('gh attestation verify did not accept the ZIP: do not sign it'); });
    await expect(run(signArgs(files), { gh: failing })).rejects.toThrow(/do not sign/);
    const wrongKey = signArgs(files);
    wrongKey[wrongKey.indexOf('--key-fingerprint') + 1] = 'f'.repeat(64);
    await expect(run(wrongKey)).rejects.toThrow(/nothing was signed/);
    await expect(run(signArgs(files, ['--source-ref', 'refs/heads/feature']))).rejects.toThrow(/release branches/);
    expect(existsSync(files.crxPath)).toBe(false);

    const weak = releaseFiles({ keyPem: loadSigningKey(signing.privatePem, PASSPHRASE).export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: PASSPHRASE }) });
    await expect(run(signArgs(weak))).rejects.toThrow(/too weak/);
    expect(existsSync(weak.crxPath)).toBe(false);

    const gh = vi.fn();
    await run(signArgs(files, ['--source-ref', 'refs/heads/main']), { gh });
    expect(gh.mock.calls[0][0]).toContain('refs/heads/main');
  });

  it('sign never writes over the key, its public key, the ZIP or an existing file', async () => {
    const files = releaseFiles();
    const keyBefore = readFileSync(files.keyPath);
    const publicPath = files.keyPath.replace(/\.pem$/, '.pub.pem');
    writeFileSync(publicPath, signing.publicPem);
    await expect(run(signArgs(files, ['--out', files.keyPath]), { passphrases: [] })).rejects.toThrow(/\.crx file/);
    await expect(run(signArgs(files, ['--out', files.zipPath]), { passphrases: [] })).rejects.toThrow(/\.crx file/);
    const crxNamedLikeKey = files.keyPath.replace(/\.pem$/, '.crx');
    writeFileSync(crxNamedLikeKey, 'something');
    await expect(run(signArgs(files, ['--out', crxNamedLikeKey]), { passphrases: [] })).rejects.toThrow(/already exists/);
    expect(readFileSync(files.keyPath).equals(keyBefore)).toBe(true);
    expect(readFileSync(publicPath, 'utf8')).toBe(signing.publicPem);
    expect(readFileSync(crxNamedLikeKey, 'utf8')).toBe('something');
  });

  it('fingerprint and public-key read a public or a private key file; public-key prints only the public PEM', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'k.pub.pem'), signing.publicPem);
    writeFileSync(join(dir, 'k.key'), signing.privatePem); // any file name, not only .pem
    expect((await run(['fingerprint', join(dir, 'k.pub.pem')], { passphrases: [] })).lines[0]).toContain(signing.fingerprint);
    expect((await run(['fingerprint', join(dir, 'k.key')])).lines[0]).toContain(signing.fingerprint);
    for (const [file, passphrases] of [['k.key', [PASSPHRASE]], ['k.pub.pem', []]]) {
      const { lines } = await run(['public-key', join(dir, file)], { passphrases });
      expect(lines).toEqual([signing.publicPem.trim()]);
    }
  });
});

describe('the GitHub CLI', () => {
  it('is taken only by an absolute path to an existing gh outside any git work tree', () => {
    expect(trustedGhPath(ghPath, resolve('.'))).toMatch(new RegExp(`${GH_NAME.replace('.', '\\.')}$`));
    expect(() => trustedGhPath('gh', resolve('.'))).toThrow(/absolute path/);
    expect(() => trustedGhPath(join('.', GH_NAME), resolve('.'))).toThrow(/absolute path/);
    expect(() => trustedGhPath(join(ghDir, 'missing', GH_NAME), resolve('.'))).toThrow(/not a file/);
    const other = join(ghDir, 'not-gh.exe');
    writeFileSync(other, 'x');
    expect(() => trustedGhPath(other, resolve('.'))).toThrow(/must name/);
  });

  it('a gh planted in a checkout is never run, and nothing is signed', async () => {
    // As placed by a commit, or by anything that can write to the checkout the signer runs from.
    const checkout = tempDir();
    mkdirSync(join(checkout, '.git'));
    const planted = join(checkout, GH_NAME);
    writeFileSync(planted, 'planted');
    const files = releaseFiles();
    const gh = vi.fn();
    const args = signArgs(files);
    args[args.indexOf('--gh') + 1] = planted;
    await expect(run(args, { gh, passphrases: [] })).rejects.toThrow(/inside a git repository/);
    // The repository the script itself runs from, where the runbook's commands start.
    const inThisRepo = join(mkdtempSync(join(resolve('scripts'), '.planted-gh-')), GH_NAME);
    try {
      writeFileSync(inThisRepo, 'planted');
      args[args.indexOf('--gh') + 1] = inThisRepo;
      await expect(run(args, { gh, passphrases: [] })).rejects.toThrow(/inside a git repository/);
    } finally {
      rmSync(resolve(inThisRepo, '..'), { recursive: true, force: true });
    }
    args.splice(args.indexOf('--gh'), 2);
    await expect(run(args, { gh, passphrases: [] })).rejects.toThrow(/needs --gh/);
    expect(gh).not.toHaveBeenCalled();
    expect(existsSync(files.crxPath)).toBe(false);
  });

  it('runGh runs exactly the absolute path it is given, never a bare name', () => {
    expect(() => runGh(['-e', 'process.exit(0)'], execPath)).not.toThrow();
    expect(() => runGh(['-e', 'process.exit(3)'], execPath)).toThrow(/did not accept/);
    expect(() => runGh(['--version'], 'gh')).toThrow(/absolute path/);
  });
});

describe('applyTypedChunk', () => {
  it('drops arrow keys and control characters, honours Backspace, Enter and Ctrl+C', () => {
    expect(applyTypedChunk('', 'ab\u001b[Dc\u001b[1;5Cd\td')).toEqual({ value: 'abcdd' });
    expect(applyTypedChunk('abc', '\b\u007fz\r')).toEqual({ value: 'az', done: true });
    expect(applyTypedChunk('abc', 'x\u0003')).toEqual({ value: 'abcx', cancelled: true });
    expect(applyTypedChunk('ä', '\u007f')).toEqual({ value: '' });
  });
});

describe('insideDirectory', () => {
  it('tells a path in a folder from one beside it', () => {
    expect(insideDirectory(join('a', 'b', 'c.pem'), join('a', 'b'))).toBe(true);
    expect(insideDirectory(join('a', 'b'), join('a', 'b'))).toBe(true);
    expect(insideDirectory(join('a', 'bc', 'c.pem'), join('a', 'b'))).toBe(false);
  });
});
