import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/utils/assets', () => ({
  default: {
    cardanoShieldBigLogo: 'shield-logo.svg',
    resolveCardanoShieldRisk: () => 'risk.svg',
  },
}));

import TransactionRisk from './TransactionRisk.vue';

describe('TransactionRisk', () => {
  it('shows the Cardano Shield logo without linking out of the signing screen', () => {
    const wrapper = mount(TransactionRisk, {
      props: { risk: 'low' },
      global: {
        mocks: { $t: (key: string) => key },
        stubs: { 'v-tooltip': true, 'v-icon': true },
      },
    });

    expect(wrapper.find('img[src="shield-logo.svg"]').exists()).toBe(true);
    expect(wrapper.find('a').exists()).toBe(false);
  });
});
