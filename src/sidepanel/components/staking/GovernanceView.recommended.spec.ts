// The side panel's DRep list, with Gero's own DRep suggested above it. Whether there is a
// suggestion is `useRecommendedDRep`'s question (its own spec); this holds what the panel does
// with it: the card takes the list's own path (confirm sheet, then the hand-off to the dashboard),
// nothing is parked until the user confirms, and it can be hidden.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import * as Vue from 'vue';

const h = vi.hoisted(() => ({
  suggestion: null as unknown as { value: unknown },
  hide: vi.fn(),
  setPending: vi.fn(async (..._args: unknown[]) => undefined),
  openDashboard: vi.fn(async (..._args: unknown[]) => undefined),
  loadDRepsPaginated: vi.fn(async () => undefined),
  loadDRepById: vi.fn(async () => undefined),
}));

vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  const walletStore = reactive({
    loggedWallet: { chain: 'Cardano', network: 'Mainnet' },
    account: { drep_id: '' },
    keys: null,
  });
  return { walletStore, default: { state: walletStore } };
});
vi.mock('@/stores/governanceStore', async () => {
  const { reactive } = await import('vue');
  return {
    default: { loadDRepsPaginated: h.loadDRepsPaginated, loadDRepById: h.loadDRepById },
    governanceStore: reactive({ dreps: [], loading: false, error: null, paginationMeta: null }),
  };
});
vi.mock('../../composables/useChainContext', async () => {
  const { ref } = await import('vue');
  return { useChainContext: () => ({ themeColors: ref({ primary: 'cyan' }) }) };
});
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/utils/openFullDashboard', () => ({ openFullDashboard: (...args: unknown[]) => h.openDashboard(...args) }));
vi.mock('@/shared/utils/pendingDelegation', () => ({ setPendingDRepDelegation: (...args: unknown[]) => h.setPending(...args) }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), fireSuccess: vi.fn() } }));
vi.mock('@/modules/governance/composables/useRecommendedDRep', async importOriginal => {
  const { shallowRef, ref } = await import('vue');
  h.suggestion = shallowRef<unknown>(null);
  return {
    ...(await importOriginal<typeof import('@/modules/governance/composables/useRecommendedDRep')>()),
    useRecommendedDRep: () => ({ suggestion: h.suggestion, hide: () => h.hide(), hidden: ref(false) }),
  };
});

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import GovernanceView from './GovernanceView.vue';

const ID = 'drep1ygnp6kkhcydfm46jphar96pf2tzaghvlfw7f8f025995l7gsnndg3';
const HEX = '261d5ad7c11a9dd7520dfa32e82952c5d45d9f4bbc93a5eaa14b4ff9';
const GERO = {
  drep_id: ID,
  hex: HEX,
  has_script: false,
  registered: true,
  active: true,
  amount: '5000000',
  votes: [],
  delegators: [{ stake_address: 'stake1' }],
  metadata: { meta_json: { body: { givenName: 'Gero' } } },
};

const $t = (key: string, values?: Record<string, unknown>): string => (values ? `${key}:${JSON.stringify(values)}` : key);

let wrapper: VueWrapper | null = null;

async function mountPanel(): Promise<VueWrapper> {
  wrapper = mount(GovernanceView, {
    global: {
      config: { globalProperties: mockGlobalProperties({ $t }) },
      stubs: {
        'v-icon': true,
        'v-select': true,
        'v-text-field': true,
        'v-avatar': true,
        'v-img': true,
        'v-progress-circular': true,
        ExplorerLink: true,
        BottomSheet: { props: ['modelValue', 'title'], template: '<div v-if="modelValue" data-test="confirm-sheet"><slot /></div>' },
        'v-btn': { inheritAttrs: false, template: '<button v-bind="$attrs"><slot /></button>' },
      },
    },
  });
  for (let i = 0; i < 3; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
    await Vue.nextTick();
  }
  return wrapper;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.suggestion.value = null;
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe("Side panel governance: Gero's suggestion", () => {
  it('shows no card when there is nothing to suggest', async () => {
    const panel = await mountPanel();
    expect(panel.find('[data-test="recommended-drep"]').exists()).toBe(false);
  });

  it('shows the card above the list, labelled, with a way to hide it', async () => {
    h.suggestion.value = GERO;
    const panel = await mountPanel();
    const card = panel.get('[data-test="recommended-drep"]');
    expect(card.text()).toContain('Gero');
    expect(card.text()).toContain('governance.recommended.tag');
    expect(card.classes()).toContain('recommended-drep--stacked');
    expect(card.find('[data-test="recommended-drep-hide"]').exists()).toBe(true);
    expect(h.setPending).not.toHaveBeenCalled();
  });

  it('opens the same confirm sheet as a list row, and parks nothing until the user confirms', async () => {
    h.suggestion.value = GERO;
    const panel = await mountPanel();
    expect(panel.find('[data-test="confirm-sheet"]').exists()).toBe(false);

    await panel.get('[data-test="recommended-drep-delegate"]').trigger('click');
    const sheet = panel.get('[data-test="confirm-sheet"]');
    expect(sheet.text()).toContain('Gero');
    expect(h.setPending).not.toHaveBeenCalled();
    expect(h.openDashboard).not.toHaveBeenCalled();

    await sheet.get('button').trigger('click');
    await Vue.nextTick();
    await Promise.resolve();
    expect(h.setPending).toHaveBeenCalledTimes(1);
    expect(h.setPending).toHaveBeenCalledWith({
      kind: 'drep',
      drep: expect.objectContaining({ id: ID, hex: HEX, name: 'Gero', has_script: false }),
    });
    // chrome.storage.session drops bigint properties. Preserve every lovelace in a decimal string.
    expect(h.setPending).toHaveBeenCalledWith(expect.objectContaining({
      drep: expect.objectContaining({ voting_power: GERO.amount }),
    }));
    await vi.waitFor(() => expect(h.openDashboard).toHaveBeenCalledWith('#/governance/dreps', true));
  });

  it('opens its record in the dashboard without delegating anything', async () => {
    h.suggestion.value = GERO;
    const panel = await mountPanel();
    await panel.get('[data-test="recommended-drep-record"]').trigger('click');
    expect(h.openDashboard).toHaveBeenCalledWith(`#/governance/dreps/${ID}`, true);
    expect(h.setPending).not.toHaveBeenCalled();
    expect(panel.find('[data-test="confirm-sheet"]').exists()).toBe(false);
  });

  it('hides it when asked', async () => {
    h.suggestion.value = GERO;
    const panel = await mountPanel();
    await panel.get('[data-test="recommended-drep-hide"]').trigger('click');
    expect(h.hide).toHaveBeenCalledTimes(1);
    expect(h.setPending).not.toHaveBeenCalled();
  });
});
