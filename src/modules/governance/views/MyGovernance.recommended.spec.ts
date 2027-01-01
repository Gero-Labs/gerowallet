// My governance, for a wallet that has not chosen a DRep yet: Gero's own DRep is suggested inside
// the "Delegate to a DRep" choice. What is held here is that it stays a suggestion: it is labelled
// as Gero's, nothing is chosen for the user, every other choice is still on the screen at the same
// weight, and it is gone the moment it should not be shown.
//
// The rule itself (which wallet, which DRep, when) is the real `useRecommendedDRep`, fed from a
// mocked directory read; only what signs or routes is mocked, as in MyGovernance.spec.ts.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
vi.mock('@/shared/composables/useTranslation', async () => ({ useTranslation: (await import('@test/helpers/translations')).useMockTranslation }));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import * as Vue from 'vue';
import { ref } from 'vue';

const h = vi.hoisted(() => ({
  getDRepById: vi.fn(),
  delegateToDRep: vi.fn(),
  delegateToPredefined: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@/shared/composables/useWithdrawal', () => ({
  useWithdrawal: () => ({ withdraw: vi.fn(), withdrawalBlocked: ref(false), closeWithdrawalDialog: vi.fn() }),
}));
vi.mock('@/api/blockchain-api', () => ({ default: { getDRepById: (...args: unknown[]) => h.getDRepById(...args) } }));
vi.mock('@/api/governance-api', () => ({
  default: { listProposals: async () => ({ items: [], page: 1, pageSize: 50, total: 0 }) },
}));
vi.mock('@/modules/governance/dialogs/WithdrawGateDialog.vue', () => ({
  default: { name: 'WithdrawGateDialog', props: ['isOpen'], render: () => null },
}));
vi.mock('@/modules/governance/dialogs/RationaleDialog.vue', () => ({
  default: { name: 'RationaleDialog', props: ['isOpen', 'url', 'hash', 'subtitle'], render: () => null },
}));
vi.mock('@/modules/governance/dialogs/DRepDelegateDialog.vue', () => ({
  default: { name: 'DRepDelegateDialog', props: ['isOpen', 'drep', 'tx'], render: () => null },
}));
vi.mock('@/modules/governance/composables/useDRepDelegation', async () => {
  const vue = await import('vue');
  return {
    useDRepDelegation: () => ({
      selectedDRep: vue.ref(null),
      tx: vue.ref(null),
      isDialogOpen: vue.ref(false),
      building: vue.ref(null),
      delegateToDRep: (...args: unknown[]) => h.delegateToDRep(...args),
      delegateToPredefined: (...args: unknown[]) => h.delegateToPredefined(...args),
      closeDialog: vi.fn(),
    }),
  };
});
vi.mock('vue-router', () => ({ useRouter: () => ({ push: (...args: unknown[]) => h.push(...args) }) }));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import MyGovernance from './MyGovernance.vue';
import { dismissToast, toastMessages } from '@/plugins/snackbar';
import { walletStore } from '@/stores/walletStore';
import { governanceStore } from '@/stores/governanceStore';
import governanceActionsStore from '@/stores/governanceActionsStore';
import { resetDRepRecords } from '@/shared/composables/useGovernanceHydration';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { parseDRepId } from '@/shared/utils/drepId';
import { RECOMMENDED_DREP_MAINNET } from '@/utils/recommendedDRep';
import { resetRecommendedDRepForTests } from '@/modules/governance/composables/useRecommendedDRep';

const HEX = parseDRepId(RECOMMENDED_DREP_MAINNET)!.credentialHex;

function gero(over: Record<string, unknown> = {}) {
  return {
    drep_id: RECOMMENDED_DREP_MAINNET,
    hex: HEX,
    has_script: false,
    registered: true,
    active: true,
    amount: '0',
    votes: [],
    delegators: [],
    metadata: { meta_json: { body: { givenName: 'Gero' } } },
    ...over,
  };
}

const $t = (key: string, values?: Record<string, unknown>): string => (values ? `${key}:${JSON.stringify(values)}` : key);

