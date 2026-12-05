/**
 * The release ZIP, written the same way from the same files on any machine (GV-128, #1884),
 * and the readers that compare a package file by file (compare-release.mjs).
 *
 * What makes it deterministic:
 * - entries sorted by path (byte order of the UTF-8 name), directories included;
 * - every timestamp is SOURCE_DATE_EPOCH (the commit time), as an MS-DOS time in UTC, with no
 *   extra fields (no extended timestamps, uid or gid);
 * - fixed Unix permissions: 0644 for files, 0755 for directories, "made by" Unix;
 * - DEFLATE level 9 from fflate, which is plain JavaScript pinned by the lockfile. Node's own zlib
 *   is Chromium's fork, which picks code paths by CPU feature, so its output is not promised to be
 *   the same on another machine. A file that does not shrink is stored instead.
 * - no archive comment, no data descriptors, no ZIP64 (refused: a release is far below 4 GiB).
 *
 * The readers check what they read: CRC-32 of every entry, no duplicate or unsafe names, no
 * encryption, and for a CRX the signature of the key it claims as its ID.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, inflateRawSync } from 'node:zlib';

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const MADE_BY_UNIX = (3 << 8) | 20;
const NEEDED = 20;
const UTF8 = 0x0800;
const FILE_ATTRS = ((0o100644 << 16) >>> 0);
const DIR_ATTRS = ((0o040755 << 16) | 0x10) >>> 0;

// Loaded only to write a ZIP, so reading and comparing packages needs no npm install.
const deflateSync = (data, options) => createRequire(import.meta.url)('fflate').deflateSync(data, options);

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/** MS-DOS date and time of a Unix time, in UTC (seconds rounded down to even). */
export function dosDateTime(epochSeconds) {
  if (!Number.isInteger(epochSeconds) || epochSeconds < 315532800 || epochSeconds > 4354819198) {
    throw new Error(`SOURCE_DATE_EPOCH must be whole seconds between 1980 and 2107, not ${epochSeconds}`);
  }
  const d = new Date(epochSeconds * 1000);
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

/** Every file and directory under root, as sorted '/' paths (directories end in '/'). */
export function listTree(root) {
  const entries = [];
  const walk = prefix => {
    for (const name of readdirSync(join(root, prefix))) {
      const path = prefix ? `${prefix}/${name}` : name;
      const stat = statSync(join(root, path));
      if (stat.isDirectory()) { entries.push(`${path}/`); walk(path); }
      else if (stat.isFile()) entries.push(path);
      else throw new Error(`Not a file or directory: ${path}`);
    }
  };
  walk('');
  return entries.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

/** A deterministic ZIP of `files`: a sorted list of [path, bytes | null for a directory]. */
export function zipEntries(files, { epoch }) {
  const { time, date } = dosDateTime(epoch);
  const locals = [];
  const centrals = [];
  let offset = 0;
  const seen = new Set();
  for (const [path, data] of files) {
    if (seen.has(path)) throw new Error(`Duplicate entry: ${path}`);
    seen.add(path);
    const name = Buffer.from(path, 'utf8');
    const isDir = data === null;
    const raw = isDir ? Buffer.alloc(0) : Buffer.from(data);
    const deflated = isDir ? null : Buffer.from(deflateSync(raw, { level: 9 }));
    const useDeflate = Boolean(deflated && deflated.length < raw.length);
    const body = useDeflate ? deflated : raw;
    const crc = isDir ? 0 : crc32(raw);
    const flags = /[^\x20-\x7e]/.test(path) ? UTF8 : 0;
    const method = useDeflate ? 8 : 0;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(LOCAL, 0);
    header.writeUInt16LE(NEEDED, 4);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(name.length, 26);
    header.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(MADE_BY_UNIX, 4);
    central.writeUInt16LE(NEEDED, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(isDir ? DIR_ATTRS : FILE_ATTRS, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(header, name, body);
    centrals.push(central, name);
    offset += header.length + name.length + body.length;
    if (offset > 0xffffffff) throw new Error('Archive exceeds 4 GiB; ZIP64 is not written');
  }
  if (seen.size > 0xffff) throw new Error('More than 65535 entries; ZIP64 is not written');
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(seen.size, 8);
  end.writeUInt16LE(seen.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** The deterministic release ZIP of a directory. */
export function packDirectory(dir, { epoch }) {
  const root = resolve(dir);
  return zipEntries(listTree(root).map(path => [path, path.endsWith('/') ? null : readFileSync(join(root, path))]), { epoch });
}

/** The largest file read from a package: far above any file of the extension (its largest are tens of MB). */
const MAX_ENTRY = 512 * 1024 * 1024;

const unsafeName = name => !name || name.startsWith('/') || name.includes('\\') || /^[a-z]:/i.test(name) || name.split('/').some(part => part === '..' || part === '.');

/**
 * The files of a ZIP as a Map of path → bytes (directories omitted), read through its central
 * directory. Refuses ZIP64, encryption, unknown methods, duplicate or unsafe names and CRC errors.
 */
export function readZip(buffer) {
  const buf = Buffer.from(buffer);
  // The end record whose comment runs exactly to the end of the file: a signature planted in
  // trailing bytes or inside the comment does not end the file and is not taken.
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === END && i + 22 + buf.readUInt16LE(i + 20) === buf.length) { end = i; break; }
  }
  if (end < 0) throw new Error('Not a ZIP: no end of central directory');
  const count = buf.readUInt16LE(end + 10);
  const size = buf.readUInt32LE(end + 12);
  let pos = buf.readUInt32LE(end + 16);
  if (count === 0xffff || size === 0xffffffff || pos === 0xffffffff) throw new Error('ZIP64 archives are not read');
  if (buf.readUInt16LE(end + 4) !== 0 || buf.readUInt16LE(end + 6) !== 0 || buf.readUInt16LE(end + 8) !== count) throw new Error('Multi-disk archives are not read');
  // The central directory ends exactly at the end record, so no entry can be left out of it.
  if (pos + size !== end) throw new Error('Central directory does not end at its end record');
  const files = new Map();
  const names = new Set();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(pos) !== CENTRAL) throw new Error('Corrupt central directory');
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compressed = buf.readUInt32LE(pos + 20);
    const length = buf.readUInt32LE(pos + 24);
    const nameLength = buf.readUInt16LE(pos + 28);
    const extraLength = buf.readUInt16LE(pos + 30);
    const commentLength = buf.readUInt16LE(pos + 32);
    const local = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLength).toString('utf8');
    pos += 46 + nameLength + extraLength + commentLength;
    if (flags & 1) throw new Error(`Encrypted entry: ${name}`);
    if (unsafeName(name.replace(/\/$/, ''))) throw new Error(`Unsafe entry name: ${JSON.stringify(name)}`);
    if (names.has(name)) throw new Error(`Duplicate entry: ${name}`);
    names.add(name);
    if (name.endsWith('/')) continue;
    if (buf.readUInt32LE(local) !== LOCAL) throw new Error(`Corrupt local header: ${name}`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const body = buf.subarray(start, start + compressed);
    if (body.length !== compressed) throw new Error(`Truncated entry: ${name}`);
    if (length > MAX_ENTRY) throw new Error(`Entry larger than ${MAX_ENTRY} bytes: ${name}`);
    let data;
    if (method === 0) data = Buffer.from(body);
    // Never more than the size it declares, so a small entry cannot inflate without bound.
    else if (method === 8) data = inflateRawSync(body, { maxOutputLength: Math.max(1, length) });
    else throw new Error(`Unsupported compression method ${method}: ${name}`);
    if (data.length !== length || crc32(data) !== crc) throw new Error(`Checksum mismatch: ${name}`);
    files.set(name, data);
  }
  if (pos !== end) throw new Error('Central directory holds more than its end record counts');
  return files;
}

/** Protocol buffer fields of `buf` as [field number, bytes] pairs (length-delimited only). */
function protoFields(buf) {
  const fields = [];
  let pos = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      if (pos >= buf.length || shift > 63n) throw new Error('Corrupt CRX header');
      const byte = buf[pos++];
      value |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) return value;
    }
  };
  while (pos < buf.length) {
    const key = varint();
    const wire = Number(key & 7n);
    const field = Number(key >> 3n);
    if (wire === 2) {
      const length = Number(varint());
      if (pos + length > buf.length) throw new Error('Corrupt CRX header');
      fields.push([field, buf.subarray(pos, pos + length)]);
      pos += length;
    } else if (wire === 0) varint();
    else throw new Error('Corrupt CRX header');
  }
  return fields;
}

