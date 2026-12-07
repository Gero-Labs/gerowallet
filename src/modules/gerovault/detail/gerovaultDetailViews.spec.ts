// The vault list and the vault screen over an in-memory store and a mock chain reader: what each
// state shows, the Create and Spend links, the locked UTxOs, the funding banner, the Details layer,
// the tabs, and accepting a restored candidate.
import { TIP_RECHECK_MS, TIP_SETTLE_MS } from './useVaultChain';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, nextTick, ref } from 'vue';
import { createMemoryHistory, createRouter, RouterView, type RouteLocationNormalized } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { displayLabel, numberVerification } from '@/shared/gerovault';
import type { VaultChainReader, VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import GerovaultOverview from '@/modules/gerovault/views/GerovaultOverview.vue';
import GerovaultVault from '@/modules/gerovault/views/GerovaultVault.vue';
import GerovaultTabPanel from '@/modules/gerovault/views/GerovaultTabPanel.vue';
import {
  GEROVAULT_CREATE_ROUTE,
  GEROVAULT_OVERVIEW_ROUTE,
  GEROVAULT_SPEND_ROUTE,
  GEROVAULT_TAB_ROUTES,
  GEROVAULT_TABS,
  GEROVAULT_VAULT_ROUTE,
} from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_CHAIN_READER, GEROVAULT_CHAIN_TICK, GEROVAULT_FUNDING_VERIFIER, GEROVAULT_STORE, GEROVAULT_WALLET } from './context';
import { useQuickActionDialogs } from '@/shared/composables/useQuickActionDialogs';
import { GEROVAULT_KEYLESS_STORE } from '@/modules/gerovault/keyless/useKeylessVault';
import { historyEntries, memoryStore, mockReader, utxo, vaultFixture, withManifest, type VaultFixture } from './__fixtures__/vaultFixtures';
import { GEROVAULT_DRILL_INPUTS, GEROVAULT_STAGE_RESERVATION } from './contextKeys';
import type { StageReservation } from '@/modules/gerovault/release/stageVaultCount';
import type { DrillState } from '@/modules/gerovault/release/firstSpendDrill';
import { Blockchain, Network, WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { askKeystone, cancelKeystone, keystonePrompt } from '@/modules/gerovault/keystone/keystonePrompt';
import { vaultHardwareList } from '@/modules/gerovault/__fixtures__/vaultHardwareList';

vi.mock('@/modules/gerovault/vaultHardware', async original =>
  (await import('@/modules/gerovault/__fixtures__/vaultHardwareList')).listedVaultHardware(original));

enableAutoUnmount(afterEach);

/** Keys, with their parameters, so a test can see what a string was given. */
const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const blank = { render: () => null };

let f: VaultFixture;

beforeAll(async () => {
  f = await vaultFixture();
});

beforeEach(() => {
  localStorage.clear();
});

/** Unless a test says otherwise, the vault has made its first spend (GV-21): its drill is over. */
const DRILL_DONE: DrillState = { kind: 'done', txId: 'cd'.repeat(32) };

async function mountAt(path: string, options: { store: VaultStore; reader?: VaultChainReader; wallet?: boolean; fundingVerified?: boolean; tick?: () => string | undefined; drill?: DrillState; network?: string; stageReservation?: StageReservation }) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: blank },
      {
        path: '/vaults',
        children: [
          { path: '', name: GEROVAULT_OVERVIEW_ROUTE, component: GerovaultOverview },
          { path: 'create', name: GEROVAULT_CREATE_ROUTE, component: blank },
          {
            path: ':vaultId',
            component: GerovaultVault,
            children: [
              { path: '', name: GEROVAULT_VAULT_ROUTE, redirect: (to: RouteLocationNormalized) => ({ name: GEROVAULT_TAB_ROUTES.proposals, params: to.params }) },
              ...GEROVAULT_TABS.map(tab => ({ path: tab, name: GEROVAULT_TAB_ROUTES[tab], component: GerovaultTabPanel })),
            ],
          },
          { path: ':vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: blank },
        ],
      },
    ],
  });
  await router.push(path);
  await router.isReady();
  const reader = options.reader ?? mockReader();
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
    attachTo: document.body,
    global: {
      plugins: [createTestVuetify(), router],
      config: { globalProperties: mockGlobalProperties({ $t }) },
      provide: {
        [GEROVAULT_STORE as symbol]: options.store,
        // The vaults this wallet follows without a key (GV-153): none here.
        [GEROVAULT_KEYLESS_STORE as symbol]: { list: async () => [], get: async () => undefined },
        [GEROVAULT_WALLET as symbol]: () => (options.wallet === false ? undefined : { walletId: 7, network: options.network ?? 'preprod' }),
        [GEROVAULT_CHAIN_READER as symbol]: () => reader,
        ...(options.fundingVerified !== undefined ? { [GEROVAULT_FUNDING_VERIFIER as symbol]: async () => options.fundingVerified } : {}),
        [GEROVAULT_CHAIN_TICK as symbol]: options.tick ?? (() => undefined),
        [GEROVAULT_DRILL_INPUTS as symbol]: { state: async () => options.drill ?? DRILL_DONE, held: async () => ({ lovelace: 0n, assets: 0 }) },
        ...(options.stageReservation ? { [GEROVAULT_STAGE_RESERVATION as symbol]: options.stageReservation } : {}),
      },
    },
  });
  await flushPromises();
  return { wrapper, router, reader };
}

