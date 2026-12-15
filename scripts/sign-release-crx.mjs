/**
 * Verified CRX uploads (GV-157, #1958): the release owner's side, run on the owner's own
 * machine, never in CI. Once the store item has opted in, the Chrome Web Store accepts only a
 * CRX signed with the publisher's RSA key, so a stolen store login or a compromised CI cannot
 * ship an update alone. The private key never enters a repository or GitHub.
 *
 *   keygen       makes the signing key: an RSA key (3072 bits by default, 2048 at least),
 *                written as encrypted PKCS#8 PEM (PBES2: PBKDF2-HMAC-SHA256 with 1,000,000
 *                iterations, AES-256-CBC), and its public key for the dashboard's Package tab.
 *   sign         takes the release ZIP the workflow verified, checks its SHA-256 against the
 *                published one and its build provenance (gh attestation verify, on a private
 *                copy of exactly the bytes it signs), and wraps those bytes in a CRX3 signed by
 *                the key. Nothing is unpacked or re-zipped, so the archive inside the CRX is the
 *                release ZIP byte for byte.
 *   check        checks a signed CRX against the release ZIP: its signature by its own key, the
 *                key's fingerprint, the archive bytes, and compare-release.mjs's file comparison.
 *   fingerprint  prints the fingerprint of a public or private key file.
 *   public-key   prints only the public key (PEM) of a public or private key file.
 *
 *   node scripts/sign-release-crx.mjs keygen --out D:\keys\gero-crx-signing.pem
 *   node scripts/sign-release-crx.mjs sign Gero-v2.9.0.zip --sha256 <hex> --version 2.9.0 --expected-id <extension id> --key D:\keys\gero-crx-signing.pem --key-fingerprint <hex> --gh "C:\Program Files\GitHub CLI\gh.exe"
 *   node scripts/sign-release-crx.mjs check Gero-v2.9.0.crx Gero-v2.9.0.zip --key-fingerprint <hex>
 *
 * The fingerprint is the SHA-256 of the public key's DER SubjectPublicKeyInfo. The CRX's own ID
 * is derived from the signing key (its first 16 bytes), not from the extension: the store checks
 * the signature, then repackages with the item's own key before publication.
 *
 * A key file is refused inside any git work tree. `sign` takes only a key file that is one key
 * block encrypted as `keygen` encrypts one, with a passphrase of at least 16 characters, signs
 * with the very bytes it checked, and deletes a CRX that fails its final check. A passphrase is
 * read from the terminal without echo, or one line per prompt from piped stdin. Only Node
 * built-ins and the two sibling scripts are loaded: no dependency code runs beside the key. The
 * one program it starts, the GitHub CLI, is run only by the absolute path given with --gh, never
 * by a bare name (on Windows a bare name is looked for in the current folder first, and the
 * signer runs from a checkout).
 * Runbook: .github/runbooks/chrome-web-store.md, "Verified CRX uploads".
 */
