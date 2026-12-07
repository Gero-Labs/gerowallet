/**
 * Verified CRX uploads (GV-157, #1958): the release owner's side, run on the owner's own
 * machine, never in CI. Once the store item has opted in, the Chrome Web Store accepts only a
 * CRX signed with the publisher's RSA key, so a stolen store login or a compromised CI cannot
 * ship an update alone. The private key never enters the repository or GitHub.
 *
 *   keygen       makes the signing key: an RSA key (3072 bits by default, 2048 at least),
 *                written as passphrase-encrypted PKCS#8 PEM, and its public key for the
 *                dashboard's Package tab. Prints the key's fingerprint.
 *   sign         takes the release ZIP the workflow verified, checks its SHA-256 against the
 *                published one and its build provenance (gh attestation verify), and wraps
 *                those exact bytes in a CRX3 signed by the key. Nothing is unpacked or re-zipped,
 *                so the archive inside the CRX is the release ZIP byte for byte.
 *   check        checks a signed CRX against the release ZIP: its signature by its own key, the
 *                key's fingerprint, the archive bytes, and compare-release.mjs's file comparison.
 *   fingerprint  prints the fingerprint of a public or private key file.
 *
 *   node scripts/sign-release-crx.mjs keygen --out D:\keys\gero-crx-signing.pem
 *   node scripts/sign-release-crx.mjs sign Gero-v2.9.0.zip --sha256 <hex> --expected-id <extension id> --key D:\keys\gero-crx-signing.pem --key-fingerprint <hex>
 *   node scripts/sign-release-crx.mjs check Gero-v2.9.0.crx Gero-v2.9.0.zip --key-fingerprint <hex>
 *
 * The fingerprint is the SHA-256 of the public key's DER SubjectPublicKeyInfo. The CRX's own ID
 * is derived from the signing key (its first 16 bytes), not from the extension: the store checks
 * the signature, then repackages with the item's own key before publication.
 *
 * A passphrase is read from the terminal without echo, or one line per prompt from piped stdin.
 * Only Node built-ins are used (reading and comparing need no npm install).
 * Runbook: .github/runbooks/chrome-web-store.md, "Verified CRX uploads".
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { comparePackages, describeComparison, isIdentical, loadPackage } from './compare-release.mjs';
import { extensionIdOfCrxId, readCrx, readZip, sha256 } from './release-zip.mjs';

export const MIN_KEY_BITS = 2048;
export const DEFAULT_KEY_BITS = 3072;
export const MIN_PASSPHRASE_LENGTH = 12;
export const RELEASE_REPO = 'Gero-Labs/gerowallet';
export const RELEASE_WORKFLOW = '.github/workflows/chrome-web-store.yml';
export const RELEASE_SOURCE_REF = 'refs/heads/development';
/** The branches the release environments may deploy from (runbook: GitHub). */
export const RELEASE_BRANCHES = ['refs/heads/development', 'refs/heads/main'];
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SIGNED_DATA_PREFIX = Buffer.from('CRX3 SignedData\x00', 'latin1');
const SHA256_HEX = /^[0-9a-f]{64}$/;

const varint = n => { const out = []; do { let byte = n & 0x7f; n >>>= 7; if (n) byte |= 0x80; out.push(byte); } while (n); return Buffer.from(out); };
/** One length-delimited protocol buffer field. */
const field = (number, bytes) => Buffer.concat([varint((number << 3) | 2), varint(bytes.length), bytes]);
const uint32le = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

