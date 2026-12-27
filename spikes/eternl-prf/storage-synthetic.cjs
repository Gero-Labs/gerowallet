// Only a public Preview fixture and a new Playwright profile are accepted.
// No browser automation ever attaches to the interactive Windows profile.
const { chromium } = require('playwright');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { stage } = require('./stage-storage.cjs');
const external = process.argv[3] === 'usb';
const single = process.argv[3] === 'single';
const selection = single ? [2] : [1, 2];
const retry = process.argv[3] === 'retry';
const unsupported = process.argv[3] === 'no-prf';
const interactive = process.argv[3] === 'roundtrip' && process.argv.includes('--device');
const capture = process.argv.includes('--screens');
const fixture = path.join(__dirname, 'fixtures', 'public-batch.v2');
const hash = 'c6b8e867d32867177d1b614d6efee64f99ea0933660dd2145a3048dbac050ff4';
const folder = process.argv[2];
assert.equal(createHash('sha256').update(fs.readFileSync(fixture)).digest('hex'), hash);
stage(folder, fixture);
const ext = path.join(folder, 'extension');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gero-synthetic-store-'));
const entry = 'chrome-extension://bgpipimickeadkjlklgciifhnalhdjhe/index.html#/welcome';
const executablePath = path.join(
  process.env.LOCALAPPDATA,
  'ms-playwright',
  'chromium-1234',
  'chrome-win64',
  'chrome.exe'
);
async function launch(directory = profile) {
  const context = await chromium.launchPersistentContext(directory, {
    executablePath,
    headless: !interactive,
    viewport: { width: 1400, height: 880 },
    args: [
      '--disable-extensions-except=' + ext,
      '--load-extension=' + ext,
      '--proxy-server=http://127.0.0.1:9',
      '--proxy-bypass-list=<-loopback>',
      '--disable-background-networking',
      '--disable-sync',
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });
  await context.route(/^https?:/, r => r.abort());
  const page = await context.newPage();
  const protocol = await context.newCDPSession(page);
  if (interactive) {
    page.setDefaultTimeout(120000);
    return { page, context, protocol };
  }
  await protocol.send('WebAuthn.enable', { enableUI: false });
  await protocol.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: external ? 'usb' : 'internal',
      hasResidentKey: !external,
      hasUserVerification: true,
      hasPrf: !unsupported,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  // Classify offline rejections without logging user data or error bodies.
  page.on('pageerror', e => console.log('Public fixture browser event', e.name || 'rejection'));
  page.on('console', msg => {
    if (/^fixture reason [a-zA-Z, ]{1,130}$/.test(msg.text())) console.log(msg.text());
  });
  await page.addInitScript(() => {
    window.addEventListener('unhandledrejection', ({ reason }) => {
      const known = [
        'code',
        'to',
        'from',
        'name',
        'message',
        'stack',
        'statusCode',
        'isAxiosError',
        'request',
        'status',
        'headers',
        'type',
        'success',
        'method',
        'error',
        'details',
        'reason',
        'data',
        'cause',
        'target',
        'event',
        'result',
        'isTrusted',
        'url',
        'config',
        'response',
        'body',
      ];
      const fields = known.filter(k => !!reason && Object.hasOwn(reason, k));
      const offline = /fetch|offline|connect|port closed|receiving end|network/i.test(
        reason?.message ?? reason?.error?.message ?? reason?.reason ?? ''
      );
      console.log('fixture reason ' + (offline ? 'connection' : fields.join(',') || typeof reason));
    });
  });
  page.setDefaultTimeout(14000);
  return { page, context, protocol };
}
async function stored(page) {
  return page.evaluate(async () => {
    const db = await new Promise((ok, no) => {
      const r = indexedDB.open('GeroWalletDatabase');
      r.onsuccess = () => ok(r.result);
      r.onerror = no;
    });
    try {
      return await new Promise((ok, no) => {
        const r = db.transaction('wallets').objectStore('wallets').getAll();
        r.onsuccess = () =>
          ok(
            r.result.map(w => ({
              index: w.accountIndex,
              chain: w.chain,
              name: w.name,
              network: w.network,
              source: w.recoverySource,
              protected: w.encryptionMethod === 'prf' && !!w.prfEncryptedPrivateKey && !!w.webAuthnCredentialId,
              noPhrase:
                !w.encryptedMnemonic && !w.prfEncryptedMnemonic && !w.encryptedPrivateKey && !w.prfSpendingPassword,
            }))
          );
        r.onerror = no;
      });
    } finally {
      db.close();
    }
  });
}
async function run() {
  let session = await launch();
  let { page, protocol } = session;
  let adds = 0,
    assertions = 0;
  protocol.on('WebAuthn.credentialAdded', () => adds++);
  protocol.on('WebAuthn.credentialAsserted', () => assertions++);
  const q = s => page.locator(s);
  const wait = s => q('[data-stage="' + s + '"]').waitFor();
  const next = () => q('.step-next').click();
  const screenshot = async name => {
    if (!capture) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(profile, 'sample-' + name + '.png'), animations: 'disabled' });
  };
  if (capture) console.log('Synthetic screenshots', profile);
  if (interactive) console.log('Approve only the new Gero batch test passkey on this PC.');
  try {
    if (retry || single) {
      // Check the default platform route on the first request. In retry mode
      // simulate a failed lookup once on the synthetic profile only.
      await page.addInitScript(simulateFailure => {
        const original = navigator.credentials.get.bind(navigator.credentials);
        let failed = false;
        navigator.credentials.get = function (options) {
          const request = options?.publicKey;
          if (request?.extensions?.prf) {
            if (request.allowCredentials?.length !== 1 || request.userVerification !== 'required') {
              throw new Error('Expected one specific passkey with user verification');
            }
            if (
              (!simulateFailure || failed) &&
              (request.rpId !== undefined || request.allowCredentials[0].transports !== undefined)
            ) {
              throw new Error('The device and retry routes must use browser defaults');
            }
          }
          if (simulateFailure && !failed && request?.extensions?.prf) {
            failed = true;
            return Promise.reject(new DOMException('Synthetic lookup failure', 'NotAllowedError'));
          }
          return original(options);
        };
      }, retry);
    }
    if (process.argv[3] === 'hardware') {
      const { exercise } = require('./hardware-restore.cjs');
      const route = entry + '?addWallet=1&importWallets=1';
      await exercise(page, route, screenshot, false);
      await session.context.close();
      session = await launch();
      page = session.page;
      await exercise(page, route, screenshot, true);
      assert.equal(adds + assertions, 0);
      console.log('PASS Gero and Eternl device guides, defer, full browser restart, resume and removal');
      return;
    }
    if (['restore', 'layouts'].includes(process.argv[3])) {
      // Only the pinned all-zero public BIP39 test vector, never a user file.
      const buffer = fs.readFileSync(path.join(__dirname, 'fixtures', 'public-cardano.v1'));
      assert.equal(
        createHash('sha256').update(buffer).digest('hex'),
        '83fe9ffa9b373187322e94b70c0bde65194d7f7b6908aa223d238f33183b17b8'
      );
      const route = entry + '?addWallet=1&importWallets=1';
      const fileInput = async () => {
        await q('.gero-archive').click();
        await q('.step-next').click();
        await q('.restore-file').setInputFiles({ name: 'fixture.json', mimeType: 'application/json', buffer });
      };
      const step = async name => q('[data-restore="' + name + '"]').waitFor();
      const submit = async value => {
        if (value) await q('.restore-body input[type=password]').fill(value);
        await q('.restore-next').click();
      };
      await page.goto(route);
      await page.bringToFront();
      await q('.cancel-import').waitFor();
      assert.equal(await q('.method-card').filter({ hasText: 'Create wallet' }).count(), 0);
      assert.equal(
        await q('.method-card')
          .filter({ hasText: /restore wallet/i })
          .count(),
        1
      );
      if (process.argv[3] === 'layouts')
        return await require('./restore-layouts.cjs').run({ page, buffer, screenshot });
      await screenshot('wallet-import-options');
      await fileInput();
      await screenshot('wallet-import-file');
      await submit('wrong file password');
      await q('.restore-body [role=alert]').waitFor();
      assert.equal(await q('.restore-body input[type=password]').inputValue(), '');
      await submit('synthetic archive password');
      await step('pick');
      assert.equal(await q('.restore-choice:checked').count(), 4);
      for (const c of await q('.restore-row')
        .filter({ hasText: /Offline passkey|Public linked test/ })
        .locator('input')
        .all())
        await c.uncheck();
      assert.ok(await q('.restore-all').evaluate(el => el.indeterminate));
      await screenshot('wallet-import-select');
      await submit();
      await step('verify');
      await submit('wrong wallet password');
      await q('.restore-body [role=alert]').waitFor();
      assert.deepEqual(await stored(page), []);
      await submit('synthetic wallet password');
      await q('.restore-row').filter({ hasText: 'Preview test' }).waitFor();
      assert.deepEqual(await stored(page), []);
      await submit('synthetic wallet password');
      await step('review');
      await screenshot('wallet-import-review');
      assert.deepEqual(await stored(page), []);
      await submit();
      await step('done');
      await q('.restore-next:enabled').waitFor();
      await screenshot('wallet-import-done');
      const imported = await stored(page);
      assert.deepEqual(imported.map(w => w.network).sort(), ['Preprod', 'Preview']);
      await q('.restore-next').click();
      await q('.restore-body').waitFor({ state: 'hidden' });
      await session.context.close();
      session = await launch();
      page = session.page;
      await page.goto(route);
      await page.bringToFront();
      await fileInput();
      await submit('synthetic archive password');
      await step('pick');
      assert.equal(await q('.restore-choice:disabled').count(), 2);
      assert.equal(await q('.restore-choice:checked').count(), 2);
      await screenshot('wallet-import-duplicates');
      await submit();
      await step('verify');
      await submit();
      await q('.restore-body [role=alert]').waitFor();
      assert.deepEqual(await stored(page), imported);
      console.log(
        'PASS Gero JSON mixed-network review, incorrect passwords, subset commit, restart, duplicates, absent passkey'
      );
      return;
    }
    await page.goto(entry);
    await page.bringToFront();
    await q('.onb-hero__actions button').first().click();
    await q('.method-list').waitFor();
    await q('[data-test=network-testnet]').click();
    await q('.net-pill')
      .filter({ hasText: /Preview/ })
      .click();
    await q('.method-card')
      .filter({ hasText: /Import from Eternl/ })
      .click();
    await next();
    await wait('provider');
    assert.ok(await q('input[value=platform]').isChecked());
    if (!interactive && !external && !single) await q('input[value=any]').check();
    if (external) await q('input[value=external]').check();
    if (single) await q('input[value=platform]').check();
    await screenshot('providers');
    await next();
    await wait('probe');
    assert.equal(await q('#source-file').count(), 0);
    await screenshot('probe');
    if (unsupported) {
      await next();
      await q('.eternl [role=alert]').waitFor();
      assert.match(await q('.eternl [role=alert]').innerText(), /PRF result/);
      assert.equal(await q('#spending-password').count(), 0);
      assert.equal(await q('#source-file').count(), 0);
      assert.equal((await stored(page)).length, 0);
      await q('.eternl button').filter({ hasText: 'Choose another provider' }).click();
      await wait('provider');
      console.log('PASS provider without PRF blocked before spending password, can switch provider');
      return;
    }
    await next();
    if (interactive) {
      await q('[data-stage=file], .retry-browser').first().waitFor();
      if (await q('.retry-browser').isVisible()) await q('.retry-browser').click();
    }
    if (retry) {
      await q('.eternl [role=alert]').waitFor();
      assert.equal(await q('#source-file').count(), 0);
      assert.equal(await q('#backup-password').count(), 0);
      assert.equal((await stored(page)).length, 0);
      if (!interactive) assert.equal(adds, 1);
      await screenshot('retry');
      await q('.retry-browser').click();
    }
    await wait('file');
    if (!interactive) assert.equal(adds, 1);
    if (!interactive) assert.ok(assertions >= 1);
    if (retry) console.log('PASS failed first lookup, same passkey confirmed on retry, file picker now available');
    console.log('PASS full Gero onboarding route');
    await q('#source-file').setInputFiles({
      name: 'fixture.json',
      mimeType: 'application/json',
      buffer: fs.readFileSync(fixture),
    });
    await next();
    await wait('backup');
    const wrong = async sel => {
      await q(sel).fill('wrong fixture value');
      await next();
      await q('.eternl [role=alert]').waitFor();
      assert.equal(await q(sel).inputValue(), '');
      assert.equal((await stored(page)).length, 0);
      if (!interactive) assert.equal(adds, 1);
    };
    await wrong('#backup-password');
    await q('#backup-password').fill('TEST ONLY - synthetic file');
    await next();
    await wait('accounts');
    assert.equal(await q('.wallet-check:checked').count(), 2);
    assert.equal(await q('.wallet-check:disabled').count(), 1);
    const nameInputs = q('.import-wallet-name input');
    assert.equal(await nameInputs.count(), 2);
    assert.equal(await nameInputs.first().inputValue(), 'Everyday');
    assert.equal(await nameInputs.last().inputValue(), 'Eternl 2');
    await nameInputs.last().fill('  ');
    assert.ok(await q('.step-next').isDisabled());
    await nameInputs.last().fill(' Everyday ');
    assert.ok(await q('.step-next').isDisabled());
    await q('.wallet-check').nth(1).uncheck();
    assert.ok(await q('.step-next').isEnabled());
    await q('.wallet-check').nth(1).check();
    assert.ok(await q('.step-next').isDisabled());
    await nameInputs.last().fill('Savings');
    await q('#all-wallets').uncheck();
    assert.ok(await q('.step-next').isDisabled());
    await q('.wallet-check').first().check();
    assert.ok(await q('#all-wallets').evaluate(el => el.indeterminate));
    await q('#all-wallets').check();
    assert.equal(await q('.wallet-check:checked').count(), 2);
    await q('.eternl .step-scroll').evaluate(el => {
      el.scrollTop = 0;
    });
    if (single) {
      await q('.wallet-check').first().uncheck();
      assert.equal(await q('.wallet-check:checked').count(), 1);
    }
    assert.equal(await nameInputs.last().inputValue(), 'Savings');
    await screenshot('selection');
    console.log('PASS eligible selection, disabled duplicate, select all');
    await next();
    await wait('check');
    for (const n of selection) {
      await next();
      await wait('spending');
      assert.equal((await stored(page)).length, 0);
      assert.ok((await q('.summary').innerText()).includes(n === 1 ? 'Everyday' : 'Savings'));
      await wrong('#spending-password');
      await q('#spending-password').fill('TEST ONLY - spending ' + n);
      await next();
      if (n === 1) await wait('check');
    }
    console.log('PASS separate wallet checks, wrong passwords cleared, no partial save');
    await wait('confirm');
    assert.equal(await q('.batch-row').count(), selection.length);
    assert.equal(await nameInputs.last().inputValue(), 'Savings');
    await nameInputs.last().fill('  Holiday fund  ');
    await screenshot('confirm');
    assert.equal((await stored(page)).length, 0);
    await next();
    await wait('restart');
    if (!interactive) assert.equal(adds, 1);
    if (!interactive) assert.equal(assertions, 1 + 2 * selection.length);
    const data = await stored(page);
    assert.equal(data.length, selection.length);
    assert.deepEqual(
      data.map(w => w.name),
      single ? ['Holiday fund'] : ['Everyday', 'Holiday fund']
    );
    for (const { name, ...wallet } of data)
      assert.deepEqual(wallet, {
        index: 0,
        chain: 'Cardano',
        network: 'Preview',
        source: 'eternl',
        protected: true,
        noPhrase: true,
      });
    console.log(
      'PASS stored',
      data.length,
      'Gero PRF wallets, 1 credential,',
      interactive ? 'device' : assertions,
      'assertions, no password or phrase fields',
      external ? 'USB' : single ? 'platform' : 'default'
    );
    if (process.argv[3] === 'roundtrip') {
      await require('./roundtrip.cjs').run({
        page,
        session,
        launch,
        stored,
        entry,
        screenshot,
        profile,
        interactive,
        capture,
      });
      return;
    }
    if (retry || single) {
      await q('.export-wallets').click();
      await q('.wallet-choice').first().waitFor();
      assert.equal(await q('.wallet-choice').count(), selection.length);
      assert.equal(await q('.export-network').count(), 1);
      assert.match(await q('.network-label').innerText(), /Preview/);
      assert.equal(await q('.wallet-choice input:checked').count(), 0);
      assert.ok(await q('.review-wallets').isDisabled());
      await q('.export-network').check();
      assert.equal(await q('.wallet-choice input:checked').count(), selection.length);
      if (retry) {
        await q('.wallet-choice input').last().uncheck();
        assert.ok(await q('.export-all').evaluate(el => el.indeterminate));
        await q('.export-all').check();
      }
      await screenshot('wallet-export');
      await q('.review-wallets').click();
      assert.equal(await q('.review-item').count(), selection.length);
      const fields = q('.wallet-export input[type=password]');
      await fields.first().fill('TEST ONLY - synthetic export file');
      await fields.last().fill('different password');
      assert.ok(await q('.download-wallets').isDisabled());
      await q('.export-actions .g-btn--secondary').click();
      assert.equal(await q('.wallet-choice input:checked').count(), selection.length);
      if (retry) await q('.wallet-choice input').last().uncheck();
      await q('.review-wallets').click();
      assert.equal(await q('.review-item').count(), 1);
      assert.equal(await fields.first().inputValue(), '');
      assert.equal(await fields.last().inputValue(), '');
      await screenshot('wallet-export-review');
      await fields.first().fill('TEST ONLY - synthetic export file');
      await fields.last().fill('TEST ONLY - synthetic export file');
      const [download] = await Promise.all([page.waitForEvent('download'), q('.download-wallets').click()]);
      assert.match(download.suggestedFilename(), /^gero-wallets-\d{4}-\d{2}-\d{2}\.json$/);
      const file = fs.readFileSync(await download.path(), 'utf8');
      assert.equal(JSON.parse(file).format, 'gero-wallet-backup-v1');
      assert.match(JSON.parse(file).sealed, /^gpw2\./);
      assert.doesNotMatch(file, /Everyday|Holiday fund|Preview|TEST ONLY/);
      const checkFile = async buffer => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), q('.verify-file').click()]);
        await chooser.setFiles({ name: 'fixture.json', mimeType: 'application/json', buffer });
      };
      const changed = Buffer.from(file);
      changed[changed.length - 9] ^= 1;
      await checkFile(changed);
      await q('.file-different').waitFor();
      await checkFile(Buffer.from(file));
      await q('.file-matches').waitFor();
      await screenshot('wallet-export-checked');
      await download.delete();
      await q('.backup-done').click();
      assert.deepEqual(await stored(page), data);
      if (!interactive) assert.equal(assertions, 1 + 2 * selection.length);
      console.log(
        'PASS encrypted JSON, network selection, subset review, password reset, no extra PRF prompts or wallet writes'
      );
    }
    // Welcome reads eternlCheck during setup, so the hash change needs the reload.
    await page.goto(entry + '?eternlCheck=1');
    await page.reload();
    await page.bringToFront();
    await wait('restart');
    assert.equal(await q('.export-wallets').count(), 0);
    console.log('PASS reload cannot substitute for restart or grant export access');
    await session.context.close();
    session = await launch();
    page = session.page;
    await page.goto(entry + '?eternlCheck=1');
    await page.bringToFront();
    await wait('sign');
    assert.deepEqual(await stored(page), data);
    console.log('PASS source name, fallback, editing, selection, validation and persistence after restart');
    await next();
    await q('.eternl [role=alert]').waitFor();
    await wait('sign');
    assert.equal(await q('[data-stage=done]').count(), 0);
    console.log('PASS fresh process persisted records, wrong authenticator rejected');
  } catch (e) {
    if (!interactive)
      console.log('synthetic UI', page.isClosed() ? 'closed' : (await page.locator('body').innerText()).slice(-700));
    throw e;
  } finally {
    await session.context.close();
  }
}
run().catch(e => {
  console.log(String(e.message).slice(0, 580));
  process.exitCode = 1;
});
