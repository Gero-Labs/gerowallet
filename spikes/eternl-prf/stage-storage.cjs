// Run after building the full Gero extension UI into a fresh staging folder.
// Never point a test at the user's browser profile or development server.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { check } = require('./build.cjs');
const { execFileSync } = require('node:child_process');
const checkout = path.resolve(__dirname, '../..');
const temp = fs.realpathSync(os.tmpdir());
const id = 'bgpipimickeadkjlklgciifhnalhdjhe';

function prepare() {
  const folder = fs.mkdtempSync(path.join(temp, 'gero-storage-'));
  const extension = path.join(folder, 'extension');
  fs.cpSync(path.join(checkout, 'extension'), extension, {
    recursive: true,
    force: false,
    errorOnExist: true,
    filter: p => {
      if (fs.lstatSync(p).isSymbolicLink()) throw Error('Unexpected symlink');
      return true;
    },
  });
  console.log(folder);
  buildUI(folder);
}

function buildUI(folder) {
  if (
    path.dirname(fs.realpathSync(folder)) !== temp ||
    !/^gero-storage-[\w-]{6}$/.test(path.basename(folder)) ||
    fs.existsSync(path.join(folder, 'profile'))
  )
    throw Error('Unexpected staging directory');
  for (const name of ['src', 'scripts', 'tsconfig.json', 'package.json', 'vite.config.mts']) {
    fs.cpSync(path.join(checkout, name), path.join(folder, name), {
      recursive: true,
      filter: file => {
        if (fs.lstatSync(file).isSymbolicLink()) throw Error('Unexpected symlink');
        return !path.basename(file).startsWith('.env');
      },
    });
  }
  const modules = path.join(folder, 'node_modules');
  if (!fs.existsSync(modules)) fs.symlinkSync(path.join(checkout, 'node_modules'), modules, 'junction');
  const env = { ...process.env, NODE_ENV: 'production', NODE_OPTIONS: '--max-old-space-size=7168' };
  for (const key of Object.keys(env)) if (key.startsWith('VITE_')) delete env[key];
  Object.assign(env, {
    VITE_NEXUS_URL: 'https://api.gerowallet.io/api/nexus',
    VITE_BACKEND_URL: 'https://api.gerowallet.io',
    VITE_FLAGS_BASE_URL: 'https://sync.gerowallet.io',
  });
  execFileSync(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'build', '--config', 'vite.config.mts', '--mode', 'eternl-storage'],
    { cwd: folder, env, stdio: 'inherit' }
  );
}

function stage(dir, backup) {
  const folder = fs.realpathSync(dir);
  if (path.dirname(folder) !== temp || !/^gero-storage-[\w-]{6}$/.test(path.basename(folder)))
    throw Error('Unexpected stage');
  const ext = path.join(folder, 'extension');
  if (fs.realpathSync(ext) !== ext || fs.existsSync(path.join(folder, 'profile')))
    throw Error('Expected a new profile');
  const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  const actual = crypto
    .createHash('sha256')
    .update(Buffer.from(manifest.key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)));
  if (
    actual !== id ||
    !['Gero Dashboard', '__MSG_extName__'].includes(manifest.name) ||
    !fs.existsSync(path.join(ext, manifest.background.service_worker))
  )
    throw Error('Expected Gero Dashboard');
  // scripts/prepare.ts moves the packaged entry to the extension root.
  const options = path.join(ext, 'options/index.html');
  const index = fs
    .readFileSync(fs.existsSync(options) ? options : path.join(ext, 'index.html'), 'utf8')
    .replace(/(?:\.\.\/)+(?:[A-Za-z]:\/)?(?:[^"'/]*\/)*(?=(?:assets|js)\/)/g, './');
  if (/localhost:3303|@vite\/client/.test(index) || !index.includes('./assets/'))
    throw Error('Expected a packaged extension');
  fs.writeFileSync(path.join(ext, 'index.html'), index);
  manifest.content_security_policy.extension_pages =
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; font-src 'self' data:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; worker-src 'self'";
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));
  if (fs.statSync(backup).size > 4194304) throw Error('File too large');
  const bytes = fs.readFileSync(backup);
  const digest = check(bytes);
  bytes.fill(0);
  fs.writeFileSync(
    path.join(ext, 'storage-test.json'),
    JSON.stringify({
      digest,
      ...(process.argv[3] === 'roundtrip' && path.basename(backup) === 'public-batch.v2'
        ? { publicRoundTrip: true }
        : {}),
    })
  );
  console.log('Staged packaged Gero ' + manifest.version + ' with offline policy and file pin');
}
if (require.main === module) {
  if (process.argv[2] === '--build') prepare();
  else stage(process.argv[2], process.argv[3]);
}
module.exports = { stage, buildUI };
