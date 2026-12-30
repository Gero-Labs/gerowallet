import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({ scanTx: vi.fn(), decode: vi.fn(), message: vi.fn() }));
vi.mock('@/api/cardano-shield-api', () => ({ default: { scanTx: mocks.scanTx } }));
vi.mock('@/api/market-api', () => ({ default: {} }));
vi.mock('@/api/nexus-swap.api', () => ({ nexusSwapApi: { submit: vi.fn() } }));
vi.mock('@/chrome/cardanoJsSdkCbor', () => ({ deserializeCardanoJsSdkTx: mocks.decode }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: mocks.message } }));
vi.mock('@/services/agent/decodeSwapTx', () => ({ toDecodedTx: vi.fn() }));
vi.mock('@/services/agent/swapGuardrail', () => ({ verifySwapTx: vi.fn() }));
vi.mock('@/services/agent/tokenResolver', () => ({ resolveSymbolToAssetId: vi.fn() }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/walletStore', () => ({ walletStore: {
  loggedWallet: { baseAddress: 'own-payment' }, utxos: [],
  keys: { payment: [{ address: 'own-payment' }], change: [{ address: 'own-change' }] },
} }));
vi.mock('@/sidepanel/composables/useAgentSwap', () => ({ createAgentSwap: () => ({
  prepare: async () => {}, error: { value: '' },
  proposal: { value: { status: 'ready', unsignedTxCbor: 'a10080', sellSymbol: 'ADA', buySymbol: 'QA', youReceive: 1n, minOutput: 1n, amountIn: '1' } },
}) }));

import SwapCard from './SwapCard.vue';

async function sign() {
  const view = mount(SwapCard, {
    props: { intent: { type: 'swap', mode: 'amount', amount: '1' } as never },
    global: {
      mocks: { $t: (key: string) => key },
      stubs: { 'v-icon': true, 'v-tooltip': { template: '<div><slot name="activator" :props="{}" /><div class="tooltip"><slot /></div></div>' } },
    },
  });
  await flushPromises();
  await view.get('button').trigger('click');
  await flushPromises();
  return view;
}

describe('assistant swap: the Cardano Shield scan before signing', () => {
  beforeEach(() => {
    mocks.message.mockReset().mockResolvedValue({ data: {} });
    mocks.scanTx.mockReset().mockResolvedValue({ score: 'high', reasons: [{ code: 'receives_nothing' }] });
  });

  it('names the wallet\'s own outputs, and stops at a high risk with its reasons', async () => {
    mocks.decode.mockReturnValue({ body: { outputs: [{ address: 'pool' }, { address: 'own-change' }, { address: 'own-payment' }] } });
    const view = await sign();
    expect(mocks.scanTx.mock.calls[0][0].ownOutputs).toEqual([1, 2]);
    expect(view.get('.tooltip [data-testid="shield-reasons"]').text()).toContain('signTx.reason.receivesNothing');
    expect(mocks.message).not.toHaveBeenCalled();
  });

  it('still scans, and stops at a high risk, when the outputs cannot be read', async () => {
    mocks.decode.mockImplementation(() => { throw new Error('undecodable'); });
    await sign();
    expect(mocks.scanTx).toHaveBeenCalledOnce();
    expect(mocks.scanTx.mock.calls[0][0].ownOutputs).toBeUndefined();
    expect(mocks.message).not.toHaveBeenCalled();
  });
});
