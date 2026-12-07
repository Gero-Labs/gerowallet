// After a build: node scripts/ownership-prf-smoke.mjs [--full] [--method=browser|cpu|cuda|native|all] [--headed]
// Default is offline. --full allows ~1.2 GB of public parameters for a real
// local proof. Both modes use a disposable Preprod wallet and virtual PassKey.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { registerTestHost } from './ownership-test-host.mjs';
import { bech32 } from 'bech32';
import { chromium } from 'playwright';

const headed = process.argv.includes('--headed');
const pregrant = process.argv.includes('--pregrant-test-only');
const stale = process.argv.includes('--stale-grant-test-only');
const full = process.argv.includes('--full');
const selected = process.argv.find(arg => arg.startsWith('--method='))?.slice(9) ?? 'browser';
assert.ok(['browser', 'cpu', 'cuda', 'native', 'all'].includes(selected));
const methods = selected === 'all' ? ['cpu', 'cuda', 'browser'] : selected === 'native' ? ['cpu', 'cuda'] : [selected];
const useHost = selected !== 'browser';
if (useHost) assert.ok(full && process.env.GERO_TEST_HOST, 'Use --full with a disposable GERO_TEST_HOST directory');
if (useHost) assert.equal([headed, pregrant, stale].filter(Boolean).length, 1,
  'Choose --headed, --pregrant-test-only or --stale-grant-test-only');
