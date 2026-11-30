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
vi.mock('@/plugins/hardwareLoading', () => ({ default: { setText: vi.fn(), setLoading: vi.fn() } }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), fireSuccess: vi.fn() } }));

import ledger from './ledger';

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
  it('reads a device picker Chrome would not show without a click as no device, to try again', () => {
    const { recognized, message } = ledger.classifyLedgerError(
      new DOMException("Failed to execute 'requestDevice' on 'USB': Must be handling a user gesture to show a permission request.", 'SecurityError'),
    );
    expect(recognized).toBe(true);
    expect(message).toBe(ledger.classifyLedgerError(new Error('No device selected.')).message);
  });
});