const candidate = (overrides: Partial<VaultRecord> = {}): VaultRecord => ({ ...f.record, status: 'candidate', origin: 'restored', acceptedAt: null, ...overrides });

describe('vault list', () => {
  it('lists accepted vaults with their balance and candidates under their own heading', async () => {
    const other = { ...candidate(), vaultId: 'c'.repeat(64), name: 'Found' };
    const reader = mockReader({ utxos: [utxo(f.address, 1, 12_500_000n)] });
    const { wrapper } = await mountAt('/vaults', { store: memoryStore([f.record, other]), reader });
    const accepted = wrapper.get('[data-test="overview-accepted"]');
    expect(accepted.findAll('[data-test="vault-card"]')).toHaveLength(1);
    expect(accepted.get('[data-test="vault-card-name"]').text()).toBe(displayLabel('Treasury'));
    expect(accepted.get('[data-test="vault-card-balance"]').text()).toContain('"amount":"12.5"');
    const candidates = wrapper.get('[data-test="overview-candidates"]');
    expect(candidates.text()).toContain('gerovault.detail.overview.candidates');
    expect(candidates.get('[data-test="vault-card-candidate"]').text()).toBe('gerovault.detail.candidate.chip');
    expect(candidates.text()).toContain('gerovault.detail.overview.originRestored');
    // A candidate's balance is never read.
    expect(reader.utxos).toHaveBeenCalledTimes(1);
  });

  it('has a working Create button and an Import package entry', async () => {
    const { wrapper, router } = await mountAt('/vaults', { store: memoryStore([]) });
    expect(wrapper.text()).toContain('gerovault.detail.overview.empty');
    const create = wrapper.get('[data-test="overview-create"]');
    expect(create.attributes('disabled')).toBeUndefined();
    await create.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.name).toBe(GEROVAULT_CREATE_ROUTE);

    await router.push('/vaults');
    await flushPromises();
    await wrapper.get('[data-test="overview-import"]').trigger('click');
    await flushPromises();
    expect(document.body.querySelector('[data-test="recovery-import"]')).not.toBeNull();
  });

  it('says so when the store cannot be read, and reads again on retry', async () => {
    const store = memoryStore([f.record], { failList: true });
    const { wrapper } = await mountAt('/vaults', { store });
    expect(wrapper.find('[data-test="overview-unavailable"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain('gerovault.detail.overview.empty');
    vi.mocked(store.list).mockResolvedValue([f.record]);
    await wrapper.get('[data-test="overview-unavailable"] button').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('[data-test="vault-card"]')).toHaveLength(1);
  });

  it('opens a card on the vault screen', async () => {
    const { wrapper, router } = await mountAt('/vaults', { store: memoryStore([f.record]) });
    await wrapper.get('[data-test="vault-card"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe(`/vaults/${f.id}/home`);
  });
});

describe('vault screen', () => {
  // The deposit banner says what is true on this device, and offers the step there is (preprod run).
  it('asks to verify the cosigners left, with a way to see who', async () => {
    const record = withManifest(f.record, f.manifest);
    const { wrapper, router } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([record]) });
    const banner = wrapper.get('[data-test="vault-funding-blocked"]');
    expect(banner.text()).toContain('gerovault.detail.funding.verifyTitle');
    expect(banner.text()).toContain('gerovault.detail.funding.VERIFY_COSIGNERS {"checked":0,"total":2}');
    await wrapper.get('[data-test="vault-funding-owners"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe(`/vaults/${f.id}/policy`);
  });

  it('says deposits wait for linked devices once every cosigner is verified, with nothing to press', async () => {
    const verified = [f.people[1], f.people[2]].map(p => numberVerification(f.manifest, p.credential, 1_800_000_000));
    const record = { ...withManifest(f.record, f.manifest), verifications: verified };
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([record]) });
    const banner = wrapper.get('[data-test="vault-funding-blocked"]');
    expect(banner.text()).toContain('gerovault.detail.funding.laterTitle');
    expect(banner.text()).toContain('gerovault.detail.funding.LINK_DEVICES');
    expect(wrapper.find('[data-test="vault-funding-owners"]').exists()).toBe(false);
  });

  it('shows the name, threshold, address, balance without locked UTxOs, the funding banner and Spend', async () => {
    const reader = mockReader({
      utxos: [
        utxo(f.address, 1, 5_000_000n, { assets: { HOSKY: 10n } }),
        utxo(f.address, 2, 9_000_000n, { datumHash: 'd'.repeat(64) }),
      ],
    });
    const { wrapper, router } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([f.record]), reader });
    expect(wrapper.get('[data-test="vault-name"]').text()).toBe(displayLabel('Treasury'));
    expect(wrapper.get('[data-test="vault-threshold-chip"]').text()).toContain('"threshold":2,"owners":3');
    expect(wrapper.get('[data-test="vault-address-value"]').text().replace(/\s/g, '')).toBe(f.address);
    expect(wrapper.get('[data-test="vault-balance-ada"]').text()).toContain('"amount":"5.00"'); // (2 decimals, user-approved 29 Nov 2026)
    expect(wrapper.get('[data-test="vault-balance-locked"]').text()).toContain('"count":1,"amount":"9"');
    // The tile counts the other assets and links to the Assets tab, which lists them (GV-97).
    expect(wrapper.get('[data-test="vault-balance-asset-count"]').text()).toContain('"count":1');
    expect(wrapper.find('[data-test="vault-balance-assets-link"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="vault-funding-blocked"]').text()).toContain('gerovault.detail.funding.NO_MANIFEST');
    expect(reader.utxos).toHaveBeenCalledWith(f.address, expect.anything());

    await wrapper.get('[data-test="vault-spend"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.name).toBe(GEROVAULT_SPEND_ROUTE);
    expect(router.currentRoute.value.params['vaultId']).toBe(f.id);
  });

  it('shows the address as one string, its prefix and last characters bold', async () => {
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([f.record]) });
    const value = wrapper.get('[data-test="vault-address-value"]');
    expect(value.text()).toContain(f.address);
    expect(value.findAll('b').map(b => b.text())).toEqual([f.address.slice(0, f.address.lastIndexOf('1') + 1), f.address.slice(-6)]);
  });

  it('offers Deposit only once deposits are open, and it opens Send to the vault address', async () => {
    const dialogs = useQuickActionDialogs();
    dialogs.closeDialog();
    const record = withManifest(f.record, f.manifest);
    const blocked = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([record]), fundingVerified: false });
    expect(blocked.wrapper.find('[data-test="vault-funding-blocked"]').exists()).toBe(true);
    expect(blocked.wrapper.find('[data-test="vault-deposit"]').exists()).toBe(false);
    blocked.wrapper.unmount();

    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([record]), fundingVerified: true });
    expect(wrapper.find('[data-test="vault-funding-blocked"]').exists()).toBe(false);
    await wrapper.get('[data-test="vault-deposit"]').trigger('click');
    expect(dialogs.state.activeDialog).toBe('SEND');
    expect(dialogs.state.sendAddress).toBe(f.address);
    dialogs.closeDialog();
    expect(dialogs.state.sendAddress).toBeNull();
  });

  it('reads the balance again a moment after a new block, without a loading flash', async () => {
    const tip = ref('block-1');
    const reader = mockReader({ utxos: [] });
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([f.record]), reader, tick: () => tip.value });
    expect(wrapper.get('[data-test="vault-balance-ada"]').text()).toContain('"amount":"0.00"'); // (2 decimals, user-approved 29 Nov 2026)
    expect(reader.utxos).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    try {
      reader.utxos.mockResolvedValue([utxo(f.address, 1, 1_000_000_000n)]);
      tip.value = 'block-2';
      await nextTick();
      await vi.advanceTimersByTimeAsync(2000);
      expect(reader.utxos).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      await flushPromises();
      expect(reader.utxos).toHaveBeenCalledTimes(2);
      expect(wrapper.get('[data-test="vault-balance-ada"]').text()).toContain('"amount":"1,000.00"'); // (2 decimals, user-approved 29 Nov 2026)

      // A read that fails after a block keeps the last balance on screen.
      reader.utxos.mockRejectedValue(new Error('nexus down'));
      tip.value = 'block-3';
      await nextTick();
      await vi.advanceTimersByTimeAsync(3000);
      await flushPromises();
      expect(wrapper.get('[data-test="vault-balance-ada"]').text()).toContain('"amount":"1,000.00"'); // (2 decimals, user-approved 29 Nov 2026)
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens the QR on request', async () => {
    // The QR opens in a dialog, rendered outside the vault page (user-approved 30 Nov 2026).
    // Offered once deposits are open (review finding M3; fundingVerified added, user-approved 30 Nov 2026).
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([withManifest(f.record, f.manifest)]), fundingVerified: true });
    expect(document.body.querySelector('[data-test="vault-qr"]')).toBeNull();
    await wrapper.get('[data-test="vault-address-qr-toggle"]').trigger('click');
    await flushPromises();
    expect(document.body.querySelector('[data-test="vault-qr"]')).not.toBeNull();
    (document.body.querySelector('[data-test="vault-address-qr-done"]') as HTMLElement).click();
    await flushPromises();
    expect(document.body.querySelector('[data-test="vault-address-qr-dialog"]')).toBeNull();
  });

  it('offers no QR and no Copy before deposits open, and says not to send funds yet', async () => {
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([withManifest(f.record, f.manifest)]), fundingVerified: false });
    expect(wrapper.get('[data-test="vault-address-value"]').text().replace(/\s/g, '')).toBe(f.address);
    expect(wrapper.find('[data-test="vault-address-qr-toggle"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="vault-address"]').find('.chunked-value__copy').exists()).toBe(false);
    expect(wrapper.get('[data-test="vault-address-closed"]').text()).toBe('gerovault.detail.address.notOpen');
  });

  it('hides the address and Receive until the vault has made its first spend, and says what the drill asks (GV-21)', async () => {
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([withManifest(f.record, f.manifest)]), fundingVerified: true, drill: { kind: 'in_force' } });
    expect(wrapper.find('[data-test="vault-address-value"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="vault-address-qr-toggle"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="vault-address-drill"]').text()).toBe('gerovault.drill.addressHidden');
    expect(wrapper.get('[data-test="vault-drill"]').text()).toContain("Until this vault has sent once with 2 owners' signatures, put at most 100 ADA in it with Deposit");
    // This wallet is an owner: its own Send is the drill deposit.
    expect(wrapper.find('[data-test="vault-deposit"]').exists()).toBe(true);
  });

  it('keeps Receive closed while the drill cannot be read, and offers Deposit only to an owner during it', async () => {
    const unknown = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([withManifest(f.record, f.manifest)]), fundingVerified: true, drill: { kind: 'unknown' } });
    expect(unknown.wrapper.find('[data-test="vault-address-qr-toggle"]').exists()).toBe(false);
    expect(unknown.wrapper.get('[data-test="vault-drill"]').text()).toContain("couldn't check whether the vault has sent its first transaction");
    unknown.wrapper.unmount();
    const backup = { ...f.record, participants: f.record.participants.map(p => (p.self ? { ...p, role: 'backupHolder' as const } : p)) };
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([withManifest(backup, f.manifest)]), fundingVerified: true, drill: { kind: 'in_force' } });
    expect(wrapper.find('[data-test="vault-deposit"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="vault-drill"]').text()).toContain('only an owner puts money in it: at most 100 ADA');
  });

  it('shows the scripts and the vault id only in the Details layer', async () => {
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([f.record]) });
    expect(wrapper.find('[data-test="vault-technical"]').exists()).toBe(false);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', cancelable: true }));
    await nextTick();
    expect(wrapper.get('[data-test="vault-technical-id"]').text().replace(/\s/g, '')).toBe(f.id);
    expect(wrapper.get('[data-test="vault-technical-payment-cbor"]').text().replace(/\s/g, '')).toBe(f.vault.payment.cbor);
    expect(wrapper.get('[data-test="vault-technical-stake-hash"]').text().replace(/\s/g, '')).toBe(f.vault.stake.hash);
    expect(wrapper.get('.gerovault-vault__id .g-mono').text()).toBe(f.id);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', cancelable: true }));
    await nextTick();
    expect(wrapper.find('[data-test="vault-technical"]').exists()).toBe(false);
  });

  it('has the four tabs: participants with their labels, history from the reader, and the recovery package', async () => {
    const reader = mockReader({ history: (page: number) => (page === 1 ? historyEntries(20) : historyEntries(3, 20)) });
    const { wrapper, router } = await mountAt(`/vaults/${f.id}/policy`, { store: memoryStore([f.record]), reader });
    const tabs = wrapper.findAll('[role="tab"]');
    expect(tabs.map(t => t.text())).toEqual(['gerovault.tabs.home', 'gerovault.tabs.assets', 'gerovault.tabs.proposals', 'gerovault.tabs.staking', 'gerovault.tabs.governance', 'gerovault.tabs.policy', 'gerovault.tabs.history', 'common.settings']);

    expect(wrapper.get('[data-test="vault-threshold"]').text()).toContain('"threshold":2,"owners":3');
    const people = wrapper.findAll('[data-test="vault-participant"]');
    expect(people).toHaveLength(3);
    const text = people.map(p => p.text()).join('\n');
    expect(text).toContain(displayLabel('Alice'));
    expect(text).toContain(displayLabel('Bob'));
    expect(text).toContain('gerovault.detail.participants.you');
    expect(wrapper.findAll('[data-test="vault-participant-check"]')).toHaveLength(2);
    expect(wrapper.text()).toContain('gerovault.detail.check.unchecked');

    await router.push(`/vaults/${f.id}/history`);
    await flushPromises();
    expect(wrapper.findAll('[data-test="vault-history-row"]')).toHaveLength(20);
    await wrapper.get('[data-test="vault-history-more"]').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('[data-test="vault-history-row"]')).toHaveLength(23);
    expect(wrapper.find('[data-test="vault-history-more"]').exists()).toBe(false);

    await router.push(`/vaults/${f.id}/settings`);
    await flushPromises();
    expect(wrapper.get('[data-test="recovery-panel-status"]').text()).toContain('gerovault.detail.recovery.neverExported');
    await wrapper.get('[data-test="recovery-panel-export"]').trigger('click');
    await flushPromises();
    expect(document.body.querySelector('[data-test="recovery-export"]')?.textContent).toContain('gerovault.detail.recovery.cannotMoveFunds');
  });

  it('offers a retry when the reader fails', async () => {
    const reader = mockReader({ utxos: new Error('down') });
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([f.record]), reader });
    expect(wrapper.find('[data-test="vault-balance-error"]').exists()).toBe(true);
    reader.utxos.mockResolvedValue([utxo(f.address, 1, 1_000_000n)]);
    await wrapper.get('[data-test="vault-balance-error"] button').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-test="vault-balance-ada"]').text()).toContain('"amount":"1.00"'); // (2 decimals, user-approved 29 Nov 2026)
  });

  it('accepts a restored candidate only after the user confirms, and blocks Spend until then', async () => {
    const store = memoryStore([candidate()]);
    const { wrapper } = await mountAt(`/vaults/${f.id}/policy`, { store });
    expect(wrapper.find('[data-test="vault-candidate-chip"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="vault-spend"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="vault-funding-blocked"]').text()).toContain('gerovault.detail.funding.CANDIDATE');
    expect(wrapper.text()).toContain('gerovault.detail.recovery.claim');

    const accept = wrapper.get('[data-test="candidate-accept-button"]');
    expect(accept.attributes('disabled')).toBeDefined();
    await wrapper.get('[data-test="candidate-accept-agree"] input').setValue(true);
    expect(wrapper.get('[data-test="candidate-accept-button"]').attributes('disabled')).toBeUndefined();
    await wrapper.get('[data-test="candidate-accept-button"]').trigger('click');
    await flushPromises();
    expect(store.accept).toHaveBeenCalledWith(7, f.id);
    expect(wrapper.find('[data-test="vault-candidate"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="vault-spend"]').exists()).toBe(true);
  });

  // The release stage's vault count (GV-37): a never-used candidate accepted here is a new vault.
  describe('accepting a candidate on a capped network', () => {
    const FULL = { ok: false as const, reason: 'STAGE_FULL' as const, stage: 0 as const, max: 5, held: 5 };
    const fullReservation = () => ({ reserve: vi.fn(async () => ({ check: FULL, token: null })), release: vi.fn(async () => undefined) });
    async function acceptOnMainnet(reader: VaultChainReader, stageReservation: StageReservation) {
      const store = memoryStore([candidate({ network: 'mainnet' })]);
      const { wrapper } = await mountAt(`/vaults/${f.id}/policy`, { store, reader, network: 'mainnet', stageReservation });
      await wrapper.get('[data-test="candidate-accept-agree"] input').setValue(true);
      await wrapper.get('[data-test="candidate-accept-button"]').trigger('click');
      await flushPromises();
      return { wrapper, store };
    }

    it('refuses a never-used vault once this device holds the count of the stage', async () => {
      const stageReservation = fullReservation();
      const { wrapper, store } = await acceptOnMainnet(mockReader({ utxos: [], history: [] }), stageReservation);
      expect(stageReservation.reserve).toHaveBeenCalledWith('mainnet', { adding: [f.id] });
      expect(store.accept).not.toHaveBeenCalled();
      expect(wrapper.get('[data-test="vault-candidate-stage-full"]').text()).toContain('gerovault.release.countFull');
    });

    it('never counts a vault in use: that is a recovery', async () => {
      const stageReservation = fullReservation();
      const { store } = await acceptOnMainnet(mockReader({ utxos: [utxo(f.address, 1, 4_000_000n)], history: [] }), stageReservation);
      expect(stageReservation.reserve).not.toHaveBeenCalled();
      expect(store.accept).toHaveBeenCalledWith(7, f.id);
    });
  });

  it('leaves a vault still being created to the create flow', async () => {
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([candidate({ origin: 'created' })]) });
    expect(wrapper.text()).toContain('gerovault.detail.candidate.created');
    expect(wrapper.find('[data-test="candidate-accept"]').exists()).toBe(false);
  });

  it('says a vault this wallet does not hold is not found, and shows no tabs', async () => {
    const { wrapper } = await mountAt(`/vaults/${'e'.repeat(64)}/proposals`, { store: memoryStore([f.record]) });
    expect(wrapper.find('[data-test="vault-not-found"]').exists()).toBe(true);
    expect(wrapper.findAll('[role="tab"]')).toHaveLength(0);
    const malformed = await mountAt('/vaults/abc/proposals', { store: memoryStore([f.record]) });
    expect(malformed.wrapper.find('[data-test="vault-not-found"]').exists()).toBe(true);
  });
});

