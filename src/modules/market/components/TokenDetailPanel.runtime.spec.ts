import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { VTabs } from 'vuetify/components';
import { createTestVuetify } from '@test/helpers/vuetify';
import type { MarketToken } from '../composables/useMarketData';

const mocks = vi.hoisted(() => ({
  candles: vi.fn(),
  fourHour: vi.fn(),
  terminal: {
    getFlows: vi.fn(), getTopTraders: vi.fn(), getTokenHolders: vi.fn(), getOwnerOrders: vi.fn(),
    getTokenMetadata: vi.fn(), getTokenPriceRow: vi.fn(),
  },
  news: { getTokenNews: vi.fn() },
  // The display currency: USD, with EUR as the other fiat, unless a test says otherwise.
  shown: 'usd',
  fiat: { code: 'eur', symbol: '€', rate: 1 } as { code: string; symbol: string; rate: number } | null,
  // The converter's ADA/USD: the live price, or the daily table's.
  adaUsd: 1,
}));
// The terminal routes are not deployed yet: every one answers "unavailable" unless a test says otherwise.
vi.mock('@/api/market-terminal-api', () => ({ default: mocks.terminal }));
vi.mock('@/api/token-news-api', () => ({ default: mocks.news }));
vi.mock('@/modules/market/composables/useTokenCandles', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/modules/market/composables/useTokenCandles')>(),
  loadFourHourCandles: mocks.fourHour,
}));
vi.mock('@/modules/market/composables/useMarketData', () => ({ useMarketData: () => ({ getTokenCandles: mocks.candles }) }));
vi.mock('@/modules/market/composables/useWatchlist', () => ({ useWatchlist: () => ({ isWatched: () => false, toggleWatchlist: vi.fn() }) }));
vi.mock('@/modules/market/composables/useWalletPnl', () => ({ useWalletPnl: () => ({ getTokenPnl: () => null }) }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: { chain: 'Cardano', network: 'Preprod' }, programmableTokens: {} } }));
vi.mock('@/stores/priceStore', () => ({ priceStore: { adaUsd: null } }));
vi.mock('@/shared/composables/useCurrencyConverter', async () => {
  const { ref } = await import('vue');
  return { useCurrencyConverter: () => ({
    secondFiat: ref(mocks.fiat), shownCurrency: ref(mocks.shown), adaUsdPrice: ref(mocks.adaUsd), loadExchangeRate: vi.fn(),
  }) };
});
vi.mock('@/modules/market/composables/useNativeCurrency', async () => {
  const { ref } = await import('vue');
  return { useNativeCurrency: () => ({ currencySymbol: ref('ADA'), currencyTicker: ref('ADA') }) };
});
vi.mock('@/utils/networks', () => ({
  default: { resolveCurrencyImage: () => '', resolveCip113TransferScripts: () => ({ base: ['b'], global: ['g'], transfer: ['t'] }) },
}));
vi.mock('@/plugins/snackbar', () => ({ default: { fireSuccess: vi.fn(), setError: vi.fn() } }));
vi.mock('@/shared/composables/useExplorer', () => ({ useExplorer: () => ({ explorerUrl: () => '' }) }));
vi.mock('@/shared/composables/useDustPending', () => ({ getDustPending: () => undefined }));
vi.mock('@/shared/composables/useCnightDustRegistration', async () => {
  const { ref } = await import('vue');
  return {
    CNIGHT_ASSETS: {}, isDustLineDismissed: () => false, dismissDustLineFor: vi.fn(),
    useCnightDustRegistration: () => ({ registrationStatus: ref(null), status: ref(null), refreshStatus: vi.fn() }),
  };
});

// Replace only remote-data widgets. The panel and Vuetify tabs are mounted as
// shipped, so native tab values must select the actual conditional branches.
vi.mock('@/modules/swap/components/GeroSwapEmbed.vue', () => ({ default: { props: ['tokenOut'], template: '<div data-test="swap-widget">{{ tokenOut }}</div>' } }));
vi.mock('./TokenDepthPanel.vue', () => ({
  default: { template: '<div><div data-test="depth-chart" /><div data-test="order-book" /></div>' },
}));
vi.mock('./CrossDexPrices.vue', () => ({ default: { props: ['assetId'], template: '<div data-test="markets-widget">{{ assetId }}</div>' } }));
vi.mock('./TechnicalAnalysisChart.vue', () => ({ default: { name: 'TechnicalAnalysisChart', props: ['candles'], template: '<div />' } }));
vi.mock('./RecentTrades.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./BuySellVolume.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/modules/dashboard/components/DustGenerationLine.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./ProgrammableSendDialog.vue', () => ({
  default: { props: ['isOpen', 'unit'], template: '<div v-if="isOpen" data-test="programmable-send-dialog">{{ unit }}</div>' },
}));

