// Fresh public fixture profiles only. The offline cache stands in for chain
// synchronization, not authentication. The actual wallet and Settings UI run.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');
const hash = data => require('node:crypto').createHash('sha256').update(data).digest('hex');
const filePassword = 'Only for this synthetic archive';
const boot = fs.readFileSync(path.join(__dirname, 'fixtures', 'public-cardano.v1'));
assert.equal(hash(boot), '83fe9ffa9b373187322e94b70c0bde65194d7f7b6908aa223d238f33183b17b8');

async function signIn(page, entry, name) {
  await page.goto(entry);
  await page.reload();
  await page.bringToFront();
  const wallet = page.locator('.library-wallet').filter({ hasText: name }).first();
  await wallet.waitFor();
  const id = Number(await wallet.getAttribute('data-wallet-id'));
  // The offline test has no chain service. Provide only a synthetic empty-chain
  // cache for this brand new public fixture, then sign in through the normal UI.
  await page.evaluate(async id => {
    if (!Number.isSafeInteger(id) || id < 1) throw Error('Fixture ID missing');
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open('wallet-' + id);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('sync', 'readwrite');
        tx.objectStore('sync').add({ height: 1, hash: 'public-fixture', slot: 1, time: 1, epoch: 0, epoch_slot: 1 });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, id);
  await wallet.locator('.wallet-open').click();
  await page.locator('img[alt="Settings"]').first().waitFor({ timeout: 22000 });
  await page.locator('img[alt="Settings"]').first().click();
  await page.locator('.back-up-wallets').waitFor();
}
async function openArchive(page, buffer, password) {
  const q = s => page.locator(s);
  await q('.gero-archive').click();
  await q('.step-next').click();
  await q('.restore-file').setInputFiles({ name: 'public-test.json', mimeType: 'application/json', buffer });
  await q('.restore-body input[type=password]').fill(password);
  await q('.restore-next').click();
  await q('[data-restore=pick]').waitFor();
}
async function importAnchor(page, entry) {
  await page.goto(entry + '?addWallet=1&importWallets=1');
  await page.bringToFront();
  await openArchive(page, boot, 'synthetic archive password');
  await page.locator('.restore-all').uncheck();
  await page.locator('.restore-row').filter({ hasText: 'Review profile' }).locator('input').check();
  await page.locator('.restore-next').click();
  await page.locator('.restore-body input[type=password]').fill('synthetic wallet password');
  await page.locator('.restore-next').click();
  await page.locator('[data-restore=review]').waitFor();
  await page.locator('.restore-next').click();
  await page.locator('[data-restore=done]').waitFor();
  await page.locator('.restore-next').click();
  await page.locator('.restore-body').waitFor({ state: 'hidden' });
}
async function run({ page, session, launch, stored, entry, screenshot, profile, interactive, capture }) {
  const footerPositions = new Map();
  const snap = async label => {
    const action = page.locator('.export-actions:visible,.restore-actions:visible');
    if (await action.count()) {
      if (capture) {
        await page.waitForFunction(() =>
          [...document.querySelectorAll('.restore-actions .v-btn__content,.export-actions .v-btn__content')].every(
            el => Number(getComputedStyle(el).opacity) === 1
          )
        );
      }
      const group = (await action.getAttribute('class')).includes('export-actions') ? 'export' : 'restore';
      const view = page.viewportSize();
      const check = async height => {
        await page.evaluate(
          () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))
        );
        const rect = await action.boundingBox();
        assert.ok(
          rect && rect.y > 0 && rect.y + rect.height <= height + 1,
          'Action row must stay on screen at ' + label
        );
        const key = group + height;
        if (!footerPositions.has(key)) footerPositions.set(key, rect.y);
        assert.ok(Math.abs(rect.y - footerPositions.get(key)) < 2, 'Action row moved at ' + label);
      };
      if (!interactive) {
        await page.setViewportSize({ width: 700, height: 440 });
        await check(440);
        if (label === 'settings-export-review') {
          const nested = await page
            .locator('.wallet-export')
            .evaluate(el =>
              [...el.querySelectorAll('*')].some(
                node =>
                  node.scrollHeight > node.clientHeight + 1 && /scroll|auto/.test(getComputedStyle(node).overflowY)
              )
            );
          assert.equal(nested, false, 'Only the review body may scroll');
        }
        if (capture && ['settings-export-review', 'settings-import-all'].includes(label)) {
          await page.screenshot({
            path: path.join(profile, 'sample-' + label + '-compact.png'),
            animations: 'disabled',
          });
        }
        await page.setViewportSize(view);
        await check(view.height);
      }
    }
    if (capture)
      await page.screenshot({ path: path.join(profile, 'sample-' + label + '.png'), animations: 'disabled' });
  };
  const q = s => page.locator(s);
  const step = s => q('[data-restore="' + s + '"]').waitFor();
  const next = () => q('.restore-next').click();
  const settings = () => q('img[alt="Settings"]').first().click();
  const mixed = process.argv.includes('--mixed');
  if (mixed) await importAnchor(page, entry);
  const total = await stored(page);
  assert.equal(total.length, mixed ? 3 : 2);
  await signIn(page, entry, mixed ? 'Review profile' : 'Everyday');
  await screenshot('settings-profile');
  const keys =
    !interactive && process.argv.includes('--keyboard') ? require('./restore-layouts.cjs').keyboard(page) : null;
  const activate = target => (keys ? keys.press(target) : q(target).click());
  await activate('.back-up-wallets');
  if (keys) await keys.press('.export-all', 'Space');
  else await q('.export-all').check();
  assert.equal(await q('.wallet-choice input:checked').count(), total.length);
  await snap('settings-export');
  await activate('.review-wallets');
  await snap('settings-export-review');
  assert.equal(await q('.review-item').count(), total.length);
  const fields = q('.wallet-export input[type=password]');
  if (keys) {
    await keys.tabTo('.wallet-export input[type=password]');
    assert.ok(await fields.first().evaluate(el => el === document.activeElement));
    await page.keyboard.type(filePassword);
    await page.keyboard.press('Enter');
    assert.ok(await fields.last().evaluate(el => el === document.activeElement));
    await page.keyboard.type(filePassword);
  } else {
    await fields.first().fill(filePassword);
    await fields.last().fill(filePassword);
  }
  const [download] = await Promise.all([page.waitForEvent('download'), activate('.download-wallets')]);
  const bytes = fs.readFileSync(await download.path());
  const digest = hash(bytes);
  assert.equal(JSON.parse(bytes).format, 'gero-wallet-backup-v1');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), activate('.verify-file')]);
  await chooser.setFiles({ name: 'download.json', mimeType: 'application/json', buffer: bytes });
  await q('.file-matches').waitFor();
  await snap('settings-checked');
  await activate('.backup-done');
  if (keys) console.log('PASS Settings backup keyboard control through file comparison');
  console.log('PASS profile to Settings, select all, download, file match');
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'gero-public-target-'));
  if (mixed) {
    try {
      await require('./mixed-restore.cjs').mixed({
        source: session,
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
      });
    } finally {
      bytes.fill(0);
    }
    return;
  }
  if (interactive) {
    // Two profiles on the same PC can use the same physical authenticator.
    await session.context.close();
    console.log('Isolated destination', destination);
    session = await launch(destination);
    page = session.page;
    await importAnchor(page, entry);
    await signIn(page, entry, 'Review profile');
  } else {
    // The virtual credential lives only as long as this page. Start a fresh
    // public fixture inventory on the same test origin. The original settings
    // remain, so the import also exercises both ID conflicts.
    await q('.v-dialog .close-button:visible').last().click();
    await settings();
    await q('.v-tab').filter({ hasText: 'Profile' }).click();
    await q('.import-wallets').click();
    await importAnchor(page, entry);
    await q('img[alt="Settings"]').first().waitFor();
    const fixture = await stored(page);
    assert.equal(fixture.length, 3);
    assert.equal(fixture.filter(w => w.protected && w.network === 'Preview' && w.source === 'eternl').length, 2);
    assert.equal(fixture.filter(w => w.name === 'Review profile').length, 1);
    await page.evaluate(async expected => {
      const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('GeroWalletDatabase');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      try {
        const rows = await new Promise((resolve, reject) => {
          const r = db.transaction('wallets').objectStore('wallets').getAll();
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        const samples = rows.filter(w => w.recoverySource === 'eternl' && w.network === 'Preview');
        const stamp = Array.from(
          new Uint8Array(
            await crypto.subtle.digest(
              'SHA-256',
              new TextEncoder().encode(JSON.stringify(samples.map(w => w.publicKey).sort()))
            )
          )
        )
          .map(v => v.toString(16).padStart(2, '0'))
          .join('');
        if (rows.length !== 3 || samples.length !== 2 || expected !== stamp) throw Error('Unexpected test profiles');
        await new Promise((resolve, reject) => {
          const tx = db.transaction('wallets', 'readwrite');
          for (const sample of samples) tx.objectStore('wallets').delete(sample.id);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    }, '4d67cbbfd949f30d3260660b34311c6c97e2070139e07fbd37394cc929221b80');
    await settings();
  }
  try {
    await q('.v-tab').filter({ hasText: 'Security' }).click();
    await q('.v-list-item').filter({ hasText: 'Import wallets' }).first().waitFor();
    await snap('settings-security');
    await q('.v-list-item').filter({ hasText: 'Import wallets' }).first().click();
    await q('.gero-archive').waitFor();
    await snap('settings-import-options');
    assert.equal(hash(bytes), digest);
    await openArchive(page, bytes, filePassword);
    assert.equal(await q('.restore-choice:checked').count(), 2);
    await snap('settings-import-all');
    await next();
    for (let i = 0; i < 2; i++) {
      await step('verify');
      await q('.restore-body')
        .filter({ hasText: 'Wallet ' + (i + 1) + ' of 2' })
        .waitFor();
      await snap('settings-passkey-' + i);
      await next();
    }
    await step('review');
    await snap('settings-import-review');
    assert.equal((await stored(page)).length, 1);
    if (!interactive) {
      // Simulate an IndexedDB write failure on the second insert only in
      // this isolated public fixture. No database values are inspected.
      await page.evaluate(() => {
        const original = IDBObjectStore.prototype.add;
        let count = 0;
        IDBObjectStore.prototype.add = function (...args) {
          if (this.transaction.db.name === 'GeroWalletDatabase' && this.name === 'wallets' && ++count === 2) {
            IDBObjectStore.prototype.add = original;
            this.transaction.abort();
          }
          return original.apply(this, args);
        };
      });
      await next();
      await q('.restore-body [role=alert]').waitFor();
      assert.equal((await stored(page)).length, 1);
      await q('.restore-next').filter({ hasText: 'Retry save' }).waitFor();
      await snap('settings-save-retry');
      console.log('PASS forced second insert failure, no partial writes, retry stays on review');
    }
    await next();
    await step('done');
    await q('.restore-next').filter({ hasText: /Done/i }).waitFor();
    await q('.restore-next:enabled').waitFor();
    await snap('settings-import-done');
    const result = await stored(page);
    assert.equal(result.length, 3);
    assert.deepEqual(
      result
        .filter(w => w.protected)
        .map(w => w.name)
        .sort(),
      total.map(w => w.name).sort()
    );
    console.log(
      'PASS Settings Security, identical download, verified and saved both protected wallets, retained existing profile'
    );
    await next();
    await q('.restore-body').waitFor({ state: 'hidden' });
    await page.goto(entry + '?addWallet=1&eternlCheck=1');
    await page.reload();
    await q('[data-stage=restart]').waitFor();
    if (!interactive) {
      await q('.public-test-sign').click();
      await q('.public-test-verified').waitFor();
      await snap('settings-sign-before-restart');
      console.log('PASS both offline signatures after page reload, original virtual PRF, altered messages rejected');
    }
    await session.context.close();
    session = await launch(interactive ? destination : profile);
    page = session.page;
    await page.goto(entry + '?addWallet=1&eternlCheck=1');
    await page.bringToFront();
    await q('[data-stage=sign]').waitFor();
    assert.deepEqual(await stored(page), result);
    console.log('PASS cold browser process, three records persisted and checkpoint verified');
    await q('.step-next').click();
    if (interactive) {
      await q('[data-stage=done]').waitFor();
      await snap('settings-signed');
      console.log(
        'PASS device PRF after full process restart, both offline signatures verified and altered messages rejected'
      );
    } else {
      await q('.eternl [role=alert]').waitFor();
      assert.equal(await q('[data-stage=done]').count(), 0);
      console.log('PASS replacement virtual authenticator rejected after browser restart');
    }
  } finally {
    bytes.fill(0);
    await session.context.close();
  }
}
module.exports = { run };
