import { describe, it, expect } from 'vitest';
import {
  CONTENT_SCRIPT_OPTIONS_METHODS,
  EXTENSION_PAGE_ONLY_METHODS,
  isOptionsSenderAllowed,
  isOwnExtensionPageSender,
  panelMaySettleRequest,
  type OwnExtension,
} from './senderTrust';

const OWN = 'abcdefghijklmnopabcdefghijklmnop';
/** Chromium: pages under chrome-extension://<id>/ (what runtime.getURL('') returns). */
const CHROME: OwnExtension = { id: OWN, root: `chrome-extension://${OWN}/` };

type S = chrome.runtime.MessageSender;

describe('isOwnExtensionPageSender', () => {
  it('accepts an own extension page (chrome-extension:// url), even in a tab', () => {
    const sender = { id: OWN, url: `chrome-extension://${OWN}/options.html`, tab: { id: 7 } } as unknown as S;
    expect(isOwnExtensionPageSender(sender, CHROME)).toBe(true);
  });

  it('accepts by chrome-extension:// origin when url is absent', () => {
    const sender = { id: OWN, origin: `chrome-extension://${OWN}` } as unknown as S;
    expect(isOwnExtensionPageSender(sender, CHROME)).toBe(true);
  });

  it('accepts the extension\'s own service worker (its script url, no origin, no tab)', () => {
    const sender = { id: OWN, url: `chrome-extension://${OWN}/background/index.js` } as unknown as S;
    expect(isOwnExtensionPageSender(sender, CHROME)).toBe(true);
  });

  it('rejects a content script (own id + tab, but http page url)', () => {
    const sender = { id: OWN, url: 'https://evil.example/', tab: { id: 7 } } as unknown as S;
    expect(isOwnExtensionPageSender(sender, CHROME)).toBe(false);
  });

  it('rejects a different extension id', () => {
    const sender = { id: 'someotherextensionidsomeotherext', url: `chrome-extension://x/y.html` } as unknown as S;
    expect(isOwnExtensionPageSender(sender, CHROME)).toBe(false);
  });

  it('rejects when sender or ownId is missing (fail closed)', () => {
    expect(isOwnExtensionPageSender(undefined, CHROME)).toBe(false);
    expect(isOwnExtensionPageSender({ id: OWN, url: `chrome-extension://${OWN}/a` } as unknown as S, { id: undefined, root: CHROME.root })).toBe(false);
    expect(isOwnExtensionPageSender({ id: OWN, url: `chrome-extension://${OWN}/a` } as unknown as S, { id: OWN, root: undefined })).toBe(false);
  });

  it('gates exactly the sensitive cross-device methods', () => {
    expect(EXTENSION_PAGE_ONLY_METHODS.has('TRUST_CROSS_DEVICE')).toBe(true);
    expect(EXTENSION_PAGE_ONLY_METHODS.has('REQUEST_CROSS_DEVICE_SIGNATURE')).toBe(true);
    expect(EXTENSION_PAGE_ONLY_METHODS.has('WC_PAIR')).toBe(false);
    expect(EXTENSION_PAGE_ONLY_METHODS.has('SIGN_TX')).toBe(false);
  });

  it('gates the announcement messages (a web page must not mark Gero’s notices read or switch them off)', () => {
    for (const method of ['ANNOUNCEMENTS_REFRESH', 'ANNOUNCEMENT_READ', 'ANNOUNCEMENT_DISMISS_BANNER', 'ANNOUNCEMENTS_SET_PREFS']) {
      expect(EXTENSION_PAGE_ONLY_METHODS.has(method)).toBe(true);
      expect(CONTENT_SCRIPT_OPTIONS_METHODS.has(method)).toBe(false);
    }
  });

  it('gates the usage page-opened report (a web page must not count itself as the user opening the wallet)', () => {
    expect(EXTENSION_PAGE_ONLY_METHODS.has('USAGE_PAGE_OPENED')).toBe(true);
    expect(CONTENT_SCRIPT_OPTIONS_METHODS.has('USAGE_PAGE_OPENED')).toBe(false);
  });

  it('gates the usage funnel step (a web page must not close the onboarding funnel or count a first send)', () => {
    expect(EXTENSION_PAGE_ONLY_METHODS.has('USAGE_FUNNEL')).toBe(true);
    expect(CONTENT_SCRIPT_OPTIONS_METHODS.has('USAGE_FUNNEL')).toBe(false);
  });

  it('gates the choice to spend unproven funds (a web page must not put them in the balance)', () => {
    expect(EXTENSION_PAGE_ONLY_METHODS.has('SPEND_UNCONFIRMED_FUNDS')).toBe(true);
    expect(CONTENT_SCRIPT_OPTIONS_METHODS.has('SPEND_UNCONFIRMED_FUNDS')).toBe(false);
  });

  it('gates the support-chat handshake (it takes spending auth and signs with the stake key)', () => {
    expect(EXTENSION_PAGE_ONLY_METHODS.has('SUPPORT_CHAT_AUTH')).toBe(true);
  });

  it('gates the CIP-113 signing preflight and Trezor signing (only the wallet’s own pages sign)', () => {
    expect(EXTENSION_PAGE_ONLY_METHODS.has('CIP113_SIGN_PREFLIGHT')).toBe(true);
    expect(EXTENSION_PAGE_ONLY_METHODS.has('TREZOR')).toBe(true);
  });

  it('keeps the fee station messages to extension pages', () => {
    for (const method of ['MIDNIGHT_STATION_STATUS', 'MIDNIGHT_STATION_SEAL', 'MIDNIGHT_STATION_REDEEM']) {
      expect(EXTENSION_PAGE_ONLY_METHODS.has(method)).toBe(true);
    }
  });

  it('gates the CIP-113 transfer prepare (it grants the one signing allowance)', () => {
    expect(EXTENSION_PAGE_ONLY_METHODS.has('CIP113_PREPARE_TRANSFER')).toBe(true);
  });

  it('gates the legacy cancel prepare (it builds the transaction the wallet then signs)', () => {
    expect(EXTENSION_PAGE_ONLY_METHODS.has('LEGACY_LISTING_PREPARE_CANCEL')).toBe(true);
  });

  it('gates the NFT market prepare messages: a content script is refused (they grant the signing allowance)', () => {
    const contentScript = { id: OWN, url: 'https://evil.example/', tab: { id: 7 } } as unknown as S;
    const page = { id: OWN, url: `chrome-extension://${OWN}/options.html` } as unknown as S;
    for (const kind of ['LIST', 'REPRICE', 'CANCEL', 'BUY', 'MIGRATE']) {
      const method = `NFT_MARKET_PREPARE_${kind}`;
      expect(EXTENSION_PAGE_ONLY_METHODS.has(method), method).toBe(true);
      expect(CONTENT_SCRIPT_OPTIONS_METHODS.has(method), method).toBe(false);
      expect(isOptionsSenderAllowed(method, contentScript, CHROME), method).toBe(false);
      expect(isOptionsSenderAllowed(method, undefined, CHROME), method).toBe(false);
      expect(isOptionsSenderAllowed(method, page, CHROME), method).toBe(true);
    }
  });

  it('gates the GeroVault key requests: a content script is refused (they open the root key with the spending password)', () => {
    const contentScript = { id: OWN, url: 'https://evil.example/', tab: { id: 7 } } as unknown as S;
    const page = { id: OWN, url: `chrome-extension://${OWN}/options.html` } as unknown as S;
    // The Ledger signing steps too (GV-106): PREPARE and BEGIN grant the allowance FINISH spends.
    for (const method of ['GEROVAULT_DERIVE_ACCOUNT_KEY', 'GEROVAULT_SIGN_VAULT_BUNDLE', 'GEROVAULT_LEDGER_SIGN_PREPARE', 'GEROVAULT_LEDGER_SIGN_BEGIN', 'GEROVAULT_LEDGER_SIGN_FINISH']) {
      expect(EXTENSION_PAGE_ONLY_METHODS.has(method), method).toBe(true);
      expect(CONTENT_SCRIPT_OPTIONS_METHODS.has(method), method).toBe(false);
      expect(isOptionsSenderAllowed(method, contentScript, CHROME), method).toBe(false);
      expect(isOptionsSenderAllowed(method, undefined, CHROME), method).toBe(false);
      expect(isOptionsSenderAllowed(method, page, CHROME), method).toBe(true);
    }
  });

  it('gates the listing sale-alert registration: a content script is refused (it registers watches for the logged wallet)', () => {
    const contentScript = { id: OWN, url: 'https://evil.example/', tab: { id: 7 } } as unknown as S;
    const page = { id: OWN, url: `chrome-extension://${OWN}/options.html` } as unknown as S;
    const method = 'NOTIFY_WATCH_LISTINGS';
    expect(EXTENSION_PAGE_ONLY_METHODS.has(method)).toBe(true);
    expect(CONTENT_SCRIPT_OPTIONS_METHODS.has(method)).toBe(false);
    expect(isOptionsSenderAllowed(method, contentScript, CHROME)).toBe(false);
    expect(isOptionsSenderAllowed(method, undefined, CHROME)).toBe(false);
    expect(isOptionsSenderAllowed(method, page, CHROME)).toBe(true);
  });

  it('gates the Submit API settings (they choose where signed transactions go and hold the auth header)', () => {
    for (const method of ['SET_SUBMIT_API', 'TEST_SUBMIT_API', 'CLEAR_SUBMIT_API']) {
      expect(EXTENSION_PAGE_ONLY_METHODS.has(method)).toBe(true);
    }
  });

  it('rejects another extension page and look-alike id prefixes', () => {
    expect(isOwnExtensionPageSender({ id: OWN, url: 'chrome-extension://someotherextensionidsomeotherext/a.html' } as unknown as S, CHROME)).toBe(false);
    expect(isOwnExtensionPageSender({ id: OWN, url: `chrome-extension://${OWN}evil/a.html` } as unknown as S, CHROME)).toBe(false);
    expect(isOwnExtensionPageSender({ id: OWN, origin: `chrome-extension://${OWN}evil` } as unknown as S, CHROME)).toBe(false);
  });
});

