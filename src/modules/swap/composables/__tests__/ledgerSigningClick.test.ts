// A USB Ledger is opened on the widget click that starts a signature (Swap, Cancel order), so
// Chrome can still show its device picker: by the time the order is built and checked, the
// click is too old for it.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cwd } from 'node:process';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { walletState, connectViaUSB } = vi.hoisted(() => ({
  walletState: { loggedWallet: null as Record<string, unknown> | null },
  connectViaUSB: vi.fn(),
}));
vi.mock('@/stores/walletStore', () => ({ walletStore: walletState }));
vi.mock('@/shared/utils/ledger', () => ({ default: { connectViaUSB: (...a: unknown[]) => connectViaUSB(...a) } }));
vi.mock('@/models/types', () => ({ WalletType: { Ledger: 'Ledger' } }));

import { WIDGET_SIGNING_BUTTONS, openLedgerOnSigningClick } from '../ledgerSigningClick';

/** The widget: a host element whose buttons live in an open shadow root, as `<gero-swap>`'s do. */
function widget(buttonClass: string) {
  const host = document.createElement('div');
  const button = document.createElement('button');
  button.className = buttonClass;
  host.attachShadow({ mode: 'open' }).appendChild(button);
  document.body.appendChild(host);
  host.addEventListener('click', openLedgerOnSigningClick, true);
  return { click: () => button.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true })) };
}

beforeEach(() => {
  document.body.replaceChildren();
  connectViaUSB.mockReset().mockResolvedValue({});
  walletState.loggedWallet = { type: 'Ledger', btSupported: false };
});

describe('openLedgerOnSigningClick', () => {
  it.each(WIDGET_SIGNING_BUTTONS)('opens a USB Ledger on the %s click', (name) => {
    widget(name).click();
    expect(connectViaUSB).toHaveBeenCalledTimes(1);
  });

  it('opens nothing on any other click in the widget', () => {
    widget('gs-max-chip').click();
    widget('gs-hist-keep').click();
    expect(connectViaUSB).not.toHaveBeenCalled();
  });

  it('leaves a Ledger that can use Bluetooth to the USB or Bluetooth question', () => {
    walletState.loggedWallet = { type: 'Ledger', btSupported: true };
    widget('gs-swap-btn').click();
    expect(connectViaUSB).not.toHaveBeenCalled();
  });

  it('opens nothing for any other wallet', () => {
    for (const type of ['Normal', 'Trezor', 'Keystone']) {
      walletState.loggedWallet = { type };
      widget('gs-swap-btn').click();
    }
    walletState.loggedWallet = null;
    widget('gs-swap-btn').click();
    expect(connectViaUSB).not.toHaveBeenCalled();
  });

  it('keeps a failed connect to itself: the signature connects again and reports it', async () => {
    connectViaUSB.mockRejectedValue(new Error('No device selected.'));
    expect(() => widget('gs-swap-btn').click()).not.toThrow();
    await Promise.resolve();
    expect(connectViaUSB).toHaveBeenCalledTimes(1);
  });

  it('names buttons the vendored widget still has', () => {
    const bundle = readFileSync(resolve(cwd(), 'src/vendor/gero-swap/gero-swap.js'), 'utf8');
    for (const name of WIDGET_SIGNING_BUTTONS) expect(bundle).toContain(`class:"${name}"`);
  });
});
