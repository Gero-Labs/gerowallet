// After a build: node scripts/ownership-prf-smoke.mjs [--full] [--method=browser|cpu|cuda|all]
// Default is offline. --full allows ~1.2 GB of public parameters for a real
// local proof. Both modes use a disposable Preprod wallet and virtual PassKey.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { registerTestHost } from './ownership-test-host.mjs';
import { bech32 } from 'bech32';
import { chromium } from 'playwright';

const full = process.argv.includes('--full');
const selected = process.argv.find(arg => arg.startsWith('--method='))?.slice(9) ?? 'browser';
assert.ok(['browser', 'cpu', 'cuda', 'all'].includes(selected));
const methods = selected === 'all' ? ['cpu', 'cuda', 'browser'] : [selected];
const useHost = selected !== 'browser';
if (useHost) assert.ok(full && process.env.GERO_TEST_HOST, 'Use --full with a disposable GERO_TEST_HOST directory');
const cdn = 'proof-assets.reclaim-proof.com';
const built = fileURLToPath(new URL('../extension', import.meta.url));
const temp = useHost ? await mkdtemp(fileURLToPath(new URL('../.cache/prf-profile-', import.meta.url))) : undefined;
const extension = temp ? join(temp, 'extension') : built;
const online = full && methods.includes('browser');
let registration;
let browser;
try {
  // A headless test cannot click the browser's permission prompt. Pregrant it
  // only in an isolated copy. The shipped extension always asks on Pair.
  if (useHost) {
    await cp(built, extension, { recursive: true });
    const path = join(extension, 'manifest.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    assert.ok(manifest.optional_permissions.includes('nativeMessaging'));
    manifest.optional_permissions = manifest.optional_permissions.filter(p => p !== 'nativeMessaging');
    if (!manifest.optional_permissions.length) delete manifest.optional_permissions;
    manifest.permissions.push('nativeMessaging');
    await writeFile(path, JSON.stringify(manifest));
  }
  browser = await chromium.launchPersistentContext('', {
    headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    viewport: { width: 1380, height: 1020 },
    locale: 'en-US',
    args: [
      '--disable-extensions-except=' + extension, '--load-extension=' + extension,
      '--host-resolver-rules=MAP * ~NOTFOUND' + (online ? ', EXCLUDE ' + cdn : ''),
      '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>' + (online ? ';' + cdn : ''),
    ],
  });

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
  await confirm.getByText(/recovery phrase.*lose access to my PassKey/).waitFor();
  const switchName = { name: 'Wallet ownership proof', exact: true };
  const optIn = confirm.getByRole('switch', switchName);
  assert.equal(await optIn.isChecked(), false);
  await optIn.check({ force: true });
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
  await page.evaluate(() => chrome.storage.session.set({ openSettingsOnLoad: { tab: 'advanced' } }));
  const toggle = page.getByRole('switch', switchName);
  const open = page.getByRole('button', { name: 'Check ownership', exact: true });
  await open.waitFor();
  console.log('Ownership setting available');
  assert.equal(await toggle.isChecked(), true);
  const dialog = page.locator('.proof-body');
  const card = page.locator('.base-dialog__card').filter({ has: dialog });
  const submit = dialog.getByRole('button', { name: 'Generate proof', exact: true });
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  const initialAssertions = assertions;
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

  // Hold the virtual prompt open. Cancelling must not start the prover.
  await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled: false });
  await open.click();
  await dialog.getByText(/Use your PassKey to authorize/).waitFor();
  assert.ok(await dialog.locator('input[name=ownership-method][value=browser]').isChecked());
  if (process.env.METHOD_SCREENSHOT) await card.screenshot({ path: process.env.METHOD_SCREENSHOT });
  assert.equal(await dialog.locator('input[type=password]').count(), 0);
  await submit.click();
  await dialog.getByText(/Confirm with your PassKey/).waitFor();
  await cancel.click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(assertions, initialAssertions);
  assert.equal(proofRequests, 0);

  await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled: true });
  for (const [index, method] of methods.entries()) {
    const native = method !== 'browser';
    if (useHost && !native) {
      await browser.unrouteAll();
      await browser.setOffline(false);
    }
    await open.click();
    await dialog.getByText(/Use your PassKey to authorize/).waitFor();
    if (native) {
      await dialog.locator('label.method').filter({ has: page.locator('input[value=' + method + ']') }).click();
      if (!index) {
        await dialog.locator('.pair input[type=password]').waitFor();
        if (process.env.PAIR_SCREENSHOT) await card.screenshot({ path: process.env.PAIR_SCREENSHOT });
        await dialog.locator('.pair input[type=password]').fill(registration.code);
        await dialog.locator('.pair button[type=submit]').click();
      }
      await dialog.locator('.ready, .problem').first().waitFor();
      assert.equal(await dialog.locator('.problem').count(), 0, 'Pairing failed');
      await submit.waitFor();
      if (process.env.READY_SCREENSHOT) await card.screenshot({ path: process.env.READY_SCREENSHOT });
    }
    // The preflight stage comes from the real prover only after the background
    // has authenticated the PRF output and derived the matching account key.
    // It can be brief because the offline profile cannot fetch the parameters.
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
      console.log('PassKey registration, cancellation and fresh assertion passed. Running the local prover.');
      const result = dialog.locator('.proof-hash, .proof-error');
      const deadline = started + 16 * 60_000;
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
      await dialog.getByText('Proof verified on this device', { exact: true }).waitFor();
      assert.equal(assertions, initialAssertions + index + 1);
      if (native) {
        assert.equal(proofRequests, 0);
        assert.equal(await dialog.getAttribute('data-observed-verification'), 'true', 'Missing extension verification stage');
      }
      console.log(method, 'verified in ' + (Date.now() - started) + 'ms. First payment key hash matches.');
      if (process.env.PROOF_SCREENSHOT) await card.screenshot({ path: process.env.PROOF_SCREENSHOT });
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    } else {
      await cancel.click();
    }
    await dialog.waitFor({ state: 'detached' });
  }
  await toggle.uncheck({ force: true });
  await open.waitFor({ state: 'detached' });
  console.log(full ? 'Full PRF ownership proof, verification and opt-out passed.'
    : 'Offline PassKey creation, ownership opt-in, cancellation, fresh PRF authentication and proof preflight passed.');
} finally {
  try { await browser?.close(); } finally {
    try { await registration?.cleanup(); } finally {
      if (temp) await rm(temp, { recursive: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}
