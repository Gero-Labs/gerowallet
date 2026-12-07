// After a build, run node scripts/ownership-prf-smoke.mjs for the offline UI smoke.
// For a full benchmark, set GERO_TEST_ASSETS to the public data directory or
// explicitly pass --online. Use --full [--method=browser|browser-cpu] and
// --expect-webgpu for a strict GPU run, or --disable-webgpu to test fallback.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { appendFile, cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { bech32 } from 'bech32';
import { chromium } from 'playwright';
import { OWNERSHIP_ASSET_BASE, OWNERSHIP_CACHE, OWNERSHIP_FILES } from '../src/chains/cardano/ownership/assetInventory.ts';

const { values } = parseArgs({ options: {
  full: { type: 'boolean' }, online: { type: 'boolean' }, method: { type: 'string', default: 'browser' },
  'disable-webgpu': { type: 'boolean' }, 'expect-webgpu': { type: 'boolean' }, 'simulate-device-loss': { type: 'boolean' },
} });
const { full, method, 'disable-webgpu': disableWebGPU, 'expect-webgpu': expectWebGPU } = values;
const loseDevice = !!values['simulate-device-loss'];
assert.ok(!loseDevice || (full && method === 'browser' && !disableWebGPU && !expectWebGPU),
  'Device loss requires automatic mode with WebGPU enabled');
const assets = full && process.env.GERO_TEST_ASSETS;
const online = !!(full && values.online && !assets);
assert.ok(['browser', 'browser-cpu'].includes(method), 'Choose --method=browser or --method=browser-cpu');
assert.ok(!expectWebGPU || (full && method === 'browser' && !disableWebGPU), '--expect-webgpu requires --full and automatic mode with WebGPU enabled');
assert.ok(!full || assets || online, 'Set GERO_TEST_ASSETS or explicitly pass --online to download the public files');
const cdn = new URL(OWNERSHIP_ASSET_BASE).hostname;
const urls = new Set(OWNERSHIP_FILES.map(file => OWNERSHIP_ASSET_BASE + file.path));
const built = fileURLToPath(new URL('../extension', import.meta.url));

// Pass file handles to the browser instead of serializing 1.2 GB through CDP.
// The normal preparation worker must still authenticate every byte before PRF.
async function preload(page, directory) {
  const input = await page.evaluateHandle(() => {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.hidden = picker.multiple = true;
    document.body.append(picker);
    return picker;
  });
  try {
    await input.setInputFiles([resolve(directory, 'ownership-destination.ccs'), resolve(directory, 'ownership.pk')]);
    await input.evaluate(async (picker, { name, base, files }) => {
      const [ccs, pk] = picker.files;
      const [circuit, ...parts] = files;
      if (ccs.size !== circuit.size || pk.size !== parts.reduce((sum, file) => sum + file.size, 0)) {
        throw new Error('Unexpected public asset size');
      }
      const cache = await caches.open(name);
      await cache.put(base + circuit.path, new Response(ccs));
      let offset = 0;
      for (const { path, size } of parts) {
        await cache.put(base + path, new Response(pk.slice(offset, offset + size)));
        offset += size;
      }
    }, { name: OWNERSHIP_CACHE, base: OWNERSHIP_ASSET_BASE, files: OWNERSHIP_FILES });
  } finally {
    await input.evaluate(picker => picker.remove());
    await input.dispose();
  }
}

// Measure the user-visible interval from the authorization click to the verified
// result. Observe only the dialog's public metadata, never the port or PRF bytes.
async function trackProof(dialog) {
  return dialog.evaluateHandle(body => {
    const report = { stages: [], backend: null, gpuBatches: 0, peakBatches: 0, elapsedMs: null, failed: false };
    const submit = body.querySelector('button[type=submit][form=ownership-auth]');
    submit.addEventListener('click', () => {
      const start = performance.now();
      const observer = new MutationObserver(() => {
        const { ownershipStage: stage, ownershipBackend: backend, ownershipGpuBatches } = body.dataset;
        const atMs = Math.round(performance.now() - start);
        if (['passKey', 'init', 'preflight', 'prove', 'verified'].includes(stage)
          && report.stages.at(-1)?.stage !== stage) report.stages.push({ stage, atMs });
        if (backend === 'cpu' || backend === 'webgpu') report.backend = backend;
        const batches = Number(ownershipGpuBatches);
        if (Number.isSafeInteger(batches) && batches >= 0) report.gpuBatches = batches;
        report.peakBatches = Math.max(report.peakBatches, report.gpuBatches);
        report.failed = !!body.querySelector('.proof-error');
        if (report.failed || body.querySelector('.proof-success')) {
          report.elapsedMs = atMs;
          observer.disconnect();
        }
      });
      observer.observe(body, { childList: true, subtree: true, attributes: true,
        attributeFilter: ['data-ownership-stage', 'data-ownership-backend', 'data-ownership-gpu-batches'] });
    }, { once: true, capture: true });
    return report;
  });
}

