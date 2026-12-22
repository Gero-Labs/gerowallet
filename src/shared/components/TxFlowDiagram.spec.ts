import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import type { FlowNode, TxFlowModel } from '@/shared/utils/txFlow';

vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
    tc: (key: string, _count: number, params?: Record<string, unknown>) => `${key} ${JSON.stringify(params)}`,
  }),
}));

import TxFlowDiagram from './TxFlowDiagram.vue';

// happy-dom lays nothing out; the diagram draws only once its container has a width.
// Chip rows are 150px wide and every chip 56px plus a 4px gap, so chip fitting can be measured.
const CHIP_ROW_WIDTH = 150;
const CHIP_STEP = 60;
let canvasWidth = 600;
Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
  configurable: true,
  get(this: HTMLElement) {
    return this.hasAttribute('data-chips') ? CHIP_ROW_WIDTH : canvasWidth;
  },
});
const realRect = Element.prototype.getBoundingClientRect;
Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element) {
  if (this.hasAttribute('data-chip')) {
    const index = Array.from(this.parentElement?.children ?? []).indexOf(this);
    return { left: index * CHIP_STEP, right: index * CHIP_STEP + 56, top: 0, bottom: 18, width: 56, height: 18, x: index * CHIP_STEP, y: 0, toJSON: () => ({}) } as DOMRect;
  }
  if (this.hasAttribute('data-chips')) {
    return { left: 0, right: CHIP_ROW_WIDTH, top: 0, bottom: 18, width: CHIP_ROW_WIDTH, height: 18, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  }
  return realRect.call(this);
};

const node = (key: string, kind: FlowNode['kind'], lovelace: number, tokens: FlowNode['tokens'] = []): FlowNode =>
  ({ key, kind, address: kind === 'fee' ? '' : `addr1${key}`, lovelace, count: 1, tokens });

const model = (overrides: Partial<TxFlowModel> = {}): TxFlowModel => ({
  inputs: [
    node('in:pool', 'script', 1_250_000_000_000, [{ unit: 'MIN', quantity: 3 }]),
    node('in:mine', 'own', 254_000_000),
    ...Array.from({ length: 6 }, (_, index) => node(`in:o${index}`, 'script', (index + 1) * 10_000_000)),
  ],
  outputs: [
    node('out:pool', 'script', 1_250_005_000_000),
    node('out:mine', 'own', 2_000_000, [{ unit: 'MIN', quantity: 3 }]),
    node('src:fee', 'fee', 900_000),
  ],
  collateralCount: 0,
  referenceInputCount: 0,
  ...overrides,
});

type Extra = Partial<{
  model: TxFlowModel;
  labels: Record<string, string>;
  subLabels: Record<string, string>;
  accents: Record<string, string>;
  currencySymbol: string;
  currencySuffix: string;
  decimals: number;
  fractionDigits: number;
}>;
const mountDiagram = async (props: Extra = {}) => {
  const wrapper = mount(TxFlowDiagram, {
    props: {
      model: model(),
      tokenInfo: (unit: string) => ({ name: unit, decimals: 0 }),
      currencySymbol: '₳',
      ...props,
    },
    global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
  });
  await nextTick();
  return wrapper;
};

describe('TxFlowDiagram', () => {
  it('folds a long column into a "more" button that expands it', async () => {
    const wrapper = await mountDiagram();
    try {
      // 8 inputs: own + 3 largest others + "more"
      expect(wrapper.findAll('.tx-flow__box').filter((box) => box.attributes('style')?.includes('left: 0px'))).toHaveLength(5);
      const more = wrapper.find('button.tx-flow__box--more');
      expect(more.exists()).toBe(true);
      await more.trigger('click');
      expect(wrapper.find('button.tx-flow__box--more').exists()).toBe(false);
      expect(wrapper.findAll('.tx-flow__box').filter((box) => box.attributes('style')?.includes('left: 0px'))).toHaveLength(8);
    } finally {
      wrapper.unmount();
    }
  });

  it('draws one band per box', async () => {
    const wrapper = await mountDiagram();
    try {
      expect(wrapper.findAll('.tx-flow__band')).toHaveLength(wrapper.findAll('.tx-flow__box').length);
    } finally {
      wrapper.unmount();
    }
  });

  it('traces a token to every box that holds it', async () => {
    const wrapper = await mountDiagram();
    try {
      await wrapper.find('.tx-flow__chip[data-chip]').trigger('pointerenter', { pointerType: 'mouse' });
      await nextTick();
      const lit = wrapper.findAll('.tx-flow__box--hi');
      expect(lit).toHaveLength(2);
      expect(wrapper.find('.tx-flow__info').text()).toContain('transactions.flow.trace');
      expect(wrapper.find('.tx-flow__info').text()).toContain('"token":"MIN"');
    } finally {
      wrapper.unmount();
    }
  });

  it('lists collateral and reference inputs apart, as not spent', async () => {
    const none = await mountDiagram();
    const some = await mountDiagram({ model: model({ collateralCount: 1, referenceInputCount: 2 }) });
    try {
      expect(none.find('.tx-flow__unspent').exists()).toBe(false);
      expect(some.findAll('.tx-flow__ghost')).toHaveLength(2);
      expect(some.find('.tx-flow__unspent').text()).toContain('×2');
    } finally {
      none.unmount();
      some.unmount();
    }
  });

  describe('token chips', () => {
    const withTokens = (units: string[]) => model({
      inputs: [node('in:mine', 'own', 10_000_000, units.map((unit) => ({ unit, quantity: 5 })))],
      outputs: [node('out:other', 'other', 9_800_000), node('src:fee', 'fee', 200_000)],
    });

    it('folds the chips that do not fit into "+N", naming them in its title', async () => {
      const wrapper = await mountDiagram({ model: withTokens(['AAA', 'BBB', 'CCC']) });
      try {
        await nextTick();
        await nextTick();
        const row = wrapper.find('[data-chips="in:mine"]');
        expect(row.findAll('[data-chip]').map((chip) => chip.text())).toEqual(['5 AAA']);
        const more = row.find('.tx-flow__chip--more');
        expect(more.text()).toBe('+2');
        expect(more.attributes('title')).toBe('BBB, CCC');
      } finally {
        wrapper.unmount();
      }
    });

    it('shows every chip, with no "+N", when they all fit', async () => {
      const wrapper = await mountDiagram({ model: withTokens(['AAA', 'BBB']) });
      try {
        await nextTick();
        await nextTick();
        const row = wrapper.find('[data-chips="in:mine"]');
        expect(row.findAll('[data-chip]')).toHaveLength(2);
        expect(row.find('.tx-flow__chip--more').exists()).toBe(false);
      } finally {
        wrapper.unmount();
      }
    });
  });

  it('goes compact below 520px: no icon, the amount under the label', async () => {
    canvasWidth = 400;
    const narrow = await mountDiagram();
    canvasWidth = 600;
    const wide = await mountDiagram();
    try {
      expect(narrow.find('.tx-flow').classes()).toContain('tx-flow--compact');
      expect(narrow.find('.tx-flow__icon').exists()).toBe(false);
      expect(narrow.find('.tx-flow__ada').exists()).toBe(false);
      expect(wide.find('.tx-flow').classes()).not.toContain('tx-flow--compact');
      expect(wide.find('.tx-flow__icon').exists()).toBe(true);
    } finally {
      narrow.unmount();
      wide.unmount();
    }
  });

  describe('a caller\'s own names (the vault\'s History)', () => {
    const small = () => model({
      inputs: [node('in:mine', 'own', 10_000_000), node('in:paid', 'other', 2_000_000)],
      outputs: [node('out:other', 'other', 11_800_000), node('out:pool', 'script', 5_000_000), node('src:fee', 'fee', 200_000)],
    });
    const names = (wrapper: Awaited<ReturnType<typeof mountDiagram>>) => wrapper.findAll('.tx-flow__name').map((el) => el.text());
    const subs = (wrapper: Awaited<ReturnType<typeof mountDiagram>>) => wrapper.findAll('.tx-flow__sub').map((el) => el.text());
    const colours = (wrapper: Awaited<ReturnType<typeof mountDiagram>>) =>
      wrapper.findAll('.tx-flow__box').map((el) => /--flow-c:\s*([^;]+)/.exec(el.attributes('style') ?? '')?.[1]?.trim());

    it('is unchanged without them: each box keeps its kind\'s name, its short address and its kind\'s colour', async () => {
      const plain = await mountDiagram({ model: small() });
      const empty = await mountDiagram({ model: small(), labels: {}, subLabels: {}, accents: {} });
      try {
        expect(names(plain)).toEqual(['governance.you', 'transactions.flow.address', 'transactions.flow.address', 'transactions.flow.contract', 'signTx.networkFee']);
        expect(subs(plain)).toEqual(['addr1in:mine', 'addr1in:paid', 'addr1out:other', 'addr1out:pool', 'transactions.flow.toNetwork']);
        expect(colours(plain)).toEqual(['var(--g-accent)', 'var(--g-text-3)', 'var(--g-text-3)', 'var(--g-info)', 'var(--g-warning)']);
        expect(plain.findAll('.tx-flow__sub--text')).toHaveLength(0);
        expect(plain.findAll('.tx-flow__ada')).toHaveLength(5);
        expect(plain.find('.tx-flow__box--unchecked').exists()).toBe(false);
        // Passing nothing and passing empty maps draw the same thing.
        expect(empty.html()).toBe(plain.html());
      } finally {
        plain.unmount();
        empty.unmount();
      }
    });

    it('names a box by its address, writes the caller\'s line under it, and colours it and its band', async () => {
      const wrapper = await mountDiagram({
        model: small(),
        labels: { 'addr1in:mine': 'This vault', 'addr1in:paid': 'Main wallet' },
        subLabels: { 'in:paid': 'Your wallet', 'src:fee': 'From the vault' },
        accents: { 'addr1in:paid': 'var(--g-success)' },
      });
      try {
        expect(names(wrapper)).toEqual(['This vault', 'Main wallet', 'transactions.flow.address', 'transactions.flow.contract', 'signTx.networkFee']);
        // No line given for the vault's box: its short address stays.
        expect(subs(wrapper)).toEqual(['addr1in:mine', 'Your wallet', 'addr1out:other', 'addr1out:pool', 'From the vault']);
        expect(wrapper.findAll('.tx-flow__sub--text').map((el) => el.text())).toEqual(['Your wallet', 'From the vault']);
        expect(colours(wrapper)).toEqual(['var(--g-accent)', 'var(--g-success)', 'var(--g-text-3)', 'var(--g-info)', 'var(--g-warning)']);
        expect(wrapper.findAll('.tx-flow__band')[1].attributes('style')).toContain('var(--g-success)');
      } finally {
        wrapper.unmount();
      }
    });

    it('draws inputs nobody checked as one dashed box with their count and no amount', async () => {
      const unchecked: FlowNode = { key: 'in:unchecked', kind: 'unchecked', address: '', lovelace: 0, count: 2, tokens: [] };
      const wrapper = await mountDiagram({ model: model({ inputs: [node('in:mine', 'own', 10_000_000), unchecked], outputs: [node('out:other', 'other', 9_800_000), node('src:fee', 'fee', 200_000)] }) });
      try {
        const box = wrapper.get('.tx-flow__box--unchecked');
        expect(box.find('.tx-flow__name').text()).toBe('transactions.flow.unchecked');
        expect(box.find('.tx-flow__sub').text()).toBe('transactions.flow.uncheckedCount {"count":2}');
        expect(box.find('.tx-flow__ada').exists()).toBe(false);
        expect(box.find('.tx-flow__count').exists()).toBe(false);
        expect(box.text()).not.toContain('₳');
        // Its band is an outline: no amount stands behind it.
        const band = wrapper.get('.tx-flow__band--unchecked');
        expect(band.attributes('style')).toContain('fill: none');
        expect(wrapper.findAll('.tx-flow__band')).toHaveLength(4);
        await box.trigger('pointerenter', { pointerType: 'mouse' });
        expect(wrapper.find('.tx-flow__info').text()).toBe('transactions.flow.unchecked · transactions.flow.uncheckedCount {"count":2}');
      } finally {
        wrapper.unmount();
      }
    });

    it('traces a token no checked input holds to the unchecked inputs, never to Minted', async () => {
      const unchecked: FlowNode = { key: 'in:unchecked', kind: 'unchecked', address: '', lovelace: 0, count: 1, tokens: [] };
      const wrapper = await mountDiagram({
        model: model({
          inputs: [node('in:mine', 'own', 10_000_000), unchecked],
          outputs: [node('out:other', 'other', 9_800_000, [{ unit: 'VLT', quantity: 1 }]), node('src:fee', 'fee', 200_000)],
        }),
      });
      try {
        await wrapper.find('.tx-flow__chip[data-chip]').trigger('pointerenter', { pointerType: 'mouse' });
        await nextTick();
        const info = wrapper.find('.tx-flow__info').text();
        expect(info).toContain('"from":"transactions.flow.unchecked"');
        expect(info).not.toContain('transactions.flow.minted');
      } finally {
        wrapper.unmount();
      }
    });

    it('writes no amount for unchecked inputs in the compact form either', async () => {
      canvasWidth = 400;
      const unchecked: FlowNode = { key: 'in:unchecked', kind: 'unchecked', address: '', lovelace: 0, count: 1, tokens: [] };
      const wrapper = await mountDiagram({ model: model({ inputs: [unchecked], outputs: [node('out:mine', 'own', 9_800_000), node('src:fee', 'fee', 200_000)] }) });
      canvasWidth = 600;
      try {
        expect(wrapper.get('.tx-flow__box--unchecked').text()).not.toContain('₳');
        expect(wrapper.get('.tx-flow__box--unchecked .tx-flow__sub').text()).toBe('transactions.flow.uncheckedCount {"count":1}');
        expect(wrapper.get('.tx-flow__box--own .tx-flow__sub').text()).toContain('₳');
      } finally {
        wrapper.unmount();
      }
    });
  });

  it('pins a tapped box, which a second tap clears; a touch pointer does not hover', async () => {
    const wrapper = await mountDiagram();
    try {
      const mine = () => wrapper.findAll('.tx-flow__box').find((box) => box.classes().includes('tx-flow__box--own'))!;
      await mine().trigger('pointerenter', { pointerType: 'touch' });
      expect(wrapper.findAll('.tx-flow__box--hi')).toHaveLength(0);

      await mine().trigger('click');
      expect(mine().classes()).toEqual(expect.arrayContaining(['tx-flow__box--hi', 'tx-flow__box--pinned']));
      expect(wrapper.findAll('.tx-flow__box--hi')).toHaveLength(1);
      expect(wrapper.find('.tx-flow__band--hi').exists()).toBe(true);
      expect(wrapper.find('.tx-flow__info').text()).toContain('governance.you');

      await mine().trigger('click');
      expect(wrapper.findAll('.tx-flow__box--hi')).toHaveLength(0);
      expect(wrapper.find('.tx-flow__info').text()).toBe('transactions.flow.hint');
    } finally {
      wrapper.unmount();
    }
  });

  it('pins a box from the keyboard with Enter or Space', async () => {
    const wrapper = await mountDiagram();
    try {
      const mine = () => wrapper.findAll('.tx-flow__box').find((box) => box.classes().includes('tx-flow__box--own'))!;
      const head = () => mine().get('.tx-flow__head');
      expect(head().attributes()).toEqual(expect.objectContaining({ role: 'button', tabindex: '0', 'aria-pressed': 'false' }));

      await head().trigger('keydown', { key: 'Enter' });
      expect(mine().classes()).toContain('tx-flow__box--pinned');
      expect(head().attributes('aria-pressed')).toBe('true');

      await head().trigger('keydown', { key: ' ' });
      expect(mine().classes()).not.toContain('tx-flow__box--pinned');
      expect(head().attributes('aria-pressed')).toBe('false');
    } finally {
      wrapper.unmount();
    }
  });

  it('keeps a gutter for the ribbons in a narrow side panel', async () => {
    // 260px: two boxes at the wide minimum (120px) would leave 20px, under the 12px bar plus its bands.
    canvasWidth = 260;
    const wrapper = await mountDiagram();
    canvasWidth = 600;
    try {
      const widths = wrapper.findAll('.tx-flow__box').map((box) => parseFloat((box.element as HTMLElement).style.width));
      expect(widths.length).toBeGreaterThan(0);
      for (const width of widths) expect(width).toBe(96);
    } finally {
      wrapper.unmount();
    }
  });

  it('formats amounts in the units it is given (satoshis as BTC)', async () => {
    const wrapper = await mountDiagram({
      model: model({
        inputs: [node('in:btc', 'other', 150_000_000)],
        outputs: [node('out:btc', 'own', 149_998_500), node('src:fee', 'fee', 1_500)],
      }),
      currencySymbol: '',
      currencySuffix: ' BTC',
      decimals: 8,
      fractionDigits: 8,
    });
    try {
      const amounts = wrapper.findAll('.tx-flow__ada').map((amount) => amount.text());
      expect(amounts).toEqual(['1.5 BTC', '1.499985 BTC', '0.000015 BTC']);
    } finally {
      wrapper.unmount();
    }
  });

  it('a tapped chip pins its token in place of a pinned box', async () => {
    const wrapper = await mountDiagram();
    try {
      await wrapper.findAll('.tx-flow__box').find((box) => box.classes().includes('tx-flow__box--own'))!.trigger('click');
      await wrapper.find('.tx-flow__chip[data-chip]').trigger('click');
      expect(wrapper.findAll('.tx-flow__box--pinned')).toHaveLength(0);
      expect(wrapper.findAll('.tx-flow__box--hi')).toHaveLength(2);
    } finally {
      wrapper.unmount();
    }
  });

  it('keeps the ADA defaults: two decimals, shortened from 100,000', async () => {
    const wrapper = await mountDiagram({
      model: model({ inputs: [node('in:a', 'other', 1_260_000_000_000)], outputs: [node('src:fee', 'fee', 172_000)] }),
    });
    try {
      expect(wrapper.findAll('.tx-flow__ada').map((amount) => amount.text())).toEqual(['₳1.26M', '₳0.17']);
    } finally {
      wrapper.unmount();
    }
  });
});
