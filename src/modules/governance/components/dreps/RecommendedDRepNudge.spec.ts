// The one line about Gero's own DRep on the dashboard and the staking page. What is held here is
// that it stays a mention: it says who is asking, words it for the wallet in front of it, gives
// its reasons only when pressed, delegates only when Delegate is pressed, keeps the way to every
// other DRep beside it, and respects temporary and permanent dismissals.
//
// The rule itself (which wallet, which DRep, when) is the real `useRecommendedDRep`, fed from a
// mocked directory read; only what signs or routes is mocked.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import * as Vue from 'vue';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const h = vi.hoisted(() => ({
  getDRepById: vi.fn(),
  delegateToDRep: vi.fn(),
  push: vi.fn(),
  pending: { value: false } as { value: boolean },
}));

vi.mock('@/api/blockchain-api', () => ({ default: { getDRepById: (...args: unknown[]) => h.getDRepById(...args) } }));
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
      delegateToPredefined: vi.fn(),
      closeDialog: vi.fn(),
    }),
  };
});
vi.mock('@/shared/composables/usePendingVoteDelegation', async () => {
  const vue = await import('vue');
  h.pending = vue.ref(false);
  return { usePendingVoteDelegation: () => vue.computed(() => h.pending.value) };
});
vi.mock('vue-router', () => ({ useRouter: () => ({ push: (...args: unknown[]) => h.push(...args) }) }));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import RecommendedDRepNudge from './RecommendedDRepNudge.vue';
import { walletStore } from '@/stores/walletStore';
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

function account(drepId: string): void {
  walletStore.account = { active: true, pool_id: 'pool1abc', drep_id: drepId } as unknown as typeof walletStore.account;
}

let wrapper: VueWrapper | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((done) => setTimeout(done, 0));
    await Vue.nextTick();
  }
}

async function mountNudge(props: Record<string, unknown> = {}, attrs: Record<string, unknown> = {}): Promise<VueWrapper> {
  wrapper = mount(RecommendedDRepNudge, {
    props,
    attrs,
    global: {
      config: { globalProperties: mockGlobalProperties({ $t }) },
      stubs: {
        'v-icon': true, 'v-card-text': { template: '<div><slot /></div>' }, BaseDialog: { name: 'BaseDialog', props: ['isOpen'], emits: ['close'], template: '<div v-if="isOpen"><slot /></div>' },
        'v-btn': { inheritAttrs: false, template: '<button v-bind="$attrs"><slot /></button>' },
      },
    },
  });
  await settle();
  return wrapper;
}

const line = (w: VueWrapper) => w.find('[data-test="drep-nudge"]');
const panel = (w: VueWrapper) => w.find('[data-test="drep-nudge-panel"]');

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetRecommendedDRepForTests();
  h.pending.value = false;
  h.getDRepById.mockImplementation(async (id: string) => (id === RECOMMENDED_DREP_MAINNET ? gero() : null));
  walletStore.loggedWallet = { chain: 'Cardano', network: 'Mainnet', stakeAddress: 'stake1uexample' } as never;
  walletStore.keys = null;
  account('');
  vi.spyOn(featureFlagsStore, 'isRecommendedDRepEnabled').mockReturnValue(true);
  vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(true);
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.restoreAllMocks();
});

