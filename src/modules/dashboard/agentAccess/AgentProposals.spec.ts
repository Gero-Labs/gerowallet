import { createTestVuetify } from '@test/helpers/vuetify';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MessageTypes } from '@/models/MessageTypes';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import AgentProposals from './AgentProposals.vue';
import us from '@/plugins/i18n/us';
import de from '@/plugins/i18n/de';
import es from '@/plugins/i18n/es';
import jp from '@/plugins/i18n/jp';

const env = vi.hoisted(() => ({
  proposals: vi.fn(), proposalBytes: vi.fn(), message: vi.fn(), settings: vi.fn(), contacts: {} as Record<string, { name: string; address: string }>,
  // The key bytes the PassKey prompt last handed the page, to see that the page wipes them.
  key: null as Uint8Array | null, passKeyFails: false,
}));
// The PassKey prompt itself (WebAuthn) cannot run here: a button that hands over key bytes, or fails.
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({ default: {
  props: { disabled: Boolean, block: Boolean },
  emits: ['success', 'error'],
  methods: {
    press(this: { $emit: (event: string, value: unknown) => void }) {
      if (env.passKeyFails) { this.$emit('error', new Error('cancelled')); return; }
      env.key = new Uint8Array([1, 2, 3, 4]);
      this.$emit('success', env.key);
    },
  },
  template: '<button type="button" class="passkey" :disabled="disabled" @click="press">security.authenticateWithPassKey</button>',
} }));
vi.mock('@/services/notify/notifyStorage', () => ({ requestSettingsTabOnLoad: env.settings }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: env.message } }));
vi.mock('./agentAccessClient', () => ({ createAgentAccessClient: () => ({ proposals: env.proposals, proposalBytes: env.proposalBytes }) }));
vi.mock('@/stores/walletStore', () => ({
  walletStore: { loggedWallet: { id: 7, chain: 'Cardano', network: 'Preprod' }, isLocked: false, utxos: [], keys: { payment: [] }, get contacts() { return env.contacts; } },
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
  env.proposalBytes.mockReset();
  env.key = null;
  env.passKeyFails = false;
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

it('does not send password approval after closing the dialog during verification', async () => {
  await show();
  await button('miniGero.approve')!.trigger('click');
  await page.get('input[type=password]').setValue('test only');
  const verified = Promise.withResolvers<{ data: { success: boolean } }>();
  env.message.mockReturnValueOnce(verified.promise);
  await button('agentWallet.proposals.approveTitle')!.trigger('click');
  expect(env.message).toHaveBeenCalledOnce();
  page.getComponent(BaseDialog).vm.$emit('close');
  verified.resolve({ data: { success: true } });
  await flushPromises();
  expect(env.proposals.mock.calls.some(call => call[1] === 'approve')).toBe(false);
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

// "Ask me on": where an assistant's payment request asks for approval. The worker tells the page
// the setting only while the approval route is on (`route`), and decides everything itself.
const route = (changes: Record<string, unknown> = {}) => ({ mode: 'auto', chosen: null, computer: 'ok', phone: 'ok', ...changes });
const radios = () => page.findAll('[data-test="proposal-route"] [role="radio"]');
const radio = (mode: string) => page.get(`[data-test="ask-on-${mode}"]`);
const checked = () => radios().filter(option => option.attributes('aria-checked') === 'true').map(option => option.attributes('data-test'));
const disabled = () => radios().filter(option => option.attributes('disabled') !== undefined).map(option => option.attributes('data-test'));

it('draws no setting while the approval route is off, and the buttons read as before', async () => {
  await show();
  expect(page.find('[data-test="proposal-route"]').exists()).toBe(false);
  expect(button('agentWallet.proposals.approvePhone')).toBeDefined();
  expect(button('agentWallet.route.sendToPhone')).toBeUndefined();
});

it('shows the mode in force with one line that says what it does, and saves the owner\'s choice', async () => {
  await show(listed({ route: route() }));
  expect(radios().map(option => option.text())).toEqual([
    'agentWallet.route.auto', 'agentWallet.route.computer', 'agentWallet.route.phone', 'agentWallet.route.both',
  ]);
  expect(checked()).toEqual(['ask-on-auto']);
  expect(disabled()).toEqual([]);
  expect(page.get('[data-test="proposal-route-help"]').text()).toBe('agentWallet.route.help.auto {"seconds":20}');
  env.proposals.mockResolvedValue(listed({ route: route({ mode: 'phone', chosen: 'phone' }) }));
  await radio('phone').trigger('click');
  await flushPromises();
  expect(env.proposals).toHaveBeenCalledWith(7, 'askOn', { mode: 'phone' });
  expect(checked()).toEqual(['ask-on-phone']);
  expect(page.get('[data-test="proposal-route-help"]').text()).toBe('agentWallet.route.help.phone');
});

it('has a line for every mode', async () => {
  for (const mode of ['computer', 'phone', 'both']) {
    await show(listed({ route: route({ mode, chosen: mode }) }));
    expect(page.get('[data-test="proposal-route-help"]').text()).toBe(`agentWallet.route.help.${mode}`);
    page.unmount();
  }
});

it('disables what cannot work with no phone paired, says why, and opens Remote signing', async () => {
  await show(listed({ route: route({ mode: 'computer', phone: 'none' }), phone: { available: false, required: false, unknown: false } }));
  expect(checked()).toEqual(['ask-on-computer']);
  expect(disabled()).toEqual(['ask-on-auto', 'ask-on-phone', 'ask-on-both']);
  expect(page.get('[data-test="proposal-route-reason"]').text()).toContain('agentWallet.route.noPhone');
  await page.get('[data-test="proposal-route-pair"]').trigger('click');
  expect(env.settings).toHaveBeenCalledWith({ tab: 'security' });
  // A disabled mode saves nothing.
  await radio('phone').trigger('click');
  await flushPromises();
  expect(env.proposals.mock.calls.some(call => call[1] === 'askOn')).toBe(false);
});

it('says so when the phone\'s app is too old to show the request, and offers no pairing for it', async () => {
  await show(listed({ route: route({ mode: 'computer', chosen: 'phone', phone: 'old' }) }));
  expect(checked()).toEqual(['ask-on-computer']);
  expect(disabled()).toEqual(['ask-on-auto', 'ask-on-phone', 'ask-on-both']);
  expect(page.get('[data-test="proposal-route-reason"]').text()).toContain('agentWallet.route.oldPhone');
  expect(page.find('[data-test="proposal-route-pair"]').exists()).toBe(false);
});

it('says why only the phone is asked when the owner\'s policy leaves this computer out, or cannot be read', async () => {
  await show(listed({ route: route({ mode: 'phone', chosen: 'computer', computer: 'policy' }), phone: { available: true, required: true, unknown: false } }));
  expect(checked()).toEqual(['ask-on-phone']);
  expect(disabled()).toEqual(['ask-on-auto', 'ask-on-computer', 'ask-on-both']);
  expect(page.get('[data-test="proposal-route-reason"]').text()).toContain('crossDevice.settings.policyRequireHint');
  page.unmount();
  await show(listed({ route: route({ mode: 'phone', computer: 'policy_unknown' }), phone: { available: true, required: true, unknown: true } }));
  expect(page.get('[data-test="proposal-route-reason"]').text()).toContain('agentWallet.proposals.policyUnknown');
  page.unmount();
  await show(listed({ route: route({ mode: 'phone', computer: 'wallet' }), password: false }));
  expect(page.get('[data-test="proposal-route-reason"]').text()).toContain('agentWallet.proposals.needsPhone');
});

it('draws no setting for a wallet that takes no requests at all, and says that instead', async () => {
  await show(listed({ supported: false, password: false, proposals: [], route: route({ mode: 'computer', computer: 'wallet', phone: 'none' }) }));
  expect(page.find('[data-test="proposal-route"]').exists()).toBe(false);
  expect(page.text()).toContain('agentWallet.proposals.unsupported');
  expect(page.text()).not.toContain('agentWallet.proposals.needsPhone');
});

it('shows no reason while both devices can be asked', async () => {
  await show(listed({ route: route() }));
  expect(page.get('[data-test="proposal-route-reason"]').text()).toBe('');
});

it('offers "Send to my phone" for a request that waits here, and "Approve here instead" for one that went to the phone', async () => {
  const names = () => page.findAll('[data-test="proposal-p1"] button').map(b => b.text());
  await show(listed({ route: route() }));
  expect(names()).toEqual(['miniGero.reject', 'agentWallet.route.sendToPhone', 'miniGero.approve']);
  await button('agentWallet.route.sendToPhone')!.trigger('click');
  await flushPromises();
  expect(env.proposals).toHaveBeenCalledWith(7, 'phone', { proposalId: 'p1', reviewId: 'r1' });
  page.unmount();

  // On the phone now: the page says where it is, and the same three buttons stay in their places.
  await show(listed({ route: route({ mode: 'phone', chosen: 'phone' }), proposals: [{ ...open, phone: 'waiting' }] }));
  expect(page.text()).toContain('agentWallet.proposals.phoneWaiting');
  expect(names()).toEqual(['miniGero.reject', 'agentWallet.route.sendToPhone', 'agentWallet.route.approveHere']);
  expect(button('agentWallet.route.sendToPhone')!.attributes('disabled')).toBeDefined();
  // Approving here instead opens the same review as always.
  await button('agentWallet.route.approveHere')!.trigger('click');
  expect(page.find('input[type=password]').exists()).toBe(true);
  page.unmount();

  // The phone did not answer: it can be sent again, and "Approve" reads as usual.
  await show(listed({ route: route(), proposals: [{ ...open, phone: 'no_answer' }] }));
  expect(names()).toEqual(['miniGero.reject', 'agentWallet.route.sendToPhone', 'miniGero.approve']);
  expect(button('agentWallet.route.sendToPhone')!.attributes('disabled')).toBeUndefined();
});

it('keeps the setting usable when saving it fails, and says so', async () => {
  await show(listed({ route: route() }));
  env.proposals.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'NOT_AVAILABLE' }));
  await radio('both').trigger('click');
  await flushPromises();
  expect(page.text()).toContain('common.somethingWentWrong');
  expect(checked()).toEqual(['ask-on-auto']);
});

it('has the setting\'s texts in all four languages, each in its own words', () => {
  const english = us as Record<string, string>;
  const keys = Object.keys(english).filter(key => key.startsWith('agentWallet.route.'));
  expect(keys).toHaveLength(13);
  // "Computer" is the German word too.
  const same = new Set(['de:agentWallet.route.computer']);
  for (const [code, language] of [['de', de], ['es', es], ['jp', jp]] as [string, Record<string, string>][]) {
    for (const key of keys) {
      expect(language[key], `${code} ${key}`).toBeTruthy();
      if (!same.has(`${code}:${key}`)) expect(language[key], `${code} ${key}`).not.toBe(english[key]);
    }
    expect(language['agentWallet.route.help.auto']).toContain('{seconds}');
  }
});

// A PassKey wallet has no spending password. With the approval route on it approves here with a
// PassKey prompt: the page signs the bytes the worker stored and hands the signatures back.
const passkeyWallet = (changes: Record<string, unknown> = {}) => listed({ password: false, passkey: true, route: route({ mode: 'computer', chosen: 'computer' }), ...changes });
const signTx = () => env.message.mock.calls.filter(call => call[0].method === MessageTypes.SIGN_TX);
async function openPassKeyReview(state = passkeyWallet()) {
  await show(state);
  await button('miniGero.approve')!.trigger('click');
}

it('does not start signing after a PassKey review is dismissed while fetching the bytes', async () => {
  await openPassKeyReview();
  const bytes = Promise.withResolvers<{ txCbor: string }>();
  env.proposalBytes.mockReturnValueOnce(bytes.promise);
  env.message.mockResolvedValueOnce({ data: { witnesses: 'a100' } });
  await page.get('.passkey').trigger('click');
  await flushPromises();
  expect(env.proposalBytes).toHaveBeenCalledOnce();
  // BaseDialog's close button emits close even with persistent set.
  page.getComponent(BaseDialog).vm.$emit('close');
  await flushPromises();
  expect(page.find('.passkey').exists()).toBe(false);
  expect([...env.key!]).toEqual([0, 0, 0, 0]);
  bytes.resolve({ txCbor: 'aa00' });
  await flushPromises();
  expect([...env.key!]).toEqual([0, 0, 0, 0]);
  expect.soft(signTx()).toHaveLength(0);
  expect(env.proposals.mock.calls.some(call => call[1] === 'witness')).toBe(false);
});

it('invalidates the approval even if the original wallet returns before signing', async () => {
  await openPassKeyReview();
  const bytes = Promise.withResolvers<{ txCbor: string }>();
  env.proposalBytes.mockReturnValueOnce(bytes.promise);
  await page.get('.passkey').trigger('click');
  await page.setProps({ walletId: 8 });
  await page.setProps({ walletId: 7 });
  bytes.resolve({ txCbor: 'aa00' });
  await flushPromises();
  expect(signTx()).toHaveLength(0);
  expect([...env.key!]).toEqual([0, 0, 0, 0]);
});

it('does not hand in a PassKey witness after leaving the Payments tab', async () => {
  await openPassKeyReview();
  env.proposalBytes.mockResolvedValueOnce({ txCbor: 'aa00' });
  const signed = Promise.withResolvers<{ data: { witnesses: string } }>();
  env.message.mockReturnValueOnce(signed.promise);
  await page.get('.passkey').trigger('click');
  await flushPromises();
  expect(signTx()).toHaveLength(1);
  page.unmount();
  expect(signTx()[0][0].data.privateKeyBytes).toEqual([0, 0, 0, 0]);
  signed.resolve({ data: { witnesses: 'a100' } });
  await flushPromises();
  expect([...env.key!]).toEqual([0, 0, 0, 0]);
  expect(env.proposals.mock.calls.some(call => call[1] === 'witness')).toBe(false);
});

it('wipes the PassKey bytes before waiting for the submission response', async () => {
  await openPassKeyReview();
  const submitted = Promise.withResolvers<unknown>();
  env.proposalBytes.mockResolvedValueOnce({ txCbor: 'aa00' });
  env.message.mockResolvedValueOnce({ data: { witnesses: 'a100' } });
  env.proposals.mockReturnValueOnce(submitted.promise);
  await page.get('.passkey').trigger('click');
  await flushPromises();
  expect(env.proposals.mock.calls.some(call => call[1] === 'witness')).toBe(true);
  const bytesDuringSubmit = [...env.key!];
  const copyDuringSubmit = [...signTx()[0][0].data.privateKeyBytes];
  submitted.resolve(passkeyWallet());
  await flushPromises();
  expect(bytesDuringSubmit).toEqual([0, 0, 0, 0]);
  expect(copyDuringSubmit).toEqual([0, 0, 0, 0]);
});

it('lets a PassKey wallet approve here: the page signs the bytes the worker stored and hands the signatures back', async () => {
  await openPassKeyReview();
  // No password is asked: the PassKey prompt is the approval.
  expect(page.find('input[type=password]').exists()).toBe(false);
  expect(button('agentWallet.proposals.approveTitle')).toBeUndefined();
  env.proposalBytes.mockResolvedValueOnce({ txCbor: 'aa00' });
  // Chrome copies the message on send. The page clears its own copy before submitting.
  let sent;
  env.message.mockImplementationOnce(async ({ data }) => {
    sent = structuredClone(data);
    return { data: { witnesses: 'a100' } };
  });
  env.proposals.mockResolvedValue(passkeyWallet({ proposals: [{ ...open, state: 'submitted' }] }));
  await page.get('.passkey').trigger('click');
  await flushPromises();
  // The bytes of the review that is on screen, from the worker.
  expect(env.proposalBytes).toHaveBeenCalledWith(7, { proposalId: 'p1', reviewId: 'r1' });
  // Signed by the wallet's ordinary signer, with the key the prompt opened.
  expect(signTx()).toHaveLength(1);
  expect(sent).toMatchObject({ txCbor: 'aa00', partialSign: false, mergeWitnesses: false, privateKeyBytes: [1, 2, 3, 4] });
  // Handed back as signatures. No key goes to the proposals message, and no password check is made.
  expect(env.proposals).toHaveBeenCalledWith(7, 'witness', { proposalId: 'p1', reviewId: 'r1', witnessSetCbor: 'a100' });
  expect(JSON.stringify(env.proposals.mock.calls)).not.toContain('privateKeyBytes');
  expect(env.message.mock.calls.some(call => call[0].method === MessageTypes.VERIFY_SPENDING_PASSWORD)).toBe(false);
  // The key bytes are wiped, and the dialog is gone.
  expect([...env.key!]).toEqual([0, 0, 0, 0]);
  expect(page.find('.passkey').exists()).toBe(false);
  expect(page.text()).toContain('agentWallet.proposals.state.submitted');
});

it('hands nothing back when the signer refuses, wipes the key, and says so', async () => {
  await openPassKeyReview();
  env.proposalBytes.mockResolvedValueOnce({ txCbor: 'aa00' });
  env.message.mockResolvedValueOnce({ data: { error: 'refused' } });
  await page.get('.passkey').trigger('click');
  await flushPromises();
  expect(env.proposals.mock.calls.some(call => call[1] === 'witness')).toBe(false);
  expect(page.text()).toContain('agentWallet.proposals.signFailed');
  expect([...env.key!]).toEqual([0, 0, 0, 0]);
  // The dialog stays, for another try.
  expect(page.find('.passkey').exists()).toBe(true);
});

it('signs nothing when the worker hands out no bytes, and shows its reason', async () => {
  await openPassKeyReview();
  env.proposalBytes.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'PHONE_REQUIRED' }));
  await page.get('.passkey').trigger('click');
  await flushPromises();
  expect(signTx()).toHaveLength(0);
  expect(env.proposals.mock.calls.some(call => call[1] === 'witness')).toBe(false);
  expect(page.text()).toContain('crossDevice.settings.policyRequireHint');
  expect([...env.key!]).toEqual([0, 0, 0, 0]);
});