/** True when `path` is `root` or inside it (case-insensitive on Windows). */
export function insideDirectory(path, root) {
  const norm = p => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  const rel = relative(norm(root), norm(path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * `path` with symbolic links and junctions resolved: the deepest folder of it that exists, through
 * realpath, followed by the parts that do not exist yet.
 */
export function realPathOf(path) {
  let existing = resolve(path);
  const rest = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) return resolve(path);
    rest.unshift(basename(existing));
    existing = parent;
  }
  return join(realpathSync.native(existing), ...rest);
}

function refuseInsideRepo(path, what, repoRoot) {
  const roots = [resolve(repoRoot), realPathOf(repoRoot)];
  const paths = [resolve(path), realPathOf(path)];
  if (roots.some(root => paths.some(p => insideDirectory(p, root)))) {
    throw new Error(`${what} must be kept outside the repository (${repoRoot}), not at ${resolve(path)}`);
  }
}

/** The fingerprint (SHA-256 of the DER SPKI, hex) and the CRX key ID of a public key. */
export function keyInfo(key) {
  const publicKey = key.type === 'private' ? createPublicKey(key) : key;
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const digest = createHash('sha256').update(spki).digest();
  return { fingerprint: digest.toString('hex'), crxKeyId: extensionIdOfCrxId(digest.subarray(0, 16)), bits: publicKey.asymmetricKeyDetails?.modulusLength, spki };
}

/** Refuses a key that is not RSA of at least MIN_KEY_BITS bits (a KeyObject, or its shape in tests). */
export function assertRsaKey(key) {
  if (key.asymmetricKeyType !== 'rsa') throw new Error(`The signing key must be an RSA key, not ${key.asymmetricKeyType}`);
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
  if (bits < MIN_KEY_BITS) throw new Error(`The signing key has ${bits} bits; at least ${MIN_KEY_BITS} are needed`);
}

/** A new signing key: { privatePem (encrypted PKCS#8), publicPem (SPKI), fingerprint, crxKeyId, bits }. */
export function generateSigningKey({ bits = DEFAULT_KEY_BITS, passphrase }) {
  if (!Number.isInteger(bits) || bits < MIN_KEY_BITS || bits % 8) throw new Error(`--bits must be a multiple of 8 and at least ${MIN_KEY_BITS}`);
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH) throw new Error(`The passphrase needs at least ${MIN_PASSPHRASE_LENGTH} characters`);
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: bits, publicExponent: 0x10001 });
  return {
    privatePem: privateKey.export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase }),
    publicPem: publicKey.export({ format: 'pem', type: 'spki' }),
    ...keyInfo(publicKey),
  };
}

export const isEncryptedPem = pem => /-----BEGIN ENCRYPTED PRIVATE KEY-----|Proc-Type:\s*4,ENCRYPTED/.test(String(pem));

/** The private key of a PEM file's text (PKCS#8 or PKCS#1, encrypted or not); RSA, 2048 bits or more. */
export function loadSigningKey(pem, passphrase) {
  let key;
  try {
    key = createPrivateKey(passphrase === undefined ? { key: pem, format: 'pem' } : { key: pem, format: 'pem', passphrase });
  } catch (error) {
    if (isEncryptedPem(pem)) throw new Error('Could not decrypt the signing key: wrong passphrase?');
    throw new Error(`Not a readable private key: ${error.message}`);
  }
  assertRsaKey(key);
  return key;
}

/** A public key from a PEM file's text: a public key, or the public half of a private key. */
export function loadPublicKey(pem, passphrase) {
  if (/-----BEGIN (?:RSA )?PUBLIC KEY-----/.test(String(pem))) return createPublicKey({ key: pem, format: 'pem' });
  return createPublicKey(loadSigningKey(pem, passphrase));
}

/**
 * A CRX3 file holding `zip` unchanged, signed by `privateKey` with SHA-256 and RSA PKCS#1 v1.5,
 * as Chrome's own packer writes it: one sha256_with_rsa proof (field 2) by the key whose hash
 * is the CRX ID in signed_header_data (field 10000).
 */
export function packCrx3(zip, privateKey) {
  assertRsaKey(privateKey);
  const { spki } = keyInfo(privateKey);
  const crxId = createHash('sha256').update(spki).digest().subarray(0, 16);
  const signedHeader = field(1, crxId);
  const signature = sign('sha256', Buffer.concat([SIGNED_DATA_PREFIX, uint32le(signedHeader.length), signedHeader, zip]), privateKey);
  const header = Buffer.concat([field(2, Buffer.concat([field(1, spki), field(2, signature)])), field(10000, signedHeader)]);
  return Buffer.concat([Buffer.from('Cr24', 'latin1'), uint32le(3), uint32le(header.length), header, zip]);
}

/** The SHA-256 named by a `.sha256` file's text (`<hex>  <name>`), or by a bare hex value. */
export function parseSha256(text) {
  const hex = String(text).trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!SHA256_HEX.test(hex)) throw new Error('The published SHA-256 must be 64 hexadecimal digits');
  return hex;
}

