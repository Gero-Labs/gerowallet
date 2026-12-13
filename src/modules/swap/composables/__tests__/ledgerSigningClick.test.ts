// A USB Ledger is opened on the widget click that starts a signature (Swap, Cancel order), so
// Chrome can still show its device picker: by the time the order is built and checked, the
// click is too old for it. The signature takes that click's outcome instead of asking again,
// and a connection no signature takes is closed.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process, { cwd } from 'node:process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { walletState, connectViaUSB, releaseTransport } = vi.hoisted(() => ({
  walletState: { loggedWallet: null as Record<string, unknown> | null },
  connectViaUSB: vi.fn(),
  releaseTransport: vi.fn(),
}));
vi.mock('@/stores/walletStore', () => ({ walletStore: walletState }));
vi.mock('@/shared/utils/ledger', () => ({
  default: {
    connectViaUSB: (...a: unknown[]) => connectViaUSB(...a),
    releaseTransport: (...a: unknown[]) => releaseTransport(...a),
    countLedgerFailure: () => undefined,
    classifyLedgerError: (e: { message?: string }) =>
      e?.message?.includes('No device selected')
        ? { message: 'No Ledger device found.', recognized: true }
        : { message: e?.message ?? '', recognized: false },
  },
}));
vi.mock('@/plugins/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('@/shared/utils/trezorDispatch', () => ({ dispatchTrezor: vi.fn() }));
vi.mock('@/shared/utils/keystone', () => ({ createKeystoneSignRequest: vi.fn(), keystoneTxWitnessSet: vi.fn() }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { state: { flags: {} } } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));

import { UNCLAIMED_MS, WIDGET_SIGNING_BUTTONS, createLedgerSigningClick } from '../ledgerSigningClick';
import { DeviceConnectError } from '@/shared/composables/useHardwareTxSigner';

type Controller = ReturnType<typeof createLedgerSigningClick>;

/** The widget: a host element whose buttons live in an open shadow root, as `<gero-swap>`'s do. */
function widget(controller: Controller, buttonClass: string) {
  const host = document.createElement('div');
  const button = document.createElement('button');
  button.className = buttonClass;
  host.attachShadow({ mode: 'open' }).appendChild(button);
  document.body.appendChild(host);
  host.addEventListener('click', controller.onClick, true);
  return { click: () => button.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true })) };
}