import { createCipheriv, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, pbkdf2Sync, randomBytes, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { comparePackages, describeComparison, isIdentical, loadPackage } from './compare-release.mjs';
import { extensionIdOfCrxId, readCrx, readZip, sha256 } from './release-zip.mjs';

export const MIN_KEY_BITS = 2048;
export const DEFAULT_KEY_BITS = 3072;
export const MIN_PASSPHRASE_LENGTH = 16;
/**
 * PBKDF2-HMAC-SHA256 iterations keygen uses. sign takes only keygen's scheme (PBKDF2-HMAC-SHA256
 * with at least this many iterations, AES-256-CBC) and a passphrase of MIN_PASSPHRASE_LENGTH.
 */
export const KEYGEN_PBKDF2_ITERATIONS = 1_000_000;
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

// ---------------------------------------------------------------------------------------------
// Paths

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

/** The git work tree `path` lies in (a folder above it holds `.git`), or null. */
export function gitWorkTreeOf(path) {
  for (let dir = dirname(realPathOf(path)); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/** Refuses a key path inside this repository or any git work tree, links resolved. */
function refuseInsideRepo(path, what, repoRoot) {
  const roots = [resolve(repoRoot), realPathOf(repoRoot)];
  const paths = [resolve(path), realPathOf(path)];
  const workTree = gitWorkTreeOf(path);
  if (workTree || roots.some(root => paths.some(p => insideDirectory(p, root)))) {
    throw new Error(`${what} must be kept outside any git repository (${workTree ?? repoRoot}), not at ${resolve(path)}`);
  }
}

const samePath = (a, b) => (process.platform === 'win32' ? realPathOf(a).toLowerCase() === realPathOf(b).toLowerCase() : realPathOf(a) === realPathOf(b));

// ---------------------------------------------------------------------------------------------
// DER, for the encrypted key file

const derLength = n => {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let x = n; x; x = Math.floor(x / 256)) bytes.unshift(x & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const der = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]); };
const derSeq = (...parts) => der(0x30, ...parts);
const derOctets = bytes => der(0x04, bytes);
const derInt = n => {
  let hex = n.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const bytes = Buffer.from(hex, 'hex');
  return der(0x02, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
};
const derOid = dotted => {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [40 * a + b];
  for (const value of rest) {
    const part = [value & 0x7f];
    for (let x = Math.floor(value / 128); x; x = Math.floor(x / 128)) part.unshift((x & 0x7f) | 0x80);
    out.push(...part);
  }
  return der(0x06, Buffer.from(out));
};
const OID = {
  pbes2: '1.2.840.113549.1.5.13',
  pbkdf2: '1.2.840.113549.1.5.12',
  hmacSha256: '1.2.840.113549.2.9',
  aes256Cbc: '2.16.840.1.101.3.4.1.42',
};
const oidBody = dotted => derOid(dotted).subarray(2);

function derRead(buf, pos) {
  if (pos + 2 > buf.length) throw new Error('Corrupt key file');
  let length = buf[pos + 1];
  let start = pos + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count > 4) throw new Error('Corrupt key file');
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + buf[start + i];
    start += count;
  }
  if (start + length > buf.length) throw new Error('Corrupt key file');
  return { tag: buf[pos], start, end: start + length, body: buf.subarray(start, start + length) };
}
const derChildren = (buf, node) => { const out = []; for (let p = node.start; p < node.end;) { const child = derRead(buf, p); out.push(child); p = child.end; } return out; };
const derUint = node => node.body.reduce((value, byte) => value * 256 + byte, 0);
const pem = (label, bytes) => `-----BEGIN ${label}-----\n${bytes.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;

/**
 * An encrypted PKCS#8 PEM of `privateKey`: PBES2 with PBKDF2-HMAC-SHA256 and AES-256-CBC. Node's own
 * export takes no iteration count (OpenSSL's default is 2048), so the structure is written here;
 * OpenSSL, and so Node's createPrivateKey, reads it back with the passphrase.
 */
export function encryptPrivateKey(privateKey, passphrase, { iterations = KEYGEN_PBKDF2_ITERATIONS } = {}) {
  const plain = privateKey.export({ format: 'der', type: 'pkcs8' });
  const salt = randomBytes(16);
  const iv = randomBytes(16);
  const key = pbkdf2Sync(Buffer.from(passphrase, 'utf8'), salt, iterations, 32, 'sha256');
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const algorithm = derSeq(derOid(OID.pbes2), derSeq(
    derSeq(derOid(OID.pbkdf2), derSeq(derOctets(salt), derInt(iterations), derInt(32), derSeq(derOid(OID.hmacSha256), Buffer.from([0x05, 0x00])))),
    derSeq(derOid(OID.aes256Cbc), derOctets(iv)),
  ));
  return pem('ENCRYPTED PRIVATE KEY', derSeq(algorithm, derOctets(encrypted)));
}

const ONE_KEY_BLOCK = 'The signing key file must hold exactly one ENCRYPTED PRIVATE KEY block and nothing else; make the key with keygen';

/**
 * The DER of a key file that is exactly one ENCRYPTED PRIVATE KEY block, as keygen writes it, with
 * only whitespace around it. Anything else is refused: with several blocks, one key could pass the
 * strength check while OpenSSL decrypts another (it reads the first block whose label it knows).
 */
export function singleEncryptedKeyDer(text) {
  const match = /^\s*-----BEGIN ENCRYPTED PRIVATE KEY-----\r?\n([A-Za-z0-9+/=\r\n]+)-----END ENCRYPTED PRIVATE KEY-----\s*$/.exec(String(text));
  const body = match?.[1].replace(/[\r\n]+/g, '');
  const der = body ? Buffer.from(body, 'base64') : Buffer.alloc(0);
  let whole = false;
  try { whole = der.length > 0 && der.toString('base64') === body && derRead(der, 0).end === der.length; } catch { /* not DER */ }
  if (!whole) throw new Error(ONE_KEY_BLOCK);
  return der;
}

/** keyEncryption's reading of an encrypted PKCS#8 key's DER. */
function pkcs8Encryption(buf) {
  try {
    const [algorithm] = derChildren(buf, derRead(buf, 0));
    const [scheme, params] = derChildren(buf, algorithm);
    if (!scheme.body.equals(oidBody(OID.pbes2))) return { encrypted: true, kdf: 'other' };
    const [kdf, encryptionScheme] = derChildren(buf, params);
    const [kdfOid, kdfParams] = derChildren(buf, kdf);
    if (!kdfOid.body.equals(oidBody(OID.pbkdf2))) return { encrypted: true, kdf: 'other' };
    const values = derChildren(buf, kdfParams);
    const prfAlgorithm = values.slice(2).find(node => node.tag === 0x30);
    const prfOid = prfAlgorithm && derChildren(buf, prfAlgorithm)[0];
    const [cipherOid] = derChildren(buf, encryptionScheme);
    return {
      encrypted: true,
      kdf: 'pbkdf2',
      iterations: derUint(values[1]),
      prf: prfOid?.body.equals(oidBody(OID.hmacSha256)) ? 'hmacWithSHA256' : 'other',
      cipher: cipherOid.body.equals(oidBody(OID.aes256Cbc)) ? 'aes-256-cbc' : 'other',
    };
  } catch {
    return { encrypted: true, kdf: 'other' };
  }
}

/**
 * How a key file is protected: { encrypted, kdf, iterations?, prf?, cipher? }. Only a file that is
 * one encrypted PKCS#8 block with PBES2 and PBKDF2 is read in detail; anything else reports kdf
 * 'none' or 'other'. prf is 'hmacWithSHA256' or 'other' (an absent PRF is PBKDF2's default,
 * HMAC-SHA1); cipher is 'aes-256-cbc' or 'other'.
 */
export function keyEncryption(text) {
  if (!isEncryptedPem(text)) return { encrypted: false, kdf: 'none' };
  try {
    return pkcs8Encryption(singleEncryptedKeyDer(text));
  } catch {
    return { encrypted: true, kdf: 'other' };
  }
}

const KEYGEN_SCHEME = `PBKDF2-HMAC-SHA256 with at least ${KEYGEN_PBKDF2_ITERATIONS} iterations and AES-256-CBC`;

/**
 * Refuses a key file not encrypted as keygen encrypts one: a copy of it could be attacked more
 * cheaply. Returns the DER it checked; sign decrypts exactly those bytes (loadEncryptedSigningKey).
 */
export function assertStrongKeyFile(text) {
  if (!isEncryptedPem(text)) throw new Error('The signing key file is not encrypted; make the key with keygen');
  const der = singleEncryptedKeyDer(text);
  const p = pkcs8Encryption(der);
  if (p.kdf === 'pbkdf2' && p.iterations >= KEYGEN_PBKDF2_ITERATIONS && p.prf === 'hmacWithSHA256' && p.cipher === 'aes-256-cbc') return der;
  const how = p.kdf === 'pbkdf2'
    ? `PBKDF2-${p.prf === 'hmacWithSHA256' ? 'HMAC-SHA256' : '(another PRF)'} with ${p.iterations} iterations and ${p.cipher === 'aes-256-cbc' ? 'AES-256-CBC' : 'another cipher'}`
    : 'an unknown or legacy scheme';
  throw new Error(`The signing key file is encrypted with ${how}: too weak, or not keygen's scheme (${KEYGEN_SCHEME}). Make the key with keygen`);
}

