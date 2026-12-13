// A vault's look on the Vaults screen and the vault header, mounted over an in-memory store: the
// default (Graphite and the shield), a customized vault (preset, initials, description), stored
// images drawn from their bytes, and candidates left plain. Template text renders as keys.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { displayLabel } from '@/shared/gerovault';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import GerovaultOverview from '@/modules/gerovault/views/GerovaultOverview.vue';
import GerovaultVault from '@/modules/gerovault/views/GerovaultVault.vue';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_OVERVIEW_ROUTE, GEROVAULT_SPEND_ROUTE, GEROVAULT_TAB_ROUTES, GEROVAULT_TABS, GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_CHAIN_READER, GEROVAULT_CHAIN_TICK, GEROVAULT_FUNDING_VERIFIER, GEROVAULT_STORE, GEROVAULT_WALLET } from '@/modules/gerovault/detail/context';
import { GEROVAULT_DRILL_INPUTS } from '@/modules/gerovault/detail/contextKeys';
import { memoryStore, mockReader, utxo, vaultFixture, type VaultFixture } from '@/modules/gerovault/detail/__fixtures__/vaultFixtures';
import { stubEverythingOnScreen } from '@/modules/gerovault/detail/__fixtures__/nearScreen';
import { bannerImage, picture } from './__fixtures__/webp';
import type { VaultLook } from './lookRules';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const blank = { render: () => null };

let f: VaultFixture;
beforeAll(async () => {
  f = await vaultFixture();
});

let made: string[];
let revoked: string[];
beforeEach(() => {
  localStorage.clear();
  made = [];
  revoked = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    const url = `blob:look-${made.length}-${(blob as Blob).type}`;
    made.push(url);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => { revoked.push(url); });
  stubEverythingOnScreen();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const withLook = (look: VaultLook | undefined, overrides: Partial<VaultRecord> = {}): VaultRecord => ({ ...f.record, ...(look ? { look } : {}), ...overrides });

async function mountAt(path: string, store: VaultStore) {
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
            name: GEROVAULT_VAULT_ROUTE,
            component: GerovaultVault,
            children: GEROVAULT_TABS.map(tab => ({ path: tab === 'home' ? '' : tab, name: GEROVAULT_TAB_ROUTES[tab], component: blank })),
          },
          { path: ':vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: blank },
        ],
      },
    ],
  });
  await router.push(path);
  await router.isReady();
  const reader = mockReader({ utxos: [utxo(f.address, 1, 12_500_000n)] });
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
    attachTo: document.body,
    global: {
      plugins: [createTestVuetify(), router],
      config: { globalProperties: mockGlobalProperties({ $t }) },
      stubs: { VaultInvitationsPanel: true, VaultInvitationsSettings: true },
      provide: {
        [GEROVAULT_STORE as symbol]: store,
        [GEROVAULT_WALLET as symbol]: () => ({ walletId: 7, network: 'preprod' }),
        [GEROVAULT_CHAIN_READER as symbol]: () => reader,
        [GEROVAULT_FUNDING_VERIFIER as symbol]: async () => true,
        [GEROVAULT_CHAIN_TICK as symbol]: () => undefined,
        // The vault has made its first spend (GV-21): its card shows the address.
        [GEROVAULT_DRILL_INPUTS as symbol]: { state: async () => ({ kind: 'done' as const, txId: 'cd'.repeat(32) }), held: async () => ({ lovelace: 0n, assets: 0 }) },
      },
    },
  });
  await flushPromises();
  return { wrapper, router };
}

