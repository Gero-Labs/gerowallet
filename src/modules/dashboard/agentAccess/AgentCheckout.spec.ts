import { createTestVuetify } from '@test/helpers/vuetify';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, expect, it, vi } from 'vitest';
import { MessageTypes } from '@/models/MessageTypes';
import { walletStore } from '@/stores/walletStore';
import AgentCheckout from './AgentCheckout.vue';

const env = vi.hoisted(() => ({ enabled: true, checkout: vi.fn(), message: vi.fn() }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: env.message } }));
vi.mock('./agentAccessClient', () => ({ createAgentAccessClient: () => ({ checkout: env.checkout }) }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isAgentAccessEnabled: () => env.enabled } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: { id: 7, chain: 'Cardano', network: 'Preprod' }, isLocked: false, utxos: [], keys: {} } }));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<div class="dialog"><slot /></div>' } }));
// A translation is its key, followed by what was put into it.
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({
  t: (key: string, values?: Record<string, unknown>) => values ? key + JSON.stringify(values) : key,
}) }));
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

it.each([['Mainnet', 'ADA'], ['Preprod', 'tADA']])('shows a %s wallet its prices in %s, and names the network when a service has no offer for it', async (network, ticker) => {
  walletStore.loggedWallet!.network = network;
  const page = mount(AgentCheckout, { props: { walletId: 7, now: Date.now() }, global: { plugins: [createTestVuetify()] } });
  try {
    await flushPromises();
    const button = (key: string) => page.findAll('button').find(b => b.text().includes(key))!;
    // The price, the fee and the total of the review, and the unit of the limit field.
    expect(page.text()).toContain('2 ' + ticker);
    expect(page.text()).toContain('2.2 ' + ticker);
    expect(page.get('[data-test="agent-limit"]').text()).toContain(ticker);
    // No amount of a Mainnet wallet reads as test ADA.
    if (ticker === 'ADA') expect(page.text()).not.toMatch(/\d tADA/);
    await button('agentWallet.approve').trigger('click');
    expect(button('agentWallet.pay').text()).toBe('agentWallet.pay' + JSON.stringify({ currency: ticker }));
    // A service with no offer for this network: the message names the network that was asked for.
    env.checkout.mockResolvedValueOnce(idle).mockRejectedValueOnce(new Error('REQUIREMENTS'));
    await button('common.cancel').trigger('click');
    await flushPromises();
    await page.get('input[type=url]').setValue('https://merchant.example/pass');
    await page.get('input[type=url]').element.closest('form')!.dispatchEvent(new Event('submit'));
    await flushPromises();
    expect(page.text()).toContain('agentWallet.invalidOffer' + JSON.stringify({ network }));
  } finally {
    page.unmount();
    walletStore.loggedWallet!.network = 'Preprod';
  }
});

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

const settled = { txId: 'body', merchant: 'merchant.example', amount: '2000000', fee: '200000', at: Date.now(), state: 'settled' as const };

it('keeps what was just bought on screen when the limit is saved afterwards', async () => {
  // The service's answer comes once, with the payment, and is stored nowhere.
  env.checkout.mockReset().mockResolvedValue({ ...idle, receipt: settled, content: 'one-time pass' });
  const { page, save } = await openPanel();
  try {
    expect(page.get('pre').text()).toBe('one-time pass');
    env.checkout.mockResolvedValueOnce({ ...idle, limit: '5000000', receipt: settled });
    await save('5');
    expect(env.checkout).toHaveBeenLastCalledWith(7, 'limit', { limit: '5000000' });
    expect(page.get('pre').text()).toBe('one-time pass');
    // Another payment's receipt is another purchase: the old answer is not shown under it.
    env.checkout.mockResolvedValueOnce({ ...idle, limit: null, receipt: { ...settled, txId: 'later' } });
    await save('');
    expect(page.find('pre').exists()).toBe(false);
  } finally {
    page.unmount();
  }
});

it('never lets an unsaved limit stand in for the one in effect', async () => {
  env.checkout.mockReset().mockResolvedValue(idle);
  const { page, form, save } = await openPanel();
  const approve = () => page.findAll('button').find(button => button.text().includes('agentWallet.approve'))!;
  try {
    // The save fails: the worker still holds no limit.
    env.checkout.mockRejectedValueOnce(new Error('offline'));
    await save('1');
    expect(page.text()).toContain('common.somethingWentWrong');
    // A 2 tADA offer is checked next, which clears that error. The field still reads 1.
    env.checkout.mockResolvedValueOnce(pending);
    await page.get('input[type=url]').setValue(offer.url);
    await page.findAll('form').find(item => item.attributes('data-test') !== 'agent-limit')!.trigger('submit');
    await flushPromises();
    expect((form.get('input').element as HTMLInputElement).value).toBe('1');
    expect(page.text()).not.toContain('common.somethingWentWrong');
    // The page says that 1 is not in effect, and holds the approval back until that is settled.
    expect(page.text()).toContain('agentWallet.limitUnsavedNone');
    expect(approve().attributes('disabled')).toBeDefined();
    // Undoing the edit settles it: what is in effect is what the field shows.
    await form.get('input').setValue('');
    expect(page.text()).not.toContain('agentWallet.limitUnsavedNone');
    expect(approve().attributes('disabled')).toBeUndefined();
    // With a limit saved, an unsaved edit names the one in effect.
    env.checkout.mockResolvedValueOnce({ ...pending, limit: '3000000' });
    await save('3');
    expect(approve().attributes('disabled')).toBeUndefined();
    await form.get('input').setValue('9');
    expect(page.text()).toContain('agentWallet.limitUnsaved');
    expect(page.text()).not.toContain('agentWallet.limitUnsavedNone');
    expect(approve().attributes('disabled')).toBeDefined();
  } finally {
    page.unmount();
  }
});