describe('vault history pages (review finding)', () => {
  it('keeps "Load more" when a full page of rows merges into fewer transactions', async () => {
    // 20 provider rows, one transaction listed twice (an input and an output at the vault): 19 entries.
    const reader = mockReader({ history: historyEntries(19) });
    reader.history.mockImplementation(async (_address, read) => {
      read?.onPage?.(20);
      return historyEntries(19);
    });
    const { wrapper } = await mountAt(`/vaults/${f.id}/history`, { store: memoryStore([f.record]), reader });
    await flushPromises();
    expect(wrapper.findAll('[data-test="vault-history-row"]')).toHaveLength(19);
    expect(wrapper.find('[data-test="vault-history-more"]').exists()).toBe(true);
  });
});

describe('a restored vault (review finding)', () => {
  it('says deposits stay closed on this device and offers no step that leads nowhere', async () => {
    const restored = { ...withManifest(f.record, f.manifest), origin: 'restored' as const };
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([restored]), fundingVerified: false });
    const banner = wrapper.get('[data-test="vault-funding-blocked"]');
    expect(banner.text()).toContain('gerovault.detail.funding.RESTORED');
    expect(wrapper.find('[data-test="vault-funding-owners"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="vault-funding-link"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="vault-deposit"]').exists()).toBe(false);
  });
});