describe('isOwnExtensionPageSender: the root comes from runtime.getURL', () => {
  it('trusts only a chrome-extension:// root, and only pages under it', () => {
    expect(isOwnExtensionPageSender({ id: OWN, url: `${CHROME.root}index.html` } as unknown as S, CHROME)).toBe(true);
    // A root the runtime would never report for this extension fails closed.
    for (const root of ['moz-extension://3f1c9a52-7d1e-4b8e-9a4f-2c6d0e5b7a10/', 'https://evil.example/',
      `chrome-extension://${OWN}/sub/`, 'not a url', '']) {
      expect(isOwnExtensionPageSender({ id: OWN, url: `${root}x.html` } as unknown as S, { id: OWN, root })).toBe(false);
    }
  });
});

describe('isOptionsSenderAllowed (default-deny options channel)', () => {
  const page = { id: OWN, url: `chrome-extension://${OWN}/sidepanel/index.html` } as unknown as S;
  const contentScript = { id: OWN, url: 'https://evil.example/', tab: { id: 3 }, frameId: 0 } as unknown as S;

  it('lets our own extension pages call any options method', () => {
    for (const m of ['UNLOCK', 'SIGN_TX', 'VERIFY_SPENDING_PASSWORD', 'TRUST_CROSS_DEVICE', 'WC_PAIR']) {
      expect(isOptionsSenderAllowed(m, page, CHROME)).toBe(true);
    }
  });

  it('refuses every privileged method from a content script, including ones never listed anywhere', () => {
    for (const m of ['UNLOCK', 'LOGIN', 'RESTORE', 'LOGOUT', 'SIGN_TX', 'SIGN_DATA', 'VERIFY_SPENDING_PASSWORD',
      'UNLOCK_MPC_WALLET', 'REVEAL_MPC_SRP', 'SEND_BITCOIN', 'WC_APPROVE_SESSION', 'TRUST_CROSS_DEVICE', 'SOME_FUTURE_METHOD']) {
      expect(isOptionsSenderAllowed(m, contentScript, CHROME)).toBe(false);
    }
  });

  it('allows only the content-script allowlist from a content script', () => {
    expect(isOptionsSenderAllowed('WC_PAIR', contentScript, CHROME)).toBe(true);
  });

  it('fails closed with no sender or no runtime id', () => {
    expect(isOptionsSenderAllowed('UNLOCK', undefined, CHROME)).toBe(false);
    expect(isOptionsSenderAllowed('UNLOCK', page, { id: undefined, root: CHROME.root })).toBe(false);
  });

  it('tripwire: the content-script allowlist stays tiny and never overlaps the sensitive set', () => {
    expect([...CONTENT_SCRIPT_OPTIONS_METHODS]).toEqual(['WC_PAIR']);
    for (const m of CONTENT_SCRIPT_OPTIONS_METHODS) expect(EXTENSION_PAGE_ONLY_METHODS.has(m)).toBe(false);
  });
});

describe('panelMaySettleRequest', () => {
  it("lets a panel settle its own tab's prompt and tabless ones only", () => {
    expect(panelMaySettleRequest(5, 5)).toBe(true);
    expect(panelMaySettleRequest(Number.NaN, 5)).toBe(true);
    expect(panelMaySettleRequest(Number.NaN, -1)).toBe(true);
    expect(panelMaySettleRequest(5, 6)).toBe(false);
    expect(panelMaySettleRequest(5, -1)).toBe(false);
  });
});
