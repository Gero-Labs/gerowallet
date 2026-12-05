// The vaults overview during the first-spend drill (GV-21, GV-134): a card shows its vault's address
// only once the drill is known to be over, keeps the same room while it is read, reads near the
// screen first and a few at a time, and never reads again a drill it found over.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, KeepAlive, nextTick, ref, type VNode } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { VaultChainReader, VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import GerovaultOverview from '@/modules/gerovault/views/GerovaultOverview.vue';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_OVERVIEW_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_CHAIN_READER, GEROVAULT_CHAIN_TICK, GEROVAULT_STORE, GEROVAULT_WALLET } from './context';
import { GEROVAULT_DRILL_INPUTS } from './contextKeys';
import { memoryStore, mockReader, utxo, vaultFixture, type VaultFixture } from './__fixtures__/vaultFixtures';
import { TIP_SETTLE_MS } from './useVaultChain';
import { stubEverythingOnScreen } from './__fixtures__/nearScreen';
import type { DrillInputs, DrillState } from '@/modules/gerovault/release/firstSpendDrill';
import { MAX_READS } from '@/modules/gerovault/release/useCardDrill';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const blank = { render: () => null };
const DONE: DrillState = { kind: 'done', txId: 'cd'.repeat(32) };
const IN_FORCE: DrillState = { kind: 'in_force' };

let f: VaultFixture;

beforeAll(async () => {
  f = await vaultFixture();
});

beforeEach(() => {
  localStorage.clear();
  stubEverythingOnScreen();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** `count` accepted vaults (the fixture's scripts, so the same address), ids 01.., names Vault 1.. */
function vaults(count: number, overrides: Partial<VaultRecord> = {}): VaultRecord[] {
  return Array.from({ length: count }, (_, i) => ({ ...f.record, vaultId: (i + 1).toString(16).padStart(64, '0'), name: `Vault ${i + 1}`, ...overrides }));
}

/** Drill inputs that count their reads and answer from `answer` (by vault id), each read settled by hand when `manual`. */
function countingInputs(answer: (record: VaultRecord) => DrillState | Promise<DrillState>) {
  const state = vi.fn(async (record: VaultRecord) => answer(record));
  const inputs: DrillInputs = { state, held: async () => ({ lovelace: 0n, assets: 0 }) };
  return { inputs, state };
}

async function mountOverview(store: VaultStore, inputs: DrillInputs, options: { reader?: VaultChainReader; tick?: () => string | undefined } = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: blank },
      {
        path: '/vaults',
        children: [
          { path: '', name: GEROVAULT_OVERVIEW_ROUTE, component: GerovaultOverview },
          { path: 'create', name: GEROVAULT_CREATE_ROUTE, component: blank },
          { path: ':vaultId', name: GEROVAULT_TAB_ROUTES.home, component: blank },
        ],
      },
    ],
  });
  await router.push('/vaults');
  await router.isReady();
  // The overview lives in <keep-alive>, as in the app.
  const host = defineComponent({
    render: () => h(RouterView, null, { default: ({ Component }: { Component: VNode | undefined }) => h(KeepAlive, null, Component ? [Component] : []) }),
  });
  const wrapper = mount(host, {
    attachTo: document.body,
    global: {
      plugins: [createTestVuetify(), router],
      config: { globalProperties: mockGlobalProperties({ $t }) },
      stubs: { VaultInvitationsPanel: true, VaultInvitationsSettings: true },
      provide: {
        [GEROVAULT_STORE as symbol]: store,
        [GEROVAULT_WALLET as symbol]: () => ({ walletId: 7, network: 'preprod' }),
        [GEROVAULT_CHAIN_READER as symbol]: () => options.reader ?? mockReader(),
        [GEROVAULT_CHAIN_TICK as symbol]: options.tick ?? (() => undefined),
        [GEROVAULT_DRILL_INPUTS as symbol]: inputs,
      },
    },
  });
  await flushPromises();
  return { wrapper, router };
}

const cards = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('[data-test="overview-accepted"] [data-test="vault-card"]');
const addressText = (card: ReturnType<ReturnType<typeof mount>['get']>) => card.find('[data-test="vault-card-address"]');

