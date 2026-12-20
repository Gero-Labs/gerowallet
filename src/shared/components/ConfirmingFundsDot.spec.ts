import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import ConfirmingFundsDot from './ConfirmingFundsDot.vue';
import { walletStore } from '@/stores/walletStore';
import { CONFIRMING_OVERDUE_MS } from '@/shared/utils/confirmingFunds';

vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => `${key}|${params?.['amount'] ?? ''}`,
  }),
}));

// The tooltip, without Vuetify's overlay: its activator and its text, side by side.
const TooltipStub = defineComponent({
  setup: (_, { slots }) => () => h('div', { class: 'tooltip-stub' }, [slots['activator']?.({ props: {} }), slots['default']?.()]),
});
// Every mounted dot follows the store, so each test takes its own down again.
const mounted: { unmount(): void }[] = [];
const render = (props: { explains?: boolean } = {}) => {
  const wrapper = mount(ConfirmingFundsDot, { props, global: { stubs: { 'v-tooltip': TooltipStub } } });
  mounted.push(wrapper);
  return wrapper;
};
const NOW = 1_800_000_000_000;
const confirming = (since = NOW) => ({
  count: 0, lovelace: '0', units: [], confirming: { count: 1, lovelace: '2500000', units: [], since },
});

describe('ConfirmingFundsDot', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount();
    vi.useRealTimers();
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [] };
  });

  it('renders nothing when every output is proven, or when funds were left out', () => {
    expect(render().html()).not.toContain('confirming-dot');
    walletStore.unconfirmedFunds = { count: 1, lovelace: '900000000', units: [] };
    expect(render().html()).not.toContain('confirming-dot');
  });

  it('is a dot and no words while funds are being confirmed', () => {
    walletStore.unconfirmedFunds = confirming();
    const dot = render().find('[data-test="confirming-dot"]');
    expect(dot.exists()).toBe(true);
    expect(dot.text()).toBe('');
    expect(dot.find('.confirming-funds__dot').attributes('aria-hidden')).toBe('true');
    expect(dot.find('.confirming-funds__dot--overdue').exists()).toBe(false);
  });

  it('takes the warning tone once the check has stayed unanswered for long', async () => {
    walletStore.unconfirmedFunds = confirming();
    const wrapper = render();
    await vi.advanceTimersByTimeAsync(CONFIRMING_OVERDUE_MS + 20_000);
    const dot = wrapper.find('[data-test="confirming-dot-overdue"]');
    expect(dot.find('.confirming-funds__dot--overdue').exists()).toBe(true);
    expect(dot.text()).toBe('');
  });

  it('explains itself in one short line where there is no status tooltip beside it', () => {
    walletStore.unconfirmedFunds = confirming();
    const wrapper = render({ explains: true });
    const target = wrapper.find('.confirming-funds__target');
    expect(target.attributes('tabindex')).toBe('0');
    expect(target.attributes('aria-label')).toMatch(/^wallet\.unconfirmedFunds\.confirmingHint\|\S*2\.5/);
    // The tooltip is the short line; the whole sentence is the accessible name.
    expect(wrapper.find('[data-test="confirming-dot-label"]').text()).toMatch(/^wallet\.unconfirmedFunds\.confirming\|\S*2\.5/);
  });
});

// Source tripwires: where the sign is, and where it must not come back.
describe('confirming funds wiring', () => {
  const src = join(__dirname, '../..');
  const read = (path: string) => readFileSync(join(src, path), 'utf8');

  it('the dashboard says it in the network status tooltip, with a dot on its icon', () => {
    const layout = read('modules/navigation/layouts/ContentLayout.vue');
    // The dot is inside the tooltip's activator, beside the connection icon.
    expect(layout).toMatch(/data-test="network-chip-icon"[\s\S]{0,400}?<\/v-icon>[\s\S]{0,300}?<ConfirmingFundsDot class="network-icon-wrap__dot" \/>/);
    expect(layout.match(/<ConfirmingFundsDot/g)).toHaveLength(1);
    const tooltip = layout.slice(layout.indexOf('<div class="network-tooltip-content">'), layout.indexOf('</v-tooltip>', layout.indexOf('<div class="network-tooltip-content">')));
    expect(tooltip).toMatch(/<template v-if="fundsConfirming">\s*<div data-test="network-confirming">[\s\S]*?t\('navigation\.funds'\)[\s\S]*?\{\{ fundsLabel \}\}[\s\S]*?\{\{ fundsHint \}\}/);
    expect(layout).toContain('const { active: fundsConfirming, overdue: fundsOverdue, label: fundsLabel, hint: fundsHint } = useConfirmingFunds();');
  });

  it('Mini Gero has no status tooltip, so its dot explains itself', () => {
    expect(read('sidepanel/pages/HomePage.vue')).toContain('<ConfirmingFundsDot explains class="home-balance__status" />');
  });

  it('no page puts the confirming state on a line of its own', () => {
    for (const page of ['modules/portfolio/PortfolioPage.vue', 'sidepanel/pages/HomePage.vue', 'modules/navigation/layouts/ContentLayout.vue']) {
      const source = read(page);
      expect(source).not.toContain('ConfirmingFundsChip');
      expect(source).not.toMatch(/wallet\.unconfirmedFunds\.(confirming|overdue)/);
    }
  });
});
