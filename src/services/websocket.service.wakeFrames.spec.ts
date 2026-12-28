import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/midnightStore', () => ({ midnightStore: { chainIdentity: null, lastMidnightTxId: null } }));
vi.mock('@/services/crossDevice/proveProtocol', () => ({ PROVE_MESSAGE_TYPES: [] }));
vi.mock('@/utils/debug', () => ({ debugLog: () => undefined }));

/** A socket the test drives by hand. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.OPEN;
  binaryType = '';
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = FakeSocket.CLOSED;
  }
  deliver(frame: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}
vi.stubGlobal('WebSocket', FakeSocket);

import webSocketService from './websocket.service';

// The relay's two answers to a signing request that reached no live device are control frames,
// not sync data. Each must reach the signing service: a frame missing from the socket's list of
// cross-device types falls into the sync switch's unknown-type branch, and the requester then
// waits out its whole time without knowing the phone could not be woken.
describe('the relay\'s wake answers reach the signing service', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
  });

  afterEach(() => {
    webSocketService.close();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function open() {
    const onSync = vi.fn(async () => undefined);
    const onCrossDeviceMessage = vi.fn();
    webSocketService.connect('CARDANO', 'MAINNET', 'stake1test', 99, {
      onSync, onRollback: vi.fn(async () => undefined), onForceResync: vi.fn(async () => undefined), onCrossDeviceMessage,
    });
    const ws = FakeSocket.instances[FakeSocket.instances.length - 1]!;
    ws.onopen?.();
    return { ws, onSync, onCrossDeviceMessage };
  }

  it.each([
    { type: 'WAKE_PENDING', reqId: 'r1', to: 'phone' },
    { type: 'WAKE_UNAVAILABLE', reqId: 'r1', to: 'phone', reason: 'no_route' },
    { type: 'WAKE_UNAVAILABLE', reqId: 'r1', to: '', reason: 'no_target' },
  ])('hands $type ($reason) to the signing service and to nothing else', (frame) => {
    const { ws, onSync, onCrossDeviceMessage } = open();
    ws.deliver(frame);
    expect(onCrossDeviceMessage).toHaveBeenCalledTimes(1);
    expect(onCrossDeviceMessage).toHaveBeenCalledWith(frame);
    expect(onSync).not.toHaveBeenCalled();
  });
});