/** Refuses a passphrase shorter than keygen accepts. */
function assertPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH) throw new Error(`The passphrase needs at least ${MIN_PASSPHRASE_LENGTH} characters`);
}

// ---------------------------------------------------------------------------------------------
// Keys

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
  assertPassphrase(passphrase);
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: bits, publicExponent: 0x10001 });
  return {
    privatePem: encryptPrivateKey(privateKey, passphrase),
    publicPem: publicKey.export({ format: 'pem', type: 'spki' }),
    ...keyInfo(publicKey),
  };
}

export const isEncryptedPem = text => /-----BEGIN ENCRYPTED PRIVATE KEY-----|Proc-Type:\s*4,ENCRYPTED/.test(String(text));
/** A public key file only: a file that also holds a private key block is treated as a private key file. */
const isPublicPem = text => /-----BEGIN (?:RSA )?PUBLIC KEY-----/.test(String(text)) && !/PRIVATE KEY-----/.test(String(text));

/** The private key of a PEM file's text (PKCS#8 or PKCS#1, encrypted or not); RSA, 2048 bits or more. */
export function loadSigningKey(text, passphrase) {
  let key;
  try {
    key = createPrivateKey(passphrase === undefined ? { key: text, format: 'pem' } : { key: text, format: 'pem', passphrase });
  } catch (error) {
    if (isEncryptedPem(text)) throw new Error('Could not decrypt the signing key: wrong passphrase?');
    throw new Error(`Not a readable private key: ${error.message}`);
  }
  assertRsaKey(key);
  return key;
}

