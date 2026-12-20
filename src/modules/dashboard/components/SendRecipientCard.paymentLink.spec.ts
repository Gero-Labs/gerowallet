// The dashboard Send card reads a CIP-13 payment link (#1875): the address, and the amount on the
// card's ADA line. A refused link says why and fills nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, shallowMount } from '@vue/test-utils';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network } from '@/models/types';
import type { SendRecipient } from '@/models/send-flow.types';
import SendRecipientCard from './SendRecipientCard.vue';

vi.mock('@/api/ada-handle.api', () => ({ default: { resolve: vi.fn() } }));

enableAutoUnmount(afterEach);

const MAINNET = 'addr1q8l7hny7x96fadvq8cukyqkcfca5xmkrvfrrkt7hp76v3qvssm7fz9ajmtd58ksljgkyvqu6gl23hlcfgv7um5v0rn8qtnzlfk';
const TESTNET = 'addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp';

interface View { resolveAddress(value: string): void; linkError: string; linkNote: { amount?: string; ignored: string } | null }

function render() {
  const recipient: SendRecipient = {
    id: 'r1', address: '', resolvedAddress: null,
    selectedTokens: [{ ticker: 'ADA', unit: 'lovelace', quantity: '', decimals: 6 }, { ticker: 'HOSKY', unit: 'abc', quantity: '5', decimals: 0 }],
    selectedCollectibles: {}, minAda: 0, adaShortage: 0,
  };
  const wrapper = shallowMount(SendRecipientCard, {
    props: { recipient, index: 0, isExpanded: true, canDelete: false, showHeader: false, availableTokens: [] },
    global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }), warnHandler: () => {} } },
  });
  return { wrapper, view: wrapper.vm as unknown as View };
}

beforeEach(() => {
  walletStore.loggedWallet = { id: 1, chain: Blockchain.CARDANO, network: Network.MAINNET } as never;
});

describe('dashboard Send: payment links (#1875)', () => {
  it('fills the address and the ADA line from a link, and leaves other tokens alone', () => {
    const { wrapper, view } = render();
    view.resolveAddress(`web+cardano:${MAINNET}?amount=12.5&memo=inv-7`);
    const [[sent]] = wrapper.emitted('update:recipient') as [[SendRecipient]];
    expect(sent.address).toBe(MAINNET);
    expect(sent.resolvedAddress).toBe(MAINNET);
    expect(sent.selectedTokens.map(t => t.quantity)).toEqual(['12.5', '5']);
    expect(view.linkNote).toEqual({ amount: '12.5 ADA', ignored: 'memo' });
    expect(view.linkError).toBe('');
  });

  it('refuses a link for another network, says why and emits nothing', () => {
    const { wrapper, view } = render();
    view.resolveAddress(`web+cardano:${TESTNET}?amount=1`);
    expect(view.linkError).toBe('This payment link is for another network.');
    expect(wrapper.emitted('update:recipient')).toBeUndefined();
  });
});