import TokenDetailPanel from './TokenDetailPanel.vue';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { useSheetVisibility } from '@/shared/composables/useSheetVisibility';
import { resetTokenRouteAvailability } from '@/modules/market/composables/useTokenRouteAvailability';
import { resetTokenProfileState } from '@/modules/market/composables/useTokenProfile';
import { resetTokenNewsState } from '@/modules/market/composables/useTokenNews';

const unavailable = { state: 'unavailable', status: 404 } as const;

enableAutoUnmount(afterEach);
beforeEach(() => {
  Object.assign(mocks, { shown: 'usd', fiat: { code: 'eur', symbol: '€', rate: 1 }, adaUsd: 1 });
  mocks.candles.mockReset().mockResolvedValue([]);
  mocks.fourHour.mockReset().mockResolvedValue([]);
  Object.values(mocks.terminal).forEach(fn => fn.mockReset().mockResolvedValue(unavailable));
  mocks.news.getTokenNews.mockReset().mockResolvedValue(unavailable);
  resetTokenRouteAvailability();
  resetTokenProfileState();
  resetTokenNewsState();
});
afterEach(() => { document.body.innerHTML = ''; });

function token(suffix = '01', overrides: Partial<MarketToken> = {}): MarketToken {
  return {
    unit: 'a'.repeat(56) + suffix, name: 'Fixture token', ticker: 'FIX', img: '', verified: false,
    price: 1, priceAda: 1, priceEur: 1, change1h: 0, change24h: 0, change7d: 0, volume24h: 0,
    mcap: null, tvl: null, liquidity: 0, holders: 0, isNew: false, policyLocked: false, fingerprint: '', decimals: 0,
    ...overrides,
  };
}

function render(asset = token()) {
  return mount(TokenDetailPanel, {
    attachTo: document.body,
    props: { token: asset },
    global: {
      plugins: [createTestVuetify()],
      mocks: { $t: (key: string) => key },
    },
  });
}

function tab(wrapper: ReturnType<typeof render>, name: string) {
  const button = wrapper.findAll('[role="tab"]').find(item => item.text() === `market.${name}`);
  expect(button, `${name} tab`).toBeDefined();
  return button!;
}

describe('TokenDetailPanel with real Vuetify tabs', () => {
  it('shows Swap initially and opens Depth, Markets, and Swap through native tab clicks', async () => {
    const asset = token();
    const wrapper = render(asset);
    await flushPromises();
    expect(wrapper.get('[data-test="swap-widget"]').isVisible()).toBe(true);
    expect(tab(wrapper, 'swap').attributes('aria-selected')).toBe('true');

    await tab(wrapper, 'depth').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-test="depth-chart"]').isVisible()).toBe(true);
    expect(wrapper.get('[data-test="order-book"]').isVisible()).toBe(true);
    expect(wrapper.find('[data-test="swap-widget"]').exists()).toBe(false);
    expect(wrapper.getComponent(VTabs).props('modelValue')).toBe('depth');

    await tab(wrapper, 'markets').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-test="markets-widget"]').text()).toBe(asset.unit);
    expect(wrapper.find('[data-test="depth-chart"]').exists()).toBe(false);
    expect(tab(wrapper, 'markets').attributes('aria-selected')).toBe('true');

    await tab(wrapper, 'swap').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-test="swap-widget"]').text()).toBe(asset.unit);
    expect(wrapper.find('[data-test="markets-widget"]').exists()).toBe(false);
  });

  it('resets to Swap when selecting a different token, including native ADA without Markets', async () => {
    const wrapper = render();
    await flushPromises();
    await tab(wrapper, 'markets').trigger('click');
    const next = token('02');
    await wrapper.setProps({ token: next });
    await flushPromises();
    expect(wrapper.get('[data-test="swap-widget"]').text()).toBe(next.unit);
    expect(tab(wrapper, 'swap').attributes('aria-selected')).toBe('true');

    await tab(wrapper, 'markets').trigger('click');
    await wrapper.setProps({ token: token('', { unit: 'lovelace', ticker: 'ADA' }) });
    await flushPromises();
    expect(wrapper.findAll('[role="tab"]').map(item => item.text())).toEqual(['market.swap', 'market.depth']);
    expect(wrapper.get('.right-col').text()).toContain('market.na');
    expect(tab(wrapper, 'swap').attributes('aria-selected')).toBe('true');
    expect(wrapper.find('[data-test="markets-widget"]').exists()).toBe(false);
  });

  it('starts at Swap when the same token panel is mounted again after closing', async () => {
    const asset = token();
    const wrapper = render(asset);
    await flushPromises();
    await tab(wrapper, 'depth').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="depth-chart"]').exists()).toBe(true);
    await wrapper.findAll('button').find(button => button.find('.mdi-close').exists())!.trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
    wrapper.unmount();

    const reopened = render(asset);
    await flushPromises();
    expect(reopened.get('[data-test="swap-widget"]').isVisible()).toBe(true);
    expect(tab(reopened, 'swap').attributes('aria-selected')).toBe('true');
  });
});

