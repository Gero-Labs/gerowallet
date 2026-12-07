// Run after npm run build. Default is offline. Pass --full to exercise the real
// bundled Groth16 prover with ~1.2 GB of public parameters in a fresh profile.
// Add --cpu to exercise the CPU-only choice instead of automatic WebGPU selection.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const full = process.argv.includes('--full');
const cpu = process.argv.includes('--cpu');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const browser = await chromium.launchPersistentContext('', {
  headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  viewport: { width: 1380, height: 1020 },
  locale: 'en-US',
  args: [
    '--disable-extensions-except=' + extension, '--load-extension=' + extension,
    '--host-resolver-rules=MAP * ~NOTFOUND' + (full ? ', EXCLUDE proof-assets.reclaim-proof.com' : ''),
  ],
});

try {
  if (!full) await browser.setOffline(true);
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
  const page = await browser.newPage();
  const origin = worker.url().split('/').slice(0, 3).join('/');
  await page.goto(origin + '/index.html#/help');
  await page.locator('header.help-header').waitFor();
  const password = randomUUID() + '!sG8';
  // Public proof-tool circuit_test.go vector. Never read an existing browser profile or a user's phrase.
  await page.evaluate(async secret => {
    const { GeroStore, geroStore } = await import('./js/geroStore.js');
    const { walletStore } = await import('./js/walletStore.js');
    const fixture = await GeroStore.createNewWallet('Ownership Test', 'gero', 'gero',
      'eight country switch draw meat scout mystery blade tip drift useless good keep usage title',
      secret, 'Cardano', 'Mainnet');
    // A restored wallet normally waits for network sync. Use a local fixture checkpoint.
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('wallet-' + fixture.id);
      request.onerror = reject;
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('sync', 'readwrite');
        tx.objectStore('sync').put({ id: 1, hash: '00'.repeat(32), height: 1, slot: 1, time: 1, epoch: 1, epoch_slot: 1 });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = reject;
      };
    });
    const reply = await chrome.runtime.sendMessage({
      sender: 'options', target: 'gerowallet', method: 'LOGIN', data: { wallet: JSON.parse(JSON.stringify(fixture)) },
    });
    if (!reply?.data?.success) throw new Error('Fixture login failed');
    geroStore.config.welcomeDone = true;
    walletStore.isSyncing = false;
    location.hash = '#/';
  }, password);
  await page.waitForURL(origin + '/index.html#/');
  await page.evaluate(() => chrome.storage.session.set({ openSettingsOnLoad: { tab: 'security' } }));
  const toggle = page.getByRole('switch', { name: 'Wallet ownership proof' });
  const open = page.locator('.proof-setting').getByRole('button', { name: /^(Check ownership|Check again)$/ });
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await open.count(), 0);
  await toggle.check({ force: true });
  await open.click();
  await page.locator('.proof-explore').click();
  const dialog = page.locator('.proof-body');
  await dialog.locator('.proof-prepare').waitFor();
  const methods = dialog.locator('input[name=ownership-method]');
  assert.deepEqual(await methods.evaluateAll(items => items.map(item => item.value)), ['browser', 'browser-cpu']);
  assert.equal(await methods.first().isChecked(), true);
  assert.equal(await dialog.getByText(/Gero Prover|pairing code|CUDA/i).count(), 0);
  assert.equal(await dialog.locator('a[download], a[href*="gero-prover"]').count(), 0);
  if (cpu) await methods.last().check();
  assert.equal(await page.locator('#ownership-auth').count(), 0);
  await page.locator('.proof-prepare').click();
  await page.locator('.proof-prepared, .proof-error').first().waitFor({ timeout: 600_000 });
  const submit = page.getByRole('button', { name: 'Generate proof' });
  const passwordInput = page.locator('.proof-body input[type=password]');
  if (full) {
    assert.equal(await dialog.locator('.proof-prepared').count(), 1, 'Could not prepare the public proof data');
    await browser.setOffline(true);
    await passwordInput.fill('wrong password');
    await submit.click();
    await page.getByText(/Authentication failed\. Check your details/).waitFor();
    assert.equal(await passwordInput.inputValue(), '');
    await passwordInput.fill(password);
    await submit.click();
    const status = page.locator('.proof-success, .proof-body .proof-error');
    await status.waitFor({ timeout: 31 * 60_000 });
    assert.equal(await page.locator('.proof-body .proof-error').count(), 0);
    const backend = await dialog.getAttribute('data-ownership-backend');
    if (cpu) assert.equal(backend, 'cpu');
    else assert.ok(backend === 'webgpu' || backend === 'cpu', 'Missing in-browser proof backend');
    await page.locator('.proof-result summary').click();
    assert.equal(await page.locator('.proof-hash').innerText(), '19e07fbcc7577359d6c51f1e49cf1b0bf4c943b48ba4e4905a8702e4');
    await dialog.getByRole('button', { name: 'Done' }).click();
    await page.locator('.proof-last-check time').waitFor();
  } else {
    assert.equal(await passwordInput.count(), 0);
    assert.equal(await submit.count(), 0);
    await page.locator('.proof-body').getByRole('button', { name: 'Cancel' }).click();
  }
  assert.equal(await page.evaluate(() => chrome.permissions.contains({ permissions: ['nativeMessaging'] })), false);
  await toggle.uncheck({ force: true });
  await open.waitFor({ state: 'detached' });
  console.log('Ownership proof setup and opt-out passed' + (full ? ' with a verified proof.' : '.'));
} finally {
  await browser.close();
}
