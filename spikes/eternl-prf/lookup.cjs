// Only a fresh offline test profile with a virtual platform authenticator.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { prepareCodecs } = require('./build.cjs');
const esbuild = require('esbuild');

assert.equal(process.argv.length, 2, 'The virtual comparison takes no arguments');
const root = path.resolve(__dirname, '../..');
const expectedId = 'bgpipimickeadkjlklgciifhnalhdjhe';
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gero-lookup-'));
const extension = path.join(folder, 'extension');

function stage() {
  const source = path.join(root, 'extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(['Gero Dashboard', '__MSG_extName__'].includes(manifest.name));
  assert.ok(fs.existsSync(path.join(source, manifest.background.service_worker)));
  const id = crypto
    .createHash('sha256')
    .update(Buffer.from(manifest.key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)));
  assert.equal(id, expectedId);
  fs.cpSync(source, extension, {
    recursive: true,
    force: false,
    errorOnExist: true,
    filter(file) {
      if (fs.lstatSync(file).isSymbolicLink()) throw Error('Unexpected link');
      return true;
    },
  });
  manifest.content_security_policy.extension_pages =
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";
  fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
  const out = path.join(extension, 'lookup-qa');
  fs.mkdirSync(out);
  fs.copyFileSync(path.join(__dirname, 'lookup.html'), path.join(out, 'lookup.html'));
  const tmp = prepareCodecs(folder);
  const bundle = esbuild.buildSync({
    absWorkingDir: root,
    entryPoints: [path.join(__dirname, 'lookup.ts')],
    outfile: path.join(out, 'lookup.js'),
    format: 'esm',
    platform: 'browser',
    target: 'chrome140',
    bundle: true,
    metafile: true,
    drop: ['console', 'debugger'],
    tsconfig: 'tsconfig.json',
    alias: {
      '@noble/hashes/pbkdf2': '@noble/hashes/pbkdf2.js',
      '@noble/hashes/sha2': '@noble/hashes/sha2.js',
      '@/shared/utils/security': path.join(tmp, 'codecs.ts'),
      'buffer': 'buffer/',
    },
    define: { 'import.meta.env.VITE_DEBUG_STORES': '"false"' },
  });
  const inputs = Object.keys(bundle.metafile.inputs);
  assert.ok(inputs.some(name => name.endsWith('eternl/registration.ts')));
  assert.ok(inputs.some(name => name.endsWith('shared/utils/webauthn-prf.ts')));
  assert.ok(!inputs.some(name => /src\/(api|services|stores|db)\//.test(name)));
}

async function run() {
  stage();
  const browser = await chromium.launchPersistentContext(path.join(folder, 'profile'), {
    executablePath: path.join(process.env.LOCALAPPDATA, 'ms-playwright', 'chromium-1234', 'chrome-win64', 'chrome.exe'),
    headless: true,
    args: [
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension,
      '--proxy-server=http://127.0.0.1:9',
      '--proxy-bypass-list=<-loopback>',
      '--disable-background-networking',
      '--disable-sync',
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });
  try {
    await browser.route(/^https?:/, route => route.abort());
    const page = await browser.newPage();
    const cdp = await browser.newCDPSession(page);
    await cdp.send('WebAuthn.enable', { enableUI: false });
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        ctap2Version: 'ctap2_1',
        transport: 'internal',
        hasResidentKey: true,
        hasPrf: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    // Count only events from this test's virtual platform device. Never
    // read, copy or print credential material from authenticator events.
    let registrations = 0;
    let assertions = 0;
    cdp.on('WebAuthn.credentialAdded', e => {
      if (e.authenticatorId === authenticatorId) registrations++;
    });
    cdp.on('WebAuthn.credentialAsserted', e => {
      if (e.authenticatorId === authenticatorId) assertions++;
    });
    await page.goto('chrome-extension://' + expectedId + '/lookup-qa/lookup.html');
    await page.locator('button:enabled').click({ timeout: 12000 });
    const body = page.locator('body[data-state]');
    await body.waitFor({ timeout: 20000 });
    const test = {
      mode: 'virtual',
      engine: browser.browser()?.version(),
      registeredTransports: 'internal',
      registrations,
      assertions,
      results: await page.locator('li').allInnerTexts(),
    };
    if ((await body.getAttribute('data-state')) !== 'done')
      throw Error('Incomplete comparison. Verified requests: ' + assertions);
    assert.equal(test.registrations, 1);
    assert.equal(test.assertions, 4);
    assert.equal(test.results.length, 4);
    assert.ok(test.results.every(line => line.endsWith('Verified')));
    console.log(JSON.stringify(test));
  } finally {
    await browser.close();
  }
}
run().catch(err => {
  console.error('Lookup check stopped:', err.name, String(err.message).split('\n')[0].slice(0, 130));
  process.exitCode = 1;
});
