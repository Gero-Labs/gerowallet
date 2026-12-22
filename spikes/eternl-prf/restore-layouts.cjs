// Run against the packaged UI with only the pinned public Cardano fixture.
const assert = require('node:assert/strict');
function keyboard(page) {
  const tabTo = async target => {
    await page.locator(target).first().waitFor();
    for (let i = 0; i < 36; i++) {
      if (await page.evaluate(selector => document.activeElement?.matches(selector), target)) return;
      await page.keyboard.press('Tab');
    }
    throw Error('Keyboard could not reach ' + target);
  };
  const press = async (target, key = 'Enter') => {
    await tabTo(target);
    await page.keyboard.press(key);
  };
  return { tabTo, press };
}

async function run({ page, buffer, screenshot }) {
  const q = s => page.locator(s);
  const { tabTo, press } = keyboard(page);
  const layout = async (stage, label) => {
    const panel = q('[data-restore="' + stage + '"]');
    await panel.waitFor();
    await q('.restore-next:enabled').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(
      () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))
    );
    const result = await panel.evaluate(el => {
      const actions = document.querySelector('.restore-actions');
      const buttons = [...actions.querySelectorAll('button')];
      return {
        bodyFits: el.scrollWidth <= el.clientWidth + 1 && el.clientHeight > 60,
        visible: buttons.every(btn => {
          const r = btn.getBoundingClientRect();
          return (
            r.top >= 0 &&
            r.bottom <= innerHeight &&
            r.left >= 0 &&
            r.right <= innerWidth &&
            btn.scrollWidth <= btn.clientWidth + 2
          );
        }),
        noNested: ![...el.querySelectorAll('*')].some(
          node => node.scrollHeight > node.clientHeight + 1 && /scroll|auto/.test(getComputedStyle(node).overflowY)
        ),
      };
    });
    assert.deepEqual(result, { bodyFits: true, visible: true, noNested: true }, label);
    await screenshot('locale-' + label);
  };
  await q('[data-test=appearance-switch-light]').click();
  await q('[data-test=appearance-switch-light][aria-checked=true]').waitFor();
  const languages = [
    ['de', 'Deutsch', 'Gero-Backup importieren'],
    ['es', 'Español', 'Importar'],
    ['jp', '日本語', 'Gero'],
  ];
  for (const [code, name, title] of languages) {
    await q('.language-selector-container button')
      .filter({ has: q('.toggleUpDown') })
      .click();
    await q('.v-overlay--active .v-list-item').filter({ hasText: name }).first().click();
    await q('.gero-archive').filter({ hasText: title }).waitFor();
    await press('.gero-archive');
    await press('.step-next');
    await q('.restore-file').waitFor();
    await tabTo('.restore-file');
    await q('.restore-file').setInputFiles({ name: 'public.json', mimeType: 'application/json', buffer });
    await tabTo('.restore-body input[type=password]');
    await page.keyboard.type('synthetic archive password');
    await page.keyboard.press('Enter');
    await q('[data-restore=pick]').waitFor();
    assert.equal(await q('.restore-choice:checked').count(), 4);
    await tabTo('.restore-all');
    await page.keyboard.press('Space');
    assert.equal(await q('.restore-choice:checked').count(), 0);
    await page.keyboard.press('Space');
    await layout('pick', code + '-light');
    const tree = await q('[data-restore=pick]').ariaSnapshot();
    assert.ok(tree.includes('checkbox') && tree.includes('Review profile') && tree.includes('Preview test'));
    if (process.argv.includes('--zoom')) {
      // Change zoom only on the isolated fixture tab. Check CSS pixels too,
      // since some browser configurations accept a zoom request but ignore it.
      const zoom = async factor => {
        await page.evaluate(async scale => {
          const tab = await chrome.tabs.getCurrent();
          if (!tab?.id) throw Error('No isolated extension tab');
          await chrome.tabs.setZoom(tab.id, scale);
          if ((await chrome.tabs.getZoom(tab.id)) !== scale) throw Error('Unexpected zoom');
        }, factor);
        await page.waitForFunction(scale => Math.abs(innerWidth - 1400 / scale) < 2, factor, { timeout: 5000 });
      };
      try {
        await zoom(2);
        await layout('pick', code + '-zoom');
        console.log('PASS', code, '200% browser zoom');
      } finally {
        await zoom(1);
      }
    }
    await page.setViewportSize({ width: 700, height: 440 });
    await layout('pick', code + '-compact');
    await press('.restore-back');
    await q('[data-restore=file]').waitFor();
    await press('.restore-back');
    await q('.restore-body').waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1400, height: 880 });
    console.log(
      'PASS',
      code,
      'light theme, keyboard navigation and selection, accessibility tree labels, desktop and compact layout'
    );
  }
}
module.exports = { run, keyboard };
