// The one line about Gero's own stake pool. The rule (who is asked, when) is the real
// `useRecommendedPool`, fed from a mocked pool read; only what builds, signs or routes is mocked.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import * as Vue from 'vue';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const h = vi.hoisted(() => ({
  getPoolById: vi.fn(),
  delegate: vi.fn(),
  push: vi.fn(),
  pending: { value: false } as { value: boolean },
  tx: { value: null } as { value: unknown },
}));

vi.mock('@/api/blockchain-api', () => ({ default: { getPoolById: (...args: unknown[]) => h.getPoolById(...args) } }));
vi.mock('@/modules/staking/dialogs/DelegateDialog.vue', () => ({
  default: { name: 'DelegateDialog', props: ['isOpen', 'pool', 'tx'], emits: ['close', 'submitted'], render: () => null },
}));
vi.mock('@/shared/composables/useDelegation', async () => {
  const vue = await import('vue');
  h.pending = vue.ref(false);
  h.tx = vue.ref(null);
  return {
    useDelegation: () => ({
      selectedPool: vue.ref(null),
      txData: h.tx,
      isDelegateDialogOpen: vue.ref(false),
      isDelegationPending: h.pending,
      delegate: (...args: unknown[]) => h.delegate(...args),
      closeDelegateDialog: vi.fn(),
    }),
  };
});
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, values?: unknown) => (values ? `${key}:${JSON.stringify(values)}` : key) }),
}));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: (...args: unknown[]) => h.push(...args) }) }));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import RecommendedPoolNudge from './RecommendedPoolNudge.vue';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import networks from '@/utils/networks';
import { resetRecommendedPoolForTests } from '@/modules/staking/composables/useRecommendedPool';

const GERO = networks.resolvePool('Cardano', 'Mainnet');
const HIDDEN_KEY = 'gero.recommendedPool.hidden.v1';
const gero = (over: Record<string, unknown> = {}) => ({
  pool_id_bech32: GERO, ros: 0.5387, live_saturation: 1.37, retiring_epoch: null, pool_status: 'UPDATE', ...over,
});
const $t = (key: string): string => key;

function wallet(poolId: string | null, id = 1): void {
  walletStore.loggedWallet = { id, chain: 'Cardano', network: 'Mainnet', stakeAddress: 'stake1uexample' } as never;
  walletStore.account = { pool_id: poolId } as never;
}

let wrapper: VueWrapper | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((done) => setTimeout(done, 0));
    await Vue.nextTick();
  }
}

async function mountNudge(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  wrapper?.unmount();
  wrapper = mount(RecommendedPoolNudge, {
    props,
    attrs: { class: 'ma-2' },
    global: {
      config: { globalProperties: mockGlobalProperties({ $t }) },
      stubs: { 'v-icon': true, 'v-card-text': { template: '<div><slot /></div>' }, BaseDialog: { name: 'BaseDialog', props: ['isOpen'], emits: ['close'], template: '<div v-if="isOpen"><slot /></div>' }, 'v-btn': { inheritAttrs: false, template: '<button v-bind="$attrs"><slot /></button>' } },
    },
  });
  await settle();
  return wrapper;
}