// Gero's own Send (CIP-113): the swap widget never shows for a programmable token; with
// isCip113Enabled on, a registered one offers Send in its place.
describe('TokenDetailPanel for a CIP-113 token', () => {
  const unit = 'c'.repeat(56) + '01';
  const store = walletStore as unknown as Record<string, unknown>;

  beforeEach(() => {
    store['programmableTokens'] = { [unit]: { unit, quantity: 5, isProgrammable: true, cip113Registered: true } };
    store['loggedWallet'] = { chain: 'Cardano', network: 'Preprod', type: 'Normal' };
  });
  afterEach(() => {
    store['programmableTokens'] = {};
    store['loggedWallet'] = { chain: 'Cardano', network: 'Preprod' };
    featureFlagsStore.state.flags.isCip113Enabled = false;
  });

  it('offers Send instead of the swap widget once isCip113Enabled is on', async () => {
    featureFlagsStore.state.flags.isCip113Enabled = true;
    const wrapper = render(token('', { unit }));
    await flushPromises();

    expect(wrapper.find('[data-test="swap-widget"]').exists()).toBe(false);
    expect(wrapper.get('.right-col').text()).toContain('programmableTokens.noSwapCanSend');
    expect(wrapper.find('[data-test="programmable-send-dialog"]').exists()).toBe(false);
    await wrapper.get('[data-testid="token-detail-programmable-send"]').trigger('click');
    expect(wrapper.get('[data-test="programmable-send-dialog"]').text()).toBe(unit);
  });

  it('keeps the locked message and offers no Send with the flag off', async () => {
    const wrapper = render(token('', { unit }));
    await flushPromises();

    expect(wrapper.find('[data-test="swap-widget"]').exists()).toBe(false);
    expect(wrapper.get('.right-col').text()).toContain('programmableTokens.badgeTooltip');
    expect(wrapper.find('[data-testid="token-detail-programmable-send"]').exists()).toBe(false);
  });
});

describe('TokenDetailPanel and the companion button', () => {
  it('counts as an open sheet while mounted, so the floating button fades out', () => {
    const { isAnySheetOpen } = useSheetVisibility();
    expect(isAnySheetOpen.value).toBe(false);
    const wrapper = render();
    expect(isAnySheetOpen.value).toBe(true);
    wrapper.unmount();
    expect(isAnySheetOpen.value).toBe(false);
  });
});