/** The extension ID of a 16-byte CRX ID (hex digits mapped to a-p). */
export const extensionIdOfCrxId = crxId => Buffer.from(crxId).toString('hex').replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + parseInt(digit, 16)));

/**
 * A CRX3 package: checks that it is signed by the key it names as its ID (the first 16 bytes of
 * that key's SHA-256) and returns the extension ID and the embedded ZIP. Other proofs (the
 * store's own key) are not needed for that and are not checked.
 */
export function readCrx(buffer) {
  const buf = Buffer.from(buffer);
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'Cr24') throw new Error('Not a CRX file');
  if (buf.readUInt32LE(4) !== 3) throw new Error(`CRX version ${buf.readUInt32LE(4)} is not read; only CRX3`);
  const headerLength = buf.readUInt32LE(8);
  const header = buf.subarray(12, 12 + headerLength);
  if (header.length !== headerLength) throw new Error('Truncated CRX header');
  const archive = buf.subarray(12 + headerLength);
  const fields = protoFields(header);
  const signedHeader = fields.find(([field]) => field === 10000)?.[1];
  if (!signedHeader) throw new Error('CRX has no signed header data');
  const crxId = protoFields(signedHeader).find(([field]) => field === 1)?.[1];
  if (!crxId || crxId.length !== 16) throw new Error('CRX has no ID');
  const signedLength = Buffer.alloc(4);
  signedLength.writeUInt32LE(signedHeader.length);
  const message = Buffer.concat([Buffer.from('CRX3 SignedData\x00', 'latin1'), signedLength, signedHeader, archive]);
  let verified = false;
  for (const [field, proof] of fields) {
    if (field !== 2 && field !== 3) continue; // sha256_with_rsa, sha256_with_ecdsa
    const parts = protoFields(proof);
    const publicKey = parts.find(([n]) => n === 1)?.[1];
    const signature = parts.find(([n]) => n === 2)?.[1];
    if (!publicKey || !signature) continue;
    if (!createHash('sha256').update(publicKey).digest().subarray(0, 16).equals(crxId)) continue;
    const key = createPublicKey({ key: publicKey, format: 'der', type: 'spki' });
    if (!verify('sha256', message, key, signature)) throw new Error('The CRX signature of its own key does not verify');
    verified = true;
  }
  if (!verified) throw new Error('The CRX carries no proof by the key of its ID');
  return { extensionId: extensionIdOfCrxId(crxId), zip: Buffer.from(archive) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [command, dir, out, ...rest] = process.argv.slice(2);
  const flag = name => { const i = rest.indexOf(name); return i < 0 ? undefined : rest[i + 1]; };
  if (command !== 'pack' || !dir || !out) {
    console.error('Usage: node scripts/release-zip.mjs pack <directory> <out.zip> [--epoch <seconds>]   (or SOURCE_DATE_EPOCH)');
    process.exit(2);
  }
  const epochText = flag('--epoch') ?? process.env.SOURCE_DATE_EPOCH;
  if (!/^\d+$/.test(epochText ?? '')) {
    console.error('release-zip: give --epoch or SOURCE_DATE_EPOCH (the commit time: git log -1 --format=%ct)');
    process.exit(2);
  }
  const zip = packDirectory(dir, { epoch: Number(epochText) });
  writeFileSync(out, zip);
  console.log(`${sha256(zip)}  ${out}`);
}
