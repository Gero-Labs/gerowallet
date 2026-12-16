import { createTestVuetify } from '@test/helpers/vuetify';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Blockchain, Network } from '@/models/types';
import networks from '@/utils/networks';
import StepEternlPreview from './StepEternlPreview.vue';

vi.mock('@/plugins/i18n', () => ({
  default: { t: (key: string, params?: { index?: number }) => params ? key + params.index : key },
}));

function render(network: string = Network.MAINNET) {
  const view = mount(StepEternlPreview, {
    props: { network: networks.resolveNetwork(Blockchain.CARDANO, network) },
    global: { plugins: [createTestVuetify()] },
  });
  const next = () => view.get('button.step-next');
  const back = () => view.get('.onboarding-actions button:first-child').trigger('click');
  const scenario = (name: string) => view.get('[data-test="scenario"]').setValue(name);
  const choose = (i: number) => view.get('[data-test="wallet"]').setValue(String(i));
  const move = async (...stages: string[]) => {
    for (const stage of stages) {
      await next().trigger('click');
      await vi.advanceTimersByTimeAsync(500);
      await nextTick();
      expect(view.attributes('data-stage')).toBe(stage);
      expect(view.find('input,textarea,[contenteditable]').exists()).toBe(false);
    }
  };
  return { view, next, back, choose, scenario, move };
}

describe('Eternl sample import', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('keeps the backup, spending and passkey prompts separate and finishes without real inputs', async () => {
    const { view, move, next } = render();
    expect(view.find('input').exists()).toBe(false);
    await move('backup');
    expect(view.text()).toContain('password.backup');
    await move('accounts', 'spending');
    expect(view.text()).toContain('password.spending');
    expect(view.text()).not.toContain('password.backup');
    await move('protect', 'confirm', 'done');
    expect(view.text()).toContain('eternl.unsaved');
    await next().trigger('click');
    expect(view.emitted('finish')).toHaveLength(1);
  });

  it('keeps the parent, preserves sparse indices and resets selection on changing wallets', async () => {
    const { view, move, back, choose } = render(Network.PREPROD);
    await move('backup', 'accounts');
    expect(view.text()).toContain('addr_test1');
    const [parent, optional] = view.findAll('[role="checkbox"]');
    expect(parent.attributes('disabled')).toBeDefined();
    expect(optional.text()).toContain('accounts.label7');
    await optional.trigger('click');
    await move('spending');
    expect(view.text()).not.toContain('accounts.label7');
    await back();
    expect(view.findAll('[role="checkbox"]')[1].attributes('aria-checked')).toBe('false');
    await choose(1);
    expect(view.findAll('[role="checkbox"]')).toHaveLength(1);
    await choose(0);
    expect(view.findAll('[role="checkbox"]')[1].attributes('aria-checked')).toBe('true');
  });

  it('skips the picker for a single-wallet export and clears that choice on file change', async () => {
    const { view, scenario, move, back } = render();
    await scenario('single');
    expect(view.text()).toContain('eternl-wallet.json');
    await move('accounts');
    expect(view.find('[data-test="wallet"]').exists()).toBe(false);
    await back();
    await back();
    await move('backup', 'accounts');
    expect(view.find('[data-test="wallet"]').exists()).toBe(true);
  });

  it('blocks duplicate, hardware and view-only wallets before any spending prompt', async () => {
    const { view, next, move, choose } = render();
    await move('backup', 'accounts');
    for (const [i, reason] of ['duplicate', 'hardware', 'readonly'].entries()) {
      await choose(i + 2);
      expect(view.text()).toContain('reason.' + reason);
      expect(next().attributes('disabled')).toBeDefined();
    }
    await choose(1);
    await move('spending');
    expect(view.text()).toContain('Savings');
  });

  it('blocks incompatible cases and retries a failed lookup without re-registering', async () => {
    const { view, next, move, scenario } = render();
    const stops = async (name: string) => {
      await scenario(name);
      expect(view.get('[role="alert"]').text()).toContain('error.' + name);
      expect(next().attributes('disabled')).toBeDefined();
      await scenario('');
    };
    await stops('device');
    await move('backup');
    await stops('network');
    await stops('empty');
    await scenario('open');
    await move('accounts', 'spending');
    await stops('mismatch');
    await scenario('password');
    await move('protect');
    await stops('unsupported');
    await scenario('cancelled');
    await move('confirm');
    await stops('save');
    await scenario('lookup');
    expect(view.attributes('data-stage')).toBe('confirm');
    await move('done');
  });

  it('cancels pending work on exit', async () => {
    const { view, move, next } = render();
    await move('backup');
    await next().trigger('click');
    expect(next().attributes('disabled')).toBeDefined();
    await view.trigger('keydown', { key: 'Escape' });
    expect(view.emitted('back')).toHaveLength(1);
    view.unmount();
    await vi.advanceTimersByTimeAsync(1000);
    expect(view.emitted('finish')).toBeUndefined();
  });
});
