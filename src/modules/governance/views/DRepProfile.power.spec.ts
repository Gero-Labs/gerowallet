import { mockGlobalProperties } from '@test/helpers/globalProperties';
// The voting power figures on a DRep's page: the snapshot, and what the next epoch changes in it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';

const h = vi.hoisted(() => ({
  id: `drep1${'q'.repeat(20)}`,
  getDRepById: vi.fn(),
  wallet: {
    loggedWallet: { chain: 'Cardano', network: 'Mainnet', stakeAddress: 'stake1uexample' },
    account: { drep_id: null },
    keys: null,
    utxos: null,
  },
  network: { epochParams: null },
  actions: { actions: [] },
}));

vi.mock('@/api/blockchain-api', () => ({ default: { getDRepById: h.getDRepById } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: h.wallet, default: { state: h.wallet } }));
vi.mock('@/stores/networkStore', () => ({
  networkStore: h.network,
  default: { getCurrentEpoch: () => 675, state: h.network },
}));
vi.mock('@/stores/governanceActionsStore', () => ({
  default: { state: h.actions, loadActions: vi.fn(async () => undefined) },
}));
vi.mock('@/modules/governance/composables/useDRepDelegation', async () => {
  const { ref } = await import('vue');
  return {
    useDRepDelegation: () => ({
      selectedDRep: ref(null), tx: ref(null), isDialogOpen: ref(false), building: ref(null),
      delegateToDRep: vi.fn(), closeDialog: vi.fn(),
    }),
  };
});
vi.mock('@/modules/governance/dialogs/DRepDelegateDialog.vue', () => ({ default: { render: () => null } }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), setSuccess: vi.fn() } }));
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useRoute: () => ({ params: { drepId: h.id, id: h.id }, query: {} }),
}));

const $t = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key);
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: $t }) }));

import DRepProfile from './DRepProfile.vue';

let wrapper: VueWrapper | null = null;
afterEach(() => wrapper?.unmount());

let count = 0;

async function page(record: Record<string, unknown>): Promise<VueWrapper> {
  // Records are cached by id for the session: each test reads another DRep.
  h.id = `drep1${'q'.repeat((count += 1))}`;
  h.getDRepById.mockResolvedValue({ drep_id: h.id, registered: true, active: true, votes: [], delegators: [], ...record });
  wrapper = mount(DRepProfile, {
    global: {
      config: { globalProperties: mockGlobalProperties({ $t, $route: { params: { drepId: h.id, id: h.id }, query: {} } }) },
      stubs: { AsOf: true, CopyButton: true, ExplorerLink: true, 'v-icon': true, 'v-avatar': true, 'v-img': true, 'v-btn': true, 'v-skeleton-loader': true, 'v-tooltip': true },
    },
  });
  await vi.waitFor(() => expect(wrapper!.find('.drep-profile__stats').exists()).toBe(true));
  return wrapper;
}

describe('DRep page: voting power', () => {
  it('names the epoch the arriving power counts from', async () => {
    const w = await page({ amount: '0', live_power: '208753000000', live_power_epoch: 675 });
    const line = w.find('.drep-profile__stats .delta-up').text();
    expect(line).toContain('governance.powerChangeFromEpoch');
    expect(line).toMatch(/▲\u00A0₳208\.75K/);
    expect(line).toContain('"epoch":676');
  });

  it('shows leaving power with the down mark and no minus sign', async () => {
    const w = await page({ amount: '9000000', live_power: '2000000', live_power_epoch: 675 });
    expect(w.find('.drep-profile__stats .delta-down').text()).toMatch(/▼\u00A0[^-]*7/);
    expect(w.find('.delta-up').exists()).toBe(false);
  });

  it('shows the snapshot alone when no live figure arrived', async () => {
    const w = await page({ amount: '9000000' });
    expect(w.find('.drep-profile__stats .delta-up, .drep-profile__stats .delta-down').exists()).toBe(false);
  });
});
