// Gero Drops' Earn screen and claim sheet. The claim flow (useDropClaim, usePreparedTxFlow) has
// its own specs and is replaced here by refs and spies the test owns; the error kinds come from the
// real `dropClaimErrorKind`. The copy is the real English table, so a mistyped key shows up as a
// raw key in the assertions.
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import type { ComputedRef, Ref } from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import type { DropBalances, DropProject } from '@/api/drops-api';
import type { DropClaimErrorKind, DropClaimSummaryView } from './useDropClaim';

const TX_ID = 'ab'.repeat(32);
const POLICY = 'cd'.repeat(28);
const ASSET = '47455230';

type FlowStage = 'idle' | 'preparing' | 'review' | 'signing' | 'submitting' | 'done';
const flow = vi.hoisted(
  () =>
    ({}) as {
      stage: Ref<FlowStage>;
      prepared: Ref<{ txCbor: string; txId: string; summary: DropClaimSummaryView } | null>;
      failure: Ref<{ code: string; afterCosign?: true } | null>;
      submittedTxId: Ref<string | null>;
      balances: Ref<DropBalances | null>;
      loading: Ref<boolean>;
      loadError: Ref<DropClaimErrorKind | null>;
      errorKind: ComputedRef<DropClaimErrorKind | null>;
      load: Mock<() => Promise<boolean>>;
      claim: Mock<(ids: number[]) => Promise<boolean>>;
      signAndSubmit: Mock<(credentials?: { password?: string; privateKeyBytes?: Uint8Array }) => Promise<boolean>>;
      reset: Mock<() => void>;
    },
);
const walletState = vi.hoisted(() => ({
  loggedWallet: { id: 1, chain: 'Cardano', network: 'Mainnet', type: 'Normal', stakeAddress: 'stake1u' } as Record<string, unknown>,
}));

