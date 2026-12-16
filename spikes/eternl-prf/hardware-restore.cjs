// Run via storage-synthetic.cjs with a fresh copy of the packaged extension.
// This offline smoke test never clicks Connect. Real pairing components use
// a simulated device in hardwareDialog.spec.ts, with no real WebUSB access.
const assert = require('node:assert/strict');
const { hardwareFixture } = require('./batch-fixture.cjs');
const password = 'TEST ONLY - synthetic file';
function geroFile(publicKey) {
  require('tsx/cjs');
  const { encodeWalletRecords } = require('../../src/shared/utils/walletArchive.ts');
  const name = 'Everyday Ledger';
  const row = {
    id: 10,
    name,
    chain: 'Cardano',
    network: 'Mainnet',
    type: 'Ledger',
    kind: 'hardware',
    accounts: [{ id: 10, name, accountIndex: 0, publicKey }],
  };
  return Buffer.from(encodeWalletRecords([row], password));
}

async function exercise(page, route, screenshot, restarted) {
  const q = selector => page.locator(selector);
  const step = stage => q('[data-restore="' + stage + '"]').waitFor();
  const next = () => q('.restore-next').click();
  const hardware = async name => {
    await step('pick');
    await q('.restore-choice:checked').waitFor();
    assert.ok((await q('.restore-body').innerText()).includes(name));
    await next();
    await q('.step-connect--guided').waitFor();
    await q('.restore-next:enabled').waitFor();
    assert.equal(await q('.restore-body input[type=password]').count(), 0);
    assert.equal(await q('.restore-later:enabled').count(), 1);
    assert.match(await q('.restore-next').innerText(), /Ledger/);
  };
  await page.goto(route);
  await page.bringToFront();
  await q('.cancel-import').waitFor();
  if (restarted) {
    await q('.resume-hardware').waitFor();
    await screenshot('hardware-resume');
    if (process.argv.includes('--layouts')) {
      const { press } = require('./restore-layouts.cjs').keyboard(page);
      await q('[data-test=appearance-switch-light]').click();
      await q('[data-test=appearance-switch-light][aria-checked=true]').waitFor();
      for (const [code, name] of [
        ['de', 'Deutsch'],
        ['es', 'Español'],
        ['jp', '日本語'],
      ]) {
        await q('.language-selector-container button')
          .filter({ has: q('.toggleUpDown') })
          .click();
        await q('.v-overlay--active .v-list-item').filter({ hasText: name }).first().click();
        await press('.resume-hardware');
        await q('.restore-choice:checked').waitFor();
        await press('.restore-next');
        await q('.step-connect--guided').waitFor();
        await q('.restore-next:enabled').waitFor();
        await page.setViewportSize({ width: 700, height: 440 });
        await page.evaluate(() => document.fonts.ready);
        await screenshot('hardware-compact-' + code);
        const fits = await q('.restore-body').evaluate(panel => {
          const buttons = [...document.querySelectorAll('.restore-actions button')];
          return (
            panel.clientHeight > 60 &&
            panel.scrollWidth <= panel.clientWidth + 1 &&
            buttons.length === 3 &&
            buttons.every(b => {
              const r = b.getBoundingClientRect();
              return (
                r.left >= 0 &&
                r.right <= innerWidth &&
                r.top >= 0 &&
                r.bottom <= innerHeight &&
                b.scrollWidth <= b.clientWidth + 2
              );
            })
          );
        });
        assert.ok(fits, code + ' compact pairing guide');
        await press('.restore-later');
        await step('review');
        await press('.restore-back');
        await step('pick');
        await press('.restore-back');
        await q('.restore-body').waitFor({ state: 'hidden' });
        await page.setViewportSize({ width: 1400, height: 880 });
        console.log('PASS', code, 'keyboard, light theme and compact hardware guide');
      }
    }
    await q('.resume-hardware').click();
    await hardware('Travel Ledger');
    await screenshot('hardware-reconnected-guide');
    await q('.restore-back').click();
    await step('pick');
    await q('.forget').click();
    await q('.forget').click();
    await q('.restore-choice').waitFor({ state: 'detached' });
    await q('.restore-back').click();
    await q('.resume-hardware').waitFor({ state: 'detached' });
    return;
  }
  const { file, publicKey } = hardwareFixture();
  await screenshot('hardware-options');
  for (const [selector, buffer, name] of [
    ['.gero-archive', geroFile(publicKey), 'Everyday Ledger'],
    ['.eternl-hardware', file, 'Travel Ledger'],
  ]) {
    await q(selector).click();
    await q('.step-next').click();
    await q('.restore-file').setInputFiles({ name: 'fixture.json', mimeType: 'application/json', buffer });
    await q('.restore-body input[type=password]').fill(password);
    await next();
    await step('pick');
    await screenshot('hardware-pick-' + selector.slice(1));
    await hardware(name);
    await screenshot('hardware-guide-' + selector.slice(1));
    await q('.restore-later').click();
    await step('review');
    await screenshot('hardware-review-' + selector.slice(1));
    await next();
    await step('done');
    assert.ok((await q('.restore-body').innerText()).includes(name));
    await screenshot('hardware-done-' + selector.slice(1));
    if (selector === '.gero-archive') {
      await page.reload();
      await q('.resume-hardware').waitFor();
      await q('.resume-hardware').click();
      await step('pick');
      await q('.restore-choice:checked').waitFor();
      assert.ok((await q('.restore-body').innerText()).includes('Everyday Ledger'));
      await q('.restore-back').click();
    }
  }
}
module.exports = { exercise };
