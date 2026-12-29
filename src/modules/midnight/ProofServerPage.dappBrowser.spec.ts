// The note under Gero Cloud that connected sites' proofs may be made in this
// browser: shown only while isMidnightDappBrowserProvingEnabled is on, and only
// on a network where the browser can prove (canProveOnDevice).
import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import * as Vue from 'vue';
import { defineComponent, ref } from 'vue';

const state = vi.hoisted(() => ({ mode: 'remote' as 'remote' | 'local' | 'zkpaas', flag: false, onDevice: true, asked: [] as string[] }));
vi.mock('@/chains/midnight/midnightProvingTarget', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/chains/midnight/midnightProvingTarget')>()),
  canProveOnDevice: (network: string) => { state.asked.push(network); return state.onDevice; },
}));
vi.mock('@/stores/featureFlagsStore', () => ({
  featureFlagsStore: { isMidnightDappBrowserProvingEnabled: () => state.flag },
}));
let store = vi.hoisted(() => ({ shieldedProvingConsent: null as unknown }));

vi.mock('@/chains/midnight/useProofServerSettings', () => ({
  formatRelativeTime: () => '',
  useMidnightProofServer: () => ({
    proofServerMode: ref(state.mode),
    proofServerSaving: ref(false),
    localUrlDraft: ref(''), localUrlError: ref(''), onLocalUrlBlur: vi.fn(),
    localUrlLedger9Draft: ref(''), localUrlLedger9Error: ref(''), onLocalUrlLedger9Blur: vi.fn(),
    activeLedger9: ref(false),
    zkpaasUrlDraft: ref(''), zkpaasUrlError: ref(''), onZkpaasUrlBlur: vi.fn(),
    zkpaasKeyDraft: ref(''), onZkpaasKeyBlur: vi.fn(),
    zkpaasSecretDraft: ref(''), onZkpaasSecretBlur: vi.fn(),
    zkpaasEffectiveUrl: ref(''), zkpaasConfigured: ref(true), arkhiaDashboardUrl: '',
    dockerRunCommand: ref(''), healthStatus: ref('idle'), healthStatusLabel: ref(''),
    testingConnection: ref(false), testConnection: vi.fn(),
    lastCheckedAt: ref(null), lastCheckLatencyMs: ref(null), serverVersion: ref(null), requiredVersion: ref("9.0.x"), provingHistory: ref([]),
  }),
}));
vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({ loggedWallet: { chain: 'Midnight', network: 'preview' } }) }));
vi.mock('@/stores/midnightStore', () => ({ midnightStore: (store = Vue.reactive(store)) }));
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, args?: Record<string, string>) => (args?.['provider'] ? `${key}:${args['provider']}` : key) }),
}));
// The ledger 9 update notice has its own spec (proofServerLedger9Notice.spec.ts).
vi.mock('@/modules/midnight/ProofServerLedger9Notice.vue', () => ({ default: { render: () => null } }));
// "Prove for your phone" has its own spec (PhoneProvingCard.spec.ts).
vi.mock('@/modules/midnight/PhoneProvingCard.vue', () => ({ default: { render: () => null } }));
vi.mock('@/modules/dashboard/dialogs/ShieldedProvingConsentDialog.vue', async () => {
  const { defineComponent: define } = await import('vue');
  return {
    default: define({
      name: 'ShieldedProvingConsentDialogStub',
      props: { isOpen: Boolean, provider: String },
      render() {
    const props = this.$props as {
        isOpen?: boolean;
        provider?: string;
    };
    return Vue.h('div', { 'data-testid': 'consent-dialog', 'data-open': String(props.isOpen), 'data-provider': props.provider });
},
    }),
  };
});

// @ts-ignore: tsconfig ships no `*.vue` shim; vite resolves this fine.
import ProofServerPage from './ProofServerPage.vue';

// GButton is a <script setup> import (not stubbable by name); it renders a
// v-btn and forwards its listeners, so the v-btn stub must be clickable.
const VBtnStub = defineComponent({
  render() {
    return Vue.h('button', { ...this.$attrs }, this.$slots['default']?.());
},
});


function mountPage(mode: typeof state.mode, flag: boolean, onDevice = true) {
  state.mode = mode;
  state.flag = flag;
  state.onDevice = onDevice;
  state.asked = [];
  store.shieldedProvingConsent = null;
  return mount(ProofServerPage, { global: { stubs: {
      CopyButton: true, 'v-icon': true, 'v-layout': { template: '<div><slot /></div>' },
      'v-row': { template: '<div><slot /></div>' }, 'v-col': { template: '<div><slot /></div>' },
      'v-text-field': true, 'v-progress-circular': true, 'v-expansion-panels': true, 'v-expansion-panel': true,
      'v-expansion-panel-header': true, 'v-expansion-panel-content': true, 'v-btn': VBtnStub,
    } } });
}

describe('proof-server settings: DApp browser proving note', () => {
  it('shows the note under Gero Cloud when the flag is on', () => {
    expect(mountPage('remote', true).find('[data-testid="ps-dapp-browser-note"]').text())
      .toContain('midnight.proofServerPage.dappBrowserNote');
  });
  it('shows nothing when the flag is off', () => {
    expect(mountPage('remote', false).find('[data-testid="ps-dapp-browser-note"]').exists()).toBe(false);
  });
  it('shows nothing on a network where the browser cannot prove, flag on and Gero Cloud', () => {
    expect(mountPage('remote', true, false).find('[data-testid="ps-dapp-browser-note"]').exists()).toBe(false);
    expect(state.asked).toContain('preview');
  });
  it('is a Gero Cloud note only', () => {
    expect(mountPage('local', true).find('[data-testid="ps-dapp-browser-note"]').exists()).toBe(false);
    expect(mountPage('zkpaas', true).find('[data-testid="ps-dapp-browser-note"]').exists()).toBe(false);
  });
});
