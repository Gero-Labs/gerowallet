// The staking card for a wallet that is not staking yet: what it offers, and when rewards would start.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { networkStore } from '@/stores/networkStore';
import { walletStore } from '@/stores/walletStore';
import StakingStartCard from './StakingStartCard.vue';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const mountCard = (geroPool: boolean) => mount(StakingStartCard, {
  props: { geroPool },
  global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
});

describe('the start card', () => {
  beforeEach(() => {
    Object.assign(walletStore, { loggedWallet: { chain: 'cardano', network: 'preprod' }, account: { controlled_amount: '12480520000', pool_id: null } });
    Object.assign(networkStore, {
      tip: { epoch: 671, epoch_slot: 3 * 86_400, time: Date.now() },
      genesis: { epochlength: 432_000, slotlength: 1 },
      epochParams: { stakeKeyDeposit: 2_000_000 },
    });
  });

  it('offers staking with Gero and choosing a pool, and emits each', async () => {
    const wrapper = mountCard(true);
    await wrapper.get('[data-test="staking-start-gero"]').trigger('click');
    await wrapper.get('[data-test="staking-start-choose"]').trigger('click');
    expect(wrapper.emitted('stake-gero')).toHaveLength(1);
    expect(wrapper.emitted('choose')).toHaveLength(1);
  });

  // Delegating stakes everything under the stake key, locked UTxOs included, not only what is spendable.
  it('shows the stake-level total as what would be staked', () => {
    Object.assign(walletStore.account!, { controlled_amount: '12480520000', controlled_amount_total: '12730520000' });
    const text = mountCard(false).text();
    expect(text).toContain('12.73K');
    expect(text).not.toContain('12.48K');
  });

  it('offers only choosing a pool where there is no Gero pool', () => {
    expect(mountCard(false).find('[data-test="staking-start-gero"]').exists()).toBe(false);
  });

  it('shows a deposit only for a known unregistered stake key', async () => {
    const wrapper = mountCard(false);
    const deposit = () => wrapper.find('[data-test="staking-start-deposit"]').exists();
    expect(deposit()).toBe(false);
    Object.assign(walletStore.account!, { active: false });
    await wrapper.vm.$nextTick();
    expect(deposit()).toBe(true);
    Object.assign(walletStore.account!, { drep_id: 'drep_always_abstain' });
    await wrapper.vm.$nextTick();
    expect(deposit()).toBe(false);
  });

  it('identifies the current step and hides dates without a tip', async () => {
    const wrapper = mountCard(false);
    expect(wrapper.get('[aria-current="step"]').text()).toContain('staking.timelineDelegate');
    Object.assign(networkStore, { tip: null });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('ol').exists()).toBe(false);
    expect(wrapper.text()).toContain('staking.timelineDesc');
  });

  it('says when the first reward would arrive, from the tip', () => {
    expect(mountCard(false).get('[data-test="staking-start-first-reward"]').text()).toBe('staking.firstRewardInDays {"days":17}');
  });
});
