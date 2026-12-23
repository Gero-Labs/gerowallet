import { createTestVuetify } from '@test/helpers/vuetify';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MessageTypes } from '@/models/MessageTypes';
import AgentProposals from './AgentProposals.vue';

const env = vi.hoisted(() => ({ proposals: vi.fn(), message: vi.fn(), contacts: {} as Record<string, { name: string; address: string }> }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: env.message } }));
vi.mock('./agentAccessClient', () => ({ createAgentAccessClient: () => ({ proposals: env.proposals }) }));
vi.mock('@/stores/walletStore', () => ({
  walletStore: { loggedWallet: { id: 7, chain: 'Cardano', network: 'Preprod' }, isLocked: false, get contacts() { return env.contacts; } },
}));
vi.mock('@/utils/networks', () => ({
  default: { resolveCurrencyTicker: () => 'tTEST', resolveNetwork: () => ({ title: 'Test network' }) },
}));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<div class="dialog"><slot /></div>' } }));
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values ? `${key} ${JSON.stringify(values)}` : key }),
}));
vi.mock('@/plugins/i18n', () => ({ default: { locale: 'us' }, getLocaleCode: () => 'en-US' }));

const ADDRESS = 'addr_test1' + 'q'.repeat(50) + 'recipientend';
const NOW = 1_800_000_000_000;
const open = {
  id: 'p1', pairingId: '0a0b0c0d', walletId: 7, to: ADDRESS, amount: '2000000', fee: '200000', txId: 'ab'.repeat(32),
  reviewId: 'r1', createdAt: NOW, expiresAt: NOW + 600_000, state: 'awaiting', validUntilAt: NOW + 900_000,
};
const listed = (changes: Record<string, unknown> = {}) => ({
  flag: true, supported: true, password: true, proposals: [open], limits: { perPayment: null, perDay: null, recipients: [] },
  limitsUnreadable: false, phone: { available: true, required: false, unknown: false }, ...changes,
});

let page: ReturnType<typeof mount>;
async function show(state = listed()) {
  env.proposals.mockResolvedValue(state);
  page = mount(AgentProposals, { props: { walletId: 7, now: NOW }, global: { plugins: [createTestVuetify()] } });
  await flushPromises();
  return page;
}
const button = (key: string) => page.findAll('button').find(b => b.text().includes(key));

beforeEach(() => {
  env.proposals.mockReset();
  env.message.mockReset().mockResolvedValue({ data: { success: true } });
  env.contacts = {};
});
afterEach(() => page?.unmount());

it('shows what the transaction pays, in full, marked as an assistant\'s request', async () => {
  await show();
  const text = page.text();
  expect(text).toContain('agentWallet.proposals.asked');
  // The whole address, never a shortened one.
  expect(text).toContain(ADDRESS);
  expect(text).toContain('2 tTEST');
  expect(text).toContain('0.2 tTEST');
  expect(text).toContain('2.2 tTEST');
  expect(text).toContain('Test network');
  expect(text).toContain('agentWallet.proposals.noContact');
  expect(text).toContain('agentWallet.proposals.expiresIn {"time":"10:00"}');
  expect(env.proposals).toHaveBeenCalledWith(7, 'list');
});

it('names the contact when the recipient is one', async () => {
  env.contacts = { a: { name: 'Sam', address: ADDRESS } };
  await show();
  expect(page.text()).toContain('agentWallet.proposals.contact {"name":"Sam"}');
  expect(page.text()).not.toContain('agentWallet.proposals.noContact');
});

it('approves with the spending password, for the review that is on screen', async () => {
  await show();
  await button('miniGero.approve')!.trigger('click');
  await page.get('input[type=password]').setValue('test only');
  env.proposals.mockResolvedValueOnce(listed({ proposals: [{ ...open, state: 'submitted' }] }));
  await button('agentWallet.proposals.approveTitle')!.trigger('click');
  await flushPromises();
  expect(env.message.mock.calls[0][0].method).toBe(MessageTypes.VERIFY_SPENDING_PASSWORD);
  expect(env.proposals).toHaveBeenCalledWith(7, 'approve', { proposalId: 'p1', reviewId: 'r1', password: 'test only' });
  expect(page.find('input[type=password]').exists()).toBe(false);
  expect(page.text()).toContain('agentWallet.proposals.state.submitted');
});

it('sends nothing to the worker for a wrong password', async () => {
  await show();
  await button('miniGero.approve')!.trigger('click');
  await page.get('input[type=password]').setValue('nope');
  env.message.mockResolvedValueOnce({ data: { success: false } });
  await button('agentWallet.proposals.approveTitle')!.trigger('click');
  await flushPromises();
  expect(page.text()).toContain('common.wrongPassword');
  expect(env.proposals.mock.calls.some(call => call[1] === 'approve')).toBe(false);
});

