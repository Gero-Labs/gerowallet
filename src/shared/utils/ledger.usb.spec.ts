// Connecting a Ledger over USB: a device Chrome already has permission for opens without the
// device picker, the picker is shown only when there is none, and every failure reaches the
// caller. Before, a failed first open always showed a second picker and then threw anyway,
// even after the user picked the Ledger and it opened, leaving the device open and busy until
// it was unplugged ("Failed to execute 'requestDevice' on 'USB': No device selected").
import { beforeEach, describe, expect, it, vi } from 'vitest';

const webusb = vi.hoisted(() => ({
  isSupported: vi.fn(),
  openConnected: vi.fn(),
  request: vi.fn(),
  create: vi.fn(),
}));
vi.mock('@ledgerhq/hw-transport-webusb', () => ({ default: webusb }));
const ble = vi.hoisted(() => ({ isSupported: vi.fn(), create: vi.fn() }));
vi.mock('@ledgerhq/hw-transport-web-ble', () => ({ default: ble }));
vi.mock('@/plugins/hardwareLoading', () => ({ default: { setText: vi.fn(), setLoading: vi.fn() } }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), fireSuccess: vi.fn() } }));
const usage = vi.hoisted(() => ({ trackError: vi.fn() }));
vi.mock('@/services/usageCounters/trackError', () => usage);

import ledger, { LEDGER_TRANSPORT_SUPERSEDED } from './ledger';
import i18n from '@/plugins/i18n';
import { DeviceStatusError } from '@cardano-foundation/ledgerjs-hw-app-cardano';
import { errors } from '@cardano-sdk/key-management';

type Listener = () => void;

/** A transport that records its `disconnect` listener so a test can unplug it. */
function fakeTransport() {
  const listeners: Listener[] = [];
  return {
    on: vi.fn((event: string, listener: Listener) => {
      if (event === 'disconnect') listeners.push(listener);
    }),
    close: vi.fn().mockResolvedValue(undefined),
    unplug: () => listeners.forEach((listener) => listener()),
  };
}

beforeEach(() => {
  webusb.isSupported.mockReset().mockResolvedValue(true);
  webusb.openConnected.mockReset();
  webusb.request.mockReset();
  webusb.create.mockReset();
  ble.isSupported.mockReset().mockResolvedValue(true);
  ble.create.mockReset();
  ledger.setActiveTransport(null as never, null as never);
});

