// Purely public Preview and Preprod examples. Use a brand-new destination
// profile, without the anchor or old settings used in the ID-collision test.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

async function ids(page) {
  // Project only the fixture names and record IDs for this assertion.
  return page.evaluate(async () => {
    const db = await new Promise((ok, no) => {
      const open = indexedDB.open('GeroWalletDatabase');
      open.onsuccess = () => ok(open.result);
      open.onerror = () => no(open.error);
    });
    try {
      return await new Promise((ok, no) => {
        const r = db.transaction('wallets').objectStore('wallets').getAll();
        r.onsuccess = () => ok(Object.fromEntries(r.result.map(row => [row.name, row.id])));
        r.onerror = () => no(r.error);
      });
    } finally {
      db.close();
    }
  });
}

async function mixed({
  source,
  launch,
  bytes,
  digest,
  hash,
  entry,
  destination,
  openArchive,
  filePassword,
  stored,
  profile,
  capture,
  interactive,
}) {
  const sourceIds = await ids(source.page);
  assert.equal(Object.keys(sourceIds).length, 3);
  const route = entry + '?addWallet=1&importWallets=1';
  const sourceWallets = await stored(source.page);
  assert.equal(sourceWallets.filter(w => w.protected).length, 2);
  const shot = async (page, label) => {
    if (capture)
      await page.screenshot({ path: path.join(profile, 'sample-mixed-' + label + '.png'), animations: 'disabled' });
  };
  async function enterRestartCheck(page) {
    // Welcome reads eternlCheck during setup. Changing only the hash does
    // not remount it after restore. This reload sets up the checkpoint in
    // the current session. The device check still requires a process exit.
    await page.goto(entry + '?addWallet=1&eternlCheck=1');
    await page.reload();
    await page.locator('[data-stage=restart]').waitFor();
    assert.match(await page.locator('.eternl .context').innerText(), /Cardano\s*·\s*Preview/);
    console.log('PASS checkpoint ready on the restored Preview network');
  }
  async function reviewEmpty(page) {
    await page.goto(route);
    await page.bringToFront();
    await page.locator('.gero-archive').waitFor();
    assert.equal(hash(bytes), digest);
    await openArchive(page, bytes, filePassword);
    assert.deepEqual(await stored(page), []);
    assert.equal(await page.locator('.restore-choice:checked').count(), 3);
    assert.equal(await page.getByText(/wallet ID is in use/).count(), 0);
    await shot(page, 'original-ids');
  }
  async function restore(page, all) {
    const q = s => page.locator(s);
    const next = () => q('.restore-next').click();
    if (!all) {
      await q('.restore-all').uncheck();
      await q('.restore-row').filter({ hasText: 'Review profile' }).locator('input').check();
    }
    await next();
    const count = all ? 3 : 1;
    for (let i = 1; i <= count; i++) {
      await q('[data-restore=verify]')
        .filter({ hasText: 'Wallet ' + i + ' of ' + count })
        .waitFor();
      if (await q('.restore-body input[type=password]').count()) {
        await q('.restore-body input[type=password]').fill('synthetic wallet password');
      } else assert.ok(all);
      await next();
    }
    await q('[data-restore=review]').waitFor();
    assert.deepEqual(await stored(page), []);
    await next();
    await q('[data-restore=done]').waitFor();
    await q('.restore-next:enabled').waitFor();
    await shot(page, all ? 'all-added' : 'password-added');
    const rows = await stored(page);
    assert.equal(rows.length, count);
    assert.ok(rows.some(w => w.name === 'Review profile' && w.network === 'Preprod' && !w.protected));
    if (all) {
      const restoredIds = await ids(page);
      for (const name of ['Everyday', 'Holiday fund']) assert.equal(restoredIds[name], sourceIds[name]);
      assert.equal(rows.filter(w => w.protected).length, 2);
    }
    await next();
    await q('.restore-body').waitFor({ state: 'hidden' });
    return rows;
  }

  if (interactive) await source.context.close();
  let target = await launch(destination);
  try {
    await reviewEmpty(target.page);
    console.log(
      'PASS clean browser profile B sees all three original entries from the same Settings download, no ID conflicts'
    );
    // A second chromium process has a different virtual authenticator. It
    // can restore the password wallet independently. A device can do all three.
    const rows = await restore(target.page, interactive);
    if (interactive) await enterRestartCheck(target.page);
    await target.context.close();
    target = await launch(destination);
    await target.page.goto(interactive ? entry + '?addWallet=1&eternlCheck=1' : route);
    await target.page.bringToFront();
    await target.page.locator(interactive ? '[data-stage=sign]' : '.gero-archive').waitFor();
    assert.deepEqual(await stored(target.page), rows);
    console.log('PASS same-file password wallet restored in clean browser profile B and retained after cold restart');
    if (interactive) {
      const [download] = await Promise.all([
        target.page.waitForEvent('download', { timeout: 180000 }),
        target.page.locator('.step-next').click(),
        target.page.locator('[data-stage=done]').waitFor({ timeout: 180000 }),
      ]);
      const receipt = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
      assert.deepEqual(receipt, {
        geroDatabaseRead: true,
        sessionChanged: true,
        passkeyUnlockVerified: true,
        signatureVerified: true,
        alteredMessageRejected: true,
        transactionSubmitted: false,
      });
      const receiptPath = path.join(profile, 'device-result.json');
      fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
      console.log('Verified device receipt', receiptPath);
      await shot(target.page, 'device-signed');
      console.log('PASS original IDs and device PRF after restart, both offline signatures verified');
      return;
    }
  } finally {
    await target.context.close();
  }

  // Chromium's virtual authenticator belongs to one tab. Retain that tab
  // and model a separate empty Gero catalog in a fresh browser storage bucket.
  // No credential, wallet records or databases are copied or removed here.
  const page = source.page;
  await page.goto('about:blank');
  const bucket = 'public-roundtrip-' + Date.now();
  await page.addInitScript(async name => {
    const fresh = await navigator.storageBuckets.open(name);
    Object.defineProperty(window, 'indexedDB', { value: fresh.indexedDB });
  }, bucket);
  let assertions = 0;
  source.protocol.on('WebAuthn.credentialAsserted', () => assertions++);
  await reviewEmpty(page);
  const restored = await restore(page, true);
  assert.equal(assertions, 2);
  console.log(
    'PASS fresh IndexedDB bucket, both PRF wallets kept their original IDs, one assertion each, password wallet restored alongside'
  );
  await enterRestartCheck(page);
  assert.deepEqual(await stored(page), restored);
  await page.locator('.public-test-sign').click();
  await page.locator('.public-test-verified').waitFor();
  await shot(page, 'signed');
  assert.equal(assertions, 4);
  console.log('PASS original-ID signatures with virtual PRF after page reload, altered messages rejected');
}
module.exports = { mixed };