/**
 * The signing key from the DER that assertStrongKeyFile checked (encrypted PKCS#8), decrypted with
 * `passphrase`; RSA, 2048 bits or more. sign never parses the PEM a second time.
 */
export function loadEncryptedSigningKey(der, passphrase) {
  let key;
  try {
    key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8', passphrase });
  } catch {
    throw new Error('Could not decrypt the signing key: wrong passphrase?');
  }
  assertRsaKey(key);
  return key;
}

/** A public key from a PEM file's text: a public key, or the public half of a private key. */
export function loadPublicKey(text, passphrase) {
  if (isPublicPem(text)) return createPublicKey({ key: text, format: 'pem' });
  return createPublicKey(loadSigningKey(text, passphrase));
}

// ---------------------------------------------------------------------------------------------
// CRX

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
  if (!SHA256_HEX.test(hex)) throw new Error('A SHA-256 must be 64 hexadecimal digits');
  return hex;
}

/** Checks the release ZIP before it is signed; returns { sha256, version, extensionId }. */
export function checkReleaseZip(zip, { sha256: expectedSha256, expectedId, version }) {
  const actual = sha256(zip);
  if (actual !== parseSha256(expectedSha256)) throw new Error(`The ZIP's SHA-256 is ${actual}, not the published ${expectedSha256}: this is not the package the workflow verified`);
  if (typeof version !== 'string' || !version) throw new Error('--version must name the version being released');
  const files = readZip(zip);
  let manifest;
  try { manifest = JSON.parse(files.get('manifest.json')?.toString('utf8')); } catch { throw new Error('The ZIP has no readable manifest.json'); }
  if (manifest.version !== version) throw new Error(`The ZIP is version ${manifest.version}, not ${version}`);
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

// ---------------------------------------------------------------------------------------------
// Provenance and prompts

/** gh's arguments to check the ZIP's build provenance, as the runbook's "Release integrity" does. */
export const attestationArgs = (zipPath, { repo = RELEASE_REPO, sourceRef = RELEASE_SOURCE_REF } = {}) =>
  ['attestation', 'verify', zipPath, '--repo', repo, '--signer-workflow', `${repo}/${RELEASE_WORKFLOW}`, '--source-ref', sourceRef];

/**
 * The GitHub CLI to run, as given by --gh: an absolute path to an existing gh (gh.exe on Windows),
 * outside this repository and any git work tree, links resolved. Never a bare name: on Windows,
 * Node looks for a bare name in the current folder before PATH, and the signer runs from a
 * checkout, so a gh.exe placed there would answer the provenance check.
 */
export function trustedGhPath(path, repoRoot) {
  const how = 'in Windows PowerShell: (Get-Command gh -CommandType Application).Source';
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error(`--gh must be the absolute path of the GitHub CLI (${how}), not ${path}`);
  const real = realPathOf(path);
  if (!existsSync(real) || !statSync(real).isFile()) throw new Error(`--gh ${path} is not a file`);
  const expected = process.platform === 'win32' ? 'gh.exe' : 'gh';
  const name = process.platform === 'win32' ? basename(real).toLowerCase() : basename(real);
  if (name !== expected) throw new Error(`--gh must name ${expected}, not ${basename(real)}`);
  const workTree = gitWorkTreeOf(real);
  if (workTree || insideDirectory(real, realPathOf(repoRoot)) || insideDirectory(resolve(path), repoRoot)) {
    throw new Error(`--gh ${path} is inside a git repository (${workTree ?? repoRoot}); use the installed GitHub CLI`);
  }
  return real;
}

/** Runs the GitHub CLI at `ghPath` (an absolute path from trustedGhPath) with `args`. */
export function runGh(args, ghPath) {
  if (!isAbsolute(String(ghPath))) throw new Error('The GitHub CLI is run only by its absolute path');
  const result = spawnSync(ghPath, args, { stdio: 'inherit', shell: false });
  if (result.error) throw new Error(`Could not run ${ghPath}: ${result.error.message}`);
  if (result.status !== 0) throw new Error('gh attestation verify did not accept the ZIP: do not sign it');
}

/**
 * Checks the provenance of exactly `zip`: gh reads a fresh private copy of those bytes, so a file
 * changed on disk between the checks and the signature cannot be the one gh accepted.
 */
function verifyProvenanceOf(zip, name, gh, ghPath, sourceRef) {
  const dir = mkdtempSync(join(tmpdir(), 'gero-crx-provenance-'));
  try {
    const copy = join(dir, basename(name));
    writeFileSync(copy, zip, { flag: 'wx' });
    gh(attestationArgs(copy, { sourceRef }), ghPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let pipedLines;
async function readPipedLine() {
  if (!pipedLines) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    // Windows PowerShell pipes text with a byte order mark when $OutputEncoding is UTF-8.
    pipedLines = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  }
  if (!pipedLines.length) throw new Error('No passphrase on stdin');
  return pipedLines.shift();
}

/**
 * The passphrase typed in one chunk of raw terminal input, given the text so far: Enter ends it,
 * Backspace removes a character, Ctrl+C cancels, and escape sequences (arrow keys and the like)
 * and other control characters are dropped.
 */
export function applyTypedChunk(value, chunk) {
  let escape = false;
  for (const ch of chunk) {
    if (escape) { if (/[A-Za-z~]/.test(ch)) escape = false; continue; }
    if (ch === '\u001b') { escape = true; continue; }
    if (ch === '\r' || ch === '\n') return { value, done: true };
    if (ch === '\u0003') return { value, cancelled: true };
    if (ch === '\b' || ch === '\u007f') value = [...value].slice(0, -1).join('');
    else if (ch >= ' ') value += ch;
  }
  return { value };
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
      const typed = applyTypedChunk(value, chunk);
      value = typed.value;
      if (typed.cancelled) { finish(); reject(new Error('Cancelled')); }
      else if (typed.done) { finish(); resolvePromise(value); }
    };
    stdin.on('data', onData);
  });
}