// Only disposable copies receive instrumentation. Count completed shards
// after the public self-tests, or close only the fixture device after its
// first FFT. The production worker has no debugging channel or test switch.
const fixture = loseDevice || expectWebGPU ? await mkdtemp(join(tmpdir(), 'gero-ownership-loss-')) : null;
const extension = fixture || built;
let browser;
try {
  if (fixture) {
    await cp(built, fixture, { recursive: true });
    if (expectWebGPU) await appendFile(join(fixture, 'ownership/runtime/msm.js'), `
      const original = self.createOwnershipMSM;
      self.createOwnershipMSM = async device => {
        const run = await original(device);
        const counts = { g1: 0, g2: 0, points: 0 };
        const telemetry = new BroadcastChannel('ownership-public-benchmark');
        return async request => {
          const result = await run(request);
          counts[request.g2 ? 'g2' : 'g1']++;
          counts.points += request.points.length / (request.g2 ? 192 : 96);
          telemetry.postMessage(counts);
          return result;
        };
      };
    `);
    if (loseDevice) await appendFile(join(fixture, 'ownership/runtime/webgpu.js'), `
      const openForTest = self.openOwnershipGPU;
      self.openOwnershipGPU = async () => {
        const device = await openForTest();
        const transform = device.transform;
        let completed = false;
        device.transform = async message => {
          if (completed) device.close();
          await transform(message);
          completed = true;
        };
        return device;
      };
    `);
  }
  browser = await chromium.launchPersistentContext('', {
    headless: true,
    hasTouch: !full,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    viewport: { width: 1380, height: 1020 },
    locale: 'en-US',
    args: [
      ...(disableWebGPU ? ['--disable-features=WebGPUService', '--disable-gpu', '--disable-software-rasterizer'] : []),
      '--disable-extensions-except=' + extension, '--load-extension=' + extension,
      '--host-resolver-rules=MAP * ~NOTFOUND' + (online ? ', EXCLUDE ' + cdn : ''),
      '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>' + (online ? ';' + cdn : ''),
    ],
  });
  let proofRequests = 0;
  let downloading = false;
  browser.on('request', request => {
    if (new URL(request.url()).hostname === cdn) proofRequests++;
  });
  await browser.setOffline(true);
  await browser.route(/^https?:/, route => {
    const request = route.request();
    return online && downloading && request.method() === 'GET' && urls.has(request.url()) ? route.continue() : route.abort();
  });
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
  const origin = worker.url().split('/').slice(0, 3).join('/');
  if (process.env.EXPECTED_EXTENSION_ID) {
    assert.equal(origin, 'chrome-extension://' + process.env.EXPECTED_EXTENSION_ID, 'Unexpected loaded extension identity');
    console.log('Verified loaded extension ID');
  }
  const page = await browser.newPage();
  async function assertBrowserOnly() {
    const granted = await page.evaluate(() => chrome.permissions.contains({ permissions: ['nativeMessaging'] }));
    assert.equal(granted, false, 'An ownership check must never need a desktop app grant');
  }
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
  await assertBrowserOnly();
  if (disableWebGPU || (full && method === 'browser')) {
    const gpu = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
      const vendor = adapter?.info?.vendor;
      return { available: !!adapter, fallback: !!adapter?.info?.isFallbackAdapter,
        vendor: ['amd', 'nvidia', 'intel', 'apple', 'qualcomm'].includes(vendor) ? vendor : 'unknown' };
    });
    console.log('WebGPU adapter', gpu);
    if (disableWebGPU) assert.ok(!gpu.available, 'Chromium still has a WebGPU adapter in the fallback test');
    if (expectWebGPU || loseDevice) assert.ok(gpu.available && !gpu.fallback, 'Expected a hardware WebGPU adapter');
  }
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
  const submit = dialog.locator('button[type=submit][form=ownership-auth]');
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

  async function chooseMethod() {
    await dialog.locator('.proof-explore').click();
    await dialog.locator('.proof-prepare').waitFor();
    const radios = dialog.locator('input[name=ownership-method]');
    assert.equal(await radios.count(), 2);
    for (const [mode, duration] of [['browser', 'PT21S'], ['browser-cpu', 'PT60S']]) {
      const time = dialog.locator('label').filter({ has: page.locator('input[value=' + mode + ']') }).locator('.method-time');
      assert.ok(await time.isVisible(), 'Missing reference time for ' + mode);
      assert.equal(await time.getAttribute('datetime'), duration);
    }
    const benchmark = dialog.locator('details.benchmark-info');
    assert.equal(await benchmark.evaluate(el => el.open), false);
    const hardware = await benchmark.textContent();
    assert.match(hardware, /9800X3D/i);
    assert.match(hardware, /5090/);
    assert.equal(await dialog.locator('.methods a[href]').count(), 0);
    assert.ok(await dialog.locator('input[value=browser]').isChecked());
    if (method === 'browser-cpu') await dialog.locator('input[value=browser-cpu]').check();
    assert.ok(await dialog.locator('input[value=' + method + ']').isChecked());
    assert.equal(await dialog.locator('input[type=password], #ownership-auth').count(), 0);
  }
  async function explore() {
    await open.click();
    await dialog.locator('.proof-intro').waitFor();
    assert.equal(await dialog.locator('input, #ownership-auth').count(), 0);
    await chooseMethod();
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
  if (assets) await preload(page, assets);
  await chooseMethod();
  if (process.env.PICKER_SCREENSHOT) {
    await card.screenshot({ path: process.env.PICKER_SCREENSHOT, animations: 'disabled' });
  }
  if (!full || process.env.NARROW_PICKER_SCREENSHOT) {
    const desktop = page.viewportSize();
    for (const size of [desktop, { width: 380, height: 684 }]) {
      await page.setViewportSize(size);
      if (size.width === 380 && process.env.NARROW_PICKER_SCREENSHOT) {
        await card.screenshot({ path: process.env.NARROW_PICKER_SCREENSHOT, animations: 'disabled' });
      }
      const overflow = await dialog.evaluate(el => el.scrollWidth - el.clientWidth);
      assert.equal(overflow, 0, `Proof method picker scrolls horizontally at ${size.width}px`);
    }
    await page.setViewportSize(desktop);
  }
  const privacy = dialog.locator('details.local-note');
  assert.equal(await privacy.evaluate(el => el.open), false);
  await privacy.locator('summary').click();
  assert.match(await privacy.innerText(), /sensitive data derived from your key/i);
  if (process.env.PRIVACY_SCREENSHOT) await card.screenshot({ path: process.env.PRIVACY_SCREENSHOT });
  await privacy.locator('summary').click();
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
  if (full) {
    await explore();
    if (assets) await dialog.getByRole('button', { name: 'Verify saved data' }).waitFor();
    const start = Date.now();
    if (online) {
      downloading = true;
      await browser.setOffline(false);
    }
    await dialog.locator('.proof-prepare').click();
    await dialog.locator('.proof-prepared, .proof-error').first().waitFor({ timeout: 600_000 });
    downloading = false;
    await browser.setOffline(true);
    assert.equal(await dialog.locator('.proof-error').count(), 0, 'Public data preparation failed');
    console.log('Public data verified before authentication in', Date.now() - start, 'ms');
    assert.equal(assertions, initialAssertions);
    if (!online) assert.equal(proofRequests, 0);

    // Cancelling the virtual prompt must leave the verified public cache reusable offline.
    await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled: false });
    await submit.click();
    await dialog.getByText(/Confirm with your PassKey/).waitFor();
    await cancel.click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(assertions, initialAssertions);
    await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled: true });
    await explore();
    await dialog.getByRole('button', { name: 'Verify saved data' }).click();
    await dialog.locator('.proof-prepared').waitFor({ timeout: 60_000 });
    if (process.env.VERIFIED_DATA_SCREENSHOT) await card.screenshot({ path: process.env.VERIFIED_DATA_SCREENSHOT });
    const beforeProof = proofRequests;
    await dialog.getByText(/Use your PassKey to authorize/).waitFor();
    if (expectWebGPU) await page.evaluate(() => {
      self.msmChannel = new BroadcastChannel('ownership-public-benchmark');
      self.msmChannel.onmessage = ({ data }) => { self.msmCounts = data; };
    });
    const monitor = await trackProof(dialog);
    console.log('Starting offline PRF benchmark', method);
    await submit.click();
    const deadline = Date.now() + 31 * 60_000;
    let progressShot = process.env.PROGRESS_SCREENSHOT;
    let lastStage;
    let report;
    for (;;) {
      report = await monitor.evaluate(value => value);
      const stage = report.stages.at(-1);
      if (stage && stage.stage !== lastStage) {
        lastStage = stage.stage;
        console.log('Progress', stage, report.backend, report.gpuBatches);
      }
      if (report.elapsedMs !== null) break;
      if (progressShot && stage?.stage === 'prove' && report.backend
        && (!expectWebGPU || report.backend === 'webgpu') && (!loseDevice || report.backend === 'cpu')) {
        await card.screenshot({ path: progressShot, animations: 'disabled' });
        progressShot = undefined;
      }
      assert.ok(Date.now() < deadline, 'Timed out waiting for a verified proof');
      await page.waitForTimeout(500);
    }
    await monitor.dispose();
    assert.ok(!report.failed, 'The extension reported a proof error');
    assert.equal(registrations, 1);
    assert.equal(assertions, initialAssertions + 1, 'Expected one fresh virtual PassKey assertion');
    assert.equal(proofRequests, beforeProof, 'The proof must never re-download public files after authorization');
    for (const stage of ['preflight', 'prove', 'verified']) {
      assert.ok(report.stages.some(entry => entry.stage === stage), 'Missing proof stage ' + stage);
    }
    assert.ok(['cpu', 'webgpu'].includes(report.backend), 'The prover did not report its actual backend');
    if (expectWebGPU) {
      const counts = await page.evaluate(() => self.msmCounts);
      const cores = await page.evaluate(() => navigator.hardwareConcurrency);
      const workers = Math.min(16, Math.max(8, cores - 2));
      const { sections } = JSON.parse(await readFile(join(built, 'ownership/assets/ownership.pk.idx.json'), 'utf8'));
      const expected = { g1: 0, g2: 0, points: 0 };
      for (const { name, len, elem_size: size } of Object.values(sections)) {
        const n = len / size;
        // The quotient uses all shards. The other six sections keep their
        // leading partition on CPU, including the direct secret input wires.
        expected[size === 192 ? 'g2' : 'g1'] += name === 'Z' ? workers : workers - 1;
        expected.points += name === 'Z' ? n : n - Math.floor(n / workers);
      }
      assert.deepEqual(counts, expected, 'All eligible G1 and G2 MSM shards must complete on hardware');
      report.msm = counts;
      assert.equal(report.backend, 'webgpu', 'Unexpected CPU fallback');
      assert.equal(report.gpuBatches, 7, 'Expected every computeH transform on WebGPU');
    }
    if (loseDevice) {
      assert.equal(report.peakBatches, 1, 'A real GPU transform must finish before simulated loss');
      assert.equal(report.stages.filter(s => s.stage === 'preflight').length, 1, 'Expected in-place CPU fallback');
    }
    if (method === 'browser-cpu' || disableWebGPU || loseDevice) {
      assert.equal(report.backend, 'cpu');
      assert.equal(report.gpuBatches, 0);
    }
    if (report.backend === 'webgpu') assert.ok(report.gpuBatches > 0, 'No completed GPU batches');
    assert.ok(await dialog.locator('.proof-hash').textContent() === expected, 'First payment key does not match');
    await dialog.getByText('Proof verified', { exact: true }).waitFor();
    const status = dialog.locator('.proof-method');
    const fallback = method === 'browser' && report.backend === 'cpu';
    const label = report.backend === 'webgpu' ? /^CPU \+ WebGPU$/ : fallback ? /^CPU$/ : /^CPU(?: only)?$/;
    assert.ok(await status.getByText(label).isVisible(), 'Verified method must report the backend used');
    assert.match(await status.locator('time').getAttribute('datetime'), /^PT[1-9]\d*S$/);
    assert.equal(await dialog.locator('.proof-fallback').isVisible(), fallback);
    const verified = dialog.locator('[role=status]').filter({ has: page.locator('.proof-success') });
    const message = await verified.innerText();
    assert.match(message, /first receiving address/i);
    assert.match(message, /nothing to save or submit/i);
    assert.equal(await verified.locator('a, form, details[open]').count(), 0);
    console.log('Verified PRF benchmark', JSON.stringify({ method, disabledWebGPU: !!disableWebGPU, loseDevice, ...report }));
    if (process.env.PROOF_SCREENSHOT) await card.screenshot({ path: process.env.PROOF_SCREENSHOT });
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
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
    await explore();
    await dialog.locator('.proof-clear').click();
    await dialog.getByRole('button', { name: 'Download public data' }).waitFor();
    assert.equal(await page.evaluate(async () => (await caches.keys()).some(name => name.startsWith('gero-ownership-'))), false);
    await cancel.click();
  }
  await assertBrowserOnly();
  await toggle.uncheck({ force: true });
  await open.waitFor({ state: 'detached' });
  assert.equal(await lastCheck.count(), 0);
  console.log(full ? 'Full PRF ownership proof, verification and opt-out passed.'
    : 'Offline creation, opt-in, education and blocked authorization on missing data passed.');
} finally {
  await browser?.close();
  if (fixture) await rm(fixture, { recursive: true, force: true, maxRetries: 3 });
}
