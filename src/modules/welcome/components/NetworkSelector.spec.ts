import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NetworkSelector from './NetworkSelector.vue';
import networks from '@/utils/networks';
import { Blockchain, Network } from '@/models/types';

const flags = vi.hoisted(() => ({ solana: false, solanaMainnet: false, bitcoin: false, bitcoinMainnet: false }));
vi.mock('@/stores/featureFlagsStore', () => ({
  featureFlagsStore: {
    isBitcoinEnabled: () => flags.bitcoin,
    isBitcoinMainnetEnabled: () => flags.bitcoinMainnet,
    isSolanaEnabled: () => flags.solana,
    isSolanaMainnetEnabled: () => flags.solanaMainnet,
  },
}));

const mountSelector = (devMode = false, chain: string = Blockchain.CARDANO, network: string = Network.MAINNET) => mount(NetworkSelector, {
  props: { network: networks.resolveNetwork(chain, network), devMode },
  global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
});

const tileFor = (wrapper: ReturnType<typeof mountSelector>, chain: string) =>
  wrapper.findAll('button.chain-tile').find((tile) => tile.text().startsWith(chain));

const pillFor = (wrapper: ReturnType<typeof mountSelector>, label: string) =>
  wrapper.findAll('button.net-pill').find((pill) => pill.text() === label);

afterEach(() => {
  flags.solana = false;
  flags.solanaMainnet = false;
  flags.bitcoin = false;
  flags.bitcoinMainnet = false;
});