function noDRepYet(): void {
  walletStore.account = {
    active: true,
    pool_id: 'pool1abc',
    drep_id: '',
    controlled_amount: '23718000000',
    withdrawable_amount: '412390000',
  } as unknown as typeof walletStore.account;
}

let wrapper: VueWrapper | null = null;

async function mountPage(): Promise<VueWrapper> {
  wrapper = mount(MyGovernance, {
    global: {
      config: { globalProperties: mockGlobalProperties({ $t }) },
      stubs: {
        'v-icon': true,
        'v-skeleton-loader': true,
        AsOf: true,
        'v-btn': { inheritAttrs: false, template: '<button v-bind="$attrs"><slot /></button>' },
      },
    },
  });
  for (let i = 0; i < 4; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
    await Vue.nextTick();
  }
  return wrapper;
}

/** The three ways to unlock, as the page lays them out. */
const choices = (page: VueWrapper) => page.findAll('.my-governance__choice');
const card = (page: VueWrapper) => page.find('[data-test="recommended-drep"]');

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetDRepRecords();
  resetRecommendedDRepForTests();
  h.getDRepById.mockImplementation(async (id: string) => (id === RECOMMENDED_DREP_MAINNET ? gero() : null));
  walletStore.loggedWallet = { chain: 'Cardano', network: 'Mainnet', stakeAddress: 'stake1uexample' } as never;
  walletStore.keys = null;
  walletStore.transactions = [];
  governanceStore.currentDRep = null;
  governanceStore.currentCompensationBps = null;
  governanceActionsStore.reset();
  vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(true);
  vi.spyOn(featureFlagsStore, 'isGovernanceVotingEnabled').mockReturnValue(true);
  vi.spyOn(featureFlagsStore, 'isRecommendedDRepEnabled').mockReturnValue(true);
});

afterEach(() => {
  for (const toast of [...toastMessages]) dismissToast(toast.id);
  wrapper?.unmount();
  wrapper = null;
  governanceActionsStore.reset();
  vi.restoreAllMocks();
});