beforeEach(() => {
  document.body.replaceChildren();
  connectViaUSB.mockReset().mockResolvedValue({});
  releaseTransport.mockReset().mockResolvedValue(undefined);
  walletState.loggedWallet = { type: 'Ledger', btSupported: false };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createLedgerSigningClick', () => {
  it.each(WIDGET_SIGNING_BUTTONS)('opens a USB Ledger on the %s click and hands the signature its outcome', async (name) => {
    const controller = createLedgerSigningClick();
    widget(controller, name).click();
    expect(connectViaUSB).toHaveBeenCalledTimes(1);
    await expect(controller.take()).resolves.toBeNull();
    expect(controller.take()).toBeNull(); // taken once
  });

  it('opens nothing on any other click in the widget', () => {
    const controller = createLedgerSigningClick();
    widget(controller, 'gs-max-chip').click();
    widget(controller, 'gs-hist-keep').click();
    expect(connectViaUSB).not.toHaveBeenCalled();
    expect(controller.take()).toBeNull();
  });

  it('leaves a Ledger that can use Bluetooth to the USB or Bluetooth question', () => {
    walletState.loggedWallet = { type: 'Ledger', btSupported: true };
    const controller = createLedgerSigningClick();
    widget(controller, 'gs-swap-btn').click();
    expect(connectViaUSB).not.toHaveBeenCalled();
  });

  it('opens nothing for any other wallet', () => {
    const controller = createLedgerSigningClick();
    for (const type of ['Normal', 'Trezor', 'Keystone']) {
      walletState.loggedWallet = { type };
      widget(controller, 'gs-swap-btn').click();
    }
    walletState.loggedWallet = null;
    widget(controller, 'gs-swap-btn').click();
    expect(connectViaUSB).not.toHaveBeenCalled();
  });

  it('hands a closed picker to the signature as a message to act on, with no unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      connectViaUSB.mockRejectedValue(new DOMException("Failed to execute 'requestDevice' on 'USB': No device selected.", 'NotFoundError'));
      const controller = createLedgerSigningClick();
      widget(controller, 'gs-swap-btn').click();
      await new Promise((r) => setTimeout(r, 0));
      expect(unhandled).not.toHaveBeenCalled();

      const failed = await controller.take();
      expect(failed).toBeInstanceOf(DeviceConnectError);
      expect(failed?.message).toBe('No Ledger device found.');
      expect(connectViaUSB).toHaveBeenCalledTimes(1); // the signature does not ask again
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('never shows a raw transport error', async () => {
    connectViaUSB.mockRejectedValue(new Error('at chrome-extension://abc/assets/index.js:1:2'));
    const controller = createLedgerSigningClick();
    widget(controller, 'gs-swap-btn').click();
    expect((await controller.take())?.message).toBe('wallet.ledgerConnectionError');
  });

  it('closes the Ledger when no signature takes it in time', async () => {
    vi.useFakeTimers();
    const controller = createLedgerSigningClick();
    widget(controller, 'gs-swap-btn').click();
    await vi.advanceTimersByTimeAsync(UNCLAIMED_MS);
    expect(releaseTransport).toHaveBeenCalledTimes(1);
    expect(controller.take()).toBeNull();
  });

  it('keeps the Ledger a signature took', async () => {
    vi.useFakeTimers();
    const controller = createLedgerSigningClick();
    widget(controller, 'gs-swap-btn').click();
    await controller.take();
    await vi.advanceTimersByTimeAsync(UNCLAIMED_MS);
    controller.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(releaseTransport).not.toHaveBeenCalled();
  });

  it('closes an untaken Ledger when the widget goes away, after a picker still open is answered', async () => {
    const picked = { id: 'picked' };
    let pick: () => void = () => {};
    connectViaUSB.mockReturnValue(new Promise((r) => { pick = () => r(picked); }));
    const controller = createLedgerSigningClick();
    widget(controller, 'gs-swap-btn').click();
    controller.release();
    await Promise.resolve();
    expect(releaseTransport).not.toHaveBeenCalled();
    pick();
    await new Promise((r) => setTimeout(r, 0));
    expect(releaseTransport).toHaveBeenCalledWith(picked);
  });

  it('frees only the connection its own click opened, never a newer click\'s', async () => {
    const first = { id: 'first' };
    const second = { id: 'second' };
    let pickFirst: () => void = () => {};
    connectViaUSB
      .mockReturnValueOnce(new Promise((r) => { pickFirst = () => r(first); }))
      .mockResolvedValueOnce(second);
    const controller = createLedgerSigningClick();
    const button = widget(controller, 'gs-swap-btn');
    button.click();
    controller.release(); // the first click's swap failed while its picker was still open
    button.click(); // a new click, a new connection
    pickFirst();
    await new Promise((r) => setTimeout(r, 0));
    expect(releaseTransport).toHaveBeenCalledTimes(1);
    expect(releaseTransport).toHaveBeenCalledWith(first);
    await expect(controller.take()).resolves.toBeNull();
  });

  it('does not close anything after a failed connect', async () => {
    connectViaUSB.mockRejectedValue(new Error('No device selected.'));
    const controller = createLedgerSigningClick();
    widget(controller, 'gs-swap-btn').click();
    controller.release();
    await new Promise((r) => setTimeout(r, 0));
    expect(releaseTransport).not.toHaveBeenCalled();
  });

  it('names buttons the vendored widget still has', () => {
    const bundle = readFileSync(resolve(cwd(), 'src/vendor/gero-swap/gero-swap.js'), 'utf8');
    for (const name of WIDGET_SIGNING_BUTTONS) expect(bundle).toContain(`class:"${name}"`);
  });
});
