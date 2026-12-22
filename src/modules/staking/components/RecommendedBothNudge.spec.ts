// Pool and DRep in one line. The rules (who is asked, when) are the real composables, fed from
// mocked reads; only what builds, signs or routes is mocked. The three lines are mounted together,
// as on the dashboard: there must never be two of them.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import * as Vue from 'vue';

const h = vi.hoisted(() => ({
  getPoolById: vi.fn(),
  getDRepById: vi.fn(),
  delegate: vi.fn(),
  delegateToDRep: vi.fn(),
  push: vi.fn(),
  poolPending: { value: false } as { value: boolean },
  votePending: { value: false } as { value: boolean },
  signing: { value: false } as { value: boolean },
  tx: { value: null } as { value: unknown },
  vote: { value: null } as { value: unknown },
}));

vi.mock('@/api/blockchain-api', () => ({ default: {
  getPoolById: (...args: unknown[]) => h.getPoolById(...args),
  getDRepById: (...args: unknown[]) => h.getDRepById(...args),
} }));
vi.mock('@/modules/staking/dialogs/DelegateDialog.vue', () => ({
  default: { name: 'DelegateDialog', props: ['isOpen', 'pool', 'vote', 'tx'], emits: ['close', 'submitted'], render: () => null },
}));
vi.mock('@/modules/governance/dialogs/DRepDelegateDialog.vue', () => ({
  default: { name: 'DRepDelegateDialog', props: ['isOpen', 'drep', 'tx'], render: () => null },
}));
vi.mock('@/shared/composables/useDelegation', async () => {
  const vue = await import('vue');
  h.poolPending = vue.ref(false);
  h.signing = vue.ref(false);
  h.tx = vue.ref(null);
  h.vote = vue.ref(null);
  return { useDelegation: () => ({
    selectedPool: vue.ref(null), selectedVote: h.vote, txData: h.tx, isDelegateDialogOpen: h.signing,
    isDelegationPending: h.poolPending, delegate: (...args: unknown[]) => h.delegate(...args), closeDelegateDialog: vi.fn(),
  }) };
});
vi.mock('@/modules/governance/composables/useDRepDelegation', async () => {
  const vue = await import('vue');
  return { useDRepDelegation: () => ({
    selectedDRep: vue.ref(null), tx: vue.ref(null), isDialogOpen: vue.ref(false), building: vue.ref(null),
    delegateToDRep: (...args: unknown[]) => h.delegateToDRep(...args), closeDialog: vi.fn(),
  }) };
});
vi.mock('@/shared/composables/usePendingVoteDelegation', async () => {
  const vue = await import('vue');
  h.votePending = vue.ref(false);
  return { usePendingVoteDelegation: () => h.votePending };
});
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: (...args: unknown[]) => h.push(...args) }) }));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import RecommendedBothNudge from './RecommendedBothNudge.vue';
// @ts-ignore — as above.
import RecommendedPoolNudge from './RecommendedPoolNudge.vue';
// @ts-ignore — as above.
import RecommendedDRepNudge from '@/modules/governance/components/dreps/RecommendedDRepNudge.vue';
// @ts-ignore — as above.
import ToastNotifications from '@/shared/components/ToastNotifications.vue';
import { toastMessages, dismissToast } from '@/plugins/snackbar';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import networks from '@/utils/networks';
import { RECOMMENDED_DREP_MAINNET as DREP } from '@/utils/recommendedDRep';
import { resetRecommendedPoolForTests } from '@/modules/staking/composables/useRecommendedPool';
import { resetRecommendedDRepForTests } from '@/modules/governance/composables/useRecommendedDRep';

const POOL = networks.resolvePool('Cardano', 'Mainnet');
const Host = Vue.defineComponent({
  components: { RecommendedBothNudge, RecommendedPoolNudge, RecommendedDRepNudge },
  template: '<div><RecommendedBothNudge browsable /><RecommendedPoolNudge joint /><RecommendedDRepNudge joint /></div>',
});

function account(pool: string | null, drep: string | null): void {
  walletStore.account = { pool_id: pool, drep_id: drep } as never;
}

let wrapper: VueWrapper | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((done) => setTimeout(done, 0));
    await Vue.nextTick();
  }
}