describe('TokenDetailPanel market insights', () => {
  function tabNames(wrapper: ReturnType<typeof render>) {
    return wrapper.findAll('[role="tab"]').map(item => item.text());
  }

  it('adds no Holders or Orders tab while those routes are unavailable', async () => {
    const wrapper = render();
    await flushPromises();
    expect(tabNames(wrapper)).toEqual(['market.swap', 'market.depth', 'market.markets']);
    // The wallet in this suite is a preprod one: no order index, so the orders route is never asked.
    expect(mocks.terminal.getOwnerOrders).not.toHaveBeenCalled();
  });

  it('shows Holders once the top traders answer, with the holder list hidden when unavailable', async () => {
    mocks.terminal.getTopTraders.mockResolvedValue({
      state: 'ready',
      data: [{ rank: 1, ownerPkh: 'f'.repeat(56), walletAddress: 'stake1' + 'x'.repeat(50), walletType: 'stake', tradeCount: 7, buyCount: 5, sellCount: 2 }],
    });
    const wrapper = render();
    await flushPromises();
    expect(tabNames(wrapper)).toEqual(['market.swap', 'market.depth', 'market.markets', 'market.holders']);

    await tab(wrapper, 'holders').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('[data-test="token-trader-row"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="token-top-holders"]').exists()).toBe(false);
  });

  describe('About tab', () => {
    const profileMeta = {
      assetId: 'a'.repeat(58), policyId: 'a'.repeat(56), assetName: '01', fingerprint: null, name: 'Fixture',
      ticker: 'FIX', decimals: 0, description: 'Fixture token <b>for</b> tests', url: 'https://fixture.example/',
      imageUrl: null, project: null, categories: null, verified: null,
    };

    it('shows About after Markets once the token has a profile, and opens it', async () => {
      mocks.terminal.getTokenMetadata.mockResolvedValue({ state: 'ready', data: profileMeta });
      const wrapper = render(token('01', { verified: true }));
      await flushPromises();
      expect(tabNames(wrapper)).toEqual(['market.swap', 'market.depth', 'market.markets', 'tokenInsights.aboutTab']);

      await wrapper.findAll('[role="tab"]').find(item => item.text() === 'tokenInsights.aboutTab')!.trigger('click');
      await flushPromises();
      expect(wrapper.get('[data-test="token-about-description-text"]').text()).toBe('Fixture token <b>for</b> tests');
      expect(wrapper.get('[data-test="token-about-link"]').attributes('href')).toBe('https://fixture.example/');
      expect(wrapper.find('[data-test="swap-widget"]').exists()).toBe(false);
    });

    it('has no About tab for ADA, and asks nothing for it', async () => {
      const wrapper = render(token('01', { unit: 'lovelace', ticker: 'ADA', verified: true }));
      await flushPromises();
      expect(tabNames(wrapper)).not.toContain('tokenInsights.aboutTab');
      expect(mocks.terminal.getTokenMetadata).not.toHaveBeenCalled();
    });

    it('withholds an unverified token\'s description and links, and hides About when nothing else is left', async () => {
      mocks.terminal.getTokenMetadata.mockResolvedValue({ state: 'ready', data: profileMeta });
      const wrapper = render(token('01', { verified: false }));
      await flushPromises();
      expect(tabNames(wrapper)).not.toContain('tokenInsights.aboutTab');
    });

    it('shows an unverified token\'s figures without its links, with the withheld note', async () => {
      mocks.terminal.getTokenMetadata.mockResolvedValue({ state: 'ready', data: profileMeta });
      mocks.terminal.getTokenPriceRow.mockResolvedValue({ state: 'ready', data: { assetId: 'a'.repeat(58), holders: 12, label: 'Meme' } });
      const wrapper = render(token('01', { verified: false }));
      await flushPromises();
      await wrapper.findAll('[role="tab"]').find(item => item.text() === 'tokenInsights.aboutTab')!.trigger('click');
      await flushPromises();
      expect(wrapper.get('[data-test="token-about-label"]').text()).toBe('Meme');
      expect(wrapper.find('[data-test="token-about-link"]').exists()).toBe(false);
      expect(wrapper.find('[data-test="token-about-description"]').exists()).toBe(false);
      expect(wrapper.find('[data-test="token-about-withheld"]').exists()).toBe(true);
    });

    describe('News', () => {
      const newsFeed = {
        unit: 'a'.repeat(58), updatedAt: '2026-12-10T08:00:00Z',
        items: [{ title: 'Fixture news', url: 'https://fixture.example/news/1', source: 'fixture.example', publishedAt: '2026-12-09T10:00:00Z' }],
      };
      const aboutTab = (wrapper: ReturnType<typeof render>) =>
        wrapper.findAll('[role="tab"]').find(item => item.text() === 'tokenInsights.aboutTab');
      // News is mainnet only; this suite's wallet is a preprod one.
      beforeEach(() => { walletStore.loggedWallet!.network = 'Mainnet'; });
      afterEach(() => { walletStore.loggedWallet!.network = 'Preprod'; });

      it('shows About when news is the only thing the token has, and the headline in it', async () => {
        mocks.news.getTokenNews.mockResolvedValue({ state: 'ready', data: newsFeed });
        const wrapper = render(token('01', { verified: false }));
        await flushPromises();
        expect(tabNames(wrapper)).toContain('tokenInsights.aboutTab');
        await aboutTab(wrapper)!.trigger('click');
        await flushPromises();
        expect(wrapper.get('[data-test="token-about-news-link"]').attributes('href')).toBe('https://fixture.example/news/1');
        expect(wrapper.find('[data-test="token-about-facts"]').exists()).toBe(false);
      });

      it('shows no About tab while the news request is pending, nor after a 404 or an empty feed', async () => {
        let release!: (value: unknown) => void;
        mocks.news.getTokenNews.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        const pending = render(token('01'));
        await flushPromises();
        expect(aboutTab(pending)).toBeUndefined();
        release(unavailable);
        await flushPromises();
        expect(aboutTab(pending)).toBeUndefined();

        mocks.news.getTokenNews.mockResolvedValue({ state: 'ready', data: { ...newsFeed, items: [] } });
        const empty = render(token('02'));
        await flushPromises();
        expect(aboutTab(empty)).toBeUndefined();
      });

      it('adds the News section after the profile when both exist', async () => {
        mocks.terminal.getTokenMetadata.mockResolvedValue({ state: 'ready', data: profileMeta });
        mocks.news.getTokenNews.mockResolvedValue({ state: 'ready', data: newsFeed });
        const wrapper = render(token('01', { verified: true }));
        await flushPromises();
        await aboutTab(wrapper)!.trigger('click');
        await flushPromises();
        expect(wrapper.find('[data-test="token-about-description"]').exists()).toBe(true);
        expect(wrapper.find('[data-test="token-about-news"]').exists()).toBe(true);
      });

      it('shows an X post beside an article, newest first as sent, and drops a post whose link is not its author\'s', async () => {
        mocks.news.getTokenNews.mockResolvedValue({
          state: 'ready',
          data: {
            ...newsFeed,
            items: [
              { title: 'Fixture post', url: 'https://x.com/fixture/status/42', source: 'x.com', publishedAt: '2026-12-10T09:00:00Z', author: '@fixture' },
              { title: 'Hijacked post', url: 'https://x.com/someone/status/43', source: 'x.com', publishedAt: '2026-12-10T08:00:00Z', author: '@fixture' },
              ...newsFeed.items,
            ],
          },
        });
        const wrapper = render(token('01', { verified: false }));
        await flushPromises();
        await aboutTab(wrapper)!.trigger('click');
        await flushPromises();
        expect(wrapper.findAll('[data-test="token-about-news-title"]').map(title => title.text())).toEqual(['Fixture post', 'Fixture news']);
        expect(wrapper.findAll('[data-test="token-about-news-link"]').map(link => link.attributes('href')))
          .toEqual(['https://x.com/fixture/status/42', 'https://fixture.example/news/1']);
        expect(wrapper.get('[data-test="token-about-news-author"]').text()).toBe('@fixture');
        expect(wrapper.get('[data-test="token-about-news-host"]').text()).toBe('fixture.example');
      });

      it('asks for news only when About is opened, for a token that has a profile', async () => {
        mocks.terminal.getTokenMetadata.mockResolvedValue({ state: 'ready', data: profileMeta });
        mocks.news.getTokenNews.mockResolvedValue({ state: 'ready', data: newsFeed });
        const wrapper = render(token('01', { verified: true }));
        await flushPromises();
        expect(tabNames(wrapper)).toContain('tokenInsights.aboutTab');
        expect(mocks.news.getTokenNews).not.toHaveBeenCalled();
        await aboutTab(wrapper)!.trigger('click');
        await flushPromises();
        expect(mocks.news.getTokenNews).toHaveBeenCalledTimes(1);
        expect(wrapper.find('[data-test="token-about-news"]').exists()).toBe(true);
      });

      it('asks at once for a token without a profile: news alone decides whether it has an About tab', async () => {
        mocks.news.getTokenNews.mockResolvedValue({ state: 'ready', data: newsFeed });
        const wrapper = render(token('01', { verified: false }));
        await flushPromises();
        expect(mocks.news.getTokenNews).toHaveBeenCalledTimes(1);
        expect(tabNames(wrapper)).toContain('tokenInsights.aboutTab');
      });

      it('asks no news for ADA', async () => {
        render(token('01', { unit: 'lovelace', ticker: 'ADA', verified: true }));
        await flushPromises();
        expect(mocks.news.getTokenNews).not.toHaveBeenCalled();
      });
    });

    it('asks no news on a testnet wallet', async () => {
      mocks.news.getTokenNews.mockResolvedValue({ state: 'ready', data: { unit: 'x', items: [], updatedAt: '' } });
      render(token('01'));
      await flushPromises();
      expect(mocks.news.getTokenNews).not.toHaveBeenCalled();
    });
  });

  it('adds the organic share of the 24h volume to the stats', async () => {
    const wrapper = render(token('01', { volume24h: 200, organicVolume24h: 50 }));
    await flushPromises();
    const tile = wrapper.findAll('.info-item').find(item => item.text().includes('tokenInsights.organicVolume'));
    expect(tile?.text()).toContain('25%');
  });

  it('adds an RSI tile only when the token carries a 1h RSI, emphasised at an extreme', async () => {
    const rsiTile = (wrapper: ReturnType<typeof render>) =>
      wrapper.findAll('.info-item').find(item => item.find('.info-label').text() === 'market.rsi');

    const none = render(token('01'));
    await flushPromises();
    expect(rsiTile(none)).toBeUndefined();
    none.unmount();

    const calm = render(token('02', { rsi1h: 51.4 }));
    await flushPromises();
    expect(rsiTile(calm)?.find('.info-value').text()).toBe('51');
    expect(rsiTile(calm)?.find('.info-value').classes()).not.toContain('info-value--extreme');
    calm.unmount();

    const hot = render(token('03', { rsi1h: 78 }));
    await flushPromises();
    const value = rsiTile(hot)!.find('.info-value');
    expect(value.classes()).toContain('info-value--extreme');
    expect(value.attributes('title')).toBe('market.rsiOverbought');
  });

  it('says locked or open only when the lock state is known', async () => {
    const lockText = (wrapper: ReturnType<typeof render>) => wrapper.get('[data-testid="policy-lock"]').text();

    const unknown = render(token('01', { policyLocked: false }));
    await flushPromises();
    expect(lockText(unknown)).toBe('market.policy');
    expect(unknown.find('[data-testid="policy-lock"] .mdi-lock-open-variant').exists()).toBe(false);
    unknown.unmount();

    const open = render(token('02', { policyLocked: false, policyLockKnown: true }));
    await flushPromises();
    expect(lockText(open)).toContain('market.open');
    open.unmount();

    const locked = render(token('03', { policyLocked: true, policyLockKnown: true }));
    await flushPromises();
    expect(lockText(locked)).toContain('market.locked');
  });

  it('loads 4H candles through the 4-hour loader, between 1H and 1D', async () => {
    const asset = token();
    const wrapper = render(asset);
    await flushPromises();
    const labels = wrapper.findAll('.tf-btn').map(item => item.text());
    expect(labels).toEqual(['15m', '1H', '4H', '1D', '1W']);

    mocks.candles.mockClear();
    await wrapper.findAll('.tf-btn').find(item => item.text() === '4H')!.trigger('click');
    await flushPromises();
    expect(mocks.fourHour).toHaveBeenCalledWith(asset.unit, 'usd');
    expect(mocks.candles).not.toHaveBeenCalled();
  });
});

