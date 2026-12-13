// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// The test config resolves node:crypto to a browser polyfill; these scripts run on Node.
vi.mock('node:crypto', async () => (await import('node:module')).createRequire(import.meta.url)('node:crypto'));
import { dosDateTime, extensionIdOfCrxId, listTree, packDirectory, readCrx, readZip, sha256, zipEntries } from './release-zip.mjs';

const EPOCH = 1764800000; // 2025-12-03T22:13:20Z
const dirs = [];
const tempDir = () => { const dir = mkdtempSync(join(tmpdir(), 'release-zip-')); dirs.push(dir); return dir; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }); });

/** A tree written in the given order, each file with its own modification time. */
function writeTree(order, mtimeBase) {
  const root = tempDir();
  const contents = { 'manifest.json': '{"manifest_version":3}', 'assets/app.js': 'x'.repeat(5000), 'assets/flags/1x1/ag.svg': '<svg/>', 'b.txt': 'b', 'A.txt': 'A' };
  order.forEach((name, i) => {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), contents[name]);
    utimesSync(join(root, name), mtimeBase + i * 977, mtimeBase + i * 977);
  });
  return root;
}

// Hand-written protocol buffer pieces for a CRX3 header.
const varint = n => { const out = []; do { let byte = n & 0x7f; n >>>= 7; if (n) byte |= 0x80; out.push(byte); } while (n); return Buffer.from(out); };
const field = (number, bytes) => Buffer.concat([varint((number << 3) | 2), varint(bytes.length), bytes]);

function makeCrx(zip, { tamper = false } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const crxId = createHash('sha256').update(spki).digest().subarray(0, 16);
  const signedHeader = field(1, crxId);
  const length = Buffer.alloc(4); length.writeUInt32LE(signedHeader.length);
  const signature = sign('sha256', Buffer.concat([Buffer.from('CRX3 SignedData\x00', 'latin1'), length, signedHeader, zip]), privateKey);
  const header = Buffer.concat([field(2, Buffer.concat([field(1, spki), field(2, signature)])), field(10000, signedHeader)]);
  const prefix = Buffer.alloc(12);
  prefix.write('Cr24', 0, 'latin1'); prefix.writeUInt32LE(3, 4); prefix.writeUInt32LE(header.length, 8);
  const body = Buffer.from(zip);
  if (tamper) body[body.length - 30] ^= 1;
  return { crx: Buffer.concat([prefix, header, body]), id: extensionIdOfCrxId(crxId) };
}

describe('packDirectory', () => {
  it('gives the same bytes whatever order the files were written in and whatever their times', () => {
    const one = writeTree(['manifest.json', 'assets/app.js', 'assets/flags/1x1/ag.svg', 'b.txt', 'A.txt'], 1_600_000_000);
    const two = writeTree(['A.txt', 'b.txt', 'assets/flags/1x1/ag.svg', 'assets/app.js', 'manifest.json'], 1_700_000_000);
    expect(sha256(packDirectory(one, { epoch: EPOCH }))).toBe(sha256(packDirectory(two, { epoch: EPOCH })));
    expect(sha256(packDirectory(one, { epoch: EPOCH }))).not.toBe(sha256(packDirectory(one, { epoch: EPOCH + 2 })));
  });

  it('lists entries in byte order, directories included', () => {
    const root = writeTree(['manifest.json', 'assets/app.js', 'assets/flags/1x1/ag.svg', 'b.txt', 'A.txt'], 1_600_000_000);
    expect(listTree(root)).toEqual(['A.txt', 'assets/', 'assets/app.js', 'assets/flags/', 'assets/flags/1x1/', 'assets/flags/1x1/ag.svg', 'b.txt', 'manifest.json']);
  });

  it('reads back to the same files, deflating only what shrinks', () => {
    const root = writeTree(['manifest.json', 'assets/app.js', 'assets/flags/1x1/ag.svg', 'b.txt', 'A.txt'], 1_600_000_000);
    const zip = packDirectory(root, { epoch: EPOCH });
    const files = readZip(zip);
    expect([...files.keys()]).toEqual(['A.txt', 'assets/app.js', 'assets/flags/1x1/ag.svg', 'b.txt', 'manifest.json']);
    expect(files.get('assets/app.js').toString()).toBe('x'.repeat(5000));
    expect(zip.length).toBeLessThan(5000);
  });

  it('records a fixed time and fixed Unix permissions in every entry', () => {
    const zip = zipEntries([['d/', null], ['d/f.txt', Buffer.from('hello')]], { epoch: EPOCH });
    const { time, date } = dosDateTime(EPOCH);
    const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(zip.readUInt16LE(central + 4) >> 8).toBe(3); // made by Unix
    expect(zip.readUInt16LE(central + 12)).toBe(time);
    expect(zip.readUInt16LE(central + 14)).toBe(date);
    expect((zip.readUInt32LE(central + 38) >>> 16) & 0o777777).toBe(0o040755);
    const second = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), central + 4);
    expect((zip.readUInt32LE(second + 38) >>> 16) & 0o777777).toBe(0o100644);
  });

  it('is read by the system unzip when one is installed', () => {
    let unzip = true;
    try { execFileSync('unzip', ['-v'], { stdio: 'ignore' }); } catch { unzip = false; }
    if (!unzip) return;
    const root = writeTree(['manifest.json', 'assets/app.js', 'assets/flags/1x1/ag.svg', 'b.txt', 'A.txt'], 1_600_000_000);
    const file = join(tempDir(), 'p.zip');
    writeFileSync(file, packDirectory(root, { epoch: EPOCH }));
    expect(execFileSync('unzip', ['-tq', file], { encoding: 'utf8' })).toMatch(/No errors/);
  });

  it('refuses a time a ZIP cannot hold', () => {
    expect(() => dosDateTime(0)).toThrow('between 1980 and 2107');
    expect(() => dosDateTime(1.5e9 + 0.5)).toThrow();
  });
});

