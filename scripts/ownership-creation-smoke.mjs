// Run after npm run build. Each case uses an empty, offline browser profile.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const extension = fileURLToPath(new URL('../extension', import.meta.url));

async function createWallet() {
  const browser = await chromium.launchPersistentContext('', {
    headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    viewport: { width: 1380, height: 1020 },
    locale: 'en-US',
    args: [
      '--disable-features=WebGPUService', '--disable-gpu', '--disable-software-rasterizer',
      '--disable-extensions-except=' + extension, '--load-extension=' + extension,
      '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
    ],
  });
  try {
    let proofRequests = 0;
    browser.on('request', request => {
      if (new URL(request.url()).hostname === 'proof-assets.reclaim-proof.com') proofRequests++;
    });
    await browser.setOffline(true);
    await browser.route(/^https?:/, route => route.abort());
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
    const page = await browser.newPage();
    const origin = worker.url().split('/').slice(0, 3).join('/');
    await page.goto(origin + '/index.html#/welcome');
    await page.getByRole('button', { name: /Create your first wallet|Get Started/i }).first().click();
    await page.getByRole('button', { name: 'Cardano', exact: true }).click();
    const preprod = page.getByRole('button', { name: 'Preprod', exact: true });
    if (!await preprod.isVisible()) await page.getByText('Testnet Networks', { exact: true }).click();
    await preprod.click();
    await page.getByRole('button', { name: /^Create Wallet/ }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).last().click();

    const security = page.locator('.step-security');
    const name = 'Wallet setup';
    await security.locator('input[type=text]').first().fill(name);
    const passwordTile = security.locator('.security-tile').filter({ hasText: 'Password' });
    if (await passwordTile.count()) await passwordTile.click();
    await security.getByRole('button', { name: 'Continue', exact: true }).click();
    const confirm = page.locator('.step-create-confirm');
    await confirm.waitFor();
    assert.equal(await confirm.getByText(/ownership proof|Gero Prover|WebGPU/i).count(), 0);
    assert.equal(await confirm.locator('a[download], a[href*="gero-prover"]').count(), 0);
    const password = randomUUID() + '!sG8';
    const form = confirm.locator('form');
    await form.locator('input[type=password]').nth(0).fill(password);
    await form.locator('input[type=password]').nth(1).fill(password);
    // Only the two required acknowledgments.
    const acknowledgments = form.locator('input[type=checkbox]');
    assert.equal(await acknowledgments.count(), 2);
    for (const checkbox of await acknowledgments.all()) await checkbox.check();
    await confirm.getByRole('button', { name: /^Create$/i }).click();

    // Wait for the background's persisted account identity, not network synchronization.
    // Read just the two public settings, without injecting a checkpoint or reading the seed.
    const id = await page.evaluate(async expected => {
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        const wallet = (await chrome.storage.local.get('walletStore')).walletStore?.loggedWallet;
        if (wallet?.name === expected && wallet.chain === 'Cardano' && wallet.network === 'Preprod'
          && wallet.encryptionMethod === 'password' && wallet.id > 0) return wallet.id;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('The new account did not log in');
    }, name);
    const settings = await page.evaluate(walletId => new Promise((resolve, reject) => {
      const open = indexedDB.open('wallet-' + walletId);
      open.onupgradeneeded = () => open.transaction.abort();
      open.onerror = () => reject(new Error('Missing wallet database'));
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('config', 'readonly');
        const config = tx.objectStore('config');
        const preference = config.get('cardanoOwnershipProofBeta');
        const backup = config.get('backup');
        tx.oncomplete = () => {
          db.close();
          resolve({ enabled: preference.result?.value ?? false, backup: backup.result?.value });
        };
        tx.onabort = () => { db.close(); reject(new Error('Could not read wallet preferences')); };
      };
    }), id);
    assert.deepEqual(settings, { enabled: false, backup: false });
    assert.equal(proofRequests, 0, 'Wallet creation must not request public proof data');
    assert.equal(await page.evaluate(() => chrome.permissions.contains({ permissions: ['nativeMessaging'] })), false);
  } finally {
    await browser.close();
  }
}

await createWallet();
console.log('Offline creation passed with no ownership prompts, preference or proof data requests.');