describe('the Vaults screen', () => {
  it('draws a vault never customized on Graphite with the shield, and says how to change it', async () => {
    const { wrapper } = await mountAt('/vaults', memoryStore([f.record]));
    const card = wrapper.get('[data-test="overview-accepted"] [data-test="vault-card"]');
    expect(card.get('[data-test="vault-banner"]').attributes('data-banner')).toBe('graphite');
    expect(card.get('[data-test="vault-banner"]').classes()).toContain('vault-banner--graphite');
    expect(card.get('[data-test="vault-avatar"]').attributes('data-avatar')).toBe('shield');
    expect(card.get('[data-test="vault-card-description"]').text()).toBe('gerovault.look.noDescription');
    // What the card said before, it still says.
    expect(card.get('[data-test="vault-card-name"]').text()).toBe(displayLabel('Treasury'));
    expect(card.get('[data-test="vault-card-balance"]').text()).toContain('"amount":"12.5"');
    expect(card.get('[data-test="vault-card-threshold"]').text()).toContain('"threshold":2,"owners":3');
    expect(card.text()).toContain('gerovault.look.kindLine {"network":"preprod"}');
    // The address is on the card in full with Details off: a look never stands in for it.
    expect(card.get('[data-test="vault-card-address"]').text().replace(/\s/g, '')).toBe(f.address);
    expect(card.get('[data-test="vault-avatar"]').classes()).toContain('vault-avatar--xl');
    expect(card.find('img').exists()).toBe(false);
    expect(made).toEqual([]);
  });

  it('draws a customized vault on its preset, with initials and its description as text', async () => {
    const hostile = '<img src=x onerror=alert(1)> Payroll';
    const { wrapper } = await mountAt('/vaults', memoryStore([withLook({ banner: { preset: 'lagoon' }, description: hostile })]));
    const card = wrapper.get('[data-test="vault-card"]');
    expect(card.get('[data-test="vault-banner"]').attributes('data-banner')).toBe('lagoon');
    const avatar = card.get('[data-test="vault-avatar"]');
    expect(avatar.attributes('data-avatar')).toBe('initials');
    expect(avatar.text()).toBe('T');
    expect(avatar.classes()).toContain('vault-avatar--lagoon');
    // Text, never markup.
    expect(card.get('[data-test="vault-card-description"]').text()).toBe(displayLabel(hostile));
    expect(card.get('[data-test="vault-card-address"]').text().replace(/\s/g, '')).toBe(f.address);
    expect(card.find('img').exists()).toBe(false);
  });

  it('draws stored images from their bytes, and frees them when the screen goes', async () => {
    const { wrapper } = await mountAt('/vaults', memoryStore([withLook({ banner: { image: bannerImage() }, picture: picture() })]));
    const card = wrapper.get('[data-test="vault-card"]');
    expect(card.get('[data-test="vault-banner"]').attributes('data-banner')).toBe('image');
    expect(card.get('[data-test="vault-avatar"]').attributes('data-avatar')).toBe('picture');
    const sources = card.findAll('img').map(img => img.attributes('src'));
    expect(sources).toHaveLength(2);
    expect(sources.every(src => src?.startsWith('blob:look-') && src.endsWith('image/webp'))).toBe(true);
    expect([...made].sort()).toEqual([...(sources as string[])].sort());
    // A look with a picture and no description leaves the line empty: no prompt.
    expect(card.get('[data-test="vault-card-description"]').text()).toBe('');
    wrapper.unmount();
    expect([...revoked].sort()).toEqual([...made].sort());
  });

  it('never draws bytes that are not WebP, whatever the row says', async () => {
    const forged = { type: 'image/webp', width: 256, height: 256, bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>') } as const;
    const { wrapper } = await mountAt('/vaults', memoryStore([withLook({ picture: forged })]));
    expect(wrapper.get('[data-test="vault-card"]').find('img').exists()).toBe(false);
    expect(made).toEqual([]);
  });

  it('leaves a candidate as the plain row it was', async () => {
    const candidate = withLook({ banner: { preset: 'ember' } }, { status: 'candidate', origin: 'restored', acceptedAt: null, vaultId: 'c'.repeat(64) });
    const { wrapper } = await mountAt('/vaults', memoryStore([f.record, candidate]));
    const row = wrapper.get('[data-test="overview-candidates"] [data-test="vault-card"]');
    expect(row.find('[data-test="vault-banner"]').exists()).toBe(false);
    expect(row.find('[data-test="vault-avatar"]').exists()).toBe(false);
    expect(row.get('[data-test="vault-card-candidate"]').text()).toBe('gerovault.detail.candidate.chip');
  });
});

describe('the vault header', () => {
  it('shows the default look and a Customize button on an accepted vault', async () => {
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, memoryStore([f.record]));
    const header = wrapper.get('[data-test="vault-look-header"]');
    expect(header.get('[data-test="vault-banner"]').attributes('data-banner')).toBe('graphite');
    expect(header.get('[data-test="vault-avatar"]').attributes('data-avatar')).toBe('shield');
    expect(header.get('[data-test="vault-name"]').text()).toBe(displayLabel('Treasury'));
    expect(header.find('[data-test="vault-description"]').exists()).toBe(false);
    expect(header.get('[data-test="vault-header-balance"]').text()).toContain('"amount":"12.5"');
    expect(header.find('[data-test="vault-customize"]').exists()).toBe(true);
  });

  it('shows the banner, the picture and the description the owner gave it', async () => {
    const look: VaultLook = { banner: { preset: 'ember' }, picture: picture(), description: 'School fees and the house fund.' };
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, memoryStore([withLook(look)]));
    const header = wrapper.get('[data-test="vault-look-header"]');
    expect(header.get('[data-test="vault-banner"]').attributes('data-banner')).toBe('ember');
    expect(header.get('[data-test="vault-avatar"]').attributes('data-avatar')).toBe('picture');
    expect(header.get('[data-test="vault-avatar"] img').attributes('src')).toBe(made[0]);
    expect(header.get('[data-test="vault-description"]').text()).toBe(displayLabel('School fees and the house fund.'));
  });

  it('opens the Customize dialog from the header', async () => {
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, memoryStore([f.record]));
    expect(document.body.querySelector('[data-test="vault-look-dialog"]')).toBeNull();
    await wrapper.get('[data-test="vault-customize"]').trigger('click');
    await flushPromises();
    expect(document.body.querySelector('[data-test="vault-look-dialog"]')).not.toBeNull();
  });

  it('offers no Customize on a candidate', async () => {
    const candidate = withLook(undefined, { status: 'candidate', origin: 'restored', acceptedAt: null });
    const { wrapper } = await mountAt(`/vaults/${f.id}/proposals`, memoryStore([candidate]));
    expect(wrapper.find('[data-test="vault-look-header"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="vault-customize"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="vault-header-balance"]').exists()).toBe(false);
  });
});
