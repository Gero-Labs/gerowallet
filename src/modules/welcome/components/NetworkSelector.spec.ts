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

const mountSelector = (chain: string = Blockchain.CARDANO, network: string = Network.MAINNET) => mount(NetworkSelector, {
  props: { network: networks.resolveNetwork(chain, network) },
  global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
});

const tileFor = (wrapper: ReturnType<typeof mountSelector>, chain: string) =>
  wrapper.findAll('button.chain-tile').find((tile) => tile.text().startsWith(chain));

const pillFor = (wrapper: ReturnType<typeof mountSelector>, label: string) =>
  wrapper.findAll('button.net-pill').find((pill) => pill.text() === label);

/** The Mainnet or Testnet side of the switch that is always shown. */
const kindFor = (wrapper: ReturnType<typeof mountSelector>, kind: 'mainnet' | 'testnet') => wrapper.get(`[data-test="network-${kind}"]`);
/** The selector on a testnet, which is where a chain without a live mainnet opens. */
const onTestnet = () => mountSelector(Blockchain.CARDANO, Network.PREPROD);
const picked = (wrapper: ReturnType<typeof mountSelector>) => wrapper.emitted('change')?.at(-1)?.[0] as { blockchain: string; network: string } | undefined;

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
    expect(tileFor(onTestnet(), Blockchain.SOLANA)).toBeUndefined();
  });

  it('with isSolanaEnabled on, Solana is pickable on Testnet only (mainnet is not live yet)', async () => {
    flags.solana = true;
    expect(tileFor(mountSelector(), Blockchain.SOLANA)?.attributes('disabled')).toBeDefined();
    const testnet = onTestnet();
    expect(tileFor(testnet, Blockchain.SOLANA)?.attributes('disabled')).toBeUndefined();
    await tileFor(testnet, Blockchain.SOLANA)!.trigger('click');
    expect(picked(testnet)).toMatchObject({ blockchain: Blockchain.SOLANA, network: Network.DEVNET });
  });

  it('isSolanaMainnetEnabled makes Solana Mainnet pickable, and the tile opens on Mainnet', async () => {
    flags.solana = true;
    flags.solanaMainnet = true;
    const wrapper = mountSelector();
    const solana = tileFor(wrapper, Blockchain.SOLANA)!;
    expect(solana.attributes('disabled')).toBeUndefined();
    expect(solana.find('.chain-tile__ribbon').exists()).toBe(false);

    await solana.trigger('click');
    expect(picked(wrapper)).toMatchObject({ blockchain: Blockchain.SOLANA, network: Network.MAINNET });

    const devnet = mountSelector(Blockchain.SOLANA, Network.DEVNET);
    expect(devnet.get('.net-single').text()).toBe('Devnet');
    await kindFor(devnet, 'mainnet').trigger('click');
    expect(picked(devnet)).toMatchObject({ blockchain: Blockchain.SOLANA, network: Network.MAINNET });
  });

  it('with isSolanaMainnetEnabled off, Mainnet never picks Solana Mainnet: it goes to the default network', async () => {
    flags.solana = true;
    const devnet = mountSelector(Blockchain.SOLANA, Network.DEVNET);
    expect(devnet.get('.net-single').text()).toBe('Devnet');
    await kindFor(devnet, 'mainnet').trigger('click');
    expect(picked(devnet)).toMatchObject({ blockchain: Blockchain.CARDANO, network: Network.MAINNET });
  });

  it('isSolanaMainnetEnabled alone shows no Solana tile: isSolanaEnabled is still the master gate', () => {
    flags.solanaMainnet = true;
    expect(tileFor(mountSelector(), Blockchain.SOLANA)).toBeUndefined();
    expect(tileFor(onTestnet(), Blockchain.SOLANA)).toBeUndefined();
  });

  it('isSolanaMainnetEnabled lifts only Solana Mainnet, never Bitcoin Mainnet', () => {
    flags.solana = true;
    flags.solanaMainnet = true;
    flags.bitcoin = true;
    expect(tileFor(mountSelector(), Blockchain.BITCOIN)?.attributes('disabled')).toBeDefined();
  });

  it('with isBitcoinEnabled on and isBitcoinMainnetEnabled off, Bitcoin is Testnet only', async () => {
    flags.bitcoin = true;
    expect(tileFor(mountSelector(), Blockchain.BITCOIN)?.attributes('disabled')).toBeDefined();

    const testnet = mountSelector(Blockchain.BITCOIN, Network.TESTNET);
    expect(tileFor(testnet, Blockchain.BITCOIN)?.attributes('disabled')).toBeUndefined();
    expect(kindFor(testnet, 'testnet').attributes('disabled')).toBeUndefined();
    await kindFor(testnet, 'mainnet').trigger('click');
    expect(picked(testnet)).toMatchObject({ blockchain: Blockchain.CARDANO, network: Network.MAINNET });
  });

  it('isBitcoinMainnetEnabled makes Bitcoin Mainnet pickable, and the tile opens on Mainnet', async () => {
    flags.bitcoin = true;
    flags.bitcoinMainnet = true;
    const wrapper = mountSelector();
    const bitcoin = tileFor(wrapper, Blockchain.BITCOIN)!;
    expect(bitcoin.attributes('disabled')).toBeUndefined();
    expect(bitcoin.find('.chain-tile__ribbon').exists()).toBe(false);

    await bitcoin.trigger('click');
    expect(picked(wrapper)).toMatchObject({ blockchain: Blockchain.BITCOIN, network: Network.MAINNET });

    const testnet = mountSelector(Blockchain.BITCOIN, Network.TESTNET);
    await kindFor(testnet, 'mainnet').trigger('click');
    expect(picked(testnet)).toMatchObject({ blockchain: Blockchain.BITCOIN, network: Network.MAINNET });
  });

  it('isBitcoinMainnetEnabled alone does not open Bitcoin: isBitcoinEnabled is still the master gate', () => {
    flags.bitcoinMainnet = true;
    expect(tileFor(mountSelector(), Blockchain.BITCOIN)?.attributes('disabled')).toBeDefined();
    expect(tileFor(onTestnet(), Blockchain.BITCOIN)?.attributes('disabled')).toBeDefined();
  });

  it('isBitcoinMainnetEnabled lifts only Bitcoin Mainnet, never another coming-soon network', () => {
    flags.solana = true;
    flags.bitcoin = true;
    flags.bitcoinMainnet = true;
    expect(tileFor(mountSelector(), Blockchain.SOLANA)?.attributes('disabled')).toBeDefined();
  });

  it('labels Midnight Preview read-only in GeroWallet for now, and no other network', () => {
    const note = (wrapper: ReturnType<typeof mountSelector>) => wrapper.get('[data-test="network-note"]').text();
    const preview = mountSelector(Blockchain.MIDNIGHT, Network.PREVIEW);
    expect(note(preview)).toBe('midnight.readOnly.label');
    const pills = preview.findAll('button.net-pill');
    // The testnet that works comes first.
    expect(pills.map((pill) => pill.text())).toEqual(['Preprod', 'Preview']);
    const previewPill = pills.find((pill) => pill.text().includes('Preview'))!;
    expect(previewPill.attributes('title')).toBe('midnight.readOnly.label');
    expect(previewPill.find('.net-pill__read-only').exists()).toBe(true);
    for (const pill of pills.filter((p) => p !== previewPill)) {
      expect(pill.attributes('title')).toBeUndefined();
      expect(pill.find('.net-pill__read-only').exists()).toBe(false);
    }

    for (const [chain, network] of [[Blockchain.MIDNIGHT, Network.PREPROD], [Blockchain.MIDNIGHT, Network.MAINNET], [Blockchain.CARDANO, Network.PREVIEW]]) {
      expect(note(mountSelector(chain, network))).not.toBe('midnight.readOnly.label');
    }
  });

  it('shows Mainnet and Testnet from the start, and one click lands on a testnet with the others beside it', async () => {
    const wrapper = mountSelector();
    expect(kindFor(wrapper, 'mainnet').attributes('aria-checked')).toBe('true');
    expect(wrapper.findAll('button.net-pill')).toHaveLength(0);

    await kindFor(wrapper, 'testnet').trigger('click');
    expect(picked(wrapper)).toMatchObject({ blockchain: Blockchain.CARDANO, network: Network.PREPROD });
    await wrapper.setProps({ network: networks.resolveNetwork(Blockchain.CARDANO, Network.PREPROD) });
    expect(wrapper.findAll('button.net-pill').map((pill) => pill.text())).toEqual(['Preprod', 'Preview']);
    expect(pillFor(wrapper, 'Preprod')?.attributes('aria-pressed')).toBe('true');

    await pillFor(wrapper, 'Preview')!.trigger('click');
    expect(picked(wrapper)).toMatchObject({ blockchain: Blockchain.CARDANO, network: Network.PREVIEW });
  });

  it('says what the chosen network is for, and always says something', () => {
    const note = (chain: string, network: string) => mountSelector(chain, network).get('[data-test="network-note"]').text();
    expect(note(Blockchain.CARDANO, Network.MAINNET)).toBe('welcome.networkNoteMainnet');
    expect(note(Blockchain.CARDANO, Network.PREPROD)).toBe('welcome.networkNotePreprod');
    expect(note(Blockchain.CARDANO, Network.PREVIEW)).toBe('welcome.networkNotePreview');
    expect(note(Blockchain.MIDNIGHT, Network.PREPROD)).toBe('welcome.networkNoteTestnet');
  });

  it('keeps the testnet by name across chains and a look at Mainnet, but never opens on a read-only one', async () => {
    const wrapper = mountSelector(Blockchain.CARDANO, Network.PREVIEW);
    // Midnight Preview is read-only for now, so Midnight opens on the one that works.
    await tileFor(wrapper, Blockchain.MIDNIGHT)!.trigger('click');
    expect(picked(wrapper)).toMatchObject({ blockchain: Blockchain.MIDNIGHT, network: Network.PREPROD });

    await wrapper.setProps({ network: networks.resolveNetwork(Blockchain.CARDANO, Network.MAINNET) });
    await kindFor(wrapper, 'testnet').trigger('click');
    expect(picked(wrapper)).toMatchObject({ blockchain: Blockchain.CARDANO, network: Network.PREVIEW });
  });
});