describe('ledger.connectViaUSB', () => {
  it('opens a Ledger Chrome already has permission for, without the device picker', async () => {
    const transport = fakeTransport();
    webusb.openConnected.mockResolvedValue(transport);

    await expect(ledger.connectViaUSB()).resolves.toBe(transport);
    expect(webusb.request).not.toHaveBeenCalled();
    expect(webusb.create).not.toHaveBeenCalled();
  });

  it('shows the picker only when no Ledger is permitted, and returns the one the user picks', async () => {
    const transport = fakeTransport();
    webusb.openConnected.mockResolvedValue(null);
    webusb.request.mockResolvedValue(transport);

    await expect(ledger.connectViaUSB()).resolves.toBe(transport);
    expect(webusb.request).toHaveBeenCalledTimes(1);
  });

  it('passes on the picker being closed, and keeps no transport', async () => {
    webusb.openConnected.mockResolvedValue(null);
    webusb.request.mockRejectedValue(new DOMException("Failed to execute 'requestDevice' on 'USB': No device selected.", 'NotFoundError'));

    await expect(ledger.connectViaUSB()).rejects.toThrow('No device selected');
    expect(ledger._transport).toBeNull();
  });

  it('passes on an error opening a permitted Ledger without showing the picker', async () => {
    webusb.openConnected.mockRejectedValue(new Error('Unable to claim interface.'));

    await expect(ledger.connectViaUSB()).rejects.toThrow('Unable to claim interface.');
    expect(webusb.request).not.toHaveBeenCalled();
    expect(ledger._transport).toBeNull();
  });

  it('shares a connect in progress, so the click and the signature open one picker', async () => {
    const transport = fakeTransport();
    let pick: (t: unknown) => void = () => {};
    webusb.openConnected.mockResolvedValue(null);
    webusb.request.mockReturnValue(new Promise((resolve) => { pick = resolve; }));

    const onClick = ledger.connectViaUSB();
    const onSign = ledger.connectViaUSB();
    pick(transport);

    await expect(onClick).resolves.toBe(transport);
    await expect(onSign).resolves.toBe(transport);
    expect(webusb.request).toHaveBeenCalledTimes(1);
  });

  it('connects again after a failed connect', async () => {
    const transport = fakeTransport();
    webusb.openConnected.mockResolvedValue(null);
    webusb.request.mockRejectedValueOnce(new Error('No device selected.')).mockResolvedValueOnce(transport);

    await expect(ledger.connectViaUSB()).rejects.toThrow('No device selected.');
    await expect(ledger.connectViaUSB()).resolves.toBe(transport);
  });

  it('reuses the open transport, and opens again once the Ledger is unplugged', async () => {
    const first = fakeTransport();
    const second = fakeTransport();
    webusb.openConnected.mockResolvedValueOnce(first).mockResolvedValueOnce(second);

    await expect(ledger.connectViaUSB()).resolves.toBe(first);
    await expect(ledger.connectViaUSB()).resolves.toBe(first);
    expect(webusb.openConnected).toHaveBeenCalledTimes(1);

    first.unplug();
    await expect(ledger.connectViaUSB()).resolves.toBe(second);
    expect(webusb.openConnected).toHaveBeenCalledTimes(2);
  });

  it('closes the Ledger on release, and the next connect opens it again', async () => {
    const first = fakeTransport();
    const second = fakeTransport();
    webusb.openConnected.mockResolvedValueOnce(first).mockResolvedValueOnce(second);

    await ledger.connectViaUSB();
    await ledger.releaseTransport();
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(ledger._transport).toBeNull();
    await expect(ledger.connectViaUSB()).resolves.toBe(second);
  });

  it('closes an open Bluetooth connection before connecting over USB', async () => {
    const bluetooth = fakeTransport();
    const usb = fakeTransport();
    ledger.setActiveTransport(bluetooth as never, 'WebBLE');
    webusb.openConnected.mockResolvedValue(usb);

    await expect(ledger.connectViaUSB()).resolves.toBe(usb);
    expect(bluetooth.close).toHaveBeenCalledTimes(1);
  });

  it('leaves the connection open while a signature is using the device', async () => {
    const transport = fakeTransport();
    webusb.openConnected.mockResolvedValue(transport);
    let finish: () => void = () => {};
    const signing = ledger.whileInUse(async () => {
      await ledger.connectViaUSB();
      await new Promise<void>((r) => { finish = r; });
    });
    await new Promise((r) => setTimeout(r, 0));

    await ledger.releaseTransport();
    expect(transport.close).not.toHaveBeenCalled();
    expect(ledger._transport).toBe(transport);

    finish();
    await signing;
    await ledger.releaseTransport();
    expect(transport.close).toHaveBeenCalledTimes(1);
  });

  it('closes a Bluetooth connection when a signature switches to USB', async () => {
    const bluetooth = fakeTransport();
    const usb = fakeTransport();
    ledger.setActiveTransport(bluetooth as never, 'WebBLE');
    webusb.openConnected.mockResolvedValue(usb);

    await ledger.whileInUse(() => ledger.connectViaUSB());
    expect(bluetooth.close).toHaveBeenCalledTimes(1);
    expect(ledger._transport).toBe(usb);
  });

  it('frees the connection a caller names only while it is still the open one', async () => {
    const first = fakeTransport();
    const second = fakeTransport();
    webusb.openConnected.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await ledger.connectViaUSB();
    await ledger.closeTransport();
    await ledger.connectViaUSB();

    await ledger.releaseTransport(first as never);
    expect(second.close).not.toHaveBeenCalled();
    expect(ledger._transport).toBe(second);

    await ledger.releaseTransport(second as never);
    expect(second.close).toHaveBeenCalledTimes(1);
  });

  it('shares a Bluetooth connect in progress, so two callers open one link', async () => {
    const transport = fakeTransport();
    let link: (t: unknown) => void = () => {};
    ble.create.mockReturnValue(new Promise((r) => { link = r; }));

    const early = ledger.connectViaBT();
    const signing = ledger.connectViaBT();
    await new Promise((r) => setTimeout(r, 0));
    link(transport);

    await expect(early).resolves.toBe(transport);
    await expect(signing).resolves.toBe(transport);
    expect(ble.create).toHaveBeenCalledTimes(1);
  });

  it('closes a slow Bluetooth connect that lands after a newer USB connection, keeping the USB one', async () => {
    const bluetooth = fakeTransport();
    const usb = fakeTransport();
    let link: (t: unknown) => void = () => {};
    ble.create.mockReturnValue(new Promise((r) => { link = r; }));
    webusb.openConnected.mockResolvedValue(usb);

    const slow = ledger.connectViaBT();
    await new Promise((r) => setTimeout(r, 0));
    await expect(ledger.connectViaUSB()).resolves.toBe(usb); // the retry, over USB
    link(bluetooth);

    await expect(slow).rejects.toThrow(LEDGER_TRANSPORT_SUPERSEDED);
    expect(bluetooth.close).toHaveBeenCalledTimes(1);
    expect(usb.close).not.toHaveBeenCalled();
    expect(ledger._transport).toBe(usb);
  });

  it('closes a USB connect that lands after a newer Bluetooth connection, keeping the Bluetooth one', async () => {
    const bluetooth = fakeTransport();
    const usb = fakeTransport();
    let pick: (t: unknown) => void = () => {};
    webusb.openConnected.mockResolvedValue(null);
    webusb.request.mockReturnValue(new Promise((r) => { pick = r; }));
    ble.create.mockResolvedValue(bluetooth);

    const picker = ledger.connectViaUSB();
    await new Promise((r) => setTimeout(r, 0));
    await expect(ledger.connectViaBT()).resolves.toBe(bluetooth);
    pick(usb);

    await expect(picker).rejects.toThrow(LEDGER_TRANSPORT_SUPERSEDED);
    expect(usb.close).toHaveBeenCalledTimes(1);
    expect(ledger._transport).toBe(bluetooth);
  });

  it('lets only a transport\'s own disconnect clear it', async () => {
    const first = fakeTransport();
    const second = fakeTransport();
    webusb.openConnected.mockResolvedValueOnce(first).mockResolvedValueOnce(second);

    await ledger.connectViaUSB();
    await ledger.releaseTransport();
    await ledger.connectViaUSB();
    first.unplug();
    expect(ledger._transport).toBe(second);
  });
});

