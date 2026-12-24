import { afterEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

const actions = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock('./useEarnActions', () => ({ useEarnActions: () => actions.state }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: { chain: 'Cardano', network: 'Mainnet' } } }));
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, v?: { amount: string; name: string }) => (v ? `${v.amount} ${v.name}` : key) }),
}));

import { useEarnNotices } from './useEarnNotices';

function withClaims(ids: string[], kind: 'withdraw' | 'locked' = 'withdraw') {
  actions.state = {
    claims: ref(ids.map((id) => ({ id, marks: {}, unread: id !== 'drops' }))),
    unreadClaims: ref(0),
    staking: ref({ kind, lovelace: 12_400_000n }),
    cashback: ref([{ symbol: 'ADA', amount: 3.5 }, { symbol: 'USDC', amount: 1 }]),
    dropsRows: ref([{ id: 1, name: 'GERO', amount: '5' }]),
    markRead: vi.fn(),
  };
  return useEarnNotices();
}

describe('useEarnNotices', () => {
  afterEach(() => { actions.state = {}; });

  it('says what is waiting and how much, and where to claim it', () => {
    const { notices, pathOf } = withClaims(['staking', 'cashback', 'realfi', 'drops']);
    expect(notices.value.map((n) => [n.title, n.body, n.unread, pathOf(n.id)])).toEqual([
      ['earn.bell.staking', '12.40 ₳', true, '/staking'],
      ['earn.bell.cashback', '3.5 ADA, 1 USDC', true, '/cashback'],
      ['earn.bell.realfi', 'RealFi', true, '/realfi?tab=realfi'],
      ['earn.bell.drops', '5 GERO', false, '/realfi?tab=drops'],
    ]);
  });

  it('sends rewards that wait for a vote delegate to the Earn page', () => {
    const { notices, pathOf } = withClaims(['staking'], 'locked');
    expect(notices.value[0].title).toBe('earn.hub.staking.locked');
    expect(pathOf('staking')).toBe('/realfi');
  });
});