describe('a vault card during the first-spend drill', () => {
  it('shows no address while the drill is in force, and says when it opens', async () => {
    const { inputs } = countingInputs(() => IN_FORCE);
    const { wrapper } = await mountOverview(memoryStore(vaults(1)), inputs);
    const card = cards(wrapper)[0];
    expect(addressText(card).exists()).toBe(false);
    expect(card.text().replace(/\s/g, '')).not.toContain(f.address);
    expect(card.html()).not.toContain(f.address.slice(-12));
    const note = card.get('[data-test="vault-card-address-hidden"]');
    expect(note.text()).toBe('gerovault.drill.cardAddressHidden');
    expect(note.classes()).not.toContain('vault-card-address__layer--off');
  });

  it('shows no address when the drill cannot be read', async () => {
    const { inputs } = countingInputs(() => { throw new Error('offline'); });
    const { wrapper } = await mountOverview(memoryStore(vaults(1)), inputs);
    const card = cards(wrapper)[0];
    expect(addressText(card).exists()).toBe(false);
    expect(card.get('[data-test="vault-card-address-slot"]').attributes('data-state')).toBe('drill');
  });

  it('shows the address in full once the drill is over, as before', async () => {
    const { inputs } = countingInputs(() => DONE);
    const { wrapper } = await mountOverview(memoryStore(vaults(1)), inputs);
    const card = cards(wrapper)[0];
    expect(addressText(card).text().replace(/\s/g, '')).toBe(f.address);
    expect(card.get('[data-test="vault-card-address-hidden"]').classes()).toContain('vault-card-address__layer--off');
  });

  // happy-dom lays nothing out, so this checks what keeps the height: every state stacks the same
  // layers (the address or a stand-in of its length, and the drill's line) in one grid cell.
  it('keeps the same layers while the drill is read, and shows nothing of the address', async () => {
    let settle!: (s: DrillState) => void;
    const { inputs } = countingInputs(() => new Promise<DrillState>(resolve => { settle = resolve; }));
    const { wrapper } = await mountOverview(memoryStore(vaults(1)), inputs);
    const slot = () => cards(wrapper)[0].get('[data-test="vault-card-address-slot"]');
    // Reading: neither the address nor the drill's line shows, but both keep their room.
    expect(slot().attributes('data-state')).toBe('reading');
    const layers = (): { text: string; off: boolean }[] =>
      slot().findAll('.vault-card-address__layer:not(.g-skeleton)').map(l => ({ text: l.text().replace(/\s/g, ''), off: l.classes().includes('vault-card-address__layer--off') }));
    const reading = layers();
    expect(reading).toHaveLength(2);
    expect(reading.every(l => l.off)).toBe(true);
    // The stand-in is as long as the address, in the same face, and is not the address.
    expect(reading[0].text).toHaveLength(f.address.length);
    expect(reading[0].text).not.toBe(f.address);
    expect(reading[0].text.startsWith('addr_test1')).toBe(true);
    expect(reading[1].text).toBe('gerovault.drill.cardAddressHidden');
    expect(slot().find('.g-skeleton[role="status"]').exists()).toBe(true);

    settle(DONE);
    await flushPromises();
    // Answered: the same two layers in the same cell, the address now in the stand-in's place.
    const shown = layers();
    expect(shown).toEqual([{ text: f.address, off: false }, { text: 'gerovault.drill.cardAddressHidden', off: true }]);
    expect(slot().attributes('data-state')).toBe('shown');
    expect(slot().find('.g-skeleton').exists()).toBe(false);
  });

  it('shows the address of a closed-out vault as its page does, without reading its drill', async () => {
    const { inputs, state } = countingInputs(() => IN_FORCE);
    const closed = vaults(1, { closeOut: { destination: f.address, startedAt: 1, closedAt: 2 } });
    const { wrapper } = await mountOverview(memoryStore(closed), inputs);
    expect(state).not.toHaveBeenCalled();
    expect(addressText(cards(wrapper)[0]).text().replace(/\s/g, '')).toBe(f.address);
  });

  it('reads the drill again when the balance of the vault moves while the overview is open', async () => {
    let over = false;
    const { inputs, state } = countingInputs(() => (over ? DONE : IN_FORCE));
    const tip = ref('block-1');
    const reader = mockReader({ utxos: [utxo(f.address, 1, 50_000_000n)] });
    const { wrapper } = await mountOverview(memoryStore(vaults(1)), inputs, { reader, tick: () => tip.value });
    expect(state).toHaveBeenCalledTimes(1);
    expect(addressText(cards(wrapper)[0]).exists()).toBe(false);

    vi.useFakeTimers();
    try {
      // The drill spend confirms: the vault paid itself back, less the fee.
      over = true;
      reader.utxos.mockResolvedValue([utxo(f.address, 2, 49_800_000n)]);
      tip.value = 'block-2';
      await nextTick();
      await vi.advanceTimersByTimeAsync(TIP_SETTLE_MS);
      await flushPromises();
    } finally {
      vi.useRealTimers();
    }
    await flushPromises();
    expect(state).toHaveBeenCalledTimes(2);
    expect(addressText(cards(wrapper)[0]).text().replace(/\s/g, '')).toBe(f.address);
  });

  it('hides a candidate\'s address in the Details layer too, and reads its drill only once Details is on', async () => {
    const candidate: VaultRecord = { ...f.record, status: 'candidate', origin: 'restored', acceptedAt: null, vaultId: 'c'.repeat(64) };
    const { inputs, state } = countingInputs(() => IN_FORCE);
    const { wrapper } = await mountOverview(memoryStore([candidate]), inputs);
    expect(state).not.toHaveBeenCalled();
    await wrapper.get('.details-toggle__switch').trigger('click');
    await flushPromises();
    const row = wrapper.get('[data-test="overview-candidates"] [data-test="vault-card"]');
    expect(state).toHaveBeenCalledTimes(1);
    expect(row.find('[data-test="vault-card-address"]').exists()).toBe(false);
    expect(row.get('[data-test="vault-card-address-hidden"]').text()).toBe('gerovault.drill.cardAddressHidden');

    // Details off and on again (or the Alt peek): the answer is kept, nothing is read again.
    await wrapper.get('.details-toggle__switch').trigger('click');
    await flushPromises();
    await wrapper.get('.details-toggle__switch').trigger('click');
    await flushPromises();
    expect(state).toHaveBeenCalledTimes(1);
    expect(wrapper.get('[data-test="overview-candidates"] [data-test="vault-card-address-hidden"]').classes()).not.toContain('vault-card-address__layer--off');
  });
});

