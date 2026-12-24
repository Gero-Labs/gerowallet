// The dashboard's Earn page: the Staking card's Withdraw runs the staking page's own withdrawal here.
import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

const spies = vi.hoisted(() => ({ withdraw: vi.fn(), close: vi.fn(), push: vi.fn(), state: {} as Record<string, unknown> }));
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: spies.push, replace: vi.fn() }) }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: { chain: 'Cardano', network: 'Mainnet' } } }));
vi.mock('./earnAvailability', () => ({
  dripDropzAvailable: () => false, fluidLendingAvailable: () => false, geroDropsAvailable: () => false, realFiAvailable: () => false,
}));
vi.mock('@/shared/composables/useWithdrawal', () => ({ useWithdrawal: () => spies.state }));
const stub = vi.hoisted(() => (name: string, props: string[] = [], emits: string[] = []) => ({ default: { name, props, emits, template: '<div />' } }));
vi.mock('./EarnHub.vue', () => stub('EarnHub', ['withdrawing'], ['open', 'navigate', 'withdraw']));
vi.mock('./EarnBackButton.vue', () => stub('EarnBackButton'));
vi.mock('@/modules/realfi/RealFi.vue', () => stub('RealFi'));
vi.mock('@/modules/fluidLending/FluidLending.vue', () => stub('FluidLending'));
vi.mock('@/modules/dripdropz/DripDropz.vue', () => stub('DripDropz'));
vi.mock('@/modules/drops/GeroDrops.vue', () => stub('GeroDrops'));
vi.mock('@/modules/governance/dialogs/WithdrawGateDialog.vue', () => stub('WithdrawGateDialog', ['isOpen'], ['close']));
vi.mock('@/modules/staking/dialogs/WithdrawalDialog.vue', () => stub('WithdrawalDialog', ['isOpen', 'tx'], ['close']));

import Earn from './Earn.vue';

const mountPage = () => mount(Earn, { global: { stubs: { 'v-row': { template: '<div><slot /></div>' }, 'v-col': { template: '<div><slot /></div>' } } } });

describe('Earn page', () => {
  beforeEach(() => {
    spies.withdraw.mockReset();
    spies.close.mockReset();
    spies.state = {
      txData: ref(null), withdrawalDialog: ref(false), withdrawalBlocked: ref(false), skipCompensation: ref(false), compensationInfo: ref(null),
      withdraw: spies.withdraw, closeWithdrawalDialog: spies.close,
    };
  });

  it('prepares one withdrawal at a time and opens its dialog', async () => {
    let built = () => {};
    spies.withdraw.mockReturnValue(new Promise<void>((resolve) => { built = resolve; }));
    const page = mountPage();
    const hub = page.getComponent({ name: 'EarnHub' });
    hub.vm.$emit('withdraw');
    hub.vm.$emit('withdraw');
    await nextTick();
    expect(spies.withdraw).toHaveBeenCalledTimes(1);
    expect(hub.props('withdrawing')).toBe(true);
    const tx = { id: 'tx' };
    (spies.state['txData'] as { value: unknown }).value = tx;
    (spies.state['withdrawalDialog'] as { value: boolean }).value = true;
    built();
    await vi.waitFor(() => expect(hub.props('withdrawing')).toBe(false));
    const dialog = page.getComponent({ name: 'WithdrawalDialog' });
    expect(dialog.props()).toMatchObject({ isOpen: true, tx });
    expect(spies.push).not.toHaveBeenCalled();
    dialog.vm.$emit('close');
    expect(spies.close).toHaveBeenCalledTimes(1);
  });

  it('shows the vote delegate dialog instead when Cardano would refuse the withdrawal', () => {
    (spies.state['withdrawalDialog'] as { value: boolean }).value = true;
    (spies.state['withdrawalBlocked'] as { value: boolean }).value = true;
    const page = mountPage();
    expect(page.getComponent({ name: 'WithdrawGateDialog' }).props('isOpen')).toBe(true);
    expect(page.getComponent({ name: 'WithdrawalDialog' }).props('isOpen')).toBe(false);
  });
});