else assert.ok(!pregrant && !stale);
const cdn = 'proof-assets.reclaim-proof.com';
const built = fileURLToPath(new URL('../extension', import.meta.url));
const temp = useHost ? await mkdtemp(fileURLToPath(new URL('../.cache/prf-profile-', import.meta.url))) : undefined;
const extension = temp ? join(temp, 'extension') : built;
const online = full && methods.includes('browser');
const profile = stale ? join(temp, 'profile') : '';
const launchOptions = {
  headless: !headed,
  hasTouch: !headed && !full,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  viewport: { width: 1380, height: 1020 },
  locale: 'en-US',
  args: [
    ...(!headed ? ['--disable-gpu'] : []), // The native CUDA helper is a separate process.
    '--disable-extensions-except=' + extension, '--load-extension=' + extension,
    '--host-resolver-rules=MAP * ~NOTFOUND' + (online ? ', EXCLUDE ' + cdn : ''),
    '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>' + (online ? ';' + cdn : ''),
  ],
};
let registration;
let browser;
try {
  // Pair against the exact shipping permission model in a disposable profile.
  // Use --headed for Chrome's native permission prompt.
  if (useHost) {
    if (stale) {
      // Use Chrome's own extension upgrade path to prepare a disposable profile
      // with a prior grant. The actual wallet runs with its unmodified optional
      // permission manifest. This does not click or test the browser's prompt.
      console.log('Headless prior-grant fixture. Testing stale contexts without operating Chrome UI.');
      const { key } = JSON.parse(await readFile(join(built, 'manifest.json'), 'utf8'));
      await mkdir(extension);
      await writeFile(join(extension, 'manifest.json'), JSON.stringify({
        manifest_version: 3, name: 'Disposable native grant fixture', version: '0.0.1', key,
        permissions: ['nativeMessaging'], background: { service_worker: 'fixture.js' },
      }));
      await writeFile(join(extension, 'fixture.js'), 'chrome.runtime.onInstalled.addListener(() => {});');
      const seed = await chromium.launchPersistentContext(profile, launchOptions);
      try {
        const stub = seed.serviceWorkers()[0] || await seed.waitForEvent('serviceworker', { timeout: 15_000 });
        assert.equal(await stub.evaluate(() => chrome.permissions.contains({ permissions: ['nativeMessaging'] })), true);
      } finally { await seed.close(); }
      await rm(join(extension, 'fixture.js'));
    }
    await cp(built, extension, { recursive: true });
    const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
    assert.ok(manifest.optional_permissions.includes('nativeMessaging'));
    assert.ok(!manifest.permissions.includes('nativeMessaging'));
    // This explicit headless fixture can exercise cryptography where no one
    // can operate Chrome UI. It does not count as a runtime permission test.
    if (pregrant) {
      console.log('Headless fixture with pregranted native messaging. Permission UX is untested.');
      manifest.optional_permissions = manifest.optional_permissions.filter(p => p !== 'nativeMessaging');
      if (!manifest.optional_permissions.length) delete manifest.optional_permissions;
      manifest.permissions.push('nativeMessaging');
      await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest));
    }
    if (stale) {
      // Let Chrome finish replacing the fixture worker before starting the
      // wallet test. No wallet, credential or native host exists during setup.
      const upgraded = await chromium.launchPersistentContext(profile, launchOptions);
      try {
        const installed = upgraded.serviceWorkers()[0] || await upgraded.waitForEvent('serviceworker');
        assert.equal(await installed.evaluate(() => chrome.runtime.getManifest().version), manifest.version);
        const probe = await upgraded.newPage();
        await probe.goto(new URL('/ownership/runtime/native-frame.html', installed.url()).href);
        assert.equal(await probe.evaluate(() => chrome.permissions.contains({ permissions: ['nativeMessaging'] })), true);
      } finally { await upgraded.close(); }
    }
  }
  browser = await chromium.launchPersistentContext(profile, launchOptions);

  let proofRequests = 0;
  browser.on('request', request => {
    if (new URL(request.url()).hostname === cdn) proofRequests++;
  });
  if (!online || useHost) {
    await browser.setOffline(true);
    await browser.route(/^https?:/, route => route.abort());
  }
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
  const origin = worker.url().split('/').slice(0, 3).join('/');
  if (useHost) registration = await registerTestHost(new URL(origin).hostname, resolve(process.env.GERO_TEST_HOST));
  const page = await browser.newPage();
  const cdp = await browser.newCDPSession(page);
  // Attach before visiting the app so even its capability probe uses CDP.
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal',
      hasResidentKey: true, hasUserVerification: true, hasPrf: true,
      isUserVerified: true, automaticPresenceSimulation: true,
    },
  });
  let registrations = 0;
  let assertions = 0;
  cdp.on('WebAuthn.credentialAdded', event => { if (event.authenticatorId === authenticatorId) registrations++; });
  cdp.on('WebAuthn.credentialAsserted', event => { if (event.authenticatorId === authenticatorId) assertions++; });

  await page.goto(origin + '/index.html#/welcome');
  console.log('Disposable extension loaded');
  // WebAuthn needs the active document. In headless runs this selects only
  // the tab inside the disposable, windowless browser.
  await page.bringToFront();
  assert.equal(await page.evaluate(async () => (await PublicKeyCredential.getClientCapabilities())['extension:prf']),
    true, 'Use a recent Chromium with WebAuthn PRF support');
  await page.getByRole('button', { name: /Create your first wallet|Get Started/i }).first().click();
  await page.getByRole('button', { name: 'Cardano', exact: true }).click();
  const preprod = page.getByRole('button', { name: 'Preprod', exact: true });
  if (!await preprod.isVisible()) await page.getByText('Testnet Networks', { exact: true }).click();
  await preprod.click();
  await page.getByRole('button', { name: /^Create Wallet/ }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).last().click();
  const name = 'Virtual PRF fixture';
  const security = page.locator('.step-security');
  await security.locator('input[type=text]').first().fill(name);
  await security.locator('.security-tile:not(.security-tile--pending)').filter({ hasText: /PassKey/i }).first().click();
  await security.getByRole('button', { name: 'Continue', exact: true }).click();
  const confirm = page.locator('.step-create-confirm');
  await confirm.waitFor();
  assert.equal(await confirm.locator('input[type=password]').count(), 0);
  await confirm.getByText(/lose access to my PassKey.*recovery phrase.*permanently lose access to my funds/).waitFor();
  const switchName = { name: 'Wallet ownership proof', exact: true };
  assert.equal(await confirm.getByRole('switch', switchName).count(), 0);
  assert.equal(await confirm.getByText(/ownership proof|Gero Prover/i).count(), 0);
  const acknowledgments = confirm.locator('form input[type=checkbox]');
  assert.equal(await acknowledgments.count(), 2);
  for (const checkbox of await acknowledgments.all()) await checkbox.check();
  await confirm.getByRole('button', { name: /^Create$/i }).click();
  console.log('Creating disposable PRF wallet');

  const walletId = await page.evaluate(async expected => {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const wallet = (await chrome.storage.local.get('walletStore')).walletStore?.loggedWallet;
      if (wallet?.name === expected && wallet.chain === 'Cardano' && wallet.network === 'Preprod'
        && wallet.encryptionMethod === 'prf' && wallet.id > 0) return wallet.id;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('The virtual PassKey wallet did not log in');
  }, name);
  assert.equal(registrations, 1);
  assert.equal(proofRequests, 0);

  // Supply only the missing chain checkpoint. Keep all wallet, authentication
  // and preference records exactly as the normal creation flow wrote them.
  await page.evaluate(id => new Promise((resolve, reject) => {
    const open = indexedDB.open('wallet-' + id);
    open.onupgradeneeded = () => open.transaction.abort();
    open.onerror = () => reject(new Error('Missing wallet database'));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('sync', 'readwrite');
      tx.objectStore('sync').put({ id: 1, hash: '00'.repeat(32), height: 1, slot: 1, time: 1, epoch: 1, epoch_slot: 1 });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(new Error('Could not write offline checkpoint')); };
    };
  }), walletId);
  await page.evaluate(async () => {
    const { walletStore } = await import('./js/walletStore.js');
    const { geroStore } = await import('./js/geroStore.js');
    const deadline = Date.now() + 30_000;
    while (!walletStore.loggedWallet || !geroStore.config.welcomeDone) {
      if (Date.now() > deadline) throw new Error('The test wallet did not finish onboarding');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    walletStore.isSyncing = false;
    location.hash = '#/';
  });
  await page.waitForURL(origin + '/index.html#/');
  await page.evaluate(() => chrome.storage.session.set({ openSettingsOnLoad: { tab: 'security' } }));
  const toggle = page.getByRole('switch', switchName);
  const open = page.locator('.proof-setting').getByRole('button', { name: /^(Check ownership|Check again)$/ });
  const lastCheck = page.locator('.proof-last-check time');
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(), false);
  await toggle.check({ force: true });
  await open.waitFor();
  assert.equal(await lastCheck.count(), 0);
  console.log('Opted in through Security after onboarding');
  assert.equal(await toggle.isChecked(), true);
  const dialog = page.locator('.proof-body');
  const card = page.locator('.base-dialog__card').filter({ has: dialog });
  const submit = dialog.getByRole('button', { name: 'Generate proof', exact: true });
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  const initialAssertions = assertions;
  let frameVisits = 0;
  if (stale) {
    // Chrome left both pre-grant runtime objects without connectNative in
    // our first-install reproduction. Keep new frames and real APIs intact.
    const mask = () => {
      Object.defineProperty(chrome.runtime, 'connectNative', { value: undefined, configurable: true });
      return typeof chrome.runtime.connectNative;
    };
    assert.equal(await page.evaluate(mask), 'undefined');
    assert.equal(await worker.evaluate(mask), 'undefined');
    await page.evaluate(() => {
      const request = chrome.permissions.request.bind(chrome.permissions);
      window.nativeRequests = [];
      chrome.permissions.request = options => {
        window.nativeRequests.push({ options, gesture: navigator.userActivation.isActive });
        return request(options);
      };
    });
    page.on('framenavigated', frame => {
      if (frame.url() === origin + '/ownership/runtime/native-frame.html') frameVisits++;
    });
  }
  // Decode the already displayed wallet's first public address independently
  // of the prover. A Preprod base address has header 0 and two key hashes.
  const address = await page.evaluate(async () => {
    const { walletStore } = await import('./js/walletStore.js');
    return walletStore.loggedWallet.baseAddress;
  });
  const { prefix, words } = bech32.decode(address, 120);
  const bytes = Buffer.from(bech32.fromWords(words));
  assert.equal(prefix, 'addr_test');
  assert.equal(bytes.length, 57);
  assert.equal(bytes[0], 0);
  const expected = bytes.subarray(1, 29).toString('hex');

  async function explore() {
    await open.click();
    await dialog.locator('.proof-intro').waitFor();
    assert.equal(await dialog.locator('input, #ownership-auth').count(), 0);
    await dialog.locator('.proof-explore').click();
    await dialog.locator('.proof-prepare').waitFor();
    assert.ok(await dialog.locator('input[name=ownership-method][value=browser]').isChecked());
    const advanced = dialog.locator('.advanced-toggle');
    if (useHost || await advanced.count()) assert.equal(await advanced.getAttribute('aria-expanded'), 'false');
    assert.equal(await dialog.locator('.pair, input[type=password], #ownership-auth').count(), 0);
  }
  // The education screens and disclosure must be usable entirely offline.
  await open.click();
  await dialog.locator('.proof-intro').waitFor();
  if (process.env.INTRO_SCREENSHOT) await card.screenshot({ path: process.env.INTRO_SCREENSHOT, animations: 'disabled' });
  await dialog.locator('.proof-guide-open').click();
  const guide = page.locator('.guide-body');
  await guide.waitFor();
  const why = guide.locator('details[open]');
  assert.equal(await why.count(), 1);
  assert.match(await why.locator('summary').innerText(), /Why this matters/i);
  assert.match(await why.innerText(), /isn’t quantum-resistant and can’t recover funds/i);
  if (process.env.GUIDE_SCREENSHOT) {
    await page.locator('.base-dialog__card').filter({ has: guide }).screenshot({
      path: process.env.GUIDE_SCREENSHOT,
      animations: 'disabled',
    });
  }
  await guide.locator('.proof-guide-close').click();
  await guide.waitFor({ state: 'detached' });
  await dialog.locator('.proof-explore').click();
  if (!full && !headed) {
    await dialog.locator('.proof-prepare').waitFor();
    const desktop = page.viewportSize();
    for (const size of [desktop, { width: 380, height: 684 }]) {
      await page.setViewportSize(size);
      const overflow = await dialog.evaluate(el => el.scrollWidth - el.clientWidth);
      assert.equal(overflow, 0, `Proof method picker scrolls horizontally at ${size.width}px`);
    }
    await page.setViewportSize(desktop);
  }
  if (!full && !headed && await dialog.locator('.advanced-toggle').count()) {
    // Tapping help can generate both a hover and a click. Check that the
    // tooltip actually stays open and that the radio selection hasn't changed.
    const advanced = dialog.locator('.advanced-toggle');
    await advanced.click();
    const help = dialog.getByRole('button', { name: 'NVIDIA requirements' });
    await help.tap();
    const tip = page.locator('.v-tooltip.v-overlay--active').filter({ hasText: 'CUDA add-on' });
    await tip.waitFor();
    assert.equal(await help.getAttribute('aria-describedby'), await tip.getAttribute('id'));
    assert.ok(await dialog.locator('input[value=browser]').isChecked());
    assert.equal(await dialog.locator('.native').count(), 0);
    assert.equal(await page.evaluate(() => chrome.permissions.contains({ permissions: ['nativeMessaging'] })), false);
    const gpu = dialog.locator('input[value=cuda]');
    if (await gpu.isEnabled()) {
      await gpu.check();
      await dialog.locator('.desktop-availability').waitFor();
      assert.doesNotMatch(await dialog.innerText(), /\.cmd\b|powershell|64-character/i);
      assert.equal(await dialog.locator('.pair, #ownership-auth').count(), 0);
      await dialog.locator('.proof-use-browser.g-btn--primary').click();
      await dialog.locator('.proof-prepare').waitFor();
      assert.ok(await dialog.locator('input[value=browser]').isChecked());
      assert.equal(await page.evaluate(() => chrome.permissions.contains({ permissions: ['nativeMessaging'] })), false);
    } else {
      await advanced.click();
    }
    assert.equal(await advanced.getAttribute('aria-expanded'), 'false');
  }
  await dialog.locator('.download-info > summary').click();
  if (process.env.METHOD_SCREENSHOT) await card.screenshot({ path: process.env.METHOD_SCREENSHOT });
  assert.equal(await dialog.locator('#ownership-auth, .pair, input[type=password]').count(), 0);
  assert.equal(await submit.count(), 0);
  assert.equal(assertions, initialAssertions);
  assert.equal(proofRequests, 0);
  if (!full) {
    await dialog.locator('.proof-prepare').click();
    await dialog.locator('.proof-error').waitFor();
    assert.equal(await submit.count(), 0);
    assert.equal(assertions, initialAssertions, 'Failed download must not authorize a proof');
  }
  await cancel.click();
  await dialog.waitFor({ state: 'detached' });
  for (const [index, method] of (full ? methods : []).entries()) {
    const native = method !== 'browser';
    if (useHost && !native) {
      await browser.unrouteAll();
      await browser.setOffline(false);
    }
    await explore();
    if (native) {
      await dialog.locator('.advanced-toggle').click();
      await dialog.locator('input[name=ownership-method][value=' + method + ']').check();
      if (!index) {
        const hasGrant = () => page.evaluate(() => chrome.permissions.contains({ permissions: ['nativeMessaging'] }));
        assert.equal(await hasGrant(), pregrant || stale, 'Unexpected initial native messaging grant');
        await dialog.locator('.setup-pair').click();
        await dialog.locator('.pair input[type=password]').waitFor();
        if (process.env.PAIR_SCREENSHOT) await card.screenshot({ path: process.env.PAIR_SCREENSHOT });
        await dialog.locator('.pair input[type=password]').fill(registration.code);
        if (headed) console.log('Requesting optional native messaging permission in the disposable test profile');
        await dialog.locator('.pair button[type=submit]').click();
        await dialog.locator('.ready, .problem').first().waitFor({ timeout: 180_000 });
        assert.equal(await hasGrant(), true, 'Pairing must acquire the optional permission');
        if (stale) assert.deepEqual(await page.evaluate(() => window.nativeRequests), [
          { options: { permissions: ['nativeMessaging'] }, gesture: true },
        ]);
      }
      await dialog.locator('.ready, .problem').first().waitFor();
      assert.equal(await dialog.locator('.problem').count(), 0, 'Pairing failed');
      assert.equal(await submit.count(), 0);
      await dialog.locator('input[name=ownership-native-consent]').check();
      await submit.waitFor();
      if (process.env.READY_SCREENSHOT) await card.screenshot({ path: process.env.READY_SCREENSHOT });
    } else {
      const prepare = dialog.locator('.proof-prepare');
      const start = Date.now();
      await prepare.click();
      await dialog.locator('.proof-prepared, .proof-error').first().waitFor({ timeout: 600_000 });
      if (await dialog.locator('.proof-error').count()) throw new Error('Public data preparation failed: ' + await dialog.locator('.proof-error').textContent());
      console.log('Public data verified before authentication in', Date.now() - start, 'ms');
      assert.equal(assertions, initialAssertions + index);
      await browser.setOffline(true);
      await browser.route(/^https?:/, route => route.abort());
      // Cancelling the virtual prompt must leave the verified public cache reusable offline.
      await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled: false });
      await submit.click();
      await dialog.getByText(/Confirm with your PassKey/).waitFor();
      await cancel.click();
      await dialog.waitFor({ state: 'detached' });
      assert.equal(assertions, initialAssertions + index);
      await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled: true });
      await explore();
      await dialog.getByRole('button', { name: 'Verify saved data' }).click();
      await dialog.locator('.proof-prepared').waitFor({ timeout: 60_000 });
      if (process.env.VERIFIED_DATA_SCREENSHOT) await card.screenshot({ path: process.env.VERIFIED_DATA_SCREENSHOT });
    }
    const beforeProof = proofRequests;
    const beforeFrames = frameVisits;
    await dialog.getByText(/Use your PassKey to authorize/).waitFor();
    // The preflight stage comes from the real prover only after the background
    // has authenticated the PRF output and derived the matching account key.
    if (native) await dialog.evaluate(body => {
      // The entire independent check may be shorter than one Playwright poll.
      const observer = new MutationObserver(() => {
        if (body.querySelector('[role=status] h3')?.textContent?.includes('Verifying the proof')) {
          body.dataset.observedVerification = 'true';
          observer.disconnect();
        }
      });
      observer.observe(body, { childList: true, subtree: true, characterData: true });
    });
    const preflight = page.evaluate(native => new Promise((resolve, reject) => {
      const observer = new MutationObserver(() => {
        const stage = document.querySelector('.proof-body [role=status] h3')?.textContent;
        if (stage?.includes(native ? 'Gero Prover' : 'Checking public proof data')) finish(true);
        else if (document.querySelector('.proof-body .proof-error')) finish(false);
      });
      const timeout = setTimeout(() => finish(false), 60_000);
      function finish(ok) {
        clearTimeout(timeout);
        observer.disconnect();
        if (ok) resolve();
        else reject(new Error('PassKey authentication did not reach proof preflight'));
      }
      observer.observe(document.querySelector('.proof-body'), { childList: true, subtree: true, characterData: true });
    }), native);
    console.log('PRF benchmark', method, await page.evaluate(() => ({ isolated: crossOriginIsolated,
      threads: navigator.hardwareConcurrency, memory: navigator.deviceMemory })));
    const started = Date.now();
    await Promise.all([preflight, submit.click()]);
    assert.equal(registrations, 1);
    assert.equal(assertions, initialAssertions + index + 1, 'Expected one fresh virtual PassKey assertion');
    if (full) {
      console.log('Fresh PassKey assertion passed. Running the local prover offline.');
      const result = dialog.locator('.proof-hash, .proof-error');
      const deadline = started + 31 * 60_000;
      let last = -1;
      while (!await result.count()) {
        assert.ok(Date.now() < deadline, 'Timed out waiting for a verified proof');
        const progress = await dialog.locator('[role=progressbar]').evaluateAll(
          bars => Number(bars[0]?.getAttribute('aria-valuenow') ?? 0),
        );
        if (progress > last) {
          console.log(Math.round((Date.now() - started) / 1000) + 's', Math.floor(progress) + '%');
          last = progress;
        }
        await page.waitForTimeout(native ? 75 : 500);
      }
      assert.equal(await dialog.locator('.proof-error').count(), 0, 'The extension reported a proof error');
      assert.equal(await dialog.locator('.proof-hash').textContent(), expected, 'First payment key does not match');
      await dialog.getByText('Proof verified', { exact: true }).waitFor();
      const verified = dialog.locator('[role=status]').filter({ has: page.locator('.proof-success') });
      const message = await verified.innerText();
      assert.match(message, /first receiving address/i);
      assert.match(message, /nothing to save or submit/i);
      assert.equal(await verified.locator('a, form, details[open]').count(), 0);
      assert.equal(assertions, initialAssertions + index + 1);
      if (native) {
        assert.equal(proofRequests, 0);
        if (stale) {
          assert.ok(beforeFrames > 0, 'Pairing or status must use a fresh extension frame');
          assert.equal(frameVisits, beforeFrames + 1, 'Expected one fresh native transport for this proof');
          assert.equal(await page.locator('iframe[src$="/ownership/runtime/native-frame.html"]').count(), 0);
          assert.equal(await page.evaluate(() => typeof chrome.runtime.connectNative), 'undefined');
          assert.equal(await worker.evaluate(() => typeof chrome.runtime.connectNative), 'undefined');
          console.log(method, 'used the fresh frame, closed it and retained the same wallet and service worker.');
        }
        assert.equal(await dialog.getAttribute('data-observed-verification'), 'true', 'Missing extension verification stage');
      }
      assert.equal(proofRequests, beforeProof, 'The proof must never re-download public files after authorization');
      console.log(method, 'verified in ' + (Date.now() - started) + 'ms. First payment key hash matches.');
      if (process.env.PROOF_SCREENSHOT) await card.screenshot({ path: process.env.PROOF_SCREENSHOT });
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    } else {
      await cancel.click();
    }
    await dialog.waitFor({ state: 'detached' });
    if (full) {
      await lastCheck.waitFor();
      const checkedAt = await lastCheck.getAttribute('datetime');
      assert.ok(Date.parse(checkedAt) <= Date.now());
      assert.equal((await open.textContent()).trim(), 'Check again');
      assert.ok(!(await page.locator('.proof-setting').innerText()).includes(expected));
      await page.getByRole('tab', { name: /Profile/i }).click();
      await lastCheck.waitFor({ state: 'detached' });
      await page.getByRole('tab', { name: /Security/i }).click();
      await lastCheck.waitFor();
      assert.equal(await lastCheck.getAttribute('datetime'), checkedAt);
      if (process.env.HISTORY_SCREENSHOT) {
        await page.locator('.proof-setting').screenshot({ path: process.env.HISTORY_SCREENSHOT, animations: 'disabled' });
      }
    }
  }
  if (full && methods.includes('browser')) {
    await explore();
    await dialog.locator('.proof-clear').click();
    await dialog.getByRole('button', { name: 'Download public data' }).waitFor();
    assert.equal(await page.evaluate(async () => (await caches.keys()).some(name => name.startsWith('gero-ownership-'))), false);
    await cancel.click();
  }
  if (useHost && !pregrant) {
    assert.equal(await page.evaluate(() => chrome.permissions.remove({ permissions: ['nativeMessaging'] })), true);
    assert.equal(await page.evaluate(() => chrome.permissions.contains({ permissions: ['nativeMessaging'] })), false);
    console.log('Optional native messaging grant confirmed on Pair and revoked after verification.');
  }
  await toggle.uncheck({ force: true });
  await open.waitFor({ state: 'detached' });
  assert.equal(await lastCheck.count(), 0);
  console.log(full ? 'Full PRF ownership proof, verification and opt-out passed.'
    : 'Offline creation, opt-in, education and blocked authorization on missing data passed.');
} finally {
  try { await browser?.close(); } finally {
    try { await registration?.cleanup(); } finally {
      if (temp) await rm(temp, { recursive: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}