// ---------------------------------------------------------------------------------------------
// Command line

const COMMANDS = {
  keygen: { options: ['out', 'bits'], required: ['out'], positional: 0 },
  sign: { options: ['sha256', 'sha256-file', 'expected-id', 'key', 'key-fingerprint', 'version', 'out', 'source-ref', 'gh'], required: ['expected-id', 'key', 'key-fingerprint', 'version', 'gh'], positional: 1 },
  check: { options: ['key-fingerprint'], required: ['key-fingerprint'], positional: 2 },
  fingerprint: { options: [], required: [], positional: 1 },
  'public-key': { options: [], required: [], positional: 1 },
};

const USAGE = [
  'Usage:',
  '  node scripts/sign-release-crx.mjs keygen --out <private-key.pem> [--bits 3072]',
  '  node scripts/sign-release-crx.mjs sign <Gero-v<version>.zip> --sha256 <hex> | --sha256-file <file.sha256> --version <version>',
  '        --expected-id <extension id> --key <private-key.pem> --key-fingerprint <hex> --gh <absolute path of gh> [--out <file.crx>] [--source-ref refs/heads/development|refs/heads/main]',
  '  node scripts/sign-release-crx.mjs check <file.crx> <Gero-v<version>.zip> --key-fingerprint <hex>',
  '  node scripts/sign-release-crx.mjs fingerprint <public-or-private-key.pem>',
  '  node scripts/sign-release-crx.mjs public-key <public-or-private-key.pem>',
].join('\n');

