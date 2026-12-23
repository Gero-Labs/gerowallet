// My governance, for a wallet whose own DRep is registered. "Registered" and "my stake follows my
// own DRep" are two questions: the page used to answer only the second, so a DRep whose stake
// follows someone else was still invited to become a DRep, with no sign of its own DRep at all.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
vi.mock('@/shared/composables/useTranslation', async () => ({ useTranslation: (await import('@test/helpers/translations')).useMockTranslation }));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { ref } from 'vue';
import { Cardano } from '@cardano-sdk/core';

vi.mock('@/shared/composables/useWithdrawal', () => ({
  useWithdrawal: () => ({ withdraw: vi.fn(), withdrawalBlocked: ref(false), closeWithdrawalDialog: vi.fn() }),
}));
const getDRepById = vi.fn();
vi.mock('@/api/blockchain-api', () => ({ default: { getDRepById: (...args: unknown[]) => getDRepById(...args) } }));
vi.mock('@/api/governance-api', () => ({ default: { listProposals: async () => ({ items: [], page: 1, pageSize: 50, total: 0 }) } }));
vi.mock('@/modules/governance/dialogs/WithdrawGateDialog.vue', () => ({ default: { name: 'WithdrawGateDialog', props: ['isOpen'], render: () => null } }));
vi.mock('@/modules/governance/dialogs/RationaleDialog.vue', () => ({ default: { name: 'RationaleDialog', props: ['isOpen', 'url', 'hash', 'subtitle'], render: () => null } }));
vi.mock('@/modules/governance/dialogs/DRepDelegateDialog.vue', () => ({ default: { name: 'DRepDelegateDialog', props: ['isOpen', 'drep', 'tx'], render: () => null } }));
const delegateToDRep = vi.fn(async () => undefined);
vi.mock('@/modules/governance/composables/useDRepDelegation', () => ({
  useDRepDelegation: () => ({
    selectedDRep: ref(undefined), tx: ref(undefined), isDialogOpen: ref(false), building: ref(null),
    delegateToDRep, delegateToPredefined: vi.fn(), closeDialog: vi.fn(),
  }),
}));
const push = vi.fn();
vi.mock('vue-router', () => ({ useRouter: () => ({ push: (...args: unknown[]) => push(...args) }) }));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import MyGovernance from './MyGovernance.vue';
import { walletStore } from '@/stores/walletStore';
import { governanceStore } from '@/stores/governanceStore';
import governanceActionsStore from '@/stores/governanceActionsStore';
import { resetDRepRecords } from '@/shared/composables/useGovernanceHydration';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { resetOwnDRepForTests } from '@/modules/governance/composables/useOwnDRep';

const OWN_HEX = 'ab'.repeat(28);
// A real CIP-129 id of that key: the page tells "my stake follows my own DRep" by the credential in it.
const OWN_ID = Cardano.DRepID.cip129FromCredential({ type: Cardano.CredentialType.KeyHash, hash: OWN_HEX as Cardano.Credential['hash'] });
const OTHER_ID = 'drep1yfrexample';
const $t = (key: string, values?: Record<string, unknown>): string => (values ? `${key}:${JSON.stringify(values)}` : key);

const ownRow = { registered: true, drep_id: OWN_ID, hex: OWN_HEX, amount: '5000000', delegators: [{}], metadata: { meta_json: { body: { givenName: 'Gero' } } }, votes: [] };
const otherRow = { registered: true, drep_id: OTHER_ID, votes: [], metadata: { meta_json: { body: { givenName: 'Someone Else' } } } };
/** The directory, by who is asked about: this wallet's own DRep, or the one its stake follows. */
function directory(own: unknown, delegated: unknown = otherRow): void {
  getDRepById.mockImplementation(async (id: string) => (id === OWN_ID ? own : delegated));
}

function stakeFollows(drepId: string): void {
  walletStore.account = { active: true, pool_id: 'pool1abc', drep_id: drepId, controlled_amount: '23718000000', withdrawable_amount: '0' } as never;
}

let wrapper: VueWrapper | null = null;

function mountPage(): VueWrapper {
  return mount(MyGovernance, { global: { config: { globalProperties: mockGlobalProperties({ $t }) }, stubs: {
    'v-icon': true, 'v-skeleton-loader': true, AsOf: true, CopyButton: true,
    'v-btn': { inheritAttrs: false, template: '<button v-bind="$attrs"><slot /></button>' },
  } } });
}
async function settle(): Promise<void> {
  await flushPromises();
  await flushPromises();
}

beforeEach(() => {
  vi.clearAllMocks();
  resetDRepRecords();
  resetOwnDRepForTests();
  walletStore.loggedWallet = { chain: 'Cardano', network: 'Mainnet', stakeAddress: 'stake1uexample' } as never;
  walletStore.keys = { drep129: [{ cred: OWN_HEX, address: OWN_ID }] } as never;
  walletStore.transactions = [] as never;
  governanceStore.currentDRep = null;
  governanceStore.currentCompensationBps = null;
  governanceActionsStore.reset();
  vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(true);
  vi.spyOn(featureFlagsStore, 'isGovernanceVotingEnabled').mockReturnValue(true);
  stakeFollows(OTHER_ID);
  directory(ownRow);
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  governanceActionsStore.reset();
  vi.restoreAllMocks();
});

const card = () => wrapper!.find('[data-test="own-drep-card"]');
const promo = () => wrapper!.find('.my-governance__promo');

