// @vitest-environment node
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// The test config resolves node:crypto to a browser polyfill; these scripts run on Node.
vi.mock('node:crypto', async () => (await import('node:module')).createRequire(import.meta.url)('node:crypto'));
import { comparePackages, describeComparison, isIdentical, loadPackage } from './compare-release.mjs';
import { zipEntries } from './release-zip.mjs';

const EPOCH = 1764800000;
const FILES = [['assets/', null], ['assets/app.js', Buffer.from('console.log(1)')], ['build-inputs.json', Buffer.from('{}')], ['manifest.json', Buffer.from('{"version":"1.0.0"}')]];
const dirs = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }); });
const write = (name, bytes) => { const dir = mkdtempSync(join(tmpdir(), 'compare-release-')); dirs.push(dir); const file = join(dir, name); writeFileSync(file, bytes); return file; };

const varint = n => { const out = []; do { let byte = n & 0x7f; n >>>= 7; if (n) byte |= 0x80; out.push(byte); } while (n); return Buffer.from(out); };
const field = (number, bytes) => Buffer.concat([varint((number << 3) | 2), varint(bytes.length), bytes]);
/** A CRX3 as the store serves it: the files repacked (other order, other times) plus _metadata/. */
function storeCrx(files) {
  const zip = zipEntries([...files, ['_metadata/', null], ['_metadata/verified_contents.json', Buffer.from('[]')]].sort(([a], [b]) => (a < b ? 1 : -1)), { epoch: EPOCH + 86400 });
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const signedHeader = field(1, createHash('sha256').update(spki).digest().subarray(0, 16));
  const length = Buffer.alloc(4); length.writeUInt32LE(signedHeader.length);
  const signature = sign('sha256', Buffer.concat([Buffer.from('CRX3 SignedData\x00', 'latin1'), length, signedHeader, zip]), privateKey);
  const header = Buffer.concat([field(2, Buffer.concat([field(1, spki), field(2, signature)])), field(10000, signedHeader)]);
  const prefix = Buffer.alloc(12); prefix.write('Cr24', 0, 'latin1'); prefix.writeUInt32LE(3, 4); prefix.writeUInt32LE(header.length, 8);
  return Buffer.concat([prefix, header, zip]);
}

describe('comparePackages', () => {
  it('finds a store CRX identical to the release ZIP apart from the store metadata', () => {
    const release = loadPackage(write('Gero-v1.0.0.zip', zipEntries(FILES, { epoch: EPOCH })));
    const store = loadPackage(write('store.crx', storeCrx(FILES)));
    expect(store.kind).toBe('crx');
    expect([...store.files.keys()].some(name => name.startsWith('_metadata/'))).toBe(false);
    const result = comparePackages(release, store);
    expect(isIdentical(result)).toBe(true);
    expect(describeComparison(result)).toBe('identical (apart from store metadata)');
  });

  it('names the file that was changed, and files missing or added', () => {
    const release = loadPackage(write('Gero-v1.0.0.zip', zipEntries(FILES, { epoch: EPOCH })));
    const changed = FILES.map(([name, bytes]) => [name, name === 'assets/app.js' ? Buffer.from('console.log(2)') : bytes]);
    const store = loadPackage(write('store.crx', storeCrx(changed)));
    expect(comparePackages(release, store)).toEqual({ differing: ['assets/app.js'], missing: [], extra: [] });

    const fewer = loadPackage(write('b.zip', zipEntries([...FILES.filter(([name]) => name !== 'build-inputs.json'), ['z.js', Buffer.from('1')]], { epoch: EPOCH })));
    const result = comparePackages(release, fewer);
    expect(result).toEqual({ differing: [], missing: ['build-inputs.json'], extra: ['z.js'] });
    expect(describeComparison(result, { a: 'A', b: 'B' })).toBe('only in A: build-inputs.json\nonly in B: z.js');
  });

  it('does not ignore a _metadata directory inside a ZIP: only the store adds one', () => {
    const release = loadPackage(write('a.zip', zipEntries(FILES, { epoch: EPOCH })));
    const withMetadata = loadPackage(write('b.zip', zipEntries([...FILES, ['_metadata/x.json', Buffer.from('1')]], { epoch: EPOCH })));
    expect(comparePackages(release, withMetadata).extra).toEqual(['_metadata/x.json']);
  });
});