/** The command's positional arguments and options; unknown, repeated or missing options are refused. */
export function parseArgs(command, argv) {
  const spec = COMMANDS[command];
  if (!spec) throw new Error(USAGE);
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const name = arg.slice(2);
    if (!spec.options.includes(name)) throw new Error(`${command} has no option ${arg}\n${USAGE}`);
    if (Object.hasOwn(options, name)) throw new Error(`${arg} is given twice`);
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`${arg} needs a value`);
    options[name] = argv[++i];
  }
  if (positional.length !== spec.positional) throw new Error(USAGE);
  const missing = spec.required.filter(name => options[name] === undefined);
  if (missing.length) throw new Error(`${command} needs ${missing.map(name => `--${name}`).join(', ')}`);
  return { positional, options };
}

/**
 * A key file's text and, when it is encrypted, its passphrase. For signing (`forSigning`), the file
 * must be one key block encrypted as keygen encrypts one, checked before the passphrase is asked
 * for, and the passphrase must be as long as keygen requires; `der` is then the checked key.
 */
async function readKeyFile(path, prompt, repoRoot, { forSigning = false } = {}) {
  const text = readFileSync(path, 'utf8');
  if (!isPublicPem(text)) refuseInsideRepo(path, 'A private key', repoRoot);
  const der = forSigning ? assertStrongKeyFile(text) : undefined;
  const passphrase = isEncryptedPem(text) ? await prompt(`Passphrase of ${path}: `) : undefined;
  if (forSigning) assertPassphrase(passphrase);
  return { text, passphrase, der };
}