describe('ledger.classifyLedgerError', () => {
  it('asks to pick the Ledger again when Chrome would not show its picker without a click', () => {
    const { recognized, message } = ledger.classifyLedgerError(
      new DOMException("Failed to execute 'requestDevice' on 'USB': Must be handling a user gesture to show a permission request.", 'SecurityError'),
    );
    expect(recognized).toBe(true);
    expect(message).toBe(i18n.t('wallet.ledgerPickAgain'));
    expect(message).not.toBe(ledger.classifyLedgerError(new Error('No device selected.')).message);
  });

  // Issue 1432: LedgerKeyAgent and signLedgerTransaction wrap the device's status error, so a
  // rejection reached every signing screen as "Ledger transport failed due to …".
  it('reads a rejection on the device through the SDK’s wrapping, on Cardano app 8 and app 7', () => {
    const rejected = String(i18n.t('wallet.ledgerTransactionRejected'));
    const app8 = new errors.TransportError('Ledger transport failed', new DeviceStatusError(0x6985));
    const app7 = new errors.AuthenticationError('Transaction signing aborted', new DeviceStatusError(0x6e09));
    for (const e of [app8, app7, new DeviceStatusError(0x6985), new Error('outer', { cause: app8 })]) {
      expect(ledger.ledgerDeviceStatus(e)).toBeInstanceOf(DeviceStatusError);
      expect(ledger.classifyLedgerError(e)).toEqual({ message: rejected, recognized: true });
      expect(ledger.ledgerSignErrorText(e, 'fallback')).toBe(rejected);
    }
    const locked = new errors.TransportError('Ledger transport failed', new DeviceStatusError(0x5515));
    expect(ledger.classifyLedgerError(locked).message).toBe(String(i18n.t('wallet.ledgerDeviceLockedError')));
  });

  it('gives the caller’s fallback, never the raw text, for a failure it does not know', () => {
    const unknown = new errors.TransportError('Ledger transport failed', new Error('something at bundle.js:1:2'));
    expect(ledger.ledgerDeviceStatus(unknown)).toBeUndefined();
    expect(ledger.ledgerSignErrorText(unknown, 'fallback')).toBe('fallback');
    expect(ledger.ledgerDeviceStatus(undefined)).toBeUndefined();
  });

  it('keeps its own translated "not supported" messages', () => {
    for (const key of ['wallet.ledgerWebUSBNotSupported', 'wallet.ledgerBluetoothNotSupported']) {
      const text = String(i18n.t(key));
      expect(ledger.classifyLedgerError(new Error(text))).toEqual({ message: text, recognized: true });
    }
  });
});

describe('ledger.countLedgerFailure', () => {
  beforeEach(() => usage.trackError.mockReset());

  it('counts a device refusal and no device, by code only; a rejection on the device is not counted', () => {
    ledger.countLedgerFailure(new errors.TransportError('Ledger transport failed', new DeviceStatusError(0x5515)));
    ledger.countLedgerFailure(new DeviceStatusError(0x6e01));
    ledger.countLedgerFailure(new Error("Failed to execute 'requestDevice' on 'USB': No device selected."));
    ledger.countLedgerFailure(new errors.TransportError('Ledger transport failed', new DeviceStatusError(0x6985)));
    ledger.countLedgerFailure(new DeviceStatusError(0x6e09));
    ledger.countLedgerFailure(new Error('something at bundle.js:1:2'));
    ledger.countLedgerFailure(undefined);
    expect(usage.trackError.mock.calls).toEqual([['hw_refused'], ['hw_refused'], ['hw_not_found']]);
  });

  it('ledgerErrorHandling counts once', () => {
    ledger.ledgerErrorHandling(new DeviceStatusError(0x6a80));
    expect(usage.trackError.mock.calls).toEqual([['hw_refused']]);
  });
});