describe('a new block Nexus has not indexed yet (live check of #1802)', () => {
  it('reads once more later, so the balance follows without waiting for the next block', async () => {
    const tip = ref('block-1');
    const reader = mockReader({ utxos: [] });
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, { store: memoryStore([f.record]), reader, tick: () => tip.value });
    expect(reader.utxos).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    try {
      // The read 3 s after the block still sees the old outputs; Nexus has them by the second read.
      tip.value = 'block-2';
      await nextTick();
      await vi.advanceTimersByTimeAsync(TIP_SETTLE_MS);
      await flushPromises();
      expect(reader.utxos).toHaveBeenCalledTimes(2);
      expect(wrapper.get('[data-test="vault-balance-ada"]').text()).toContain('"amount":"0.00"');
      reader.utxos.mockResolvedValue([utxo(f.address, 1, 5_000_000n)]);
      await vi.advanceTimersByTimeAsync(TIP_RECHECK_MS - TIP_SETTLE_MS);
      await flushPromises();
      expect(reader.utxos).toHaveBeenCalledTimes(3);
      expect(wrapper.get('[data-test="vault-balance-ada"]').text()).toContain('"amount":"5.00"');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the overview on a network closed to new vaults (review of #1903)', () => {
  it('still hosts the Keystone sheet, so recovery import can read the keys instead of waiting forever', async () => {
    vaultHardwareList.types = ['Ledger', 'Keystone'];
    const before = walletStore.loggedWallet;
    // Mainnet while isVaultsMainnetEnabled is off: Create and joining are closed, recovery is not.
    walletStore.loggedWallet = { id: 7, name: 'K3', chain: Blockchain.CARDANO, network: Network.MAINNET, type: WalletType.Keystone, accountIndex: 0 } as never;
    try {
      await mountAt('/vaults', { store: memoryStore([]) });
      const asked = askKeystone({ step: 'export', request: { type: 'qr-hardware-call', cbor: 'a0' }, answerTypes: ['crypto-multi-accounts'] });
      expect(keystonePrompt.current).not.toBeNull();
      cancelKeystone();
      await expect(asked).rejects.toMatchObject({ code: 'KEYSTONE_CANCELLED' });
    } finally {
      walletStore.loggedWallet = before;
      vaultHardwareList.types = null;
    }
  });
});