async function mountAll(): Promise<VueWrapper> {
  wrapper?.unmount();
  wrapper = mount(Host, { global: {
    config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
    stubs: { 'v-icon': true, 'v-card-text': { template: '<div><slot /></div>' }, BaseDialog: { name: 'BaseDialog', props: ['isOpen'], emits: ['close'], template: '<div v-if="isOpen"><slot /></div>' }, 'v-btn': { inheritAttrs: false, template: '<button v-bind="$attrs"><slot /></button>' } },
  } });
  await settle();
  return wrapper;
}

/** Which lines are on the screen. */
const lines = (w: VueWrapper) => ['both', 'pool', 'drep'].filter((id) => w.find(`[data-test="${id}-nudge"]`).exists());
const press = (w: VueWrapper, what: string) => w.get(`[data-test="both-nudge-${what}"]`).trigger('click');

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetRecommendedPoolForTests();
  resetRecommendedDRepForTests();
  h.poolPending.value = false;
  h.votePending.value = false;
  h.signing.value = false;
  h.tx.value = null;
  h.vote.value = null;
  h.getPoolById.mockResolvedValue({ pool_id_bech32: POOL, ros: 0.54, live_saturation: 1 });
  h.getDRepById.mockResolvedValue({ drep_id: DREP, hex: 'ab'.repeat(28), registered: true, active: true });
  walletStore.loggedWallet = { id: 1, chain: 'Cardano', network: 'Mainnet', stakeAddress: 'stake1uexample' } as never;
  walletStore.keys = null;
  account(null, null);
  vi.spyOn(featureFlagsStore, 'isRecommendedPoolEnabled').mockReturnValue(true);
  vi.spyOn(featureFlagsStore, 'isRecommendedDRepEnabled').mockReturnValue(true);
  vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(true);
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  for (const toast of [...toastMessages]) dismissToast(toast.id);
  vi.restoreAllMocks();
});