describe('reading the drills of many vaults', () => {
  it('reads a drill found over once, whatever the visits', async () => {
    const { inputs, state } = countingInputs(() => DONE);
    const store = memoryStore(vaults(6));
    const first = await mountOverview(store, inputs);
    expect(state).toHaveBeenCalledTimes(6);
    expect(cards(first.wrapper).every(c => addressText(c).exists())).toBe(true);

    // Away and back through <keep-alive>: nothing read again.
    await first.router.push('/');
    await flushPromises();
    await first.router.push('/vaults');
    await flushPromises();
    expect(state).toHaveBeenCalledTimes(6);

    // A new visit, the overview mounted afresh: still nothing read, and the address shows at once.
    first.wrapper.unmount();
    const second = await mountOverview(store, inputs);
    expect(state).toHaveBeenCalledTimes(6);
    expect(cards(second.wrapper).every(c => addressText(c).exists())).toBe(true);
  });

  it('reads a drill still in force again on the next visit, and only that one', async () => {
    const over = new Set<string>([vaults(2)[0].vaultId]);
    const { inputs, state } = countingInputs(record => (over.has(record.vaultId) ? DONE : IN_FORCE));
    const { wrapper, router } = await mountOverview(memoryStore(vaults(2)), inputs);
    expect(state).toHaveBeenCalledTimes(2);
    // The owners spend from the second vault meanwhile.
    over.add(vaults(2)[1].vaultId);
    await router.push('/');
    await flushPromises();
    await router.push('/vaults');
    await flushPromises();
    expect(state).toHaveBeenCalledTimes(3);
    expect(state.mock.calls[2][0].vaultId).toBe(vaults(2)[1].vaultId);
    expect(cards(wrapper).every(c => addressText(c).exists())).toBe(true);
  });

  it(`reads at most ${MAX_READS} at a time`, async () => {
    let open = 0;
    let most = 0;
    const settles: (() => void)[] = [];
    const { inputs, state } = countingInputs(() => new Promise<DrillState>(resolve => {
      open++;
      most = Math.max(most, open);
      settles.push(() => {
        open--;
        resolve(DONE);
      });
    }));
    const { wrapper } = await mountOverview(memoryStore(vaults(5)), inputs);
    expect(state).toHaveBeenCalledTimes(MAX_READS);
    while (settles.length > 0) {
      settles.shift()!();
      await flushPromises();
    }
    expect(state).toHaveBeenCalledTimes(5);
    expect(most).toBe(MAX_READS);
    expect(cards(wrapper).every(c => addressText(c).exists())).toBe(true);
  });

  it('reads a card only once it comes near the screen', async () => {
    const observed: { el: Element; callback: IntersectionObserverCallback }[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(el: Element) { observed.push({ el, callback: this.callback }); }
      disconnect() {}
      unobserve() {}
      takeRecords() { return []; }
    });
    const { inputs, state } = countingInputs(() => DONE);
    const { wrapper } = await mountOverview(memoryStore(vaults(3)), inputs);
    expect(state).not.toHaveBeenCalled();
    expect(observed).toHaveLength(3);
    // Only the second card scrolls into view.
    const second = observed[1];
    second.callback([{ isIntersecting: true, target: second.el } as IntersectionObserverEntry], {} as IntersectionObserver);
    await flushPromises();
    expect(state).toHaveBeenCalledTimes(1);
    expect(state.mock.calls[0][0].vaultId).toBe(vaults(3)[1].vaultId);
    const shown = cards(wrapper).map(c => addressText(c).exists());
    expect(shown).toEqual([false, true, false]);
  });
});