it('asks the phone or rejects with one press each', async () => {
  await show();
  await button('agentWallet.proposals.approvePhone')!.trigger('click');
  await flushPromises();
  expect(env.proposals).toHaveBeenCalledWith(7, 'phone', { proposalId: 'p1', reviewId: 'r1' });
  await button('miniGero.reject')!.trigger('click');
  await flushPromises();
  expect(env.proposals).toHaveBeenCalledWith(7, 'reject', { proposalId: 'p1' });
});

it('offers the phone only when it can be asked, and only the phone when the owner\'s policy says so', async () => {
  await show(listed({ phone: { available: false, required: false, unknown: false } }));
  expect(button('agentWallet.proposals.approvePhone')).toBeUndefined();
  page.unmount();
  await show(listed({ phone: { available: true, required: true, unknown: false } }));
  expect(button('miniGero.approve')).toBeUndefined();
  expect(button('agentWallet.proposals.approvePhone')).toBeDefined();
  expect(page.text()).toContain('crossDevice.settings.policyRequireHint');
});

it('offers no password approval, and says why, when the wallet\'s signing settings could not be read', async () => {
  await show(listed({ phone: { available: false, required: true, unknown: true } }));
  expect(button('miniGero.approve')).toBeUndefined();
  expect(page.text()).toContain('agentWallet.proposals.policyUnknown');
  // Not the text of a policy the owner set: nobody knows what they set.
  expect(page.text()).not.toContain('crossDevice.settings.policyRequireHint');
  expect(button('miniGero.reject')).toBeDefined();
});

it('offers a PassKey wallet only the phone, and says how to get one when none is paired', async () => {
  await show(listed({ password: false }));
  expect(button('miniGero.approve')).toBeUndefined();
  expect(button('agentWallet.proposals.approvePhone')).toBeDefined();
  expect(page.text()).not.toContain('agentWallet.proposals.needsPhone');
  page.unmount();
  await show(listed({ password: false, proposals: [], phone: { available: false, required: false, unknown: false } }));
  expect(page.text()).toContain('agentWallet.proposals.needsPhone');
  expect(page.text()).not.toContain('agentWallet.proposals.unsupported');
});

it('says what the phone did', async () => {
  await show(listed({ proposals: [{ ...open, phone: 'waiting' }] }));
  expect(page.text()).toContain('agentWallet.proposals.phoneWaiting');
  page.unmount();
  await show(listed({ proposals: [{ ...open, phone: 'cannot_show' }] }));
  expect(page.text()).toContain('agentWallet.proposals.phoneCannotShow');
});

it('saves the owner\'s limits in the coin\'s smallest unit, and none for empty fields', async () => {
  await show(listed({ proposals: [] }));
  expect(page.text()).toContain('agentWallet.proposals.empty');
  const [perPayment, perDay] = page.findAll('input[inputmode=decimal]');
  await perPayment.setValue('2.5');
  await perDay.setValue('');
  await page.get('textarea').setValue(` ${ADDRESS} \n\n`);
  await page.get('form[data-test=proposal-limits]').trigger('submit');
  await flushPromises();
  expect(env.proposals).toHaveBeenCalledWith(7, 'limits', { limits: { perPayment: '2500000', perDay: null, recipients: [ADDRESS] } });
});

it('refuses a limit that is no amount without asking the worker', async () => {
  await show(listed({ proposals: [] }));
  await page.findAll('input[inputmode=decimal]')[0].setValue('lots');
  await page.get('form[data-test=proposal-limits]').trigger('submit');
  await flushPromises();
  expect(page.text()).toContain('agentWallet.proposals.limitsInvalid');
  expect(env.proposals.mock.calls.some(call => call[1] === 'limits')).toBe(false);
});

it('says so when the stored limits cannot be read, and when the wallet cannot approve', async () => {
  await show(listed({ proposals: [], limits: null, limitsUnreadable: true }));
  expect(page.text()).toContain('agentWallet.proposals.limitsUnreadable');
  page.unmount();
  await show(listed({ supported: false }));
  expect(page.text()).toContain('agentWallet.proposals.unsupported');
  expect(button('miniGero.approve')).toBeUndefined();
});

it('lists what became of earlier requests, with the transaction id once one was sent', async () => {
  await show(listed({ proposals: [
    { ...open, id: 'p2', state: 'confirmed' },
    { ...open, id: 'p3', state: 'rejected' },
    { ...open, id: 'p4', state: 'uncertain' },
  ] }));
  const text = page.text();
  expect(text).toContain('agentWallet.proposals.state.confirmed');
  expect(text).toContain('agentWallet.proposals.state.rejected');
  expect(text).toContain('agentWallet.proposals.uncertainHelp');
  expect(text).toContain('ab'.repeat(32));
  expect(button('miniGero.approve')).toBeUndefined();
});
