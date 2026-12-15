import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const { sendToBackgroundFromOptions } = vi.hoisted(() => ({ sendToBackgroundFromOptions: vi.fn() }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions } }));

import UnconfirmedFundsNote from './UnconfirmedFundsNote.vue';
import { walletStore } from '@/stores/walletStore';
import { MessageTypes } from '@/models/MessageTypes';

const t = (key: string, params?: Record<string, unknown>) => `${key}|${params?.['amount'] ?? ''}`;
const render = () => mount(UnconfirmedFundsNote, {
  global: {
    mocks: { $t: t },
    stubs: { 'v-icon': true, 'v-btn': { template: '<button type="button"><slot /></button>' } },
  },
});
const find = (wrapper: ReturnType<typeof render>, id: string) => wrapper.find(`[data-test="${id}"]`);

describe('UnconfirmedFundsNote', () => {
  beforeEach(() => {
    sendToBackgroundFromOptions.mockReset();
    sendToBackgroundFromOptions.mockResolvedValue({ data: { success: true } });
  });
  afterEach(() => {
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [] };
  });

  it('shows nothing when every output is proven', () => {
    expect(find(render(), 'unconfirmed-funds-note').exists()).toBe(false);
  });

  it('names the ADA still waiting for proof', () => {
    walletStore.unconfirmedFunds = { count: 1, lovelace: '2500000', units: [] };
    const text = render().text();
    expect(text).toContain('wallet.unconfirmedFunds.note|');
    expect(text).toContain('2.5');
  });

  it('says tokens are waiting too', () => {
    walletStore.unconfirmedFunds = { count: 1, lovelace: '1500000', units: ['ab'] };
    expect(render().text()).toContain('wallet.unconfirmedFunds.noteTokens|');
  });

  // The override: no Gero server being slow or down may keep a user from their funds.
  describe('spend anyway', () => {
    const waiting = { count: 1, lovelace: '2500000', units: [] as string[] };

    it('offers it only for funds the worker says may be accepted', () => {
      // Only a report its proof contradicted is waiting: there is nothing to accept.
      walletStore.unconfirmedFunds = { ...waiting };
      expect(find(render(), 'unconfirmed-spend-anyway').exists()).toBe(false);

      walletStore.unconfirmedFunds = { ...waiting, acceptable: { ...waiting } };
      expect(find(render(), 'unconfirmed-spend-anyway').exists()).toBe(true);
    });

    it('asks first, saying what is at stake, and sends nothing until confirmed', async () => {
      walletStore.unconfirmedFunds = { count: 2, lovelace: '902500000', units: [], acceptable: { ...waiting } };
      const wrapper = render();
      await find(wrapper, 'unconfirmed-spend-anyway').trigger('click');

      const confirm = find(wrapper, 'unconfirmed-confirm');
      expect(confirm.text()).toContain('wallet.unconfirmedFunds.confirmTitle|');
      // The amount is what would be accepted, not everything that waits.
      expect(confirm.text()).toMatch(/wallet\.unconfirmedFunds\.confirmBody\|\S*2\.5/);
      expect(confirm.text()).toContain('wallet.unconfirmedFunds.confirmRisk|');
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();

      await find(wrapper, 'unconfirmed-cancel').trigger('click');
      expect(find(wrapper, 'unconfirmed-confirm').exists()).toBe(false);
      expect(sendToBackgroundFromOptions).not.toHaveBeenCalled();
    });

    it('sends the worker exactly what it showed', async () => {
      walletStore.unconfirmedFunds = { count: 1, lovelace: '1500000', units: ['ab'], acceptable: { count: 1, lovelace: '1500000', units: ['ab'] } };
      const wrapper = render();
      await find(wrapper, 'unconfirmed-spend-anyway').trigger('click');
      expect(find(wrapper, 'unconfirmed-confirm').text()).toContain('wallet.unconfirmedFunds.confirmBodyTokens|');
      await find(wrapper, 'unconfirmed-confirm-spend').trigger('click');
      await flushPromises();

      expect(sendToBackgroundFromOptions).toHaveBeenCalledTimes(1);
      expect(sendToBackgroundFromOptions).toHaveBeenCalledWith({
        method: MessageTypes.SPEND_UNCONFIRMED_FUNDS,
        data: { action: 'spend', seen: { count: 1, lovelace: '1500000', units: ['ab'] } },
      });
      expect(find(wrapper, 'unconfirmed-confirm').exists()).toBe(false);
      expect(find(wrapper, 'unconfirmed-error').exists()).toBe(false);
    });

    it('says so when what waits changed, and when the worker could not do it', async () => {
      walletStore.unconfirmedFunds = { ...waiting, acceptable: { ...waiting } };
      const wrapper = render();

      sendToBackgroundFromOptions.mockResolvedValueOnce({ data: { success: false, error: 'CHANGED' } });
      await find(wrapper, 'unconfirmed-spend-anyway').trigger('click');
      await find(wrapper, 'unconfirmed-confirm-spend').trigger('click');
      await flushPromises();
      expect(find(wrapper, 'unconfirmed-error').text()).toContain('wallet.unconfirmedFunds.changed|');
      expect(find(wrapper, 'unconfirmed-confirm').exists()).toBe(false);

      sendToBackgroundFromOptions.mockRejectedValueOnce(new Error('worker asleep'));
      await find(wrapper, 'unconfirmed-spend-anyway').trigger('click');
      // Asking again clears the old message.
      expect(find(wrapper, 'unconfirmed-error').exists()).toBe(false);
      await find(wrapper, 'unconfirmed-confirm-spend').trigger('click');
      await flushPromises();
      expect(find(wrapper, 'unconfirmed-error').text()).toContain('wallet.unconfirmedFunds.failed|');
    });

    it('closes the question when nothing is left to accept', async () => {
      walletStore.unconfirmedFunds = { ...waiting, acceptable: { ...waiting } };
      const wrapper = render();
      await find(wrapper, 'unconfirmed-spend-anyway').trigger('click');
      walletStore.unconfirmedFunds = { ...waiting };
      await flushPromises();
      expect(find(wrapper, 'unconfirmed-confirm').exists()).toBe(false);
    });

    it('says which funds are in the balance unconfirmed, and lets the user leave them out again', async () => {
      walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [], accepted: { count: 1, lovelace: '4000000', units: [] } };
      const wrapper = render();
      expect(find(wrapper, 'unconfirmed-funds-note').exists()).toBe(false);
      expect(find(wrapper, 'unconfirmed-accepted-note').text()).toMatch(/wallet\.unconfirmedFunds\.accepted\|\S*4/);

      await find(wrapper, 'unconfirmed-leave-out').trigger('click');
      await flushPromises();
      expect(sendToBackgroundFromOptions).toHaveBeenCalledWith({
        method: MessageTypes.SPEND_UNCONFIRMED_FUNDS,
        data: { action: 'leaveOut' },
      });
    });

    it('names accepted tokens too', () => {
      walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [], accepted: { count: 1, lovelace: '4000000', units: ['ab'] } };
      expect(find(render(), 'unconfirmed-accepted-note').text()).toContain('wallet.unconfirmedFunds.acceptedTokens|');
    });
  });
});