describe('My governance: Gero suggests its own DRep to a wallet with none', () => {
  it('shows it in a row of its own above the three choices, labelled as Gero\'s own', async () => {
    noDRepYet();
    const page = await mountPage();

    const suggestion = card(page);
    expect(suggestion.text()).toContain('Gero');
    expect(suggestion.text()).toContain('governance.recommended.tag');
    expect(suggestion.text()).toContain('governance.recommended.reason');
    // The wide row, as in the directory: not the narrow stacked card.
    expect(suggestion.classes()).not.toContain('recommended-drep--stacked');

    // Outside every choice, so the three stay the same size and standing, and before them.
    expect(choices(page)).toHaveLength(3);
    for (const choice of choices(page)) expect(choice.find('[data-test="recommended-drep"]').exists()).toBe(false);
    const grid = page.get('.my-governance__choices').element;
    expect(suggestion.element.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(choices(page)[0].text()).toContain('governance.delegateToADRep');
    expect(choices(page)[1].text()).toContain('governance.alwaysAbstain');
    expect(choices(page)[2].text()).toContain('governance.alwaysNoConfidence');
  });

  it('can be closed for this session without a permanent opt-out', async () => {
    noDRepYet();
    const page = await mountPage();
    await page.get('[data-test="recommended-drep-hide"]').trigger('click');

    expect(card(page).exists()).toBe(false);
    expect(choices(page)).toHaveLength(3);
    expect(page.get('[data-test="my-governance-browse-dreps"]').classes()).toContain('g-btn--primary');
    expect(localStorage.getItem('gero.recommendedDRep.hidden.v1')).toBeNull();
    expect(h.delegateToDRep).not.toHaveBeenCalled();
  });

  it('offers a permanent DRep opt-out in the confirmation after X', async () => {
    noDRepYet();
    const page = await mountPage();
    await page.get('[data-test="recommended-drep-hide"]').trigger('click');
    expect(toastMessages).toHaveLength(1);
    expect(toastMessages[0].action?.label).toBe('governance.recommended.neverShow');
    toastMessages[0].action!.run();
    expect(localStorage.getItem('gero.recommendedDRep.hidden.v1')).toBe('1');
    expect(localStorage.getItem('gero.recommendedPool.hidden.v1')).toBeNull();
    expect(h.delegateToDRep).not.toHaveBeenCalled();
  });

  it('chooses nothing for the user', async () => {
    noDRepYet();
    await mountPage();
    expect(h.delegateToDRep).not.toHaveBeenCalled();
    expect(h.delegateToPredefined).not.toHaveBeenCalled();
  });

  it('gives "Delegate to Gero" and "Browse DReps" the same weight, and no button the gradient', async () => {
    noDRepYet();
    const page = await mountPage();
    const delegate = page.get('[data-test="recommended-drep-delegate"]');
    const browse = page.get('[data-test="my-governance-browse-dreps"]');
    expect(delegate.classes()).toContain('g-btn--secondary');
    expect(browse.classes()).toContain('g-btn--secondary');
    expect(page.find('.my-governance__choices .g-btn--primary').exists()).toBe(false);
    expect(card(page).find('.g-btn--primary').exists()).toBe(false);
  });

  it('delegates to it only when its button is pressed, and still lets the user browse instead', async () => {
    noDRepYet();
    const page = await mountPage();

    await page.get('[data-test="my-governance-browse-dreps"]').trigger('click');
    expect(h.delegateToDRep).not.toHaveBeenCalled();
    expect(h.push).toHaveBeenCalledWith(expect.objectContaining({ name: 'governanceDReps' }));

    await page.get('[data-test="recommended-drep-delegate"]').trigger('click');
    expect(h.delegateToDRep).toHaveBeenCalledTimes(1);
    expect(h.delegateToDRep).toHaveBeenCalledWith(
      expect.objectContaining({ id: RECOMMENDED_DREP_MAINNET, hex: HEX, name: 'Gero', has_script: false }),
    );
  });

  it('opens its record for anyone who wants to check before delegating', async () => {
    noDRepYet();
    const page = await mountPage();
    await page.get('[data-test="recommended-drep-record"]').trigger('click');
    expect(h.push).toHaveBeenCalledWith({ name: 'governanceDRep', params: { drepId: RECOMMENDED_DREP_MAINNET } });
    expect(h.delegateToDRep).not.toHaveBeenCalled();
  });

  it.each([
    ['the kill switch is off', () => vi.spyOn(featureFlagsStore, 'isRecommendedDRepEnabled').mockReturnValue(false)],
    ['the DRep is retired', () => h.getDRepById.mockResolvedValue(gero({ registered: false }))],
    ['the DRep is inactive', () => h.getDRepById.mockResolvedValue(gero({ active: false }))],
    ['the directory cannot be read', () => h.getDRepById.mockRejectedValue(new Error('offline'))],
    ['the wallet is on another network', () => { walletStore.loggedWallet = { chain: 'Cardano', network: 'Preprod', stakeAddress: 'stake_test1u' } as never; }],
    ['the user hid it in the directory', () => { localStorage.setItem('gero.recommendedDRep.hidden.v1', '1'); resetRecommendedDRepForTests(); }],
  ])('shows the page as it was, with Browse DReps as its main button, when %s', async (_label, arrange) => {
    noDRepYet();
    arrange();
    const page = await mountPage();
    expect(card(page).exists()).toBe(false);
    expect(choices(page)).toHaveLength(3);
    expect(page.get('[data-test="my-governance-browse-dreps"]').classes()).toContain('g-btn--primary');
  });

  it('says nothing to a wallet that already has a DRep', async () => {
    walletStore.account = {
      active: true,
      pool_id: 'pool1abc',
      drep_id: 'drep_always_abstain',
      controlled_amount: '23718000000',
      withdrawable_amount: '0',
    } as unknown as typeof walletStore.account;
    const page = await mountPage();
    expect(card(page).exists()).toBe(false);
  });
});
