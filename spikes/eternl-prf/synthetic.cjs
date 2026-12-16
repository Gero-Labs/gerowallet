// Automated test only. This runner only uses the disposable fixture from
// the test harness. The interactive launcher has no debugging connection.
const { chromium } = require('playwright');
const path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os');
const { bundle } = require('./build.cjs');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const pinned = path.join(
  process.env.LOCALAPPDATA || '',
  'ms-playwright',
  'chromium-1234',
  'chrome-win64',
  'chrome.exe'
);
const executablePath = process.env.CHROMIUM_PATH || (fs.existsSync(pinned) ? pinned : chromium.executablePath());
const hashes = {
  'ui-settings-only': 'f5328b5ef1e8358515bf3fb790c84e20e1356c7fde377c221a01306122076521',
  'ui-protected-app': 'd930e7e300f926589ef316635b3209811bd9e8b5a491eb2928cd4c5d3f326e6c',
  'ui-protected-single': 'e2561eb36332fe265cf21a3bc4f0282c51c2eb0e07771d78d28ceb6920d251ec',
  'protected-app': 'd31f7d35306514a9dabbd53952ae63563dd3f8775af5e962272663b0370c15c4',
  'protected-single': '1f548789390e6f569aa683293faa72f487e6e38a07c2c8c48f316f7e07d4dc98',
  'settings-only': '028356ccee8ed8f80f74703b53e9413b11976bbeecce5e7875507a98d001aa34',
  'mismatched-account': 'c0440761c1492b65896d295d742c8087cc2b77efeb392c0051be4be4182c9ca3',
};
function fixture(name) {
  const data = fs.readFileSync(path.join(__dirname, 'fixtures', name + '.v2'));
  assert.equal(createHash('sha256').update(data).digest('hex') === hashes[name], true, 'Unexpected test file');
  return data;
}
const password = 'TEST ONLY - synthetic file',
  spending = 'TEST ONLY - synthetic spending';
