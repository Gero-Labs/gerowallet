/**
 * Rebuilds a release from its own package and says whether it is the same (GV-128, #1884).
 *
 *   node scripts/reproduce-release.mjs Gero-v2.9.0.zip          (the ZIP on the GitHub release)
 *   node scripts/reproduce-release.mjs store.crx --expected-id <id>   (a CRX from the store)
 *
 * Needs git, Docker and Node 24, in a clone of this repository that holds the release commit.
 *
 * 1. Reads build-inputs.json and manifest.json from the package: the commit, the repository
 *    variables, the SHA-256 of each secret, and the manifest key.
 * 2. Finds each secret's value in the package's own code (it is shipped there) by its hash.
 *    A value given in the environment under the secret's name is used instead, if it matches.
 * 3. Exports that commit with `git archive` (line ends as committed, whatever core.autocrlf says)
 *    and builds it in BUILD_IMAGE, pinned by digest: `npm ci --ignore-scripts` from the lockfile,
 *    write-production-env.mjs, `npm run build`, build-inputs.json, and the deterministic ZIP
 *    with SOURCE_DATE_EPOCH = the commit time.
 * 4. Prints the rebuilt ZIP's SHA-256, then compares: a ZIP reference must have the same SHA-256
 *    and every package the same files (a CRX apart from the store's `_metadata/`).
 *
 * Exit 0 when the rebuild matches, 1 when it differs (the files are listed), 2 on any error.
 * The Chrome Web Store release runs this on every candidate before the upload (job "rebuild").
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { comparePackages, describeComparison, isIdentical, loadPackage } from './compare-release.mjs';
import { extensionIdForKey } from './check-release-artifact.mjs';
import { BUILD_INPUTS_FILE, buildInputs, readBuildInputs, secretMatches, serializeBuildInputs } from './release-inputs.mjs';
import { packDirectory, readZip, sha256 } from './release-zip.mjs';
import { SECRETS, productionEnv } from './write-production-env.mjs';

/**
 * The build environment, pinned by digest: Node 24.19.0 (the release workflow's) on Debian
 * bookworm, with the npm it ships. Move it together with the Node version in ci-cd.yml
 * (reproduce-release.spec.mjs holds them together); the release's own rebuild job proves the
 * pair still gives the same package.
 */
export const BUILD_IMAGE = 'node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df';

/**
 * The heap Node gets for the build: the release's own (ci-cd.yml), so a rebuild runs out of
 * memory no sooner than the release did. It changes no byte of the package. The workflows and
 * build-isolated-extension.mjs carry the same value (reproduce-release.spec.mjs holds them
 * together); dev-bundle-gate.yml says how it was chosen.
 */
export const BUILD_NODE_OPTIONS = '--max-old-space-size=6144 --max-semi-space-size=128';

/** Where each secret sits in the shipped code, to find its value by hash. */
export const SECRET_PATTERNS = {
  VITE_MOONPAY_API_KEY: /pk_(?:live|test)_[A-Za-z0-9]+/g,
};

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEXT_FILE = /\.(?:js|mjs|cjs|html|json|css)$/;

