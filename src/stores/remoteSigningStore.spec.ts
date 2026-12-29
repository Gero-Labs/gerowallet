import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: mocks.send } }));

import { remoteSigningStore } from './remoteSigningStore';
import { MessageTypes } from '@/models/MessageTypes';

const PAYLOAD = { v: 1, deviceId: 'd1', pubKey: 'aa', stake: 'stake1', nonce: 'n', exp: 1 };

beforeEach(() => { mocks.send.mockReset(); });

describe('remoteSigningStore.getPairingQr', () => {
  it('returns the payload the worker minted', async () => {
    mocks.send.mockResolvedValue({ data: { success: true, payload: PAYLOAD } });
    await expect(remoteSigningStore.getPairingQr()).resolves.toEqual({ payload: PAYLOAD, refusal: null });
    expect(mocks.send).toHaveBeenCalledWith({ method: MessageTypes.GET_PAIRING_QR, data: undefined });
  });

  it.each(['needs_proof', 'not_registered'] as const)('passes on why the relay would not carry the pairing (%s)', async (refusal) => {
    mocks.send.mockResolvedValue({ data: { success: false, refusal } });
    await expect(remoteSigningStore.getPairingQr()).resolves.toEqual({ payload: null, refusal });
  });

  it('no payload and no reason is the "not ready to pair" case, as before', async () => {
    mocks.send.mockResolvedValue({ data: { success: false } });
    await expect(remoteSigningStore.getPairingQr()).resolves.toEqual({ payload: null, refusal: null });
  });

  it('ignores a reason it does not know, and a lost reply', async () => {
    mocks.send.mockResolvedValue({ data: { success: false, refusal: 'something_else' } });
    await expect(remoteSigningStore.getPairingQr()).resolves.toEqual({ payload: null, refusal: null });
    mocks.send.mockResolvedValue({ data: undefined }); // an MV3 worker recycle mid-round-trip
    await expect(remoteSigningStore.getPairingQr()).resolves.toEqual({ payload: null, refusal: null });
  });
});
