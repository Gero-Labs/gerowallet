// Build a disposable, unpacked MV3 component test. No production entry points.
// The browser will accept only the specific encrypted file approved at build time.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const esbuild = require('esbuild');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');
const resolve = name => path.resolve(root, name);
function check(data) {
  if (
    data.length < 132 ||
    data.length > 4 * 1024 * 1024 ||
    data.length % 2 ||
    !/^ETERNL_V2:[0-9a-f]+$/.test(data.toString('utf8'))
  )
    throw Error('Unsupported file envelope');
  return crypto.createHash('sha256').update(data).digest('hex');
}
// Use a complete local development build as the host for the QA page.
// Never apply the store identity to the standalone experiment.
function stageGeroDevelopmentBuild(folder) {
  const source = resolve('extension');
  const out = path.join(folder, 'extension');
  const raw = fs.readFileSync(path.join(source, 'manifest.json'));
  const manifest = JSON.parse(raw);
  if (
    manifest.name !== 'Gero Dashboard' ||
    manifest.manifest_version !== 3 ||
    !manifest.background?.service_worker ||
    !manifest.key ||
    !fs.readFileSync(path.join(source, 'index.html'), 'utf8').includes('http://localhost:3303/@vite/client')
  ) {
    throw Error('Expected a complete Gero development build');
  }
  const id = crypto
    .createHash('sha256')
    .update(Buffer.from(manifest.key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)));
  if (
    id !== 'bgpipimickeadkjlklgciifhnalhdjhe' ||
    !fs
      .readFileSync(resolve('src/config/storeLinks.ts'), 'utf8')
      .includes("CHROME_WEB_STORE_EXTENSION_ID = '" + id + "'")
  ) {
    throw Error('Unexpected Gero identity');
  }
  fs.cpSync(source, out, {
    recursive: true,
    force: false,
    errorOnExist: true,
    filter: input => {
      if (fs.lstatSync(input).isSymbolicLink()) throw Error('Development build contains a link');
      return true;
    },
  });
  if (
    !fs.readFileSync(path.join(out, 'manifest.json')).equals(raw) ||
    !fs.existsSync(path.join(out, manifest.background.service_worker))
  )
    throw Error('Incomplete staging');
  return { out, id };
}
function standalone(folder) {
  const key = crypto
    .generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    .publicKey.export({ type: 'spki', format: 'der' });
  const id = crypto
    .createHash('sha256')
    .update(key)
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)));
  const out = path.join(folder, 'extension');
  fs.mkdirSync(out, { recursive: false });
  const manifest = {
    manifest_version: 3,
    name: 'GeroWallet • Offline migration test',
    version: '0.1.0',
    description: 'Disposable local test only. No dApp bridge, wallet accounts, or network access in the host browser.',
    permissions: ['storage'],
    key: key.toString('base64'),
    content_security_policy: {
      extension_pages:
        "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; object-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'; worker-src 'none'",
    },
  };
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { out, id };
}
function prepareCodecs(folder) {
  // Only these pure codecs from security.ts are dependencies of Gero's PRF
  // module. Exclude the unrelated application configuration and API graph.
  const security = fs.readFileSync(resolve('src/shared/utils/security.ts'), 'utf8');
  const ast = ts.createSourceFile('security.ts', security, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const codecs = ast.statements
    .filter(s => ts.isFunctionDeclaration(s) && ['arrayBufferToBase64', 'base64ToArrayBuffer'].includes(s.name?.text))
    .map(s => s.getText(ast));
  if (codecs.length !== 2) throw Error('Gero codecs missing');
  const tmp = path.join(folder, 'bundle-inputs');
  fs.mkdirSync(tmp);
  fs.writeFileSync(path.join(tmp, 'codecs.ts'), codecs.join('\n'));
  fs.writeFileSync(
    path.join(tmp, 'shim.ts'),
    "export { Buffer } from 'buffer/';export { default as process } from 'process/browser';"
  );
  return tmp;
}

function bundle(folder, file, synthetic = false, testVector = false, deviceCheck = !synthetic, geroDev = false) {
  const digest = check(file);
  if (
    testVector &&
    (!synthetic || geroDev || digest !== 'd31f7d35306514a9dabbd53952ae63563dd3f8775af5e962272663b0370c15c4')
  ) {
    throw Error('Persistence test requires the public Preview fixture');
  }
  if (geroDev && !deviceCheck) throw Error('Device verification is required');
  const { out, id } = geroDev ? stageGeroDevelopmentBuild(folder) : standalone(folder);
  const pageDir = geroDev ? path.join(out, 'eternl-qa') : out;
  if (geroDev) fs.mkdirSync(pageDir);
  for (const name of ['index.html', 'ui.css']) fs.copyFileSync(path.join(__dirname, name), path.join(pageDir, name));
  const tmp = prepareCodecs(folder);
  const result = esbuild.buildSync({
    absWorkingDir: root,
    nodePaths: [resolve('node_modules')],
    bundle: true,
    platform: 'browser',
    entryPoints: [path.join(__dirname, 'app.ts')],
    outfile: path.join(pageDir, 'app.js'),
    format: 'esm',
    target: 'chrome140',
    minify: true,
    metafile: true,
    tsconfig: 'tsconfig.json',
    drop: ['console', 'debugger'],
    inject: [path.join(tmp, 'shim.ts')],
    alias: {
      ...(testVector ? { '@/shared/utils/webauthn-prf': path.join(__dirname, 'persistence-vector.ts') } : {}),
      '@/shared/utils/security': path.join(tmp, 'codecs.ts'),
      '@noble/hashes/pbkdf2': '@noble/hashes/pbkdf2.js',
      '@noble/hashes/sha2': '@noble/hashes/sha2.js',
      'buffer': 'buffer/',
      'stream': 'stream-browserify',
      'util': 'util/',
    },
    define: {
      'global': 'globalThis',
      'import.meta.env.VITE_DEBUG_STORES': '"false"',
      'process.env.NODE_ENV': '"production"',
      '__FILE_DIGEST__': JSON.stringify(digest),
      '__SYNTHETIC__': String(synthetic),
      '__DEVICE_CHECK__': String(deviceCheck),
      '__GERO_DEV__': String(geroDev),
      '__EXPECTED_ID__': JSON.stringify(id),
    },
  });
  const inputs = Object.keys(result.metafile.inputs);
  for (const suffix of ['shared/utils/webauthn-prf.ts', 'shared/utils/walletAccount.ts']) {
    if (!inputs.some(f => f.endsWith(suffix))) throw Error('Missing expected Gero dependency');
  }
  if (inputs.some(f => f.includes('src/api/') || f.includes('src/services/') || f.includes('src/stores/')))
    throw Error('Unexpected dependencies');
  if (inputs.some(f => f.endsWith('persistence-vector.ts')) !== testVector)
    throw Error('Unexpected authenticator configuration');
  return { out, id, url: 'chrome-extension://' + id + (geroDev ? '/eternl-qa/index.html' : '/index.html') };
}
module.exports = { check, bundle, prepareCodecs };