describe('NetworkSelector', () => {
  it('marks a chain that cannot be picked yet with the corner ribbon, read as part of its name', () => {
    const wrapper = mountSelector();
    const bitcoin = tileFor(wrapper, Blockchain.BITCOIN)!;

    expect(bitcoin.attributes('disabled')).toBeDefined();
    const ribbon = bitcoin.find('.chain-tile__ribbon');
    expect(ribbon.text()).toBe('welcome.soon');
    expect(ribbon.attributes('aria-hidden')).toBeUndefined();
    expect(wrapper.findAll('.chain-tile__ribbon')).toHaveLength(wrapper.findAll('button.chain-tile:disabled').length);
  });

  it('shows no Solana tile at all while isSolanaEnabled is off', () => {
    expect(tileFor(mountSelector(), Blockchain.SOLANA)).toBeUndefined();
    expect(tileFor(mountSelector(true), Blockchain.SOLANA)).toBeUndefined();
  });

  it('with isSolanaEnabled on, Solana is pickable in dev mode only (mainnet is not live yet)', () => {
    flags.solana = true;
    expect(tileFor(mountSelector(), Blockchain.SOLANA)?.attributes('disabled')).toBeDefined();
    expect(tileFor(mountSelector(true), Blockchain.SOLANA)?.attributes('disabled')).toBeUndefined();
  });

  it('isSolanaMainnetEnabled makes Solana Mainnet pickable, and the tile opens on Mainnet', async () => {
    flags.solana = true;
    flags.solanaMainnet = true;
    const wrapper = mountSelector();
    const solana = tileFor(wrapper, Blockchain.SOLANA)!;
    expect(solana.attributes('disabled')).toBeUndefined();
    expect(solana.find('.chain-tile__ribbon').exists()).toBe(false);

    await solana.trigger('click');
    const picked = wrapper.emitted('change')?.[0]?.[0] as { blockchain: string; network: string };
    expect(picked).toMatchObject({ blockchain: Blockchain.SOLANA, network: Network.MAINNET });

    const dev = mountSelector(true, Blockchain.SOLANA, Network.DEVNET);
    expect(pillFor(dev, 'Mainnet')?.attributes('disabled')).toBeUndefined();
    expect(pillFor(dev, 'Devnet')?.attributes('disabled')).toBeUndefined();
  });

  it('with isSolanaMainnetEnabled off, Solana Mainnet stays a disabled pill beside Devnet', () => {
    flags.solana = true;
    const dev = mountSelector(true, Blockchain.SOLANA, Network.DEVNET);
    expect(pillFor(dev, 'Mainnet')?.attributes('disabled')).toBeDefined();
    expect(pillFor(dev, 'Devnet')?.attributes('disabled')).toBeUndefined();
  });

  it('isSolanaMainnetEnabled alone shows no Solana tile: isSolanaEnabled is still the master gate', () => {
    flags.solanaMainnet = true;
    expect(tileFor(mountSelector(), Blockchain.SOLANA)).toBeUndefined();
    expect(tileFor(mountSelector(true), Blockchain.SOLANA)).toBeUndefined();
  });

  it('isSolanaMainnetEnabled lifts only Solana Mainnet, never Bitcoin Mainnet', () => {
    flags.solana = true;
    flags.solanaMainnet = true;
    flags.bitcoin = true;
    expect(tileFor(mountSelector(), Blockchain.BITCOIN)?.attributes('disabled')).toBeDefined();
  });

  it('with isBitcoinEnabled on and isBitcoinMainnetEnabled off, Bitcoin is Testnet only', () => {
    flags.bitcoin = true;
    expect(tileFor(mountSelector(), Blockchain.BITCOIN)?.attributes('disabled')).toBeDefined();

    const dev = mountSelector(true, Blockchain.BITCOIN, Network.TESTNET);
    expect(tileFor(dev, Blockchain.BITCOIN)?.attributes('disabled')).toBeUndefined();
    expect(pillFor(dev, 'Mainnet')?.attributes('disabled')).toBeDefined();
    expect(pillFor(dev, 'Testnet')?.attributes('disabled')).toBeUndefined();
  });

  it('isBitcoinMainnetEnabled makes Bitcoin Mainnet pickable, and the tile opens on Mainnet', async () => {
    flags.bitcoin = true;
    flags.bitcoinMainnet = true;
    const wrapper = mountSelector();
    const bitcoin = tileFor(wrapper, Blockchain.BITCOIN)!;
    expect(bitcoin.attributes('disabled')).toBeUndefined();
    expect(bitcoin.find('.chain-tile__ribbon').exists()).toBe(false);

    await bitcoin.trigger('click');
    const picked = wrapper.emitted('change')?.[0]?.[0] as { blockchain: string; network: string };
    expect(picked).toMatchObject({ blockchain: Blockchain.BITCOIN, network: Network.MAINNET });

    const dev = mountSelector(true, Blockchain.BITCOIN, Network.TESTNET);
    expect(pillFor(dev, 'Mainnet')?.attributes('disabled')).toBeUndefined();
  });

  it('isBitcoinMainnetEnabled alone does not open Bitcoin: isBitcoinEnabled is still the master gate', () => {
    flags.bitcoinMainnet = true;
    expect(tileFor(mountSelector(), Blockchain.BITCOIN)?.attributes('disabled')).toBeDefined();
    expect(tileFor(mountSelector(true), Blockchain.BITCOIN)?.attributes('disabled')).toBeDefined();
  });

  it('isBitcoinMainnetEnabled lifts only Bitcoin Mainnet, never another coming-soon network', () => {
    flags.solana = true;
    flags.bitcoin = true;
    flags.bitcoinMainnet = true;
    expect(tileFor(mountSelector(), Blockchain.SOLANA)?.attributes('disabled')).toBeDefined();
  });

  it('labels Midnight Preview read-only in GeroWallet for now, and no other network', () => {
    const preview = mountSelector(true, Blockchain.MIDNIGHT, Network.PREVIEW);
    expect(preview.get('[data-test="network-read-only"]').text()).toBe('midnight.readOnly.label');
    const pills = preview.findAll('button.net-pill');
    const previewPill = pills.find((pill) => pill.text().includes('Preview'))!;
    expect(previewPill.attributes('title')).toBe('midnight.readOnly.label');
    expect(previewPill.attributes('aria-describedby')).toBe('network-read-only-note');
    expect(previewPill.find('.net-pill__read-only').exists()).toBe(true);
    for (const pill of pills.filter((p) => p !== previewPill)) {
      expect(pill.attributes('title')).toBeUndefined();
      expect(pill.find('.net-pill__read-only').exists()).toBe(false);
    }

    for (const [chain, network] of [[Blockchain.MIDNIGHT, Network.PREPROD], [Blockchain.MIDNIGHT, Network.MAINNET], [Blockchain.CARDANO, Network.PREVIEW]]) {
      expect(mountSelector(true, chain, network).find('[data-test="network-read-only"]').exists()).toBe(false);
    }
  });
});
