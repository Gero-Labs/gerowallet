import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every browser harness in this repo must look like a test run to the wallet.
 *
 * The wallet marks its usage counts `traffic: 'test'` when a test tool drives the browser
 * (`navigator.webdriver`, usageSwitch.ts `usageTraffic`), and the backend keeps marked counts out of the
 * product figures. A browser launched by Playwright or Puppeteer sets that flag by itself, so such a
 * harness carries the mark unless it goes out of its way to hide it. A Chrome that a script starts itself
 * and drives over the debugging port does NOT set it (measured: false, headless and windowed) until it is
 * started with `--enable-automation`. This spec fails for a harness that hides the flag or leaves it
 * off: its counts would be indistinguishable from a person's. The scenarios that check what the counters
 * send also assert the mark on every recorded event (`anonymousEvents()` in scripts/help-browser/helpers.cjs).
 */

// The repo root from this file's own place: `process.cwd()` is polyfilled in specs and answers `/`.
const ROOT = resolve(__dirname, '../../..');
const DIRS = ['scripts', 'test', 'spikes'];
const CODE = /\.(cjs|mjs|js|ts)$/;
/** The unit suite's own setup: happy-dom is no browser harness, and it sets the flag to model a person's browser. */
const NOT_A_HARNESS = new Set(['test/setup.ts']);
const MAX_BYTES = 1_000_000;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return [];
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) return files(path);
    return CODE.test(name) && stat.size <= MAX_BYTES ? [path] : [];
  });
}

// The source is read as it is, comments included. Stripping comments first would be wrong here: a string
// such as 'assets/*.wasm' opens a "comment" that swallows the code after it, and a swallowed line is a
// violation this spec no longer sees. So a comment in a harness may not spell these switches out either.
const sources = DIRS.flatMap((dir) => files(join(ROOT, dir)))
  .map((path) => ({ name: relative(ROOT, path).split(sep).join('/'), source: readFileSync(path, 'utf8') }))
  .filter((file) => !NOT_A_HARNESS.has(file.name));

const STARTS_A_BROWSER = /launchPersistentContext|chromium\s*\.\s*launch\s*\(|puppeteer\s*\.\s*launch\s*\(|firefox\s*\.\s*launch\s*\(|webkit\s*\.\s*launch\s*\(/;

/** Each way a harness could make a driven browser look like a person's, and what it is. */
const HIDES: Array<[RegExp, string]> = [
  [/AutomationControlled/, 'turns off the AutomationControlled feature, which makes navigator.webdriver false'],
  [/ignoreDefaultArgs\s*:\s*true/, 'drops every default launch argument, --enable-automation included'],
  [/ignoreDefaultArgs\s*:\s*\[[^\]]*enable-automation/, 'drops --enable-automation, the switch behind navigator.webdriver'],
  [/defineProperty\s*\([^)]*webdriver/, 'redefines navigator.webdriver in the page'],
  [/delete\s+[^;\n]*webdriver/, 'deletes navigator.webdriver in the page'],
  [/deleteProperty\s*\([^)]*webdriver/, 'deletes navigator.webdriver in the page'],
  [/webdriver['"`\]]*\s*=(?!=)/, 'assigns navigator.webdriver in the page'],
];

/** A browser a script starts itself for the debugging port is automated only when told so. */
const SELF_STARTED = /remote-debugging-(port|pipe)/;
const SAYS_AUTOMATED = /--enable-automation/;

describe('browser harnesses carry the test mark', () => {
  it('finds the harnesses', () => {
    const harnesses = sources.filter((file) => STARTS_A_BROWSER.test(file.source)).map((file) => file.name);
    expect(harnesses.length).toBeGreaterThanOrEqual(15);
    expect(harnesses).toContain('scripts/help-browser/foundation-smoke.cjs');
    expect(harnesses).toContain('scripts/migration-browser/store-sync-smoke.cjs');
    expect(harnesses).toContain('test/visual-parity/browser.cjs');
    expect(harnesses).toContain('spikes/notify-b0/run.mjs');
  });

  it('none of them, nor any helper beside them, hides that a test tool drives the browser', () => {
    const offenders = sources.flatMap((file) =>
      HIDES.filter(([pattern]) => pattern.test(file.source)).map(([, what]) => `${file.name}: ${what}`));
    expect(offenders).toEqual([]);
  });

  it('a harness that starts Chrome itself for the debugging port says it is automated', () => {
    const silent = sources.filter((file) => SELF_STARTED.test(file.source) && !SAYS_AUTOMATED.test(file.source)).map((file) => file.name);
    expect(silent).toEqual([]);
    const selfStarted = "spawn(chrome, ['--headless=new', '--remote-debugging-port=9333', `--load-extension=${dir}`])";
    expect(SELF_STARTED.test(selfStarted) && !SAYS_AUTOMATED.test(selfStarted)).toBe(true);
    expect(SAYS_AUTOMATED.test("spawn(chrome, ['--enable-automation', '--remote-debugging-port=9333'])")).toBe(true);
  });

  it('would catch each way of hiding it', () => {
    const hidden = [
      "args: ['--disable-blink-features=AutomationControlled']",
      "launch({ ignoreDefaultArgs: ['--enable-automation'] })",
      "launch({ ignoreDefaultArgs: true })",
      "await page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }))",
      'await context.addInitScript(() => { delete Object.getPrototypeOf(navigator)["webdriver"]; })',
      'await page.addInitScript(() => { delete Object.getPrototypeOf(navigator).webdriver; })',
      "await page.addInitScript(() => Reflect.deleteProperty(Navigator.prototype, 'webdriver'))",
      'await page.addInitScript(() => { navigator.webdriver = false; })',
      // After a string that would open a comment, were comments stripped first.
      "await context.route('**/*', r => r.continue()); const args = ['--disable-blink-features=AutomationControlled']; /** done */",
    ];
    for (const line of hidden) expect(HIDES.some(([pattern]) => pattern.test(line)), line).toBe(true);
    const fine = [
      "args: [`--load-extension=${extension}`, '--host-resolver-rules=MAP * ~NOTFOUND']",
      "const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true })",
      "ignoreDefaultArgs: ['--disable-extensions', '--disable-background-networking'],",
      'const seen = { webdriver: await page.evaluate(() => navigator.webdriver) };',
      'if (navigator.webdriver === true) report.automated = true;',
    ];
    for (const line of fine) expect(HIDES.some(([pattern]) => pattern.test(line)), line).toBe(false);
  });
});