describe('the pool and the DRep in one line', () => {
  it.each([
    [null, null, 'bothNone'],
    [null, 'drep1other', 'bothNoPool'],
    ['pool1other', null, 'bothNoDRep'],
    ['pool1other', 'drep1other', 'bothOther'],
  ])('is one line, true of the wallet (pool %s, DRep %s)', async (pool, drep, key) => {
    account(pool, drep);
    const w = await mountAll();
    expect(lines(w)).toEqual(['both']);
    expect(w.get('[data-test="both-nudge-toggle"]').text()).toContain(`staking.recommended.${key}`);
    expect(w.find('[data-test="both-nudge-panel"]').exists()).toBe(false);
  });

  it.each([
    ['the wallet has Gero\'s pool', () => account(POOL, null), ['drep']],
    ['the wallet has Gero\'s DRep', () => account(null, DREP), ['pool']],
    ['the wallet has both', () => account(POOL, DREP), []],
    ['the DRep cannot be read', () => h.getDRepById.mockRejectedValue(new Error('offline')), ['pool']],
    ['the pool cannot be read', () => h.getPoolById.mockRejectedValue(new Error('offline')), ['drep']],
    ['a pool delegation is on its way', () => { h.poolPending.value = true; }, ['drep']],
    ['a vote delegation is on its way', () => { h.votePending.value = true; }, ['pool']],
  ])('leaves the single line that still applies when %s', async (_label, arrange, expected) => {
    arrange();
    expect(lines(await mountAll())).toEqual(expected);
  });

  it('offers the pool alone when the master governance flag is off', async () => {
    vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(false);
    const { parseDRepId } = await import('@/shared/utils/drepId');
    h.getDRepById.mockResolvedValue({
      drep_id: DREP, hex: parseDRepId(DREP)!.credentialHex, has_script: false, registered: true, active: true,
    });
    expect(lines(await mountAll())).toEqual(['pool']);
  });

  it('never hands a different credential to the builder under the recommended DRep ID', async () => {
    const { parseDRepId } = await import('@/shared/utils/drepId');
    h.getDRepById.mockResolvedValue({
      drep_id: DREP, hex: 'ab'.repeat(28), has_script: false, registered: true, active: true,
    });
    const w = await mountAll();
    // Rejecting the inconsistent record or deriving the credential from the reviewed ID is safe.
    if (!lines(w).includes('both')) {
      expect(lines(w)).toEqual(['pool']);
      return;
    }
    await press(w, 'toggle');
    await press(w, 'both');
    expect(h.delegate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      id: DREP, hex: parseDRepId(DREP)!.credentialHex, has_script: false,
    }));
  });

  it('rejects a lookup that returns another pool under the Gero recommendation', async () => {
    const { parseDRepId } = await import('@/shared/utils/drepId');
    h.getDRepById.mockResolvedValue({
      drep_id: DREP, hex: parseDRepId(DREP)!.credentialHex, has_script: false, registered: true, active: true,
    });
    h.getPoolById.mockResolvedValue({
      pool_id_bech32: 'pool1nmfr5j5rnqndprtazre802glpc3h865sy50mxdny65kfgf3e5eh', ros: 1, live_saturation: 1,
    });
    expect(lines(await mountAll())).toEqual(['drep']);
  });

  it('shows no single line while the other record is still being read', async () => {
    let answer: (value: unknown) => void = () => {};
    h.getDRepById.mockReturnValue(new Promise((done) => { answer = done; }));
    const w = await mountAll();
    expect(lines(w)).toEqual([]);
    answer({ drep_id: DREP, hex: 'ab'.repeat(28), registered: true, active: true });
    await settle();
    expect(lines(w)).toEqual(['both']);
  });

  it('delegates to both, or to only the one that is pressed', async () => {
    const w = await mountAll();
    await press(w, 'toggle');
    expect(w.find('.g-btn--primary').exists()).toBe(false);
    expect(w.find('input').exists()).toBe(false);
    const pool = expect.objectContaining({ pool_id_bech32: POOL });
    const drep = expect.objectContaining({ id: DREP });

    await press(w, 'both');
    await settle();
    expect(h.delegate).toHaveBeenLastCalledWith(pool, drep);
    await press(w, 'only-pool');
    await settle();
    expect(h.delegate).toHaveBeenLastCalledWith(pool);
    expect(h.delegateToDRep).not.toHaveBeenCalled();
    await press(w, 'only-drep');
    expect(h.delegateToDRep).toHaveBeenCalledExactlyOnceWith(drep);
    expect(h.delegate).toHaveBeenCalledTimes(2);
  });

  it('puts the reasons away once the signing dialog opens, and keeps them when the build failed', async () => {
    const w = await mountAll();
    const open = () => w.find('[data-test="both-nudge-panel"]').exists();
    await press(w, 'toggle');
    await press(w, 'both');
    await settle();
    expect(open()).toBe(true);
    h.delegate.mockImplementationOnce(async () => { h.signing.value = true; });
    await press(w, 'both');
    await settle();
    expect(open()).toBe(false);
    expect(lines(w)).toEqual(['both']);
  });

  it('X hides both until restart, including when the confirmation expires', async () => {
    await press(await mountAll(), 'hide');
    expect(lines(wrapper!)).toEqual([]);
    expect(toastMessages).toHaveLength(1);
    dismissToast(toastMessages[0].id);
    expect(lines(await mountAll())).toEqual([]);
    resetRecommendedPoolForTests();
    resetRecommendedDRepForTests();
    expect(lines(await mountAll())).toEqual(['both']);
  });

  it('offers a single permanent opt-out after X that survives the component unmount', async () => {
    const toasts = mount(ToastNotifications, { global: {
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
      stubs: { 'v-btn': true, 'v-icon': true },
    } });
    await press(await mountAll(), 'hide');
    expect(lines(wrapper!)).toEqual([]);
    expect(toasts.text()).toContain('governance.recommended.hiddenBoth');
    expect(toasts.get('.gero-toast__action').text()).toContain('governance.recommended.neverShow');
    expect(toastMessages).toHaveLength(1);
    await toasts.get('.gero-toast__action').trigger('click');
    expect(toastMessages).toHaveLength(0);
    toasts.unmount();
    resetRecommendedPoolForTests();
    resetRecommendedDRepForTests();
    expect(lines(await mountAll())).toEqual([]);
  });

  it('can permanently dismiss both directly from the reasons dialog', async () => {
    const w = await mountAll();
    await press(w, 'toggle');
    await press(w, 'never');
    expect(h.delegate).not.toHaveBeenCalled();
    expect(h.delegateToDRep).not.toHaveBeenCalled();
    expect(lines(wrapper!)).toEqual([]);
    resetRecommendedPoolForTests();
    resetRecommendedDRepForTests();
    expect(lines(await mountAll())).toEqual([]);
  });

  it.each([
    ['both', { id: DREP }, []],
    ['only the pool', null, ['drep']],
  ])('asks nothing already answered once %s was signed', async (_label, vote, expected) => {
    const w = await mountAll();
    h.vote.value = vote;
    h.tx.value = {};
    await settle();
    w.getComponent({ name: 'DelegateDialog' }).vm.$emit('submitted', POOL);
    await settle();
    expect(lines(w)).toEqual(expected);
  });
});
