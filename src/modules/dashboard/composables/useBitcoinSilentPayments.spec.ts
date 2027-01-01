// Turning silent payment receiving off from the Receive screen.
import { effectScope, nextTick, reactive, ref } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: send } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: reactive({ loggedWallet: { id: 1, chain: Blockchain.BITCOIN, type: WalletType.Normal } }) }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isBtcSilentPaymentsEnabled: () => true } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { Blockchain, WalletType } from '@/models/types';
import { useBitcoinSilentPayments } from './useBitcoinSilentPayments';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
let enabled = true;
let disableOk = true;

beforeEach(() => {
  enabled = true;
  disableOk = true;
  send.mockReset().mockImplementation(async ({ method }: { method: string }) => {
    if (method === 'BITCOIN_SP_DISABLE') {
      if (disableOk) enabled = false;
      return { data: { success: disableOk } };
    }
    return { data: { success: true, result: { offered: true, enabled, address: enabled ? 'tsp1qexample' : undefined, found: 0 } } };
  });
});

describe('useBitcoinSilentPayments turning off', () => {
  it('asks the worker, then shows the address as gone', async () => {
    const sp = effectScope().run(() => useBitcoinSilentPayments(ref(true)))!;
    await settle();
    expect(sp.address.value).toBe('tsp1qexample');
    sp.confirmingOff.value = true;
    await sp.disable();
    expect(send).toHaveBeenCalledWith({ method: 'BITCOIN_SP_DISABLE', data: {} });
    expect(sp.address.value).toBe('');
    expect(sp.confirmingOff.value).toBe(false);
  });

  it('says so when it failed, and keeps the address', async () => {
    disableOk = false;
    const sp = effectScope().run(() => useBitcoinSilentPayments(ref(true)))!;
    await settle();
    sp.confirmingOff.value = true;
    await sp.disable();
    expect(sp.error.value).toBe('receive.silentPayment.disableFailed');
    expect(sp.address.value).toBe('tsp1qexample');
    expect(sp.confirmingOff.value).toBe(true);
  });

  it('forgets a half-made choice when the screen closes', async () => {
    const open = ref(true);
    const sp = effectScope().run(() => useBitcoinSilentPayments(open))!;
    await settle();
    sp.confirmingOff.value = true;
    open.value = false;
    await nextTick();
    expect(sp.confirmingOff.value).toBe(false);
  });
});
