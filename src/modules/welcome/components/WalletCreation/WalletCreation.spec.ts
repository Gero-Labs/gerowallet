// The Gero mark above the sign-in wallet list follows the chain on screen.
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import networks from '@/utils/networks';
import assets, { geroNoText } from '@/utils/assets';
import { Blockchain } from '@/models/types';
import WalletCreation from './WalletCreation.vue';

vi.mock('@/shared/composables/useAvailableWallets', () => ({ useAvailableWallets: () => ({ hasWallets: false }) }));
vi.mock('@/options/modules/welcome/components/WalletsListLogin.vue', () => ({ __esModule: true, default: { template: '<div />' } }));

describe('the mark above the wallet list', () => {
  it.each([
    [Blockchain.CARDANO, geroNoText],
    [Blockchain.BITCOIN, assets.geroNoTextBitcoin],
    [Blockchain.MIDNIGHT, assets.geroNoTextMidnight],
    [Blockchain.SOLANA, assets.geroNoTextSolana],
  ])('%s has its own', (chain, mark) => {
    const wrapper = mount(WalletCreation, {
      props: { selectedNetwork: networks.networks.find((n) => n.blockchain === chain)! },
      global: {
        stubs: { FestiveLogo: { template: '<div><slot /></div>' } },
        config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
      },
    });
    expect(wrapper.get('img.logo').attributes('src')).toBe(mark);
  });
});