vi.mock('./useDropClaim', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./useDropClaim')>();
  const { computed, ref } = await import('vue');
  flow.stage = ref('idle');
  flow.prepared = ref(null);
  flow.failure = ref(null);
  flow.submittedTxId = ref(null);
  flow.balances = ref(null);
  flow.loading = ref(false);
  flow.loadError = ref(null);
  flow.errorKind = computed(() => (flow.failure.value ? actual.dropClaimErrorKind(flow.failure.value.code, flow.failure.value.afterCosign === true) : null));
  flow.load = vi.fn<() => Promise<boolean>>(() => Promise.resolve(true));
  flow.claim = vi.fn<(ids: number[]) => Promise<boolean>>();
  flow.signAndSubmit = vi.fn<(credentials?: { password?: string; privateKeyBytes?: Uint8Array }) => Promise<boolean>>();
  flow.reset = vi.fn<() => void>(() => {
    flow.stage.value = 'idle';
    flow.prepared.value = null;
    flow.failure.value = null;
    flow.submittedTxId.value = null;
  });
  return {
    ...actual,
    useDropClaim: () => ({
      stage: flow.stage,
      prepared: flow.prepared,
      failure: flow.failure,
      submittedTxId: flow.submittedTxId,
      balances: flow.balances,
      loading: flow.loading,
      loadError: flow.loadError,
      errorKind: flow.errorKind,
      load: flow.load,
      claim: flow.claim,
      signAndSubmit: flow.signAndSubmit,
      reset: flow.reset,
      keystone: {
        keystoneShow: ref(false),
        keystoneType: ref('crypto-psbt'),
        keystoneCbor: ref('aa'),
        onKeystoneScan: vi.fn(),
        cancelKeystone: vi.fn(),
        failKeystone: vi.fn(),
      },
    }),
  };
});
const routeGuards = vi.hoisted(() => ({ leave: [] as (() => unknown)[], update: [] as (() => unknown)[] }));
vi.mock('vue-router', () => ({
  onBeforeRouteLeave: (guard: () => unknown) => { routeGuards.leave.push(guard); },
  onBeforeRouteUpdate: (guard: () => unknown) => { routeGuards.update.push(guard); },
}));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive(walletState) };
});
vi.mock('@/shared/composables/useExplorer', () => ({
  useExplorer: () => ({ explorerUrl: (_: string, id: string) => (id ? `https://explorer.example/${id}` : '') }),
}));
// BaseDialog is a v-dialog (teleported); a plain wrapper keeps the content in the test's DOM.
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({
  default: {
    props: ['isOpen', 'title', 'persistent'],
    emits: ['close'],
    template: `<div v-if="isOpen" data-test="dialog">
      <h2>{{ title }}</h2>
      <button data-test="dialog-close" @click="$emit('close')">x</button>
      <slot />
    </div>`,
  },
}));
vi.mock('@/shared/components/PassKeyPasswordField.vue', () => ({
  default: {
    props: ['modelValue'],
    emits: ['update:modelValue', 'enter'],
    template: `<input data-test="password" :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
  },
}));
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({ default: { template: '<button data-test="passkey" />' } }));
vi.mock('@/shared/dialogs/KeystoneSignDialog.vue', () => ({ default: { template: '<div />' } }));

import GeroDrops from './GeroDrops.vue';
import { walletStore } from '@/stores/walletStore';

enableAutoUnmount(afterEach);

const store = walletStore as unknown as typeof walletState;

function project(over: Partial<DropProject> = {}): DropProject {
  return {
    projectId: 7,
    name: 'GERO pool rewards',
    policyId: POLICY,
    assetNameHex: ASSET,
    decimals: 6,
    total: 12_500_000n,
    epochs: [
      { epoch: 501, amount: 5_000_000n, expiresAfterEpoch: 574 },
      { epoch: 500, amount: 7_500_000n, expiresAfterEpoch: 573 },
    ],
    ...over,
  };
}

function summary(over: Partial<DropClaimSummaryView> = {}): DropClaimSummaryView {
  return {
    txId: TX_ID,
    networkFee: '183421',
    claimFeeLovelace: '1000000',
    feeAddress: 'addr1fee',
    tokensReceived: [{ unit: POLICY + ASSET, amount: '12500000' }],
    walletLovelaceOut: '1183421',
    ...over,
  };
}

function claimPrepares(view: DropClaimSummaryView = summary()) {
  flow.claim.mockImplementation(async () => {
    flow.failure.value = null;
    flow.prepared.value = { txCbor: '84a400', txId: view.txId, summary: view };
    flow.stage.value = 'review';
    return true;
  });
}

function claimFails(code: string, afterCosign = false) {
  flow.claim.mockImplementation(async () => {
    flow.prepared.value = null;
    flow.failure.value = afterCosign ? { code, afterCosign: true } : { code };
    flow.stage.value = 'idle';
    return false;
  });
}

function render() {
  return mount(GeroDrops, { attachTo: document.body, global: { plugins: [createTestVuetify()] } });
}

async function openSheet(wrapper: ReturnType<typeof render>) {
  await wrapper.get('[data-test="drops-claim"]').trigger('click');
  await flushPromises();
  return wrapper.get('[data-test="drops-sheet"]');
}

describe('GeroDrops', () => {
  beforeEach(() => {
    flow.reset();
    flow.reset.mockClear();
    flow.claim.mockReset();
    flow.load.mockClear();
    flow.signAndSubmit.mockReset();
    flow.loading.value = false;
    flow.loadError.value = null;
    flow.balances.value = { projects: [project()], claimFeeLovelace: 1_000_000 };
    store.loggedWallet = { id: 1, chain: 'Cardano', network: 'Mainnet', type: 'Normal', stakeAddress: 'stake1u' };
    routeGuards.leave = [];
    routeGuards.update = [];
    claimPrepares();
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('reads the balances when it opens', async () => {
    render();
    await flushPromises();
    expect(flow.load).toHaveBeenCalledTimes(1);
  });

  it('says there is nothing to claim yet when no project has a balance', async () => {
    flow.balances.value = { projects: [], claimFeeLovelace: 1_000_000 };
    const wrapper = render();
    await flushPromises();

    expect(wrapper.get('[data-test="drops-empty"]').text()).toBe('Nothing to claim yet.');
    expect(wrapper.find('[data-test="drops-claim"]').exists()).toBe(false);
  });

  it('shows each project with its total, its epochs and the expiry of the oldest epoch', async () => {
    const wrapper = render();
    await flushPromises();

    const row = wrapper.get('[data-test="drops-project-7"]').text();
    expect(row).toContain('GERO pool rewards');
    expect(row).toContain('12.5');
    expect(row).toContain('Epochs: 2');
    expect(row).toContain('573');
    expect(row).not.toContain('574');
  });

  it('renders a project name as text, never as markup', async () => {
    flow.balances.value = { projects: [project({ name: '<b data-test="injected">x</b>' })], claimFeeLovelace: 1_000_000 };
    const wrapper = render();
    await flushPromises();

    expect(wrapper.find('[data-test="injected"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="drops-project-7"]').text()).toContain('<b data-test="injected">x</b>');
  });

  it('reads the Gero fee from the quote, not a constant', async () => {
    flow.balances.value = { projects: [project()], claimFeeLovelace: 1_234_567 };
    const wrapper = render();
    await flushPromises();
    expect(wrapper.get('[data-test="drops-gero-fee"]').text()).toContain('1.234567');

    claimPrepares(summary({ claimFeeLovelace: '1750000', networkFee: '201234' }));
    const sheet = (await openSheet(wrapper)).text();
    expect(sheet).toContain('Gero fee');
    expect(sheet).toContain('1.75');
    expect(sheet).toContain('Network fee');
    expect(sheet).toContain('0.201234');
  });

  it('shows a Gero fee of 0 when no fee is due', async () => {
    flow.balances.value = { projects: [project()], claimFeeLovelace: 0 };
    const wrapper = render();
    await flushPromises();
    expect(wrapper.get('[data-test="drops-gero-fee"]').text()).toMatch(/₳\s*0(?![.\d])/);

    claimPrepares(summary({ claimFeeLovelace: '0', feeAddress: null, walletLovelaceOut: '183421' }));
    const sheet = (await openSheet(wrapper)).text();
    expect(sheet).toContain('Gero fee');
    expect(sheet).toMatch(/Gero fee\s*₳\s*0(?![.\d])/);
  });

  it('claims every project with a balance, at most ten at a time', async () => {
    const projects = Array.from({ length: 12 }, (_, i) => project({ projectId: i + 1 }));
    flow.balances.value = { projects, claimFeeLovelace: 1_000_000 };
    const wrapper = render();
    await flushPromises();

    await openSheet(wrapper);
    expect(flow.claim).toHaveBeenCalledWith([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(wrapper.text()).toContain('10');
  });

  it('shows what the claim brings and signs with the password', async () => {
    flow.signAndSubmit.mockImplementation(async () => {
      flow.submittedTxId.value = TX_ID;
      flow.stage.value = 'done';
      return true;
    });
    const wrapper = render();
    await flushPromises();
    const sheet = await openSheet(wrapper);
    expect(sheet.text()).toContain('12.5 GERO pool rewards');

    await sheet.get('[data-test="password"]').setValue('secret');
    await wrapper.get('[data-testid="drops-claim-confirm"]').trigger('click');
    await flushPromises();

    expect(flow.signAndSubmit).toHaveBeenCalledWith({ password: 'secret' });
    expect(wrapper.get('[data-test="drops-done"]').text()).toContain(TX_ID);
  });

  it('keeps Claim disabled for a hardware wallet and says why', async () => {
    store.loggedWallet = { id: 2, chain: 'Cardano', network: 'Mainnet', type: 'Ledger', stakeAddress: 'stake1u' };
    const wrapper = render();
    await flushPromises();

    expect(wrapper.get('[data-test="drops-claim"]').attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-test="drops-blocked"]').text()).toBe('Claiming with a hardware wallet is not available yet.');
    await wrapper.get('[data-test="drops-claim"]').trigger('click');
    expect(flow.claim).not.toHaveBeenCalled();
  });

  it('keeps Claim disabled for a watch wallet and says why', async () => {
    store.loggedWallet = { id: 3, chain: 'Cardano', network: 'Mainnet', type: 'Watch', stakeAddress: 'stake1u' };
    const wrapper = render();
    await flushPromises();

    expect(wrapper.get('[data-test="drops-claim"]').attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-test="drops-blocked"]').text()).toContain('watch-only');
  });

  it("says a claim the worker refused did not pass the wallet's checks", async () => {
    claimFails('OUTPUTS');
    const sheet = await openSheet(render());
    expect(sheet.get('[data-testid="drops-claim-error"]').text()).toBe("This claim did not pass the wallet's checks.");
  });

  it('asks for at least 2.5 ADA and says funds being confirmed do not count yet', async () => {
    claimFails('INSUFFICIENT_FUNDS');
    const text = (await openSheet(render())).get('[data-testid="drops-claim-error"]').text();
    expect(text).toContain('at least 2.5 ADA');
    expect(text).toContain('confirmed');
  });

  it.each([
    ['SUBMIT_FAILED', false],
    ['RATE_LIMITED', true],
    ['COSIGN_INVALID', true],
  ] as const)('never says nothing was sent once the claim may have gone out (%s, after co-sign %s)', async (code, afterCosign) => {
    claimFails(code, afterCosign);
    const text = (await openSheet(render())).get('[data-testid="drops-claim-error"]').text();
    expect(text).toContain('may have');
    expect(text).toContain('balance in a minute');
    expect(text.toLowerCase()).not.toContain('nothing was sent');
  });

  it('has its own line for every error kind', async () => {
    const codes: Record<string, string> = {
      checksFailed: 'OUTPUTS',
      buildAgain: 'QUOTE_TTL',
      insufficientFunds: 'INSUFFICIENT_FUNDS',
      syncing: 'TIP_UNKNOWN',
      tryLater: 'TREASURY_BUSY',
      nothingToClaim: 'NOTHING_TO_CLAIM',
      unsupported: 'NETWORK_UNSUPPORTED',
      wrongPassword: 'WRONG_PASSWORD',
      signFailed: 'SIGN_FAILED',
      mayHaveBeenSent: 'SUBMIT_FAILED',
      failed: 'BUILD_FAILED',
    };
    const seen = new Set<string>();
    for (const code of Object.values(codes)) {
      claimFails(code);
      const wrapper = render();
      await flushPromises();
      const text = (await openSheet(wrapper)).get('[data-testid="drops-claim-error"]').text();
      expect(text).not.toMatch(/earn\.drops|errors\./);
      seen.add(text);
      wrapper.unmount();
    }
    claimFails('UNAVAILABLE', true);
    const wrapper = render();
    await flushPromises();
    seen.add((await openSheet(wrapper)).get('[data-testid="drops-claim-error"]').text());
    expect(seen.size).toBe(Object.keys(codes).length + 1);
  });

  it('starts one prepare when Claim is clicked twice', async () => {
    let settle: (ok: boolean) => void = () => {};
    flow.claim.mockImplementation(() => new Promise<boolean>((resolve) => { settle = resolve; }));
    const wrapper = render();
    await flushPromises();
    const button = wrapper.get('[data-test="drops-claim"]');
    await button.trigger('click');
    await button.trigger('click');
    await flushPromises();
    expect(flow.claim).toHaveBeenCalledTimes(1);
    settle(false);
  });

  it('keeps a second prepare from starting while one runs (retry clicked twice)', async () => {
    claimFails('TREASURY_BUSY');
    const wrapper = render();
    await flushPromises();
    const sheet = await openSheet(wrapper);
    flow.claim.mockReset();
    flow.claim.mockImplementation(() => new Promise<boolean>(() => {}));
    const retry = sheet.get('[data-test="drops-sheet-retry"]');
    await retry.trigger('click');
    await retry.trigger('click');
    await flushPromises();
    expect(flow.claim).toHaveBeenCalledTimes(1);
  });

  it('holds the page while a claim is being signed or submitted', async () => {
    const wrapper = render();
    await flushPromises();
    expect(routeGuards.leave).toHaveLength(1);
    expect(routeGuards.leave[0]()).toBe(true);
    await openSheet(wrapper);
    flow.stage.value = 'submitting';
    await flushPromises();
    expect(routeGuards.leave[0]()).toBe(false);
    expect(routeGuards.update[0]()).toBe(false);
    flow.stage.value = 'done';
    await flushPromises();
    expect(routeGuards.leave[0]()).toBe(true);
  });

  it('shows what the claim brings exactly, without rounding a large quantity', async () => {
    flow.balances.value = { projects: [project({ decimals: 6 })], claimFeeLovelace: 1_000_000 };
    claimPrepares(summary({ tokensReceived: [{ unit: POLICY + ASSET, amount: '123456789012345678901230' }] }));
    const wrapper = render();
    await flushPromises();
    const sheet = await openSheet(wrapper);
    expect(sheet.text()).toContain('123456789012345678.90123 GERO pool rewards');
  });

  it('shows no blocked reason while the wallet is still loading', async () => {
    store.loggedWallet = undefined as unknown as Record<string, unknown>;
    const wrapper = render();
    await flushPromises();
    expect(wrapper.find('[data-test="drops-blocked"]').exists()).toBe(false);
  });

  it('links the transaction on the explorer and keeps the logo decorative', async () => {
    flow.signAndSubmit.mockImplementation(async () => {
      flow.submittedTxId.value = TX_ID;
      flow.stage.value = 'done';
      return true;
    });
    const wrapper = render();
    await flushPromises();
    expect(wrapper.get('.drops__logo img').attributes('alt')).toBe('');
    const sheet = await openSheet(wrapper);
    await sheet.get('[data-test="password"]').setValue('secret');
    await wrapper.get('[data-testid="drops-claim-confirm"]').trigger('click');
    await flushPromises();
    const link = wrapper.get('[data-test="drops-explorer"]');
    expect(link.attributes('href')).toBe(`https://explorer.example/${TX_ID}`);
    expect(link.attributes('rel')).toBe('noopener noreferrer');
  });

  it.each([
    ['a path, query or fragment', `${'cd'.repeat(32)}/x?y#z`],
    ['another transaction id', 'ef'.repeat(32)],
  ])('links the prepared id, never what the submit replied (%s)', async (_label, replied) => {
    flow.signAndSubmit.mockImplementation(async () => {
      flow.submittedTxId.value = replied;
      flow.stage.value = 'done';
      return true;
    });
    claimPrepares(summary({ txId: TX_ID.toUpperCase() }));
    const wrapper = render();
    await flushPromises();
    const sheet = await openSheet(wrapper);
    await sheet.get('[data-test="password"]').setValue('secret');
    await wrapper.get('[data-testid="drops-claim-confirm"]').trigger('click');
    await flushPromises();

    expect(wrapper.get('[data-test="drops-explorer"]').attributes('href')).toBe(`https://explorer.example/${TX_ID}`);
    const done = wrapper.get('[data-test="drops-done"]').text();
    expect(done).toContain(TX_ID);
    expect(done).not.toContain(replied);
  });

  it('shows no link when the prepared id is not a transaction id', async () => {
    flow.signAndSubmit.mockImplementation(async () => {
      flow.submittedTxId.value = TX_ID;
      flow.stage.value = 'done';
      return true;
    });
    claimPrepares(summary({ txId: `${TX_ID}/x` }));
    const wrapper = render();
    await flushPromises();
    const sheet = await openSheet(wrapper);
    await sheet.get('[data-test="password"]').setValue('secret');
    await wrapper.get('[data-testid="drops-claim-confirm"]').trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-test="drops-explorer"]').exists()).toBe(false);
  });
});