/** Checks the release ZIP before it is signed; returns { sha256, version, extensionId }. */
export function checkReleaseZip(zip, { sha256: expectedSha256, expectedId, version }) {
  const actual = sha256(zip);
  if (actual !== parseSha256(expectedSha256)) throw new Error(`The ZIP's SHA-256 is ${actual}, not the published ${expectedSha256}: this is not the package the workflow verified`);
  const files = readZip(zip);
  let manifest;
  try { manifest = JSON.parse(files.get('manifest.json')?.toString('utf8')); } catch { throw new Error('The ZIP has no readable manifest.json'); }
  if (version !== undefined && manifest.version !== version) throw new Error(`The ZIP is version ${manifest.version}, not ${version}`);
  if (typeof manifest.key !== 'string' || !manifest.key) throw new Error('The ZIP\'s manifest.json has no "key": it was not built for a store listing');
  const extensionId = extensionIdOfCrxId(createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest().subarray(0, 16));
  if (!/^[a-p]{32}$/.test(expectedId ?? '')) throw new Error('--expected-id must be the 32-letter extension ID of the store listing');
  if (extensionId !== expectedId) throw new Error(`The ZIP is built for extension ${extensionId}, not ${expectedId}`);
  return { sha256: actual, version: manifest.version, extensionId };
}

/** Checks a signed CRX against the release ZIP; returns { crxKeyId, fingerprint, comparison }. */
export function checkSignedCrx(crx, zip, { fingerprint, crxPath, zipPath } = {}) {
  const { extensionId: crxKeyId, zip: archive } = readCrx(crx);
  const proofKey = crxProofKey(crx);
  const info = keyInfo(createPublicKey({ key: proofKey, format: 'der', type: 'spki' }));
  if (info.crxKeyId !== crxKeyId) throw new Error('The CRX names another key than the one that signed it');
  if (fingerprint !== undefined && info.fingerprint !== parseSha256(fingerprint)) {
    throw new Error(`The CRX is signed by the key ${info.fingerprint}, not the recorded ${fingerprint}`);
  }
  if (!archive.equals(Buffer.from(zip))) throw new Error('The archive inside the CRX is not the release ZIP byte for byte');
  const comparison = crxPath && zipPath ? comparePackages(loadPackage(zipPath), loadPackage(crxPath)) : null;
  if (comparison && !isIdentical(comparison)) throw new Error(`compare-release finds differences:\n${describeComparison(comparison, { a: zipPath, b: crxPath })}`);
  return { crxKeyId, fingerprint: info.fingerprint, bits: info.bits, comparison };
}

/** The public key of the single sha256_with_rsa proof a signed upload must carry. */
function crxProofKey(crx) {
  const buf = Buffer.from(crx);
  const header = buf.subarray(12, 12 + buf.readUInt32LE(8));
  const proofs = protoFields(header).filter(([n]) => n === 2 || n === 3);
  if (proofs.length !== 1 || proofs[0][0] !== 2) throw new Error('A signed upload carries exactly one RSA proof');
  const key = protoFields(proofs[0][1]).find(([n]) => n === 1)?.[1];
  if (!key) throw new Error('The CRX proof has no public key');
  return key;
}

function protoFields(buf) {
  const fields = [];
  let pos = 0;
  const read = () => { let value = 0; let shift = 0; for (;;) { const byte = buf[pos++]; if (byte === undefined || shift > 28) throw new Error('Corrupt CRX header'); value += (byte & 0x7f) * 2 ** shift; if (!(byte & 0x80)) return value; shift += 7; } };
  while (pos < buf.length) {
    const key = read();
    if ((key & 7) !== 2) throw new Error('Corrupt CRX header');
    const length = read();
    fields.push([Math.floor(key / 8), buf.subarray(pos, pos + length)]);
    pos += length;
    if (pos > buf.length) throw new Error('Corrupt CRX header');
  }
  return fields;
}

/** gh's arguments to check the ZIP's build provenance, as the runbook's "Release integrity" does. */
export const attestationArgs = (zipPath, { repo = RELEASE_REPO, sourceRef = RELEASE_SOURCE_REF } = {}) =>
  ['attestation', 'verify', zipPath, '--repo', repo, '--signer-workflow', `${repo}/${RELEASE_WORKFLOW}`, '--source-ref', sourceRef];

