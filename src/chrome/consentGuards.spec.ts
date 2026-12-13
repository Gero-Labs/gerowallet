import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isConnectApproval } from './connectApproval';
import { decideSignTxPopup, popupWebsite } from './signTxPopupPolicy';
import { approvalStillValid } from './approvalRelease';

describe('isConnectApproval', () => {
  it('accepts only an explicit true, or the id of the account the user picked', () => {
    expect(isConnectApproval({ data: true })).toBe(true);
    expect(isConnectApproval({ data: { accountId: 2 } })).toBe(true);
  });

  it('rejects truthy look-alikes and declines (the old popup Decline sent { data: {} })', () => {
    for (const data of [{}, [], 'yes', 1, false, null, undefined, { accountId: 0 }, { accountId: '2' }, { accountId: 1.5 }, [2]]) {
      expect(isConnectApproval({ data })).toBe(false);
    }
    expect(isConnectApproval(undefined)).toBe(false);
    expect(isConnectApproval(null)).toBe(false);
  });
});

describe('signTx popup policy', () => {
  const ROUTE = 'sign-tx';
  const PAGE = 'chrome-extension://abc/index.html';
  const url = (origin: string) => `${PAGE}#/${ROUTE}?website=${encodeURIComponent(origin)}`;

  it('reads the website of a signTx popup and ignores other routes', () => {
    expect(popupWebsite(url('https://a.example'), ROUTE, PAGE)).toBe('https://a.example');
    expect(popupWebsite('chrome-extension://abc/index.html#/dapp-connect?website=x', ROUTE, PAGE)).toBeNull();
    expect(popupWebsite('chrome-extension://abc/index.html', ROUTE, PAGE)).toBeNull();
    expect(popupWebsite(undefined, ROUTE, PAGE)).toBeNull();
  });

  it('opens when no signTx prompt is pending', () => {
    expect(decideSignTxPopup([undefined, 'chrome-extension://abc/index.html#/dapp-connect?website=x'], 'https://a.example', ROUTE, PAGE))
      .toEqual({ action: 'open', closeTabUrls: [] });
  });

  it('lets an origin supersede its own pending prompt', () => {
    expect(decideSignTxPopup([url('https://a.example')], 'https://a.example', ROUTE, PAGE))
      .toEqual({ action: 'open', closeTabUrls: [url('https://a.example')] });
  });

  it('ignores look-alike popups that are not this extension\'s page (PR #2 review)', () => {
    const forged = (base: string) => `${base}#/${ROUTE}?website=${encodeURIComponent('https://victim.example')}`;
    for (const base of ['https://evil.example/', 'https://evil.example/index.html', 'chrome-extension://other/index.html',
      'chrome-extension://abc/other.html', 'chrome-extension://abc/index.html?x=1']) {
      expect(popupWebsite(forged(base), ROUTE, PAGE)).toBeNull();
    }
    // A forged popup can neither make the wallet busy nor be closed by it.
    expect(decideSignTxPopup([forged('https://evil.example/')], 'https://a.example', ROUTE, PAGE))
      .toEqual({ action: 'open', closeTabUrls: [] });
  });

  it('never lets another origin close and replace a pending prompt', () => {
    expect(decideSignTxPopup([url('https://victim.example')], 'https://attacker.example', ROUTE, PAGE)).toEqual({ action: 'busy' });
    expect(decideSignTxPopup([url('https://a.example'), url('https://b.example')], 'https://a.example', ROUTE, PAGE)).toEqual({ action: 'busy' });
  });
});

describe('approvalStillValid', () => {
  const connected = new Set(['https://a.example']);
  const isWhitelisted = (o: string) => connected.has(o);

  it('releases while the origin is connected and the wallet is unchanged', () => {
    expect(approvalStillValid({ origin: 'https://a.example', walletIdAtRequest: 1 }, isWhitelisted, 1)).toBe(true);
  });

  it('withholds after the site was revoked during the prompt', () => {
    expect(approvalStillValid({ origin: 'https://b.example', walletIdAtRequest: 1 }, isWhitelisted, 1)).toBe(false);
  });

  it('withholds after a wallet switch during the prompt', () => {
    expect(approvalStillValid({ origin: 'https://a.example', walletIdAtRequest: 1 }, isWhitelisted, 2)).toBe(false);
  });

  it('fails closed without an origin', () => {
    expect(approvalStillValid({ origin: undefined, walletIdAtRequest: 1 }, isWhitelisted, 1)).toBe(false);
  });
});

/**
 * Source tripwires: the four consent bugs must not come back through a refactor
 * of the code paths that the unit tests above can't load (background.ts and SFCs).
 */
describe('consent wiring tripwires', () => {
  const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8');
  const handler = (src: string, name: string) => {
    const start = src.indexOf(`app.add(${name},`);
    expect(start).toBeGreaterThan(-1);
    const next = src.indexOf('\napp.add', start + 10);
    return src.slice(start, next < 0 ? undefined : next);
  };
  const bg = read('chrome/background.ts');

  it('signData and signTx build the prompt from explicit fields, never a spread of page data', () => {
    for (const name of ['METHOD.signData', 'METHOD.signTx']) {
      const body = handler(bg, name);
      expect(body).not.toMatch(/\{\s*\.\.\.request\.data/);
      expect(body).toContain('guardedSignReply(request, sendResponse)');
    }
  });

  it('every connect handler connects only on readConnectApproval, through connectApproved', () => {
    for (const name of ['METHOD.enable', 'BITCOIN_METHOD.enable', 'MIDNIGHT_METHOD.connect']) {
      const body = handler(bg, name);
      expect(body).toContain('readConnectApproval(');
      expect(body).toContain('connectApproved(');
      expect(body).not.toMatch(/if \(response\.data\)/);
      expect(body).not.toMatch(/response\.data === true/);
    }
  });

  // signTx and the CIP-103 signTxs share one prompt router (routeDappSignPrompt).
  it('the signTx popup path asks the popup policy instead of force-closing other prompts', () => {
    expect(handler(bg, 'METHOD.signTx')).toContain('routeDappSignPrompt(');
    expect(handler(bg, 'METHOD.signTxs')).toContain('routeDappSignPrompt(');
    const router = bg.slice(bg.indexOf('function routeDappSignPrompt('), bg.indexOf('\napp.add(METHOD.signTx,'));
    expect(router).toContain('decideSignTxPopup(');
  });

  it('the side-panel signData preview shows only the signed payload', () => {
    const overlay = read('sidepanel/components/DAppOverlay.vue');
    expect(overlay).not.toMatch(/payload\?\.message/);
  });

  it('the popup Decline answers data:false', () => {
    const connect = read('popup/modules/views/DappConnect.vue');
    expect(connect).toContain("returnData({ data: false, error: APIError.Refused })");
    expect(connect).not.toContain('returnData({ data: {}');
  });
});
