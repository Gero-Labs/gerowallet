// The "new in this release" dot on the wallet ownership proof row, with the real marker store.
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestVuetify } from '@test/helpers/vuetify';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';

vi.mock('../../../../package.json', () => ({ version: '2.8.2' }));
vi.mock('@/stores/featureFlagsStore');
vi.mock('@/stores/walletStore', () => ({
  walletStore: { loggedWallet: { chain: 'Cardano', type: 'Normal', encryptionMethod: 'password' } },
}));
vi.mock('@/chains/cardano/ownership/buildFlags', () => ({ OWNERSHIP_ENABLED: true }));
vi.mock('@/chains/cardano/ownership/preference', () => ({
  isOwnershipEnabled: async () => true,
  recordOwnershipCheck: async () => undefined,
  setOwnershipEnabled: async () => undefined,
  onOwnershipEnabledChange: () => () => undefined,
}));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./OwnershipProofDialog.vue', () => ({ default: { template: '<div class="stub-check" />' } }));
vi.mock('./OwnershipGuide.vue', () => ({ default: { template: '<div class="stub-guide" />' } }));

import OwnershipProofSettingsRow from './OwnershipProofSettingsRow.vue';
import {
  hasNewFeaturesInPath, isFeatureNew, markFeatureAsSeen, resetAllFeatureNotifications,
} from '@/shared/composables/useFeatureNotifications';

const FEATURE_ID = 'settings.security.ownershipProof';

function render() {
  return mount(OwnershipProofSettingsRow, {
    attachTo: document.body,
    props: { walletId: 9, secretsId: 3, walletName: 'Example', accountPublicKey: 'fixture-account' },
    global: { plugins: [createTestVuetify()] },
  });
}
let view: ReturnType<typeof render>;

beforeEach(() => {
  localStorage.clear();
  resetAllFeatureNotifications();
  // The Japanese language is new too (merged since the last release) and would keep the Settings dot on.
  markFeatureAsSeen('settings.profile.japaneseLanguage');
});

afterEach(() => {
  if (view?.exists()) view.unmount();
  document.body.innerHTML = '';
});

describe('wallet ownership proof row: the new marker', () => {
  it('shows a dot beside the title while the feature is new, and looking alone keeps it', async () => {
    view = render();
    await flushPromises();
    expect(view.get('.proof-title h3').text()).toBe('settings.ownership.title');
    expect(view.find('.proof-title .proof-new').exists()).toBe(true);
    expect(isFeatureNew(FEATURE_ID)).toBe(true);
    expect(hasNewFeaturesInPath(['settings'])).toBe(true);
  });

  it('shows no dot once the feature was seen', async () => {
    markFeatureAsSeen(FEATURE_ID);
    view = render();
    await flushPromises();
    expect(view.find('.proof-new').exists()).toBe(false);
  });

  it.each([
    ['opening the guide', async () => { await view.get('.proof-guide-open').trigger('click'); }],
    ['opening the check', async () => {
      await view.findAll('button').find(b => b.text().includes('settings.ownership.open'))!.trigger('click');
    }],
    ['switching it', async () => { view.getComponent(ToggleSwitch).vm.$emit('update:modelValue', false); }],
  ])('drops the dot on %s', async (_name, act) => {
    view = render();
    await flushPromises();
    await act();
    await flushPromises();
    expect(view.find('.proof-new').exists()).toBe(false);
    expect(isFeatureNew(FEATURE_ID)).toBe(false);
    expect(hasNewFeaturesInPath(['settings'])).toBe(false);
  });

  it('counts as seen once the row leaves the screen', async () => {
    view = render();
    await flushPromises();
    view.unmount();
    expect(isFeatureNew(FEATURE_ID)).toBe(false);
  });
});
