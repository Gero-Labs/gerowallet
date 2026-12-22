// The card My governance shows a wallet whose own DRep is registered: what it is, where the
// wallet's own stake goes, and the way to its profile and its retirement.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { Cardano } from '@cardano-sdk/core';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import blockchainApi from '@/api/blockchain-api';
import { networkStore } from '@/stores/networkStore';
import { walletStore } from '@/stores/walletStore';
import { resetOwnDRepForTests, useOwnDRep } from '@/modules/governance/composables/useOwnDRep';
import us from '@/plugins/i18n/us';
import OwnDRepCard from './OwnDRepCard.vue';

const OWN_HEX = 'ab'.repeat(28);
const OWN_ID = 'drep1ytestkeyhashtestkeyhashtestkeyhashtestkeyhashtestkey';
const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const english = (key: string, params: Record<string, unknown> = {}): string =>
  Object.entries(params).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), (us as Record<string, string>)[key]);

enableAutoUnmount(afterEach);

let lookup: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetOwnDRepForTests();
  walletStore.loggedWallet = { id: 7, chain: 'Cardano', network: 'Preprod', type: 'Normal' } as never;
  walletStore.keys = { drep129: [{ cred: OWN_HEX, address: OWN_ID }], payment: [] } as never;
  walletStore.transactions = [] as never;
  networkStore.epochParams = { dRepInactivityPeriod: 20 } as never;
  lookup = vi.spyOn(blockchainApi, 'getDRepById').mockResolvedValue({
    registered: true, drep_id: OWN_ID, hex: OWN_HEX, amount: '1234000000', delegators: [{}, {}, {}],
    metadata: { meta_json: { body: { givenName: { '@value': 'Gero' } } } }, votes: [],
  } as never);
});
afterEach(() => {
  networkStore.tip = null as never;
  vi.restoreAllMocks();
});

async function mountCard(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  await useOwnDRep().refresh();
  const wrapper = mount(OwnDRepCard, {
    props: { stake: 'own', manageable: true, ...props },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
  await flushPromises();
  return wrapper;
}
const card = (wrapper: VueWrapper) => wrapper.find('[data-test="own-drep-card"]');

describe('OwnDRepCard', () => {
  it('shows a registered DRep by its published name, its ID, and what the directory row carries', async () => {
    const wrapper = await mountCard();
    expect(card(wrapper).text()).toContain('governance.drepRegisteredTitle');
    expect(wrapper.get('[data-test="own-drep-name"]').text()).toBe('Gero');
    expect(wrapper.findComponent({ name: 'CopyButton' }).props('value')).toBe(OWN_ID);
    expect(wrapper.get('[data-test="own-drep-power"]').text()).toContain('1,234');
    expect(wrapper.get('[data-test="own-drep-delegators"]').text()).toContain('3');
  });

  it('renders nothing for a wallet whose DRep is not registered', async () => {
    lookup.mockResolvedValue(null as never);
    expect(card(await mountCard()).exists()).toBe(false);
    lookup.mockResolvedValue({ registered: false, drep_id: OWN_ID } as never);
    resetOwnDRepForTests();
    expect(card(await mountCard()).exists()).toBe(false);
  });

  it('leaves out a figure the row does not carry, instead of showing a zero', async () => {
    lookup.mockResolvedValue({ registered: true, drep_id: OWN_ID } as never);
    const wrapper = await mountCard();
    expect(card(wrapper).exists()).toBe(true);
    expect(wrapper.find('[data-test="own-drep-name"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="own-drep-power"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="own-drep-delegators"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="own-drep-activity"]').exists()).toBe(false);
  });

  it('says how long the DRep stays active when the row and the tip say so', async () => {
    lookup.mockResolvedValue({ registered: true, drep_id: OWN_ID, active: true, expires_epoch_no: 612, votes: [] } as never);
    networkStore.tip = { epoch: 600 } as never;
    const wrapper = await mountCard();
    expect(wrapper.get('[data-test="own-drep-activity"]').text()).toBe(english('governance.activeForEpochs', { n: 12 }));
  });

  it('is shown on the wallet’s own history while the directory has no row, and says the directory lags', async () => {
    lookup.mockResolvedValue(null as never);
    walletStore.transactions = [{
      id: '1'.repeat(64), pending: false, isValid: true, block_height: 10, tx_timestamp: 1,
      body: { certificates: [{
        __typename: Cardano.CertificateType.RegisterDelegateRepresentative,
        dRepCredential: { type: Cardano.CredentialType.KeyHash, hash: OWN_HEX }, anchor: null,
      }] },
    }] as never;
    const wrapper = await mountCard();
    expect(card(wrapper).exists()).toBe(true);
    expect(wrapper.get('[data-test="own-drep-lag"]').text()).toContain('governance.drepDirectoryLag');
    expect(wrapper.find('[data-test="own-drep-name"]').exists()).toBe(false);
  });

  it('says nothing about the stake when it already follows this DRep', async () => {
    const wrapper = await mountCard({ stake: 'own' });
    expect(wrapper.find('[data-test="own-drep-stake"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="own-drep-delegate"]').exists()).toBe(false);
  });

  it('names who the wallet’s own stake follows instead, and offers delegating to its own DRep', async () => {
    const wrapper = await mountCard({ stake: 'other', stakeFollows: 'Some other DRep' });
    expect(wrapper.get('[data-test="own-drep-stake"]').text()).toContain('governance.ownDRepStakeElsewhere {"name":"Some other DRep"}');
    await wrapper.get('[data-test="own-drep-delegate"]').trigger('click');
    expect(wrapper.emitted('delegate')).toEqual([[{ id: OWN_ID, name: 'Gero', hex: OWN_HEX, has_script: false }]]);
  });

  it('says so when the stake follows no DRep at all', async () => {
    const wrapper = await mountCard({ stake: 'none' });
    expect(wrapper.get('[data-test="own-drep-stake"]').text()).toContain('governance.ownDRepStakeUndelegated');
    expect(wrapper.find('[data-test="own-drep-delegate"]').exists()).toBe(true);
  });

  it('leads to Update profile and to Retire, and signs nothing itself', async () => {
    const wrapper = await mountCard();
    await wrapper.get('[data-test="own-drep-update"]').trigger('click');
    await wrapper.get('[data-test="own-drep-retire"]').trigger('click');
    expect(wrapper.emitted('update')).toHaveLength(1);
    expect(wrapper.emitted('manage')).toHaveLength(1);
  });

  it('offers neither when the registration page cannot be reached', async () => {
    const wrapper = await mountCard({ manageable: false });
    expect(card(wrapper).exists()).toBe(true);
    expect(wrapper.find('[data-test="own-drep-update"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="own-drep-retire"]').exists()).toBe(false);
  });
});
