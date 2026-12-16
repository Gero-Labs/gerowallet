import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import type { TokenHolder, TopTrader } from '@/api/market-terminal-api';

const explorerUrl = vi.hoisted(() => vi.fn((type: string, id: string, options?: { chain?: string }) =>
  `https://explorer.test/${options?.chain}/${type}/${id}`));
vi.mock('@/shared/composables/useExplorer', () => ({ useExplorer: () => ({ explorerUrl }) }));

import TokenHoldersTab from './TokenHoldersTab.vue';

const STAKE = 'stake1u9xe0000000000000000000000000000000000000000000000vvx2vf';
const ADDRESS = 'addr1xxl73000000000000000000000000000000000000000000000000000000000000000000000000000000000000008tv0l8';
const KEY_HASH = 'e39b5f40aa0000000000000000000000000000000000000000007d8828';

const render = (traders: Partial<TopTrader>[], holders: Partial<TokenHolder>[]) => mount(TokenHoldersTab, {
  props: {
    traders: traders as TopTrader[],
    tradersState: 'ready',
    holders: holders as TokenHolder[],
    holdersState: 'ready',
  },
  global: { mocks: { $t: (key: string) => key } },
});

describe('TokenHoldersTab', () => {
  it('links a trader known by its stake key to the chosen explorer, in a new tab', () => {
    const view = render([{ rank: 1, ownerPkh: KEY_HASH, walletAddress: STAKE, buyCount: 3, sellCount: 1 }], []);
    const link = view.get('[data-test="token-trader-link"]');
    expect(link.attributes('href')).toBe(`https://explorer.test/Cardano/stake/${STAKE}`);
    expect(link.attributes('target')).toBe('_blank');
    expect(link.attributes('rel')).toBe('noopener noreferrer');
    expect(link.attributes('title')).toBe(STAKE);
  });

  it('leaves a trader known only by a key hash as text: no explorer has a page for it', () => {
    const view = render([{ rank: 1, ownerPkh: KEY_HASH, walletAddress: null, buyCount: 3, sellCount: 1 }], []);
    expect(view.find('[data-test="token-trader-link"]').exists()).toBe(false);
    expect(view.get('[data-test="token-trader-row"]').find('a').exists()).toBe(false);
  });

  it('links each holder by its payment address, and keeps a handle as the label', () => {
    const view = render([], [{ address: ADDRESS, pct: 8.45 }, { address: ADDRESS.replace('xxl73', 'xxnkt'), pct: 7.68, handle: '$whale' }]);
    const links = view.findAll('[data-test="token-holder-link"]');
    expect(links).toHaveLength(2);
    expect(links[0].attributes('href')).toBe(`https://explorer.test/Cardano/address/${ADDRESS}`);
    expect(links[0].classes()).toContain('holders-mono');
    expect(links[1].text()).toBe('$whale');
    expect(links[1].classes()).not.toContain('holders-mono');
    expect(links[1].attributes('title')).toBe(ADDRESS.replace('xxl73', 'xxnkt'));
  });

  it('shows a holder as text when the explorer has no page for it', () => {
    explorerUrl.mockReturnValueOnce('');
    const view = render([], [{ address: ADDRESS, pct: 1 }]);
    expect(view.find('[data-test="token-holder-link"]').exists()).toBe(false);
  });
});