it('lets the owner set the limit again when the stored one cannot be read', async () => {
  env.checkout.mockReset().mockRejectedValueOnce(Object.assign(new Error('LIMIT_UNREADABLE'), { code: 'LIMIT_UNREADABLE' }));
  const { page, save } = await openPanel();
  try {
    expect(page.text()).toContain('agentWallet.limitUnreadable');
    env.checkout.mockResolvedValueOnce(idle);
    await save('');
    expect(env.checkout).toHaveBeenLastCalledWith(7, 'limit', { limit: null });
    expect(page.text()).not.toContain('agentWallet.limitUnreadable');
  } finally {
    page.unmount();
  }
});

it('requires a retry after a checkout error before the saved limit can be changed', async () => {
  const limited = { ...pending, limit: '3000000' };
  env.checkout.mockReset().mockResolvedValueOnce(limited).mockRejectedValueOnce(Error('UNAVAILABLE')).mockResolvedValue(limited);
  const { page, submit } = await openReview();
  try {
    const form = () => page.find('[data-test="agent-limit"]');
    expect((form().get('input').element as HTMLInputElement).value).toBe('3');
    await submit();
    expect(page.text()).toContain('agentWallet.checkPayment');
    expect(form().exists()).toBe(false);
    await page.findAll('button').find(button => button.text().includes('common.retry'))!.trigger('click');
    await flushPromises();
    expect((form().get('input').element as HTMLInputElement).value).toBe('3');
    expect(form().get('button').attributes('disabled')).toBeDefined();
    expect(env.checkout.mock.calls.some(([, action]) => action === 'limit')).toBe(false);
  } finally {
    page.unmount();
  }
});

// From a review of this change: with "Require a trusted device" on, the page asked the worker to
// sign on this computer after the password. The worker now builds no payment under that rule
// (research.spec.ts); the page says why and offers nothing to approve.
it('offers no approval and signs nothing while the wallet requires a trusted device', async () => {
  env.checkout.mockReset().mockResolvedValue({ ...pending, draft: null, trustedDeviceRequired: true });
  const page = mount(AgentCheckout, { props: { walletId: 7, now: Date.now() }, global: { plugins: [createTestVuetify()] } });
  try {
    await flushPromises();
    expect(page.text()).toContain('agentWallet.trustedDeviceRequired');
    expect(page.text()).not.toContain('agentWallet.cannotPay');
    expect(page.findAll('button').some(b => b.text().includes('agentWallet.approve'))).toBe(false);
    expect(page.find('input[type=password]').exists()).toBe(false);
    expect(env.message).not.toHaveBeenCalled();
  } finally {
    page.unmount();
  }
});

it('holds the same line for a payment it loaded before the rule was turned on', async () => {
  const { remoteSigningStore } = await import('@/stores/remoteSigningStore');
  const before = { settings: remoteSigningStore.state.settings, loaded: remoteSigningStore.state.loaded };
  // The review is open, the password typed, and the worker's last answer still carries a payment.
  const { page } = await openReview();
  try {
    remoteSigningStore.state.settings = { ...before.settings, enabled: true, policy: 'require_remote' };
    remoteSigningStore.state.loaded = true;
    await flushPromises();
    const pay = page.findAll('button').find(b => b.text().includes('agentWallet.pay'));
    await pay?.trigger('click');
    await flushPromises();
    expect(env.message.mock.calls.map(([r]) => r.method)).not.toContain(MessageTypes.SIGN_TX);
    expect(env.message.mock.calls.map(([r]) => r.method)).not.toContain(MessageTypes.VERIFY_SPENDING_PASSWORD);
    expect(page.text()).toContain('agentWallet.trustedDeviceRequired');
    expect(page.findAll('button').some(b => b.text().includes('agentWallet.approve'))).toBe(false);
  } finally {
    page.unmount();
    remoteSigningStore.state.settings = before.settings;
    remoteSigningStore.state.loaded = before.loaded;
  }
});

it('says the signing policy could not be read, not that a trusted device is required, when that is why payment is off', async () => {
  env.checkout.mockReset().mockResolvedValue({ ...pending, draft: null, trustedDeviceRequired: true, signingPolicyUnknown: true });
  const page = mount(AgentCheckout, { props: { walletId: 7, now: Date.now() }, global: { plugins: [createTestVuetify()] } });
  try {
    await flushPromises();
    expect(page.text()).toContain('agentWallet.signingPolicyUnknown');
    expect(page.text()).not.toContain('agentWallet.trustedDeviceRequired');
    expect(page.text()).not.toContain('agentWallet.cannotPay');
    expect(page.findAll('button').some(b => b.text().includes('agentWallet.approve'))).toBe(false);
    expect(env.message).not.toHaveBeenCalled();
  } finally {
    page.unmount();
  }
});