const line = (w: VueWrapper) => w.find('[data-test="pool-nudge"]');
const press = (w: VueWrapper, what: string) => w.get(`[data-test="pool-nudge-${what}"]`).trigger('click');

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetRecommendedPoolForTests();
  h.pending.value = false;
  h.tx.value = null;
  h.getPoolById.mockResolvedValue(gero());
  wallet(null);
  vi.spyOn(featureFlagsStore, 'isRecommendedPoolEnabled').mockReturnValue(true);
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the pool nudge', () => {
  it('tells a wallet that is not staking so, and asks one that stakes elsewhere to consider it', async () => {
    let w = await mountNudge();
    expect(line(w).text()).toContain('staking.recommended.nudgeNone');
    expect(line(w).classes()).toContain('ma-2');

    wallet('pool1someoneelse');
    w = await mountNudge();
    expect(line(w).text()).toContain('staking.recommended.nudgeOther');
  });

  it('is one line until pressed, then gives its reasons and the pool\'s real return', async () => {
    const w = await mountNudge();
    expect(w.find('[data-test="pool-nudge-panel"]').exists()).toBe(false);
    await press(w, 'toggle');
    const panel = w.get('[data-test="pool-nudge-panel"]').text();
    expect(panel).toContain('staking.recommended.whyTeam');
    expect(panel).toContain('staking.recommended.whyFree');
    expect(panel).toMatch(/currentReturn:\{"ros":"0[.,]54"\}/);
    expect(h.delegate).not.toHaveBeenCalled();
  });

  it('names no return when the pool has no figure', async () => {
    h.getPoolById.mockResolvedValue(gero({ ros: null }));
    const w = await mountNudge();
    await press(w, 'toggle');
    expect(w.text()).not.toContain('currentReturn');
  });

  it('stakes only when its ordinary button is pressed', async () => {
    const w = await mountNudge({ browsable: true });
    await press(w, 'toggle');
    expect(w.find('.g-btn--primary').exists()).toBe(false);
    await press(w, 'browse');
    expect(h.push).toHaveBeenCalledWith({ name: 'staking' });
    expect(h.delegate).not.toHaveBeenCalled();
    expect(w.find('[data-test="pool-nudge-panel"]').exists()).toBe(false);
    await press(w, 'toggle');
    await press(w, 'stake');
    expect(h.delegate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pool_id_bech32: GERO }));
  });

  it('hands off to the staking page, on this pool, where it cannot sign', async () => {
    const create = vi.fn();
    vi.stubGlobal('chrome', { tabs: { create }, runtime: { getURL: (path: string) => `ext://${path}` } });
    const w = await mountNudge({ handoff: true });
    await press(w, 'toggle');
    await press(w, 'stake');
    expect(create).toHaveBeenCalledWith({ url: `ext://index.html#/staking?pool=${GERO}` });
    expect(h.delegate).not.toHaveBeenCalled();
  });

  it('X hides the pool for all wallets until a restart', async () => {
    await press(await mountNudge(), 'hide');
    expect(line(wrapper!).exists()).toBe(false);
    expect(localStorage.getItem(HIDDEN_KEY)).toBeNull();
    wallet(null, 2);
    expect(line(await mountNudge()).exists()).toBe(false);
    resetRecommendedPoolForTests();
    expect(line(await mountNudge()).exists()).toBe(true);
  });

  it('can permanently hide just the pool from the side panel without starting delegation', async () => {
    const w = await mountNudge({ handoff: true });
    await press(w, 'toggle');
    await press(w, 'never');
    expect(localStorage.getItem(HIDDEN_KEY)).toBe('1');
    expect(localStorage.getItem('gero.recommendedDRep.hidden.v1')).toBeNull();
    expect(h.delegate).not.toHaveBeenCalled();
    resetRecommendedPoolForTests();
    expect(line(await mountNudge()).exists()).toBe(false);
  });

  it('closes here at once when another open page closes it', async () => {
    const w = await mountNudge();
    localStorage.setItem(HIDDEN_KEY, '1');
    window.dispatchEvent(new StorageEvent('storage', { key: HIDDEN_KEY }));
    await settle();
    expect(line(w).exists()).toBe(false);
  });

  it('does not ask a wallet again once it signed, but still asks another wallet', async () => {
    const w = await mountNudge();
    h.tx.value = {};
    await settle();
    w.getComponent({ name: 'DelegateDialog' }).vm.$emit('submitted', GERO);
    await settle();
    expect(w.emitted('submitted')).toEqual([[GERO]]);
    expect(line(w).exists()).toBe(false);

    wallet(null, 2);
    await settle();
    expect(line(w).exists()).toBe(true);
  });

  it('steps aside while a delegation is on its way', async () => {
    const w = await mountNudge();
    h.pending.value = true;
    await settle();
    expect(line(w).exists()).toBe(false);
  });

  it.each([
    ['the wallet stakes with it already', () => wallet(GERO)],
    ['the account is not loaded', () => { walletStore.account = null; }],
    ['the kill switch is off', () => { vi.spyOn(featureFlagsStore, 'isRecommendedPoolEnabled').mockReturnValue(false); }],
    ['the network has no Gero pool', () => { walletStore.loggedWallet = { id: 1, chain: 'Cardano', network: 'Preprod' } as never; }],
    ['the wallet is on another chain', () => { walletStore.loggedWallet = { id: 1, chain: 'Bitcoin', network: 'Mainnet' } as never; }],
  ])('says nothing and reads nothing when %s', async (_label, arrange) => {
    arrange();
    const w = await mountNudge();
    expect(w.text()).toBe('');
    expect(w.find('.ma-2').exists()).toBe(false);
    expect(h.getPoolById).not.toHaveBeenCalled();
  });

  it.each([
    ['is retiring', { retiring_epoch: 700 }],
    ['is retired', { pool_status: 'RETIRED' }],
    ['is saturated', { live_saturation: 100 }],
  ])('never suggests the pool when it %s', async (_label, over) => {
    h.getPoolById.mockResolvedValue(gero(over));
    expect(line(await mountNudge()).exists()).toBe(false);
  });

  it('says nothing when the pool cannot be read, and tries again on the next screen', async () => {
    h.getPoolById.mockRejectedValueOnce(new Error('offline'));
    expect(line(await mountNudge()).exists()).toBe(false);
    expect(line(await mountNudge()).exists()).toBe(true);
  });
});

describe('where the pool nudge is shown', () => {
  const read = (file: string) => readFileSync(resolve(__dirname, '../../..', file), 'utf8');

  it('is on the dashboard, the staking page of a wallet staking elsewhere, and the side panel\'s pool list', () => {
    expect(read('modules/portfolio/PortfolioPage.vue')).toMatch(
      /<template v-if="!isEmptyMainnet">\s*<RecommendedBothNudge browsable class="ma-2" \/>\s*<RecommendedPoolNudge joint browsable /,
    );
    expect(read('modules/staking/Staking.vue')).toMatch(
      /<template v-if="account\?\.pool_id">\s*<RecommendedBothNudge class="mb-4" @submitted="followStakeChange" \/>\s*<RecommendedPoolNudge joint /,
    );
    expect(read('sidepanel/components/staking/PoolListView.vue')).toContain('<RecommendedPoolNudge handoff ');
  });
});