describe('the DRep nudge: one line, worded for the wallet in front of it', () => {
  it('tells a wallet with no DRep so, and that Gero recommends its own', async () => {
    const w = await mountNudge();
    expect(line(w).attributes('data-audience')).toBe('none');
    expect(line(w).text()).toContain('governance.recommended.nudgeNone');
    expect(line(w).text()).not.toContain('governance.recommended.nudgeOther');
  });

  it('does not repeat the status where the host already shows it', async () => {
    const w = await mountNudge({ statusShown: true });
    expect(line(w).text()).toContain('governance.recommended.nudgeNoneShort');
  });

  it.each(['drep1someoneelse', 'drep_always_abstain', 'drep_always_no_confidence'])(
    'asks a wallet that chose %s to consider it, without saying it has no DRep',
    async (drepId) => {
      account(drepId);
      const w = await mountNudge();
      expect(line(w).attributes('data-audience')).toBe('other');
      expect(line(w).text()).toContain('governance.recommended.nudgeOther');
      expect(line(w).text()).not.toContain('governance.recommended.nudgeNone');
    },
  );

  it('is one line until pressed: no reasons, no buttons, nothing chosen', async () => {
    const w = await mountNudge();
    expect(panel(w).exists()).toBe(false);
    expect(w.find('[data-test="drep-nudge-delegate"]').exists()).toBe(false);
    expect(h.delegateToDRep).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
  });

  it('gives its reasons in a dialog when pressed, and closing that keeps the line', async () => {
    const w = await mountNudge();
    const toggle = w.get('[data-test="drep-nudge-toggle"]');
    await toggle.trigger('click');

    expect(toggle.attributes('aria-haspopup')).toBe('dialog');
    for (const key of ['whyTeam', 'whyGrowth', 'whyOpen']) expect(panel(w).text()).toContain(`governance.recommended.${key}`);
    // Pressing for the reasons is not agreeing to anything.
    expect(h.delegateToDRep).not.toHaveBeenCalled();

    w.getComponent({ name: 'BaseDialog' }).vm.$emit('close');
    await Vue.nextTick();
    expect(panel(w).exists()).toBe(false);
    expect(line(w).exists()).toBe(true);
  });

  it('delegates only when Delegate is pressed, and no button is the gradient one', async () => {
    const w = await mountNudge();
    await w.get('[data-test="drep-nudge-toggle"]').trigger('click');
    expect(w.find('.g-btn--primary').exists()).toBe(false);
    expect(w.get('[data-test="drep-nudge-delegate"]').classes()).toContain('g-btn--secondary');

    await w.get('[data-test="drep-nudge-delegate"]').trigger('click');
    expect(h.delegateToDRep).toHaveBeenCalledTimes(1);
    expect(h.delegateToDRep).toHaveBeenCalledWith(
      expect.objectContaining({ id: RECOMMENDED_DREP_MAINNET, hex: HEX, name: 'Gero', has_script: false }),
    );
  });

  it('keeps its record and every other DRep one press away', async () => {
    account('drep1someoneelse');
    const w = await mountNudge();
    await w.get('[data-test="drep-nudge-toggle"]').trigger('click');

    await w.get('[data-test="drep-nudge-record"]').trigger('click');
    expect(h.push).toHaveBeenLastCalledWith({ name: 'governanceDRep', params: { drepId: RECOMMENDED_DREP_MAINNET } });
    expect(panel(w).exists()).toBe(false);
    await w.get('[data-test="drep-nudge-toggle"]').trigger('click');
    await w.get('[data-test="drep-nudge-browse"]').trigger('click');
    expect(h.push).toHaveBeenLastCalledWith({ name: 'governanceDReps' });
    expect(h.delegateToDRep).not.toHaveBeenCalled();
  });

  it('hides until restart on X and can be dismissed permanently in the reasons dialog', async () => {
    const w = await mountNudge();
    await w.get('[data-test="drep-nudge-hide"]').trigger('click');
    expect(line(w).exists()).toBe(false);
    expect(localStorage.getItem('gero.recommendedDRep.hidden.v1')).toBeNull();
    w.unmount();
    resetRecommendedDRepForTests();
    const again = await mountNudge();
    await again.get('[data-test="drep-nudge-toggle"]').trigger('click');
    await again.get('[data-test="drep-nudge-never"]').trigger('click');
    expect(line(again).exists()).toBe(false);
    expect(h.delegateToDRep).not.toHaveBeenCalled();
    expect(localStorage.getItem('gero.recommendedDRep.hidden.v1')).toBe('1');

    again.unmount();
    wrapper = null;
    resetRecommendedDRepForTests();
    expect(line(await mountNudge()).exists()).toBe(false);
  });

  it('steps aside while a vote delegation is on its way, and starts closed when it is back', async () => {
    const w = await mountNudge();
    await w.get('[data-test="drep-nudge-toggle"]').trigger('click');
    expect(panel(w).exists()).toBe(true);

    h.pending.value = true;
    await settle();
    expect(line(w).exists()).toBe(false);

    h.pending.value = false;
    await settle();
    expect(line(w).exists()).toBe(true);
    expect(panel(w).exists()).toBe(false);
  });

  it.each([
    ['the wallet already delegates to it', () => account(HEX)],
    ['the wallet is the DRep', () => { walletStore.keys = { drep129: [{ cred: HEX, address: RECOMMENDED_DREP_MAINNET }] } as never; }],
    ['the account is not loaded yet', () => { walletStore.account = null; }],
    ['the kill switch is off', () => vi.spyOn(featureFlagsStore, 'isRecommendedDRepEnabled').mockReturnValue(false)],
    ['the DRep is retired', () => h.getDRepById.mockResolvedValue(gero({ registered: false }))],
    ['the DRep is inactive', () => h.getDRepById.mockResolvedValue(gero({ active: false }))],
    ['the directory cannot be read', () => h.getDRepById.mockRejectedValue(new Error('offline'))],
    ['the wallet is on another network', () => { walletStore.loggedWallet = { chain: 'Cardano', network: 'Preprod', stakeAddress: 'stake_test1u' } as never; }],
    ['the wallet is on another chain', () => { walletStore.loggedWallet = { chain: 'Bitcoin', network: 'Mainnet' } as never; }],
  ])('says nothing, and takes no room, when %s', async (_label, arrange) => {
    arrange();
    const w = await mountNudge({}, { class: 'ma-2' });
    expect(line(w).exists()).toBe(false);
    // Nothing of it is left in the page's flow: no empty box holding the host's margin.
    expect(w.find('.ma-2').exists()).toBe(false);
    expect(w.text()).toBe('');
  });

  it('puts the host\'s class on the line, and the nested material inside a card', async () => {
    const outer = await mountNudge({}, { class: 'ma-2' });
    expect(line(outer).classes()).toEqual(expect.arrayContaining(['ma-2', 'glass-panel']));
    outer.unmount();

    const inner = await mountNudge({ nested: true }, { class: 'mb-3' });
    expect(line(inner).classes()).toEqual(expect.arrayContaining(['mb-3', 'glass-tier']));
    expect(line(inner).classes()).not.toContain('glass-panel');
  });
});

describe('where the nudge is shown', () => {
  // From this folder: src/modules/governance/components/dreps.
  const read = (file: string) => readFileSync(resolve(__dirname, '../../..', file), 'utf8');

  it('is on the dashboard under the top row, for funded wallets only', () => {
    const page = read('portfolio/PortfolioPage.vue');
    expect(page).toMatch(/<template v-if="!isEmptyMainnet">[^]*?<RecommendedDRepNudge joint class="ma-2" \/>\s*<\/template>/);
    expect(page.indexOf('<RecentTransactionsCard />')).toBeLessThan(page.indexOf('<RecommendedDRepNudge'));
    // The Cardano table's own toolbar (other chains have a table of their own further up).
    expect(page.indexOf('<RecommendedDRepNudge')).toBeLessThan(page.indexOf('ref="chipToolbarRef"'));
  });

  it('is on the staking card right under the vote status, which already says whether one is set', () => {
    const card = read('dashboard/components/StakingCard.vue');
    expect(card).toContain('<RecommendedDRepNudge joint nested status-shown class="mb-3" />');
    expect(card.indexOf('data-test="staking-vote"')).toBeLessThan(card.indexOf('<RecommendedDRepNudge'));
  });
});
