// Run with node test/visual-parity/swap-appearance-browser.cjs.
// Exercise the shipped custom element and the wallet's actual token and embed styles.
// All responses and balances are fixtures. No wallet or network access is required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse, compileStyle } = require('@vue/compiler-sfc');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const filename = 'src/modules/swap/components/GeroSwapEmbed.vue';
const style = parse(read(filename)).descriptor.styles[0];
const css = compileStyle({ source: style.content, id: 'data-v-swap', filename, scoped: style.scoped });
assert.deepEqual(css.errors, []);
const output = process.env.VISUAL_PARITY_OUTPUT;
if (output) fs.mkdirSync(output, { recursive: true });

async function verify(browser, name, context, width, height) {
  const page = await browser.newPage({ viewport: { width: width + 32, height: 740 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html data-theme="light"><body></body></html>' });
    if (url.pathname === '/api/config/swap') return route.fulfill({ json: { limitEnabled: true, experimentalRoutesEnabled: false } });
    if (url.pathname === '/api/aggregator/quote') {
      const { tokenIn, tokenOut, amountIn } = route.request().postDataJSON();
      const quote = { dex: 'MinswapV2', tokenIn, tokenOut, amountIn, expectedOutput: '2345678', minimumOutput: '2300000', verified: true, priceImpact: 0.5 };
      return route.fulfill({ json: { routes: [quote], bestRouteIndex: 0 } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto('https://fixture.invalid/');
  await page.addStyleTag({ content: read('src/shared/styles/tokens.css') });
  await page.addStyleTag({ content: read('src/vendor/gero-swap/gero-swap.css') });
  await page.addStyleTag({ content: css.code });
  const reset = await page.addStyleTag({ content: '*, *::before, *::after { box-sizing: border-box; }' });
  await page.addStyleTag({ content: `
    @font-face { font-family: "Inter Variable"; src: url(data:font/woff2;base64,${fs.readFileSync(path.join(root, 'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2')).toString('base64')}); }
    body { background: var(--g-surface); padding: 16px; margin: 0; }
    main { height: ${height ? height + 'px' : 'auto'}; }
  ` });
  await page.addScriptTag({ content: read('src/vendor/gero-swap/gero-swap.js') });
  await page.evaluate(({ context, img }) => {
    const shell = document.createElement('main');
    shell.className = 'gero-swap-embed gero-swap-embed--' + context;
    const el = document.createElement('gero-swap');
    el.setAttribute('data-v-swap', '');
    const unit = 'a'.repeat(56) + '4745524f';
    const attrs = { mode: 'native', theme: '{"mode":"light"}', network: 'preprod', 'base-url': location.origin, 'token-in': 'lovelace', 'token-out': unit };
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    el.tokens = [{ unit: 'lovelace', ticker: 'ADA', decimals: 6, balance: '777349062' }, { unit, ticker: 'GERO', decimals: 6, balance: '7776270903013', img }];
    shell.append(el);
    document.body.append(shell);
  }, { context, img: 'data:image/svg+xml;base64,' + Buffer.from(read('src/assets/gero-logo.svg')).toString('base64') });
  await page.locator('.gs-omt-tab--active').waitFor();
  await page.evaluate(() => document.fonts.ready);

  const capture = async state => {
    if (output) await page.locator('main').screenshot({ path: path.join(output, name + '-' + state + '.png'), animations: 'disabled' });
  };
  const checkColors = async mode => {
    const colors = await page.evaluate(() => {
      const get = selector => getComputedStyle(document.querySelector(selector));
      const card = document.querySelector('.gs-card');
      return {
        mode: get('.gero-swap-root').colorScheme,
        token: get('.gs-pill-ticker').color,
        accent: get('.gs-switch').color,
        body: get('.gs-card').backgroundColor,
        label: get('.gs-card2-title').color,
        plate: get('.gs-pill-img').backgroundColor,
        formBottom: document.querySelector('.gs-body').getBoundingClientRect().bottom,
        buyBottom: document.querySelectorAll('.gs-card2')[1].getBoundingClientRect().bottom,
        width: card.getBoundingClientRect().width,
        overflow: card.scrollWidth - card.clientWidth,
        top: card.getBoundingClientRect().top,
        bottom: document.querySelector('.gs-footer').getBoundingClientRect().bottom,
      };
    });
    assert.equal(colors.mode, mode);
    // Light takes the wallet's text token. The dark card keeps its own white labels.
    assert.equal(colors.token, mode === 'light' ? 'rgb(15, 26, 36)' : 'rgb(255, 255, 255)');
    assert.equal(colors.accent, mode === 'light' ? 'rgb(11, 114, 133)' : 'rgb(51, 199, 221)');
    if (mode === 'light') {
      assert.equal(colors.body, 'rgb(246, 248, 250)');
      assert.equal(colors.label, 'rgb(83, 96, 108)');
      assert.equal(colors.plate, 'rgb(15, 26, 36)');
      assert.ok(colors.buyBottom <= colors.formBottom + 1, 'both balances visible at rest');
    }
    assert.ok(colors.width <= width && colors.overflow <= 1, JSON.stringify(colors));
    if (height) assert.ok(colors.bottom - colors.top <= height + 1, 'footer must stay visible');
  };
  const toggle = async mode => {
    await page.evaluate(mode => {
      document.documentElement.dataset.theme = mode;
      document.querySelector('gero-swap').setAttribute('theme', JSON.stringify({ mode }));
    }, mode);
    await page.locator('[data-gs-theme="' + mode + '"]').waitFor();
    await checkColors(mode);
  };
  await checkColors('light');
  await capture('light');
  await page.locator('.gs-hicon').last().click();
  await page.locator('.gs-sheet').waitFor();
  assert.equal(await page.locator('.gs-sheet-title').evaluate(el => getComputedStyle(el).color), 'rgb(15, 26, 36)');
  await capture('settings');
  await toggle('dark');
  await page.locator('.gs-sheet-close').click();
  await capture('dark');
  await toggle('light');
  await page.locator('.gs-pill').first().click();
  await page.locator('.gs-dialog').waitFor();
  await capture('picker');
  await page.locator('.gs-dialog .gs-icon-btn').click();
  await page.locator('.gs-hicon').first().click();
  await page.locator('.gs-hist').waitFor();
  await capture('history');
  await page.locator('.gs-hist .gs-icon-btn').click();
  await page.locator('.gs-amount-input').fill('1.25');
  await page.locator('.gs-details-trigger').waitFor();
  assert.ok(await page.locator('.gs-details-trigger').evaluate(el =>
    el.getBoundingClientRect().bottom <= el.closest('.gs-body').getBoundingClientRect().bottom + 1,
  ), 'quote details visible above the action');
  await capture('quote');
  // A standalone host can omit the wallet reset. Check the inner scroll area, since
  // the outer card can fit while the last digits of both amounts are cut off.
  const overflow = await reset.evaluate(style => {
    style.sheet.disabled = true;
    const body = document.querySelector('.gs-body');
    const extraWidth = body.scrollWidth - body.clientWidth;
    style.sheet.disabled = false;
    return extraWidth;
  });
  assert.equal(overflow, 0, name + ' quote overflows without a host sizing reset');
  await page.locator('.gs-details-trigger').click();
  await page.locator('.gs-details').waitFor();
  await capture('details');
  await page.locator('.gs-details .gs-icon-btn').click();
  await page.locator('.gs-omt-tab').nth(1).click();
  await capture('limit');
  assert.deepEqual(errors, []);
  await page.close();
  console.log(name, 'passed');
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXECUTABLE });
  try {
    await verify(browser, 'market', 'dialog', 396, 0);
    await verify(browser, 'mini', 'sidepanel', 320, 454);
    await verify(browser, 'dialog', 'dialog', 502, 560);
    await verify(browser, 'page', 'page', 540, 0);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