it('shows the worker\'s refusal of the signatures, and keeps the request on screen', async () => {
  await openPassKeyReview();
  env.proposalBytes.mockResolvedValueOnce({ txCbor: 'aa00' });
  env.message.mockResolvedValueOnce({ data: { witnesses: 'a100' } });
  env.proposals.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'SIGN_FAILED' }));
  await page.get('.passkey').trigger('click');
  await flushPromises();
  expect(page.text()).toContain('agentWallet.proposals.signFailed');
  expect([...env.key!]).toEqual([0, 0, 0, 0]);
});

it('says so when the PassKey prompt fails or is dismissed, and asks the worker for nothing', async () => {
  await openPassKeyReview();
  env.passKeyFails = true;
  await page.get('.passkey').trigger('click');
  await flushPromises();
  expect(env.proposalBytes).not.toHaveBeenCalled();
  expect(signTx()).toHaveLength(0);
  expect(page.text()).toContain('agentWallet.proposals.signFailed');
});

it('offers a PassKey wallet no approval here while the worker tells none, and none against a policy that requires the phone', async () => {
  await show(listed({ password: false }));
  expect(button('miniGero.approve')).toBeUndefined();
  page.unmount();
  await show(passkeyWallet({ phone: { available: true, required: true, unknown: false } }));
  expect(button('miniGero.approve')).toBeUndefined();
  expect(button('agentWallet.route.sendToPhone')).toBeDefined();
});

it('keeps the password wallet\'s review as it is: a password field and no PassKey prompt', async () => {
  await show(listed({ route: route() }));
  await button('miniGero.approve')!.trigger('click');
  expect(page.find('input[type=password]').exists()).toBe(true);
  expect(page.find('.passkey').exists()).toBe(false);
});