describe('My governance: this wallet’s own DRep', () => {
  it('shows the wallet’s own DRep in place of the invitation, though its stake follows another DRep', async () => {
    wrapper = mountPage();
    await settle();
    expect(card().exists()).toBe(true);
    expect(card().text()).toContain('governance.drepRegisteredTitle');
    expect(card().get('[data-test="own-drep-name"]').text()).toBe('Gero');
    expect(card().get('[data-test="own-drep-delegators"]').text()).toContain('1');
    expect(promo().exists()).toBe(false);
    expect(wrapper.html()).not.toContain('governance.representYourself');
    // And it says where the wallet's own stake goes.
    expect(card().get('[data-test="own-drep-stake"]').text()).toContain('governance.ownDRepStakeElsewhere:{"name":"Someone Else"}');
  });

  it('keeps inviting a wallet that is not a DRep', async () => {
    directory(null);
    wrapper = mountPage();
    await settle();
    expect(card().exists()).toBe(false);
    expect(promo().exists()).toBe(true);
    expect(promo().text()).toContain('navigation.becomeDRep');
  });

  it('invites a retired DRep again', async () => {
    directory({ registered: false, drep_id: OWN_ID });
    wrapper = mountPage();
    await settle();
    expect(card().exists()).toBe(false);
    expect(promo().exists()).toBe(true);
  });

  it('invites nobody while it does not know yet, and falls back to the invitation if it cannot find out', async () => {
    let answer!: (row: unknown) => void;
    getDRepById.mockImplementation((id: string) => (id === OWN_ID ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve(otherRow)));
    wrapper = mountPage();
    await settle();
    expect(card().exists()).toBe(false);
    expect(promo().exists()).toBe(false);
    answer(ownRow);
    await settle();
    expect(card().exists()).toBe(true);
    wrapper.unmount();

    resetOwnDRepForTests();
    getDRepById.mockImplementation(async (id: string) => {
      if (id === OWN_ID) throw new Error('offline');
      return otherRow;
    });
    wrapper = mountPage();
    await settle();
    expect(card().exists()).toBe(false);
    expect(promo().exists()).toBe(true);
  });

  it('is shown on the wallet’s own history while the directory has no row for it yet', async () => {
    directory(null);
    walletStore.transactions = [{
      id: '1'.repeat(64), pending: false, isValid: true, block_height: 10, tx_timestamp: 1,
      body: { certificates: [{
        __typename: Cardano.CertificateType.RegisterDelegateRepresentative,
        dRepCredential: { type: Cardano.CredentialType.KeyHash, hash: OWN_HEX }, anchor: null,
      }] },
    }] as never;
    wrapper = mountPage();
    await settle();
    expect(card().exists()).toBe(true);
    expect(promo().exists()).toBe(false);
    expect(card().find('[data-test="own-drep-lag"]').exists()).toBe(true);
  });

  it.each([
    ['self-represented', OWN_ID],
    ['delegated elsewhere', OTHER_ID],
    ['undelegated', ''],
  ])('opens profile and registration management when %s', async (_, id) => {
    stakeFollows(id);
    wrapper = mountPage();
    await settle();
    await card().get('[data-test="own-drep-update"]').trigger('click');
    expect(push).toHaveBeenLastCalledWith({ name: 'governanceRegister', query: { update: '1' } });
    await card().get('[data-test="own-drep-retire"]').trigger('click');
    expect(push).toHaveBeenLastCalledWith({ name: 'governanceRegister' });
  });

  it.each([
    { registered: true, voting: true },
    { registered: true, voting: false },
    { registered: false, voting: true },
  ])('gates management after a delegated DRep lookup error (registered $registered, voting $voting)', async ({ registered, voting }) => {
    vi.spyOn(featureFlagsStore, 'isGovernanceVotingEnabled').mockReturnValue(voting);
    getDRepById.mockImplementation(async (id: string) => {
      if (id === OWN_ID) return registered ? ownRow : null;
      throw new Error('offline');
    });
    wrapper = mountPage();
    await settle();
    expect(wrapper.text()).toContain('governance.drepLookupFailed');
    const manage = wrapper.find('[data-test="manage-registration"]');
    expect(manage.exists()).toBe(registered && voting);
    if (registered && voting) {
      await manage.trigger('click');
      expect(push).toHaveBeenLastCalledWith({ name: 'governanceRegister' });
    }
  });

  it('delegates the wallet’s own stake to its own DRep through the page’s delegation', async () => {
    wrapper = mountPage();
    await settle();
    await card().get('[data-test="own-drep-delegate"]').trigger('click');
    expect(delegateToDRep).toHaveBeenCalledWith({ id: OWN_ID, name: 'Gero', hex: OWN_HEX, has_script: false });
  });

  it('offers no delegation when the stake already follows the wallet’s own DRep', async () => {
    stakeFollows(OWN_ID);
    directory(ownRow, ownRow);
    wrapper = mountPage();
    await settle();
    expect(card().exists()).toBe(true);
    expect(wrapper.get('[data-test="drep-delegators"]').text()).toContain('1');
    expect(card().find('[data-test="own-drep-delegators"]').exists()).toBe(false);
    expect(card().find('[data-test="own-drep-power"]').exists()).toBe(false);
    expect(wrapper.get('.my-governance__manage').element.children).toHaveLength(1);
    expect(card().find('[data-test="own-drep-delegate"]').exists()).toBe(false);
    expect(card().find('[data-test="own-drep-stake"]').exists()).toBe(false);
  });

  it('shows the card without its actions while the registration page is switched off', async () => {
    vi.spyOn(featureFlagsStore, 'isGovernanceVotingEnabled').mockReturnValue(false);
    wrapper = mountPage();
    await settle();
    expect(card().exists()).toBe(true);
    expect(card().find('[data-test="own-drep-update"]').exists()).toBe(false);
    expect(promo().exists()).toBe(false);
  });
});
