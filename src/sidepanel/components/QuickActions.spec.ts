// A held quick action (Midnight Send while the network is paused) stays in
// place and focusable, says why through aria-describedby, and does nothing.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { computed } from 'vue';

const chain = vi.hoisted(() => ({ transactionSupport: true, isSolana: false, perpetualsSupport: false }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock('../composables/useChainContext', () => ({
  useChainContext: () => ({
    networkInfo: computed(() => ({ transactionSupport: chain.transactionSupport, perpetualsSupport: chain.perpetualsSupport })),
    isSolana: computed(() => chain.isSolana),
  }),
}));
vi.mock('@/utils/assets', () => ({ default: { sendSvg: 'send.svg', qrCodeSvg: 'qr.svg', barChart: 'chart.svg' } }));

import QuickActions from './QuickActions.vue';

enableAutoUnmount(afterEach);

describe('QuickActions', () => {
  afterEach(() => {
    chain.transactionSupport = true;
    chain.isSolana = false;
    chain.perpetualsSupport = false;
  });

  it('uses the action color for both the label and the masked icon', () => {
    chain.perpetualsSupport = true;
    const w = mount(QuickActions);
    for (const [id, color, icon] of [
      ['send', '--g-text-1', 'send.svg'],
      ['receive', '--g-success', 'qr.svg'],
      ['perps', '--g-info', 'chart.svg'],
    ]) {
      const button = w.get('[data-testid="quick-action-' + id + '"]');
      expect(button.attributes('style')).toContain(color);
      const glyph = button.get('.action-glyph');
      expect(glyph.attributes('style')).toContain(icon);
      expect(glyph.attributes('aria-hidden')).toBe('true');
    }
  });

  it('shows Send and Receive on Solana, whose network keeps transactionSupport off', () => {
    chain.transactionSupport = false;
    chain.isSolana = true;
    const w = mount(QuickActions);
    expect(w.find('[data-testid="quick-action-send"]').exists()).toBe(true);
    expect(w.find('[data-testid="quick-action-receive"]').exists()).toBe(true);
    expect(w.find('[data-testid="quick-action-perps"]').exists()).toBe(false);
  });

  it('shows neither on another chain without transaction support', () => {
    chain.transactionSupport = false;
    const w = mount(QuickActions);
    expect(w.find('[data-testid="quick-action-send"]').exists()).toBe(false);
  });

  it('emits the action when nothing is held', async () => {
    const w = mount(QuickActions);
    await w.get('[data-testid="quick-action-send"]').trigger('click');
    expect(w.emitted('action')).toEqual([['send']]);
    expect(w.get('[data-testid="quick-action-send"]').attributes('aria-disabled')).toBeUndefined();
  });

  it('holds a listed action: aria-disabled, the reason linked, no emit; the others still work', async () => {
    const w = mount(QuickActions, { props: { disabledIds: ['send'], describedBy: 'why' } });
    const send = w.get('[data-testid="quick-action-send"]');
    expect(send.attributes('aria-disabled')).toBe('true');
    expect(send.attributes('aria-describedby')).toBe('why');
    expect(send.attributes('disabled')).toBeUndefined();
    await send.trigger('click');
    expect(w.emitted('action')).toBeUndefined();
    await w.get('[data-testid="quick-action-receive"]').trigger('click');
    expect(w.emitted('action')).toEqual([['receive']]);
  });
});