describe('TokenDetailPanel currency', () => {
  const CANDLE = { time: 1, open: 1, high: 3, low: 0.5, close: 2, volume: 7 };
  const pills = (wrapper: ReturnType<typeof render>) => wrapper.findAll('.currency-pill').map(pill => pill.text());
  const active = (wrapper: ReturnType<typeof render>) => wrapper.get('.currency-pill.active').text();
  const drawn = (wrapper: ReturnType<typeof render>) => wrapper.getComponent({ name: 'TechnicalAnalysisChart' }).props('candles');
  beforeEach(() => { mocks.candles.mockResolvedValue([CANDLE]); });

  it('opens on USD, with EUR beside it, by default', async () => {
    const wrapper = render();
    await flushPromises();

    expect(pills(wrapper)).toEqual(['ADA', 'USD', 'EUR']);
    expect(active(wrapper)).toBe('USD');
    await wrapper.findAll('.currency-pill')[2].trigger('click');
    await flushPromises();
    expect(mocks.candles).toHaveBeenLastCalledWith(token().unit, '1h', 'eur');
    expect(drawn(wrapper)).toEqual([CANDLE]);
  });

  it('opens on the chosen fiat, its candles being the USD ones at the rate', async () => {
    Object.assign(mocks, { shown: 'jpy', fiat: { code: 'jpy', symbol: '¥', rate: 160 } });
    const wrapper = render();
    await flushPromises();

    expect(pills(wrapper)).toEqual(['ADA', 'USD', 'JPY']);
    expect(active(wrapper)).toBe('JPY');
    expect(wrapper.get('.text-h5').text()).toBe('¥160.00');
    expect(mocks.candles).toHaveBeenLastCalledWith(token().unit, '1h', 'usd');
    expect(drawn(wrapper)).toEqual([{ ...CANDLE, open: 160, high: 480, low: 80, close: 320 }]);
  });

  it('reprices the open chart with the quote when the same fiat rate changes', async () => {
    const fiat = reactive({ code: 'jpy', symbol: '¥', rate: 150 });
    Object.assign(mocks, { shown: 'jpy', fiat });
    const wrapper = render();
    await flushPromises();
    expect(drawn(wrapper)).toEqual([{ ...CANDLE, open: 150, high: 450, low: 75, close: 300 }]);

    fiat.rate = 160;
    await flushPromises();
    expect(wrapper.get('.text-h5').text()).toBe('¥160.00');
    expect(drawn(wrapper)).toEqual([{ ...CANDLE, open: 160, high: 480, low: 80, close: 320 }]);

    await wrapper.findAll('.currency-pill')[1].trigger('click');
    await flushPromises();
    expect(drawn(wrapper)).toEqual([CANDLE]);
    expect(mocks.candles).toHaveBeenCalledTimes(1);
  });

  it('reloads EUR history at the new rate without scaling the EUR candles again', async () => {
    const fiat = reactive({ code: 'eur', symbol: '€', rate: 0.9 });
    Object.assign(mocks, { shown: 'eur', fiat });
    const wrapper = render();
    await flushPromises();
    expect(drawn(wrapper)).toEqual([CANDLE]);

    const refreshed = { ...CANDLE, close: 1.7 };
    mocks.candles.mockResolvedValue([refreshed]);
    fiat.rate = 0.85;
    await flushPromises();
    expect(mocks.candles).toHaveBeenLastCalledWith(token().unit, '1h', 'eur');
    expect(drawn(wrapper)).toEqual([refreshed]);
  });

  it('opens a token on ADA in plain ADA, and ADA itself on USD', async () => {
    Object.assign(mocks, { shown: 'ada' });
    const asset = render();
    expect(active(asset)).toBe('ADA');

    const ada = render(token('', { unit: 'lovelace', ticker: 'ADA' }));
    expect(pills(ada)).toEqual(['USD', 'EUR']);
    expect(active(ada)).toBe('USD');
  });

  it('converts to ADA with the converter\'s price while the live ticker is missing', async () => {
    Object.assign(mocks, { shown: 'ada', adaUsd: 0.5 });
    const wrapper = render(token('01', { mcap: 9_800_000 }));
    await flushPromises();
    expect(wrapper.text()).toContain('19.60M');
  });

  it('shows no ADA figures while no ADA price is known, instead of zeros', async () => {
    Object.assign(mocks, { shown: 'ada', adaUsd: 0 });
    const wrapper = render(token('01', { mcap: 9_800_000, volume24h: 1000 }));
    await flushPromises();

    const stats = wrapper.get('.token-info-grid').text();
    expect(stats).toContain('market.marketCapmarket.na');
    expect(stats).toContain('market.volume24hmarket.na');
  });

  it('offers no second fiat while its rate is unknown', async () => {
    Object.assign(mocks, { fiat: null });
    const wrapper = render();
    await flushPromises();

    expect(pills(wrapper)).toEqual(['ADA', 'USD']);
    expect(wrapper.get('.text-h5').text()).toBe('$1.00');
  });
});