/** The value of each secret the record names, from the environment or the package. */
export function recoverSecrets(inputs, files, env = process.env) {
  const values = {};
  for (const name of Object.keys(inputs.secrets)) {
    const hash = inputs.secrets[name];
    if (hash === null) { values[name] = ''; continue; }
    if (env[name]) {
      if (!secretMatches(hash, env[name])) throw new Error(`${name} from the environment is not the value this package was built with`);
      values[name] = env[name];
      continue;
    }
    const pattern = SECRET_PATTERNS[name];
    let found = null;
    for (const [path, bytes] of files) {
      if (found || !pattern || !TEXT_FILE.test(path)) continue;
      for (const [candidate] of bytes.toString('utf8').matchAll(pattern)) {
        if (secretMatches(hash, candidate)) { found = candidate; break; }
      }
    }
    if (found === null) throw new Error(`${name} was not found in the package; set it in the environment to the value the release used`);
    values[name] = found;
  }
  return values;
}

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args[0]} exited with ${result.status}`);
  return result;
};
const git = (...args) => spawnSync('git', ['-C', REPO, ...args], { encoding: 'utf8' });

/**
 * Where the commit sits in this clone. A package can name any commit, a fork's included (GitHub
 * serves those on `git fetch origin <sha>`), and its rebuild then matches too: a match shows the
 * package is built from that commit, and only the tag or the branch says Gero released it.
 */
export function describeSource(commit, version, gitRun = git) {
  const tags = gitRun('tag', '--points-at', commit).stdout.split('\n').map(line => line.trim());
  if (tags.includes(`v${version}`)) return { released: true, text: `tag v${version}` };
  const branches = gitRun('branch', '-r', '--contains', commit).stdout.split('\n').map(line => line.trim());
  const branch = ['origin/development', 'origin/main'].find(name => branches.includes(name));
  if (branch) return { released: false, text: `${branch}, not tagged v${version} in this clone` };
  return {
    released: false,
    text: `WARNING: on no tag or branch of origin in this clone. A match shows only that this package was built from ${commit}, not that Gero released it: take the package from the GitHub release or the store`,
  };
}

/** Inside BUILD_IMAGE, in the exported source after `npm ci`: build, record the inputs, pack. */
function buildInside(workDir) {
  const inputs = readBuildInputs(readFileSync(join(workDir, BUILD_INPUTS_FILE), 'utf8'));
  const secrets = Object.fromEntries(SECRETS.map(name => [name, process.env[name] ?? '']));
  const env = { ...process.env, NODE_OPTIONS: BUILD_NODE_OPTIONS };
  const envText = productionEnv({ ...inputs.env, ...secrets });
  writeFileSync('.env.production', envText);
  run('npm', ['run', 'build'], { env });
  writeFileSync(join('extension', BUILD_INPUTS_FILE), serializeBuildInputs(buildInputs({ envText, commit: inputs.sourceCommit })));
  const version = JSON.parse(readFileSync('extension/manifest.json', 'utf8')).version;
  const zip = packDirectory('extension', { epoch: Number(process.env.SOURCE_DATE_EPOCH) });
  writeFileSync(join(workDir, `Gero-v${version}.zip`), zip);
  console.log(`${sha256(zip)}  Gero-v${version}.zip (rebuilt)`);
}

function reproduce(referencePath, { outDir, expectedId }) {
  const reference = loadPackage(referencePath);
  const inputsBytes = reference.files.get(BUILD_INPUTS_FILE);
  if (!inputsBytes) throw new Error(`${referencePath} has no ${BUILD_INPUTS_FILE}: it was built before reproducible releases (GV-128)`);
  // Not strict: this clone may be newer than the release (see readBuildInputs).
  const inputs = readBuildInputs(inputsBytes.toString('utf8'), { strict: false });
  const manifest = JSON.parse(reference.files.get('manifest.json')?.toString('utf8') ?? 'null');
  if (!/^\d+(?:\.\d+){0,3}$/.test(manifest?.version ?? '')) throw new Error(`${referencePath} has no manifest.json with a Chrome version`);
  const keyId = manifest.key ? extensionIdForKey(manifest.key) : null;
  if (reference.kind === 'crx' && keyId && keyId !== reference.extensionId) throw new Error(`manifest key is ${keyId}, the CRX is signed as ${reference.extensionId}`);
  if (expectedId && (reference.extensionId ?? keyId) !== expectedId) throw new Error(`the package is extension ${reference.extensionId ?? keyId ?? '(no key)'}, not ${expectedId}`);
  const secrets = recoverSecrets(inputs, reference.files);

  const commit = inputs.sourceCommit;
  if (git('cat-file', '-e', `${commit}^{commit}`).status !== 0) throw new Error(`commit ${commit} is not in this clone: git fetch origin tag v${manifest.version} (or git fetch origin ${commit})`);
  const epoch = git('show', '-s', '--format=%ct', commit).stdout.trim();
  if (!/^\d+$/.test(epoch)) throw new Error(`cannot read the commit time of ${commit}`);
  const source = describeSource(commit, manifest.version);
  console.log(`Source: ${commit}, ${source.text}`);

  const work = resolve(outDir ?? mkdtempSync(join(tmpdir(), 'gero-rebuild-')));
  mkdirSync(work, { recursive: true });
  rmSync(join(work, `Gero-v${manifest.version}.zip`), { force: true });
  run('git', ['-C', REPO, '-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'archive', '--format=tar', '-o', join(work, 'source.tar'), commit]);
  writeFileSync(join(work, BUILD_INPUTS_FILE), inputsBytes);
  writeFileSync(join(work, 'build-inside.sh'), [
    'set -eu',
    'mkdir -p /tmp/build && tar -xf /work/source.tar -C /tmp/build && cd /tmp/build',
    // Before node runs this script: its imports (fflate) come from the lockfile install.
    'npm ci --ignore-scripts --no-audit --no-fund',
    'exec node scripts/reproduce-release.mjs --inside /work',
    '',
  ].join('\n'));

  console.log(`Rebuilding ${commit} (version ${manifest.version}, SOURCE_DATE_EPOCH=${epoch}) in ${BUILD_IMAGE}`);
  const childEnv = { ...process.env, ...secrets, MANIFEST_KEY: manifest.key ?? '', SOURCE_DATE_EPOCH: epoch };
  const user = typeof process.getuid === 'function' ? ['--user', `${process.getuid()}:${process.getgid()}`, '-e', 'HOME=/tmp'] : [];
  run('docker', [
    'run', '--rm', ...user,
    '-v', `${work}:/work`,
    // Names only: the values come from this process's environment, never the command line.
    ...Object.keys(secrets).flatMap(name => ['-e', name]), '-e', 'MANIFEST_KEY', '-e', 'SOURCE_DATE_EPOCH',
    BUILD_IMAGE, 'sh', '/work/build-inside.sh',
  ], { env: childEnv });

  const rebuiltPath = join(work, `Gero-v${manifest.version}.zip`);
  const rebuiltZip = readFileSync(rebuiltPath);
  const rebuilt = { kind: 'zip', files: readZip(rebuiltZip) };
  const rebuiltHash = sha256(rebuiltZip);
  console.log(`\nRebuilt ${rebuiltPath}\nSHA-256 ${rebuiltHash}`);
  let same = true;
  if (reference.kind === 'zip') {
    const referenceHash = sha256(readFileSync(referencePath));
    same = referenceHash === rebuiltHash;
    console.log(`Reference ZIP SHA-256 ${referenceHash}: ${same ? 'the same' : 'DIFFERENT'}`);
  }
  const result = comparePackages(reference, rebuilt);
  console.log(`Files (${reference.files.size} vs ${rebuilt.files.size}): ${describeComparison(result, { a: 'the reference', b: 'the rebuild', store: reference.kind === 'crx' })}`);
  console.log(`Source: ${commit}, ${source.text}`);
  return same && isIdentical(result);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const flag = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  try {
    if (args[0] === '--inside') {
      buildInside(args[1]);
    } else {
      const reference = args.find((arg, i) => !arg.startsWith('--') && !args[i - 1]?.startsWith('--'));
      if (!reference || !existsSync(reference)) {
        console.error('Usage: node scripts/reproduce-release.mjs <Gero-v<version>.zip | store .crx | directory> [--out <dir>] [--expected-id <extension id>]');
        process.exit(2);
      }
      const ok = reproduce(reference, { outDir: flag('--out'), expectedId: flag('--expected-id') });
      console.log(ok ? '\nREPRODUCED: the rebuild is the same package.' : '\nNOT REPRODUCED: see the differences above.');
      process.exitCode = ok ? 0 : 1;
    }
  } catch (error) {
    console.error(`reproduce-release: ${error.message}`);
    process.exitCode = 2;
  }
}

