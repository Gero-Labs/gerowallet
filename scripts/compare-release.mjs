/**
 * Compares two copies of an extension package file by file (GV-128, #1884). Each side is a
 * directory, a ZIP or a CRX downloaded from the Chrome Web Store.
 *
 * The store signs and repackages every upload, so its CRX is never byte-equal to the release
 * ZIP: the comparison is of the files inside. A CRX must be signed by the key of the ID it
 * claims (checked). The store changes two things, and only those are undone for a CRX:
 * - it adds `_metadata/` (verified_contents.json, its signed list of file hashes), left out;
 * - it inserts one line, `"update_url": "https://clients2.google.com/service/update2/crx",` and
 *   a blank line, after the opening brace of manifest.json (seen in the store's 2.8.1). That exact
 *   insertion is removed; a manifest.json changed in any other way still differs.
 * Nothing is left out of, or changed in, a ZIP or a directory.
 *
 *   node scripts/compare-release.mjs Gero-v2.9.0.zip store.crx --expected-id <extension id>
 *
 * Exit 0: identical apart from those two store changes. Exit 1: the differing files are listed.
 */
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { listTree, readCrx, readZip, sha256 } from './release-zip.mjs';

export const STORE_METADATA = '_metadata/';
export const STORE_UPDATE_URL_INSERT = '"update_url": "https://clients2.google.com/service/update2/crx",\n\n';

/** manifest.json as uploaded: a CRX's copy without the store's update_url insertion. */
export function withoutStoreUpdateUrl(bytes) {
  const text = bytes.toString('utf8');
  const prefix = `{\n${STORE_UPDATE_URL_INSERT}`;
  if (!text.startsWith(prefix)) return bytes;
  return Buffer.from(`{\n${text.slice(prefix.length)}`, 'utf8');
}

/** A package as { kind, extensionId?, files: Map<path, bytes> }. */
export function loadPackage(path) {
  const full = resolve(path);
  if (statSync(full).isDirectory()) {
    const files = new Map(listTree(full).filter(name => !name.endsWith('/')).map(name => [name, readFileSync(join(full, name))]));
    return { kind: 'directory', files };
  }
  const bytes = readFileSync(full);
  if (bytes.toString('latin1', 0, 4) === 'Cr24') {
    const { extensionId, zip } = readCrx(bytes);
    const files = new Map([...readZip(zip)].filter(([name]) => !name.startsWith(STORE_METADATA))
      .map(([name, bytes]) => [name, name === 'manifest.json' ? withoutStoreUpdateUrl(bytes) : bytes]));
    return { kind: 'crx', extensionId, files };
  }
  return { kind: 'zip', files: readZip(bytes) };
}

/** Paths that differ, are missing from `b` or are extra in `b`, each sorted. */
export function comparePackages(a, b) {
  const result = { differing: [], missing: [], extra: [] };
  for (const [name, bytes] of a.files) {
    if (!b.files.has(name)) result.missing.push(name);
    else if (sha256(bytes) !== sha256(b.files.get(name))) result.differing.push(name);
  }
  for (const name of b.files.keys()) if (!a.files.has(name)) result.extra.push(name);
  for (const list of Object.values(result)) list.sort();
  return result;
}

export const isIdentical = result => !result.differing.length && !result.missing.length && !result.extra.length;

export function describeComparison(result, { a = 'reference', b = 'candidate', store = false } = {}) {
  if (isIdentical(result)) return store ? 'identical (apart from the store\'s _metadata/ and manifest update_url)' : 'identical';
  return [
    ...result.differing.map(name => `differs: ${name}`),
    ...result.missing.map(name => `only in ${a}: ${name}`),
    ...result.extra.map(name => `only in ${b}: ${name}`),
  ].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const flag = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const paths = args.filter((arg, i) => !arg.startsWith('--') && !args[i - 1]?.startsWith('--'));
  if (paths.length !== 2) {
    console.error('Usage: node scripts/compare-release.mjs <reference: dir|zip|crx> <candidate: dir|zip|crx> [--expected-id <extension id>]');
    process.exit(2);
  }
  const expectedId = flag('--expected-id');
  try {
    const [a, b] = paths.map(loadPackage);
    for (const [side, pkg] of [[paths[0], a], [paths[1], b]]) {
      if (pkg.kind !== 'crx') continue;
      console.log(`${side}: CRX signed by the key of ${pkg.extensionId}`);
      if (expectedId && pkg.extensionId !== expectedId) throw new Error(`${side} is extension ${pkg.extensionId}, not ${expectedId}`);
    }
    const result = comparePackages(a, b);
    console.log(`${a.files.size} files vs ${b.files.size} files: ${describeComparison(result, { a: paths[0], b: paths[1], store: a.kind === 'crx' || b.kind === 'crx' })}`);
    process.exitCode = isIdentical(result) ? 0 : 1;
  } catch (error) {
    console.error(`compare-release: ${error.message}`);
    process.exitCode = 2;
  }
}
