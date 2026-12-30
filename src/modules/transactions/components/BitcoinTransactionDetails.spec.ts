import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { nextTick } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { send } = vi.hoisted(() => ({ send: vi.fn(async () => ({ data: { success: true, result: { available: false } } })) }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: send } }));
vi.mock('@/modules/transactions/dialogs/BitcoinSpeedUpDialog.vue', () => ({
  default: { name: 'BitcoinSpeedUpDialog', props: ['modelValue', 'txid'], emits: ['replaced'], template: '<div class="dialog" />' },
}));

const flags = vi.hoisted(() => ({ maintenance: false }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isBitcoinUnderMaintenance: () => flags.maintenance } }));

const OWN = 'bc1qownaddress0000000000000000000000000000';
const OTHER = 'bc1qsomeoneelse000000000000000000000000000';

vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({
  transactions: [],
  loggedWallet: { chain: 'Bitcoin', network: 'Mainnet', baseAddress: 'bc1qownaddress0000000000000000000000000000' },
  keys: null,
  contacts: {},
  config: {},
}) }));
vi.mock('@/chains/bitcoin/bitcoinKeyManager', () => ({
  DEFAULT_BITCOIN_GAP_LIMIT: 20,
  deriveBitcoinAddress: (_xpub: string, _network: string, type: string, chain: number, index: number) => `bc-${type}-${chain}-${index}`,
}));
vi.mock('@/stores/priceStore', () => ({ priceStore: Vue.reactive({ btcUsd: { lastPrice: 100_000 } }) }));
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
    tc: (key: string, count: number) => `${key}#${count}`,
  }),
}));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (n: number) => n, getCurrencySymbol: () => '$' }),
}));

import BitcoinTransactionDetails from './BitcoinTransactionDetails.vue';
import { networkStore } from '@/stores/networkStore';
import { walletStore } from '@/stores/walletStore';

const received = {
  id: 'a'.repeat(64),
  tx_timestamp: Math.floor(Date.now() / 1000) - 600,
  ada: 123_456,
  assets: [],
  pending: false,
  block_height: 900_000,
  fee: 1_410,
  confirmations: 2,
  type: 'receive',
  inputs: [{ address: OTHER, value: 200_000, txid: 'b'.repeat(64), vout: 1 }],
  outputs: [
    { address: OWN, value: 123_456 },
    { address: OTHER, value: 75_134 },
  ],
};

const mountDetails = (transactionInfo: unknown) =>
  mount(BitcoinTransactionDetails, {
    props: { transactionInfo } as never,
    global: {
      config: {
        globalProperties: mockGlobalProperties({
          $t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
        }),
      },
    },
  });

