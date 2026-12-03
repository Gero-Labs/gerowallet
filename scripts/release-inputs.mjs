/**
 * build-inputs.json: what a release build read from outside the repository (GV-128, #1884), so
 * anyone can rebuild it from the package alone. It ships inside the package, at its root, so the
 * store's own CRX names the commit and the values it was built from.
 *
 * - sourceCommit: the commit built.
 * - env: every repository variable write-production-env.mjs writes (VARIABLES), as written. Each
 *   is inlined into the shipped code or manifest anyway, so recording it discloses nothing new.
 * - secrets: each secret (SECRETS) as the SHA-256 of its value, or null when it was empty. The
 *   value is in the shipped code too (the MoonPay key is a publishable key in the buy URL), so
 *   reproduce-release.mjs finds it in the package and checks it against this hash.
 *
 * MANIFEST_KEY is not recorded: it is manifest.json's `key`, and the rebuild reads it there.
 * Values derived from these (VITE_NEXUS_URL, VITE_FLAGS_BASE_URL) and the pinned
 * VITE_DEBUG_STORES=false are written again by write-production-env.mjs from the same inputs.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SECRETS, VARIABLES } from './write-production-env.mjs';

export const BUILD_INPUTS_FILE = 'build-inputs.json';
export const BUILD_INPUTS_FORMAT = 'gero-build-inputs/1';

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');

/** NAME=value lines of a .env.production as written by write-production-env.mjs. */
export function parseEnvFile(text) {
  const values = {};
  for (const line of text.split('\n')) {
    if (!line) continue;
    const at = line.indexOf('=');
    if (at <= 0) throw new Error(`Not a NAME=value line in the env file: ${JSON.stringify(line.slice(0, 40))}`);
    values[line.slice(0, at)] = line.slice(at + 1);
  }
  return values;
}

/** The record of a build from its env file text and commit. */
export function buildInputs({ envText, commit }) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('sourceCommit must be a full 40-character commit SHA');
  const values = parseEnvFile(envText);
  for (const name of [...VARIABLES, ...SECRETS]) {
    if (!(name in values)) throw new Error(`${name} is missing from the env file: write it with write-production-env.mjs`);
  }
  return {
    format: BUILD_INPUTS_FORMAT,
    sourceCommit: commit,
    env: Object.fromEntries(VARIABLES.map(name => [name, values[name]])),
    secrets: Object.fromEntries(SECRETS.map(name => [name, values[name] ? sha256(values[name]) : null])),
  };
}

export const serializeBuildInputs = inputs => `${JSON.stringify(inputs, null, 2)}\n`;

/** A record read back from a package, checked for shape. */
export function readBuildInputs(text) {
  const inputs = JSON.parse(text);
  if (inputs?.format !== BUILD_INPUTS_FORMAT) throw new Error(`${BUILD_INPUTS_FILE} is not ${BUILD_INPUTS_FORMAT}`);
  if (!/^[0-9a-f]{40}$/.test(inputs.sourceCommit ?? '')) throw new Error(`${BUILD_INPUTS_FILE} has no sourceCommit`);
  for (const name of VARIABLES) {
    if (typeof inputs.env?.[name] !== 'string') throw new Error(`${BUILD_INPUTS_FILE} lacks ${name}`);
  }
  for (const name of SECRETS) {
    const hash = inputs.secrets?.[name];
    if (hash !== null && !/^[0-9a-f]{64}$/.test(hash ?? '')) throw new Error(`${BUILD_INPUTS_FILE} lacks the hash of ${name}`);
  }
  return inputs;
}

/** Whether `value` is the secret a record names (empty for a null hash). */
export const secretMatches = (hash, value) => (hash === null ? value === '' : Boolean(value) && sha256(value) === hash);

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const flag = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  if (args[0] !== 'write' || !flag('--env') || !flag('--commit') || !flag('--out')) {
    console.error('Usage: node scripts/release-inputs.mjs write --env .env.production --commit <sha> --out extension/build-inputs.json');
    process.exit(2);
  }
  const inputs = buildInputs({ envText: readFileSync(flag('--env'), 'utf8'), commit: flag('--commit') });
  writeFileSync(flag('--out'), serializeBuildInputs(inputs));
  console.log(`Wrote ${flag('--out')} (commit ${inputs.sourceCommit}, ${Object.keys(inputs.env).length} variables, ${Object.keys(inputs.secrets).length} secret hash)`);
}