/** The command line; `prompt`, `gh`, `log` and `repoRoot` are replaced in tests. */
export async function main(argv, { prompt = promptPassphrase, gh = runGh, log = console.log, repoRoot = REPO_ROOT } = {}) {
  const [command, ...rest] = argv;
  const { positional, options } = parseArgs(command, rest);
  if (command === 'keygen') {
    const out = resolve(options.out);
    if (extname(out).toLowerCase() !== '.pem') throw new Error('--out must name a .pem file, so its public key is unmistakably <name>.pub.pem');
    if (/\.pub\.pem$/i.test(out)) throw new Error('--out names the private key, not a .pub.pem file');
    const publicOut = out.replace(/\.pem$/i, '.pub.pem');
    refuseInsideRepo(out, 'The signing key', repoRoot);
    for (const path of [out, publicOut]) if (existsSync(path)) throw new Error(`${path} already exists; nothing was written`);
    const passphrase = await prompt(`New passphrase for the signing key (at least ${MIN_PASSPHRASE_LENGTH} characters, for example five random words): `);
    if ((await prompt('Repeat it: ')) !== passphrase) throw new Error('The passphrases differ; nothing was written');
    const key = generateSigningKey({ bits: options.bits === undefined ? DEFAULT_KEY_BITS : Number(options.bits), passphrase });
    mkdirSync(dirname(out), { recursive: true });
    // mode applies on POSIX only; on Windows the drive's own encryption protects the file.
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
    log('Back up the private key and its passphrase offline now, apart from each other. Never put the key in a repository, CI or a Google account.');
    return;
  }
  if (command === 'fingerprint' || command === 'public-key') {
    const { text, passphrase } = await readKeyFile(positional[0], prompt, repoRoot);
    const publicKey = loadPublicKey(text, passphrase);
    if (command === 'public-key') { log(publicKey.export({ format: 'pem', type: 'spki' }).trim()); return; }
    const info = keyInfo(publicKey);
    log(`RSA ${info.bits} bits, fingerprint ${info.fingerprint} (CRX key ID ${info.crxKeyId})`);
    return;
  }
  if (command === 'sign') {
    const zipPath = resolve(positional[0]);
    if (options.sha256 === undefined === (options['sha256-file'] === undefined)) throw new Error('Give the published SHA-256 with --sha256 <hex> or --sha256-file <file.sha256>');
    const published = parseSha256(options.sha256 ?? readFileSync(options['sha256-file'], 'utf8'));
    const recorded = parseSha256(options['key-fingerprint']);
    const sourceRef = options['source-ref'] ?? RELEASE_SOURCE_REF;
    if (!RELEASE_BRANCHES.includes(sourceRef)) throw new Error(`--source-ref must be one of the release branches: ${RELEASE_BRANCHES.join(', ')}`);
    refuseInsideRepo(options.key, 'The signing key', repoRoot);
    const ghPath = trustedGhPath(options.gh, repoRoot);
    log(`GitHub CLI: ${ghPath}`);
    const crxPath = resolve(options.out ?? zipPath.replace(/(\.zip)?$/i, '.crx'));
    if (extname(crxPath).toLowerCase() !== '.crx') throw new Error('--out must name a .crx file');
    for (const other of [zipPath, options.key, String(options.key).replace(/\.pem$/i, '.pub.pem')]) {
      if (samePath(crxPath, other)) throw new Error(`--out must not be ${other}`);
    }
    if (existsSync(crxPath)) throw new Error(`${crxPath} already exists; remove it first (nothing is overwritten)`);

    // From here on only these bytes are checked, attested and signed.
    const zip = readFileSync(zipPath);
    const release = checkReleaseZip(zip, { sha256: published, expectedId: options['expected-id'], version: options.version });
    log(`${zipPath}: SHA-256 ${release.sha256} as published; version ${release.version} for ${release.extensionId}`);
    // Never skipped: without gh, or with GitHub unreachable, nothing is signed.
    verifyProvenanceOf(zip, zipPath, gh, ghPath, sourceRef);
    log(`Build provenance checked: made by the release workflow on ${sourceRef}`);

    const { der, passphrase } = await readKeyFile(options.key, prompt, repoRoot, { forSigning: true });
    const key = loadEncryptedSigningKey(der, passphrase);
    const info = keyInfo(key);
    if (info.fingerprint !== recorded) {
      throw new Error(`The key ${options.key} has the fingerprint ${info.fingerprint}, not the recorded ${recorded}; nothing was signed`);
    }
    const crx = packCrx3(zip, key);
    const checked = checkSignedCrx(crx, zip, { fingerprint: recorded });
    writeFileSync(crxPath, crx, { flag: 'wx' });
    try {
      checkSignedCrx(readFileSync(crxPath), zip, { fingerprint: recorded, crxPath, zipPath });
    } catch (error) {
      // The file is this run's own (written with wx): a CRX that failed its last check is never left to upload.
      rmSync(crxPath, { force: true });
      throw new Error(`${error.message}\n${crxPath} failed its final check and was deleted: do not upload anything from this run`);
    }
    log(`${crxPath}: signed by the key ${checked.fingerprint} (RSA ${checked.bits} bits, CRX key ID ${checked.crxKeyId})`);
    log(`The archive inside is the release ZIP byte for byte; compare-release finds the files identical. CRX SHA-256 ${sha256(crx)}`);
    return;
  }
  // check
  const [crxPath, zipPath] = positional.map(path => resolve(path));
  const result = checkSignedCrx(readFileSync(crxPath), readFileSync(zipPath), { fingerprint: options['key-fingerprint'], crxPath, zipPath });
  log(`${crxPath}: signed by the key ${result.fingerprint} (RSA ${result.bits} bits, CRX key ID ${result.crxKeyId})`);
  log(`The archive inside is ${zipPath} byte for byte; compare-release: ${describeComparison(result.comparison)}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`sign-release-crx: ${error.message}`);
    process.exitCode = 1;
  }
}