function runGh(args) {
  const result = spawnSync('gh', args, { stdio: 'inherit' });
  if (result.error?.code === 'ENOENT') throw new Error('The GitHub CLI (gh) is not installed; it checks the ZIP\'s build provenance');
  if (result.status !== 0) throw new Error('gh attestation verify did not accept the ZIP: do not sign it');
}

let pipedLines;
async function readPipedLine() {
  if (!pipedLines) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    // Windows PowerShell pipes text with a byte order mark when $OutputEncoding is UTF-8.
    pipedLines = Buffer.concat(chunks).toString('utf8').replace(/^﻿/, '').split(/\r?\n/);
  }
  if (!pipedLines.length) throw new Error('No passphrase on stdin');
  return pipedLines.shift();
}

/** Reads a passphrase: without echo from a terminal, else one line of piped stdin. */
export async function promptPassphrase(question) {
  process.stderr.write(question);
  const { stdin } = process;
  if (!stdin.isTTY) { const line = await readPipedLine(); process.stderr.write('\n'); return line; }
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.resume();
  return new Promise((resolvePromise, reject) => {
    let value = '';
    const finish = () => { stdin.off('data', onData); stdin.setRawMode(false); stdin.pause(); process.stderr.write('\n'); };
    const onData = chunk => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') { finish(); resolvePromise(value); return; }
        if (ch === '\u0003') { finish(); reject(new Error('Cancelled')); return; }
        if (ch === '\b' || ch === '\u007f') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const name = arg.slice(2);
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`${arg} needs a value`);
    options[name] = argv[++i];
  }
  return { positional, options };
}

const USAGE = [
  'Usage:',
  '  node scripts/sign-release-crx.mjs keygen --out <private-key.pem> [--bits 3072]',
  '  node scripts/sign-release-crx.mjs sign <Gero-v<version>.zip> --sha256 <hex> | --sha256-file <file.sha256> --expected-id <extension id> --key <private-key.pem>',
  '        [--key-fingerprint <hex>] [--version <version>] [--out <file.crx>] [--source-ref refs/heads/development|refs/heads/main]',
  '  node scripts/sign-release-crx.mjs check <file.crx> <Gero-v<version>.zip> [--key-fingerprint <hex>]',
  '  node scripts/sign-release-crx.mjs fingerprint <public-or-private-key.pem>',
].join('\n');

async function readKeyFile(path, prompt) {
  const pem = readFileSync(path, 'utf8');
  return { pem, passphrase: isEncryptedPem(pem) ? await prompt(`Passphrase of ${path}: `) : undefined };
}

