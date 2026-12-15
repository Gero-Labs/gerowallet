import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Vue from 'vue';

const h = vi.hoisted(() => ({ theme: null as unknown as import('vue').Ref<'dark' | 'light'> }));

vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({ loggedWallet: null as { chain: string } | null }) }));
vi.mock('@/plugins/vuetify', () => ({ updateVuetifyTheme: vi.fn() }));
vi.mock('@/shared/appearance/useAppearance', async () => {
  const { ref } = await import('vue');
  h.theme = ref<'dark' | 'light'>('dark');
  return { resolvedTheme: h.theme };
});

import { applyChainAccent, useChainAccent } from './useChainAccent';
import { walletStore } from '@/stores/walletStore';
import { updateVuetifyTheme } from '@/plugins/vuetify';

const root = () => document.documentElement;
const prop = (name: string) => root().style.getPropertyValue(name);
const all = () =>
  Object.fromEntries(
    ['--g-accent', '--g-grad-1', '--g-grad-2', '--g-grad-ui-1', '--g-grad-ui-2', '--g-on-grad',
      '--chain-primary', '--chain-gradient1', '--chain-gradient2'].map((n) => [n, prop(n)]),
  );

// What applyChainAccent wrote for each chain before the light theme existed,
// plus the new UI slots, which in dark equal the CTA gradient.
const DARK_OUTPUT: Record<string, Record<string, string>> = {
  Cardano: { '--g-accent': '#33C7DD', '--g-grad-1': '#00DFF3', '--g-grad-2': '#00FAD5', '--g-on-grad': '' },
  Bitcoin: { '--g-accent': '#F7931A', '--g-grad-1': '#F7931A', '--g-grad-2': '#FFB84D', '--g-on-grad': '' },
  Midnight: { '--g-accent': '#A78BFA', '--g-grad-1': '#2E1065', '--g-grad-2': '#7C3AED', '--g-on-grad': '#FFFFFF' },
  Solana: { '--g-accent': '#14F195', '--g-grad-1': '#C084FC', '--g-grad-2': '#14F195', '--g-on-grad': '' },
};

beforeEach(() => {
  vi.mocked(updateVuetifyTheme).mockClear();
  root().removeAttribute('style');
  delete root().dataset['theme'];
});

describe('applyChainAccent', () => {
  it('writes exactly the dark values it always wrote, for every chain', () => {
    for (const [chain, out] of Object.entries(DARK_OUTPUT)) {
      root().removeAttribute('style');
      applyChainAccent(chain, 'dark');
      expect(all()).toEqual({
        ...out,
        '--g-grad-ui-1': out['--g-grad-1'],
        '--g-grad-ui-2': out['--g-grad-2'],
        '--chain-primary': out['--g-accent'],
        '--chain-gradient1': out['--g-grad-1'],
        '--chain-gradient2': out['--g-grad-2'],
      });
    }
  });

  it('writes each chain\'s light accent in light', () => {
    applyChainAccent('Solana', 'light');
    expect(prop('--g-accent')).toBe('#047857');
    applyChainAccent('Bitcoin', 'light');
    expect(prop('--g-accent')).toBe('#A64B06');
    applyChainAccent('Midnight', 'light');
    expect(prop('--g-accent')).toBe('#6D28D9');
    applyChainAccent('Cardano', 'light');
    expect(prop('--g-accent')).toBe('#0B7285');
    expect(prop('--chain-primary')).toBe('#0B7285');
  });

  it('keeps the chain\'s own CTA gradient in light and gives the UI parts darker stops', () => {
    for (const chain of Object.keys(DARK_OUTPUT)) {
      applyChainAccent(chain, 'light');
      expect(prop('--g-grad-1')).toBe(DARK_OUTPUT[chain]['--g-grad-1']);
      expect(prop('--g-grad-2')).toBe(DARK_OUTPUT[chain]['--g-grad-2']);
      expect(prop('--g-grad-ui-1')).not.toBe(prop('--g-grad-1'));
      expect(prop('--g-on-grad')).toBe(DARK_OUTPUT[chain]['--g-on-grad']);
    }
  });

  it('Cardano in dark: the UI gradient is the CTA gradient', () => {
    applyChainAccent('Cardano', 'dark');
    expect(prop('--g-accent')).toBe('#33C7DD');
    expect(prop('--g-grad-ui-1')).toBe(prop('--g-grad-1'));
    expect(prop('--g-grad-ui-2')).toBe(prop('--g-grad-2'));
  });

  it('reads the page theme when none is given', () => {
    root().dataset['theme'] = 'light';
    applyChainAccent('Bitcoin');
    expect(prop('--g-accent')).toBe('#A64B06');
    root().dataset['theme'] = 'dark';
    applyChainAccent('Bitcoin');
    expect(prop('--g-accent')).toBe('#F7931A');
  });
});

describe('useChainAccent', () => {
  it('re-colors on a chain switch in light and on a theme flip, without a reload', async () => {
    h.theme.value = 'light';
    walletStore.loggedWallet = { chain: 'Cardano' } as typeof walletStore.loggedWallet;
    useChainAccent();
    expect(prop('--g-accent')).toBe('#0B7285');
    expect(updateVuetifyTheme).toHaveBeenLastCalledWith('Cardano', 'light');

    walletStore.loggedWallet = { chain: 'Bitcoin' } as typeof walletStore.loggedWallet;
    await Vue.nextTick();
    expect(prop('--g-accent')).toBe('#A64B06');
    expect(updateVuetifyTheme).toHaveBeenLastCalledWith('Bitcoin', 'light');

    h.theme.value = 'dark';
    await Vue.nextTick();
    expect(prop('--g-accent')).toBe('#F7931A');
    expect(updateVuetifyTheme).toHaveBeenLastCalledWith('Bitcoin', 'dark');
  });
});
