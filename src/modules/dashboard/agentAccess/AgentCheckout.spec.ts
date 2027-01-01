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
    // The price, the fee and the total of the review.
    expect(page.text()).toContain('2 ' + ticker);
    expect(page.text()).toContain('2.2 ' + ticker);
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
  return { page };
}

// The purchase limit is set in the settings for all apps (`AgentSettingsDialog.spec.ts`). This tab
// holds no field for it: it only judges an offer by the limit in effect.
it('holds no field for the purchase limit', async () => {
  env.checkout.mockReset().mockResolvedValue({ ...idle, limit: '25500000' });
  const { page } = await openPanel();
  try {
    expect(page.find('[data-test="agent-limit"]').exists()).toBe(false);
    expect(page.findAll('input[inputmode=decimal]')).toHaveLength(0);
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

it('keeps what was just bought on screen when the settings save a limit afterwards', async () => {
  // The service's answer comes once, with the payment, and is stored nowhere.
  env.checkout.mockReset().mockResolvedValue({ ...idle, receipt: settled, content: 'one-time pass' });
  const { page } = await openPanel();
  try {
    expect(page.get('pre').text()).toBe('one-time pass');
    // The settings for all apps saved a limit: the checkout is read again, and the answer stays.
    env.checkout.mockResolvedValueOnce({ ...idle, limit: '5000000', receipt: settled });
    await page.setProps({ revision: 1 });
    await flushPromises();
    expect(env.checkout).toHaveBeenLastCalledWith(7, 'checkout');
    expect(page.get('pre').text()).toBe('one-time pass');
    // Another payment's receipt is another purchase: the old answer is not shown under it.
    env.checkout.mockResolvedValueOnce({ ...idle, limit: null, receipt: { ...settled, txId: 'later' } });
    await page.setProps({ revision: 2 });
    await flushPromises();
    expect(page.find('pre').exists()).toBe(false);
  } finally {
    page.unmount();
  }
});

it('judges the offer on screen by the limit in effect once the settings saved one', async () => {
  env.checkout.mockReset().mockResolvedValue(pending);
  const { page } = await openPanel();
  const approve = () => page.findAll('button').find(button => button.text().includes('agentWallet.approve'));
  try {
    expect(approve()).toBeDefined();
    expect(page.text()).not.toContain('agentWallet.overLimit');
    // A limit under this 2 tADA offer was saved in the settings: the worker builds no payment for
    // it any more, and the tab says why instead of offering the approval it showed before.
    env.checkout.mockResolvedValueOnce({ offer, draft: null, receipt: null, limit: '1000000' });
    await page.setProps({ revision: 1 });
    await flushPromises();
    expect(page.text()).toContain('agentWallet.overLimit');
    expect(approve()).toBeUndefined();
  } finally {
    page.unmount();
  }
});

it('says so when the stored limit cannot be read, and pays nothing', async () => {
  env.checkout.mockReset().mockRejectedValueOnce(Object.assign(new Error('LIMIT_UNREADABLE'), { code: 'LIMIT_UNREADABLE' }));
  const { page } = await openPanel();
  try {
    expect(page.text()).toContain('agentWallet.limitUnreadable');
    expect(page.findAll('button').some(button => button.text().includes('agentWallet.approve'))).toBe(false);
  } finally {
    page.unmount();
  }
});

it('asks for a retry after a checkout error, and reads the checkout again', async () => {
  const limited = { ...pending, limit: '3000000' };
  env.checkout.mockReset().mockResolvedValueOnce(limited).mockRejectedValueOnce(Error('UNAVAILABLE')).mockResolvedValue(limited);
  const { page, submit } = await openReview();
  try {
    await submit();
    expect(page.text()).toContain('agentWallet.checkPayment');
    await page.findAll('button').find(button => button.text().includes('common.retry'))!.trigger('click');
    await flushPromises();
    expect(env.checkout).toHaveBeenLastCalledWith(7, 'checkout', expect.anything());
    expect(page.text()).not.toContain('agentWallet.checkPayment');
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