/** The command line; `io` replaces the prompt, gh and the log in tests. Returns the lines printed. */
export async function main(argv, { prompt = promptPassphrase, gh = runGh, log = console.log, repoRoot = REPO_ROOT } = {}) {
  const [command, ...rest] = argv;
  const { positional, options } = parseArgs(rest);
  if (command === 'keygen') {
    if (!options.out || positional.length) throw new Error(USAGE);
    const out = resolve(options.out);
    const publicOut = out.replace(/(\.pem)?$/i, '.pub.pem');
    refuseInsideRepo(out, 'The signing key', repoRoot);
    for (const path of [out, publicOut]) if (existsSync(path)) throw new Error(`${path} already exists; nothing was written`);
    const passphrase = await prompt(`New passphrase for the signing key (at least ${MIN_PASSPHRASE_LENGTH} characters): `);
    if ((await prompt('Repeat it: ')) !== passphrase) throw new Error('The passphrases differ; nothing was written');
    const key = generateSigningKey({ bits: options.bits === undefined ? DEFAULT_KEY_BITS : Number(options.bits), passphrase });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, key.privatePem, { flag: 'wx', mode: 0o600 });
    try {
      writeFileSync(publicOut, key.publicPem, { flag: 'wx' });
    } catch (error) {
      // No half-written pair: a retry would otherwise stop at "already exists".
      rmSync(out, { force: true });
      throw error;
    }
    log(`Private key (encrypted): ${out}`);
    log(`Public key for the dashboard's Package tab: ${publicOut}`);
    log(`RSA ${key.bits} bits, fingerprint ${key.fingerprint} (CRX key ID ${key.crxKeyId})`);
    log('Back up the private key and its passphrase offline now, apart from each other. Never put the key in the repository, CI or a Google account.');
    log('');
    log(key.publicPem.trim());
    return;
  }
  if (command === 'fingerprint') {
    if (positional.length !== 1) throw new Error(USAGE);
    const { pem, passphrase } = await readKeyFile(positional[0], prompt);
    const info = keyInfo(loadPublicKey(pem, passphrase));
    log(`RSA ${info.bits} bits, fingerprint ${info.fingerprint} (CRX key ID ${info.crxKeyId})`);
    return;
  }
  if (command === 'sign') {
    if (positional.length !== 1 || !options.key) throw new Error(USAGE);
    const zipPath = resolve(positional[0]);
    if (options.sha256 === undefined === (options['sha256-file'] === undefined)) throw new Error('Give the published SHA-256 with --sha256 <hex> or --sha256-file <file.sha256>');
    const published = parseSha256(options.sha256 ?? readFileSync(options['sha256-file'], 'utf8'));
    refuseInsideRepo(options.key, 'The signing key', repoRoot);
    const zip = readFileSync(zipPath);
    const release = checkReleaseZip(zip, { sha256: published, expectedId: options['expected-id'], version: options.version });
    log(`${zipPath}: SHA-256 ${release.sha256} as published; version ${release.version} for ${release.extensionId}`);
    // Never skipped: without gh, or with GitHub unreachable, nothing is signed.
    const sourceRef = options['source-ref'] ?? RELEASE_SOURCE_REF;
    if (!RELEASE_BRANCHES.includes(sourceRef)) throw new Error(`--source-ref must be one of the release branches: ${RELEASE_BRANCHES.join(', ')}`);
    gh(attestationArgs(zipPath, { sourceRef }));
    log(`Build provenance checked: made by the release workflow on ${sourceRef}`);
    const { pem, passphrase } = await readKeyFile(options.key, prompt);
    if (passphrase === undefined) log('Warning: the signing key file is not protected by a passphrase');
    const key = loadSigningKey(pem, passphrase);
    const info = keyInfo(key);
    if (options['key-fingerprint'] !== undefined && info.fingerprint !== parseSha256(options['key-fingerprint'])) {
      throw new Error(`The key ${options.key} has the fingerprint ${info.fingerprint}, not the recorded ${options['key-fingerprint']}; nothing was signed`);
    }
    const crxPath = resolve(options.out ?? zipPath.replace(/(\.zip)?$/i, '.crx'));
    if (crxPath === zipPath) throw new Error('--out must not be the ZIP itself');
    const crx = packCrx3(zip, key);
    const checked = checkSignedCrx(crx, zip, { fingerprint: info.fingerprint });
    writeFileSync(crxPath, crx);
    checkSignedCrx(readFileSync(crxPath), zip, { fingerprint: info.fingerprint, crxPath, zipPath });
    log(`${crxPath}: signed by the key ${checked.fingerprint} (RSA ${checked.bits} bits, CRX key ID ${checked.crxKeyId})`);
    log(`The archive inside is the release ZIP byte for byte; compare-release finds the files identical. CRX SHA-256 ${sha256(crx)}`);
    return;
  }
  if (command === 'check') {
    if (positional.length !== 2) throw new Error(USAGE);
    const [crxPath, zipPath] = positional.map(path => resolve(path));
    const result = checkSignedCrx(readFileSync(crxPath), readFileSync(zipPath), { fingerprint: options['key-fingerprint'], crxPath, zipPath });
    log(`${crxPath}: signed by the key ${result.fingerprint} (RSA ${result.bits} bits, CRX key ID ${result.crxKeyId})`);
    log(`The archive inside is ${zipPath} byte for byte; compare-release: ${describeComparison(result.comparison)}`);
    if (options['key-fingerprint'] === undefined) log('Key fingerprint not checked: pass --key-fingerprint with the recorded one');
    return;
  }
  throw new Error(USAGE);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`sign-release-crx: ${error.message}`);
    process.exitCode = 1;
  }
}