describe('readZip', () => {
  it('refuses unsafe names, duplicates and corrupt data', () => {
    expect(() => readZip(zipEntries([['../evil', Buffer.from('x')]], { epoch: EPOCH }))).toThrow('Unsafe entry name');
    expect(() => readZip(zipEntries([['/abs', Buffer.from('x')]], { epoch: EPOCH }))).toThrow('Unsafe entry name');
    const zip = zipEntries([['a.txt', Buffer.from('a'.repeat(10))]], { epoch: EPOCH });
    const corrupt = Buffer.from(zip); corrupt[30 + 'a.txt'.length + 1] ^= 0xff; // inside a.txt's data
    expect(() => readZip(corrupt)).toThrow();
    expect(() => readZip(Buffer.from('not a zip at all, not even close'))).toThrow('Not a ZIP');
  });

  it('refuses an end record that hides entries or does not end the file', () => {
    const zip = zipEntries([['a.txt', Buffer.from('a')], ['b.txt', Buffer.from('b')]], { epoch: EPOCH });
    const fakeEnd = Buffer.alloc(22); fakeEnd.writeUInt32LE(0x06054b50, 0);
    expect(() => readZip(Buffer.concat([zip, fakeEnd]))).toThrow('does not end at its end record');
    expect(() => readZip(Buffer.concat([zip, Buffer.from('trailing')]))).toThrow('Not a ZIP');
    const fewer = Buffer.from(zip);
    fewer.writeUInt16LE(1, fewer.length - 12); fewer.writeUInt16LE(1, fewer.length - 14);
    expect(() => readZip(fewer)).toThrow('more than its end record counts');
  });

  it('does not inflate an entry past the size it declares', () => {
    const zip = zipEntries([['big.txt', Buffer.alloc(100000, 0x61)]], { epoch: EPOCH });
    const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const lying = Buffer.from(zip);
    lying.writeUInt32LE(10, central + 24); // declares 10 bytes, inflates to 100000
    expect(() => readZip(lying)).toThrow();
  });
});

describe('readCrx', () => {
  it('returns the ID of the key that signed it and its ZIP', () => {
    const zip = zipEntries([['manifest.json', Buffer.from('{}')]], { epoch: EPOCH });
    const { crx, id } = makeCrx(zip);
    const read = readCrx(crx);
    expect(read.extensionId).toBe(id);
    expect(read.extensionId).toMatch(/^[a-p]{32}$/);
    expect(read.zip.equals(zip)).toBe(true);
  });

  it('refuses a CRX whose archive was changed after signing', () => {
    const zip = zipEntries([['manifest.json', Buffer.from('{"a":1}'.repeat(20))]], { epoch: EPOCH });
    expect(() => readCrx(makeCrx(zip, { tamper: true }).crx)).toThrow('does not verify');
  });

  it('refuses what is not a CRX3', () => {
    expect(() => readCrx(Buffer.from('PK\x03\x04 nope'))).toThrow('Not a CRX');
    const v2 = Buffer.alloc(16); v2.write('Cr24', 0, 'latin1'); v2.writeUInt32LE(2, 4);
    expect(() => readCrx(v2)).toThrow('only CRX3');
  });
});
