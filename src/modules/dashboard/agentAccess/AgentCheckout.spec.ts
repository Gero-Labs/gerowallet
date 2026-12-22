import { createTestVuetify } from '@test/helpers/vuetify';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, expect, it, vi } from 'vitest';
import { MessageTypes } from '@/models/MessageTypes';
import AgentCheckout from './AgentCheckout.vue';

const env = vi.hoisted(() => ({ enabled: true, checkout: vi.fn(), message: vi.fn() }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: env.message } }));
vi.mock('./agentAccessClient', () => ({ createAgentAccessClient: () => ({ checkout: env.checkout }) }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isAgentAccessEnabled: () => env.enabled } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: { id: 7 }, isLocked: false, utxos: [], keys: {} } }));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<div class="dialog"><slot /></div>' } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/plugins/i18n', () => ({ default: { locale: 'us' }, getLocaleCode: () => 'en-US' }));

const offer = { url: 'https://merchant.example/pass', amount: '2000000', payTo: 'recipient', expiresAt: 0 };
const draft = { fee: '200000', txCbor: 'unsigned', txId: 'body', reviewId: 'review' };
const pending = { offer, draft, receipt: null, limit: null as string | null };
const idle = { offer: null, draft: null, receipt: null, limit: null as string | null };
beforeEach(() => {
  offer.expiresAt = Date.now() + 120000;
  env.enabled = true;
  env.checkout.mockReset().mockResolvedValue(pending);
  env.message.mockReset().mockResolvedValueOnce({ data: { success: true } }).mockResolvedValueOnce({ data: { witnesses: 'witness' } });
});

async function openReview() {
  const page = mount(AgentCheckout, { props: { walletId: 7, now: Date.now() }, global: { plugins: [createTestVuetify()] } });
  await flushPromises();
  const button = (key: string) => page.findAll('button').find(b => b.text().includes(key))!;
  expect(page.text()).toContain('2.2 tADA');
  await button('agentWallet.approve').trigger('click');
  expect(button('agentWallet.pay').attributes('disabled')).toBeDefined();
  await page.get('input[type=password]').setValue('test only');
  expect(env.message).not.toHaveBeenCalled();
  return { page, submit: async () => {
    await button('agentWallet.pay').trigger('click');
    await flushPromises();
  } };
}

it('verifies the password and exact review before signing, passing only the witnesses and approval IDs to checkout', async () => {
  const { page, submit } = await openReview();
  try {
    env.checkout.mockResolvedValueOnce(pending).mockResolvedValueOnce({
      offer: null, draft: null, receipt: { ...offer, ...draft, merchant: 'merchant.example', at: Date.now(), state: 'settled' },
      content: '<strong>untrusted</strong>',
    });
    await submit();
    expect(env.message.mock.calls.map(([r]) => r.method)).toEqual([MessageTypes.VERIFY_SPENDING_PASSWORD, MessageTypes.SIGN_TX]);
    expect(env.message.mock.calls[1][0].data.txCbor).toBe(draft.txCbor);
    expect(env.checkout).toHaveBeenLastCalledWith(7, 'redeem', { txId: 'body', reviewId: 'review', witnesses: 'witness' });
    expect(page.get('pre').text()).toBe('<strong>untrusted</strong>');
    expect(page.find('pre strong').exists()).toBe(false);
    expect(page.find('input[type=password]').exists()).toBe(false);
  } finally {
    page.unmount();
  }
});

it.each(['flag off', 'wrong password', 'replacement offer'])('stops before signing on %s', async reason => {
  const { page, submit } = await openReview();
  try {
    if (reason === 'wrong password') env.message.mockReset().mockResolvedValue({ data: { success: false } });
    if (reason === 'flag off') env.enabled = false;
    if (reason === 'replacement offer') env.checkout.mockResolvedValue({ ...pending, draft: { ...draft, reviewId: 'new' } });
    await submit();
    expect(env.message.mock.calls.some(([req]) => req.method === MessageTypes.SIGN_TX)).toBe(false);
    expect(env.checkout.mock.calls.some(([, action]) => action === 'redeem')).toBe(false);
    if (reason === 'wrong password') expect(page.text()).toContain('common.wrongPassword');
  } finally {
    page.unmount();
  }
});

async function openPanel() {
  const page = mount(AgentCheckout, { props: { walletId: 7, now: Date.now() }, global: { plugins: [createTestVuetify()] } });
  await flushPromises();
  const form = page.get('[data-test="agent-limit"]');
  const save = async (text: string) => {
    await form.get('input').setValue(text);
    await form.trigger('submit');
    await flushPromises();
  };
  return { page, form, save };
}

it('names no built-in amount, and lets the owner set, change and remove the purchase limit', async () => {
  env.checkout.mockReset().mockResolvedValue(idle);
  const { page, form, save } = await openPanel();
  try {
    expect((form.get('input').element as HTMLInputElement).value).toBe('');
    env.checkout.mockResolvedValueOnce({ ...idle, limit: '25500000' });
    await save('25.5');
    expect(env.checkout).toHaveBeenLastCalledWith(7, 'limit', { limit: '25500000' });
    expect((form.get('input').element as HTMLInputElement).value).toBe('25.5');
    // Not an amount: nothing is sent, and the field says why.
    const calls = env.checkout.mock.calls.length;
    for (const text of ['abc', '0', '-3', '1.0000001', '1e3']) {
      await save(text);
      expect(page.text()).toContain('agentWallet.limitInvalid');
    }
    expect(env.checkout.mock.calls.length).toBe(calls);
    // Emptied: no limit.
    env.checkout.mockResolvedValueOnce(idle);
    await save('');
    expect(env.checkout).toHaveBeenLastCalledWith(7, 'limit', { limit: null });
    expect(page.text()).not.toContain('agentWallet.limitInvalid');
  } finally {
    page.unmount();
  }
});

it('says when an offer costs more than the limit, and offers no approval', async () => {
  env.checkout.mockReset().mockResolvedValue({ offer, draft: null, receipt: null, limit: '1000000' });
  const { page } = await openPanel();
  try {
    expect(page.text()).toContain('agentWallet.overLimit');
    expect(page.text()).not.toContain('agentWallet.cannotPay');
    expect(page.findAll('button').some(button => button.text().includes('agentWallet.approve'))).toBe(false);
  } finally {
    page.unmount();
  }
});