async function exercise(name, previous, testVector = false, deviceCheck = false, supportsPrf = true) {
  console.log(
    'Synthetic fixture',
    name,
    testVector ? '(public storage vector, no authenticator)' : '(virtual authenticator)'
  );
  const file = fixture(name);
  const singleFile = fixture(name === 'protected-single' ? 'protected-app' : 'protected-single');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gero-eternl-synthetic-'));
  const geroDev = process.argv[2] === '--gero-dev';
  const app = bundle(folder, file, true, testVector, deviceCheck, geroDev);
  if (geroDev) assert.equal(app.id, 'bgpipimickeadkjlklgciifhnalhdjhe');
  let ctx,
    page,
    protocol,
    registrations = 0,
    assertions = 0,
    network = 0;
  async function launch() {
    ctx = await chromium.launchPersistentContext(path.join(folder, 'browser'), {
      headless: true,
      executablePath,
      args: [
        '--disable-extensions-except=' + app.out,
        '--load-extension=' + app.out,
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--disable-background-networking',
        '--disable-sync',
        '--proxy-server=http://127.0.0.1:9',
        '--proxy-bypass-list=<-loopback>',
      ],
    });
    await ctx.setOffline(true);
    await ctx.route(/^https?:/, r => {
      const request = r.request();
      // The dev host also starts Gero's background worker. Block and count
      // its startup calls separately from any test-page network activity.
      if (geroDev && request.serviceWorker()?.url() === 'chrome-extension://' + app.id + '/background/index.js') {
        console.log('Blocked Gero worker request', new URL(request.url()).origin);
      } else network++;
      return r.abort();
    });
    page = await ctx.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', err => console.log('synthetic runtime', err.name, err.message.slice(0, 96)));
    page.on('console', msg => {
      if (msg.type() === 'error') console.log('synthetic runtime error', msg.text().slice(0, 105));
    });
    protocol = await ctx.newCDPSession(page);
    await protocol.send('WebAuthn.enable', { enableUI: false });
    await protocol.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        ctap2Version: 'ctap2_1',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        hasPrf: supportsPrf,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    protocol.on('WebAuthn.credentialAdded', () => registrations++);
    protocol.on('WebAuthn.credentialAsserted', () => assertions++);
    await page.goto(app.url + (geroDev && registrations ? '?verify' : ''));
    await page.bringToFront();
    if (geroDev) {
      assert.ok(app.url.endsWith('/eternl-qa/index.html'));
      assert.equal(await page.evaluate(() => chrome.runtime.id), app.id);
      assert.equal(await page.evaluate(() => chrome.runtime.getManifest().name), 'Gero Dashboard');
      console.log('PASS runtime Gero Dashboard extension ID', app.id);
    }
  }
  const stage = async id => {
    await page
      .locator('#' + id + ':visible,#error:visible')
      .first()
      .waitFor({ timeout: 8500 });
    if (await page.locator('#error').isVisible())
      throw Error('Expected ' + id + ', got ' + (await page.locator('#error').getAttribute('data-code')));
  };
  async function fill(data, pass) {
    await page.locator('#backup').setInputFiles({ name: 'test.json', mimeType: 'application/json', buffer: data });
    await page.locator('#file-password').fill(pass);
    await page.click('#open');
  }
  async function rejection(code) {
    await page.locator('#error').waitFor();
    assert.equal(await page.locator('#error').getAttribute('data-code'), code);
    assert.equal(
      await page.evaluate(
        async dev => Object.keys(await chrome.storage.local.get(dev ? 'proofWallet' : null)).length,
        geroDev
      ),
      0
    );
  }
  try {
    await launch();
    if (deviceCheck) {
      await stage('device');
      await page.click('#create-device');
      if (!supportsPrf) {
        if (geroDev) {
          await stage('lookup');
          await page.click('#check-device');
          await rejection('result');
          assert.equal(assertions, 1);
        } else {
          await rejection('disabled');
          assert.equal(assertions, 0);
        }
        assert.equal(await page.locator('#backup').isVisible(), false);
        console.log('PASS authenticator without PRF rejected before opening a file');
        return;
      }
      await stage('lookup');
      await page.click('#check-device');
      await stage('choose');
      assert.equal(registrations, 1);
      assert.equal(assertions, 1);
      console.log(
        'PASS explicit extension identity, credential lookup, user verification and PRF before file selection'
      );
    }
    await stage('choose');
    if (name === 'settings-only' || name === 'ui-settings-only') {
      await fill(file, password);
      await rejection('schema');
      assert.equal(registrations, 0);
      console.log('PASS settings-only rejected before registration or storage');
      return;
    }
    if (name === 'mismatched-account') {
      await fill(file, password);
      await stage('confirm');
      await page.locator('#wallet-password').fill(spending);
      await page.click('#enroll');
      await rejection('identity');
      assert.equal(registrations, 0);
      console.log('PASS unrelated account 7 rejected before registration or storage');
      return;
    }
    await fill(singleFile, password);
    await rejection('file');
    await fill(file, spending);
    await rejection('backup');
    await fill(file, password);
    await stage('confirm');
    assert.equal(await page.locator('#addresses p').count(), 2);
    const addresses = await page.locator('#addresses p').evaluateAll(ps => ps.map(p => p.title));
    assert.ok(addresses.every(x => x.startsWith('addr_test1')) && new Set(addresses).size === 2);
    if (previous) assert.ok(JSON.stringify(previous) === JSON.stringify(addresses), 'Recovery identity changed');
    await page.locator('#wallet-password').fill(password);
    await page.click('#enroll');
    await rejection('spending');
    assert.equal(registrations, deviceCheck ? 1 : 0);
    console.log('PASS file pin, separate password gates, two accounts, no writes after failure');
    await page.locator('#wallet-password').fill(spending);
    await page.click('#enroll');
    await stage('close');
    assert.equal(registrations, testVector ? 0 : 1);
    if (testVector) assert.equal(assertions, 0);
    else assert.ok(assertions >= 2);
    console.log(
      'PASS synthetic signing for both accounts and independent rejection of altered messages before restart'
    );
    const fields = await page.evaluate(async () =>
      Object.keys((await chrome.storage.local.get('proofWallet')).proofWallet).sort()
    );
    assert.deepEqual(fields, [
      'accounts',
      'chain',
      'encryptionMethod',
      'id',
      'network',
      'prfEncryptedPrivateKey',
      'webAuthnCredentialId',
      'webAuthnTransports',
    ]);
    const indices = await page.evaluate(async () =>
      (await chrome.storage.local.get('proofWallet')).proofWallet.accounts.map(a => a.index)
    );
    assert.deepEqual(indices, [0, 7]);
    if (!testVector)
      console.log('PASS native browser WebAuthn with virtual PRF, fresh pre-save assertion and sealed storage');
    await page.reload();
    await stage('close');
    console.log('PASS reload does not count as restart');
    if (geroDev) {
      const duplicate = await ctx.newPage();
      await duplicate.goto(app.url + '?verify');
      await duplicate.locator('#duplicate:visible').waitFor({ timeout: 4000 });
      const duplicateClosed = duplicate.waitForEvent('close', { timeout: 6000 });
      await duplicate.click('#close-duplicate').catch(e => {
        if (!duplicate.isClosed()) throw e;
      });
      await duplicateClosed;
      assert.ok(!page.isClosed());
      await page.bringToFront();
      const closed = page.waitForEvent('close', { timeout: 6000 });
      await page.click('#finish').catch(e => {
        if (!page.isClosed()) throw e;
      });
      await closed;
      console.log('PASS duplicate tab explanation and close test browser action');
    }
    await ctx.close();
    ctx = null;
    await launch();
    await stage('authorize');
    assert.equal(await page.locator('input:visible').count(), 0);
    console.log('PASS full Chromium restart with persisted candidate and no source prompts');
    await page.click('#prove');
    if (testVector) {
      await stage('done');
      assert.equal(assertions, 0);
      assert.equal(await page.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).length), 0);
      await page.goto(app.url + '?verify');
      await stage('empty');
      console.log('PASS public vector only, reopened and verified signatures after restart, removed record');
      return addresses;
    }
    await page.locator('#error').waitFor({ timeout: 6000 });
    assert.equal(await page.locator('#error').getAttribute('data-code'), 'verify');
    assert.equal(await page.locator('#done').isVisible(), false);
    await page.click('#discard');
    await stage('empty');
    assert.equal(
      await page.evaluate(
        async dev => Object.keys(await chrome.storage.local.get(dev ? 'proofWallet' : null)).length,
        geroDev
      ),
      0
    );
    console.log('PASS fresh authenticator refused after restart, discarded the test record');
    return addresses;
  } finally {
    if (ctx) await ctx.close();
    assert.equal(network, 0);
  }
}
async function run() {
  if (process.argv[2] === '--gero-dev') {
    await exercise('ui-protected-app', undefined, false, true);
    await exercise('ui-protected-app', undefined, false, true, false);
    return;
  }
  await exercise('protected-app', undefined, false, true, false);
  await exercise('protected-app', undefined, false, true);
  await exercise('settings-only');
  await exercise('ui-settings-only');
  await exercise('mismatched-account');
  const addresses = await exercise('protected-app');
  await exercise('protected-single', addresses);
  await exercise('ui-protected-app', addresses);
  await exercise('ui-protected-single', addresses);
  await exercise('protected-app', addresses);
  console.log('PASS both formats and fresh-profile recovery matched both original addresses');
  await exercise('protected-app', addresses, true);
}
if (require.main === module)
  run().catch(err => {
    console.error('Synthetic test failed', err.name, String(err.message).slice(0, 180));
    process.exitCode = 1;
  });