describe('Bitcoin transaction details', () => {
  afterEach(() => {
    walletStore.transactions = [];
    networkStore.tip = null;
  });

  it('shows the amount in BTC with all eight decimals, and its sats', () => {
    const wrapper = mountDetails(received);
    try {
      expect(wrapper.find('.tx-hero__amount-value').text()).toBe('+ 0.00123456 BTC');
      expect(wrapper.find('.tx-hero__amount-value').classes()).toContain('tx-hero__amount-value--in');
      expect(wrapper.find('.tx-hero__amount').text()).toContain('bitcoin.satsValue:{"value":"123,456"}');
    } finally {
      wrapper.unmount();
    }
  });

  it('counts confirmations until the sixth, then says confirmed', async () => {
    walletStore.transactions = [received] as never;
    const wrapper = mountDetails(received);
    try {
      expect(wrapper.find('.tx-status').text()).toContain('bitcoin.confirmationsCount#2');
      expect(wrapper.find('.tx-status').classes()).toContain('tx-status--pending');

      walletStore.transactions = [{ ...received, confirmations: 6 }] as never;
      await nextTick();

      expect(wrapper.find('.tx-status').text()).toContain('transactions.confirmed');
    } finally {
      wrapper.unmount();
    }
  });

  it('counts from the live tip, not from the count stored with the transaction', async () => {
    const wrapper = mountDetails({ ...received, confirmations: 0 });
    try {
      // No tip yet: confirmed, never "0 confirmations"
      expect(wrapper.find('.tx-status').text()).toContain('transactions.confirmed');
      networkStore.tip = { chain: 'BITCOIN', height: 900_002, hash: '', time: 0 };
      await nextTick();
      expect(wrapper.find('.tx-status').text()).toContain('bitcoin.confirmationsCount#3');
      networkStore.tip = { chain: 'BITCOIN', height: 900_016, hash: '', time: 0 };
      await nextTick();
      expect(wrapper.find('.tx-status').text()).toContain('transactions.confirmed');
      expect(wrapper.text()).toContain('17');
    } finally {
      wrapper.unmount();
    }
  });

  it('lists inputs and outputs, and marks the wallet\'s own address', () => {
    const wrapper = mountDetails(received);
    try {
      const rows = wrapper.findAll('.tx-utxo');
      expect(rows).toHaveLength(3);
      expect(rows[1].find('.tx-you').exists()).toBe(true);
      expect(rows[2].find('.tx-you').exists()).toBe(false);
      expect(rows[1].find('.tx-utxo__ada').text()).toBe('0.00123456 BTC');
    } finally {
      wrapper.unmount();
    }
  });

  it('marks a change address of the wallet as its own', async () => {
    const before = walletStore.loggedWallet;
    walletStore.loggedWallet = { ...before, publicKey: 'xpub', addressType: 'segwit' } as never;
    const wrapper = mountDetails({ ...received, type: 'send', outputs: [{ address: OTHER, value: 1 }, { address: 'bc-segwit-1-7', value: 2 }] });
    try {
      await vi.waitFor(() => expect(wrapper.findAll('.tx-utxo')[2].find('.tx-you').exists()).toBe(true), { timeout: 5000 });
      expect(wrapper.findAll('.tx-utxo')[1].find('.tx-you').exists()).toBe(false);
    } finally {
      wrapper.unmount();
      walletStore.loggedWallet = before;
    }
  });

  it('shows a sent amount with a real minus sign', () => {
    const wrapper = mountDetails({ ...received, ada: -50_000, type: 'send' });
    try {
      expect(wrapper.find('.tx-hero__amount-value').text()).toBe('− 0.00050000 BTC');
    } finally {
      wrapper.unmount();
    }
  });

  it('draws the flow diagram in BTC: inputs, outputs and the fee, nothing Cardano-only', () => {
    const wrapper = mountDetails(received);
    try {
      const diagram = wrapper.findComponent({ name: 'TxFlowDiagram' });
      expect(diagram.exists()).toBe(true);
      expect(diagram.props('decimals')).toBe(8);
      expect(diagram.props('currencySuffix')).toBe(' BTC');
      const model = diagram.props('model');
      expect(model.inputs.map((node: { kind: string }) => node.kind)).toEqual(['other']);
      expect(model.outputs.map((node: { kind: string; lovelace: number }) => [node.kind, node.lovelace])).toEqual([
        ['own', 123_456],
        ['other', 75_134],
        ['fee', 1_410],
      ]);
      expect(diagram.find('.tx-flow__unspent').exists()).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });

  describe('Speed up', () => {
    const pendingSend = { ...received, ada: -50_000, type: 'send', pending: true, block_height: undefined, confirmations: 0 };
    const available = (value: boolean) => send.mockResolvedValue({ data: { success: true, result: { available: value } } });

    it('is offered on a pending send the worker can replace, until it is replaced', async () => {
      available(true);
      const wrapper = mountDetails(pendingSend);
      try {
        await flushPromises();
        expect(send).toHaveBeenLastCalledWith({ method: 'BITCOIN_SPEED_UP_QUOTE', data: { txid: pendingSend.id } });
        expect(wrapper.find('[data-test="speed-up"]').exists()).toBe(true);
        wrapper.findComponent({ name: 'BitcoinSpeedUpDialog' }).vm.$emit('replaced', 'c'.repeat(64));
        await nextTick();
        expect(wrapper.find('[data-test="speed-up"]').exists()).toBe(false);
        expect(wrapper.find('.tx-status').text()).toContain('bitcoin.speedUp.replaced');
      } finally {
        wrapper.unmount();
      }
    });

    it('is not offered while Bitcoin is under maintenance', async () => {
      available(true);
      flags.maintenance = true;
      const wrapper = mountDetails(pendingSend);
      try {
        await flushPromises();
        expect(wrapper.find('[data-test="speed-up"]').exists()).toBe(false);
      } finally {
        flags.maintenance = false;
        wrapper.unmount();
      }
    });

    it('is not offered when the worker has no record, nor asked for about anything but a pending send', async () => {
      available(false);
      const wrapper = mountDetails(pendingSend);
      await flushPromises();
      expect(wrapper.find('[data-test="speed-up"]').exists()).toBe(false);
      wrapper.unmount();
      send.mockClear();
      for (const tx of [received, { ...received, pending: true }, { ...pendingSend, pending: false }]) mountDetails(tx).unmount();
      expect(send).not.toHaveBeenCalled();
    });
  });
});
