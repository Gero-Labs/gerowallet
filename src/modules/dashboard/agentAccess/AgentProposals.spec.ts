import { createTestVuetify } from '@test/helpers/vuetify';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MessageTypes } from '@/models/MessageTypes';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import AgentProposals from './AgentProposals.vue';

const env = vi.hoisted(() => ({
  proposals: vi.fn(), proposalBytes: vi.fn(), message: vi.fn(), contacts: {} as Record<string, { name: string; address: string }>,
  // The key bytes the PassKey prompt last handed the page, to see that the page wipes them.
  key: null as Uint8Array | null, passKeyFails: false,
  config: {} as { hideBalances?: boolean },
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
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: env.message } }));
vi.mock('./agentAccessClient', () => ({ createAgentAccessClient: () => ({ proposals: env.proposals, proposalBytes: env.proposalBytes }) }));
vi.mock('@/stores/walletStore', () => ({
  walletStore: { loggedWallet: { id: 7, chain: 'Cardano', network: 'Preprod' }, isLocked: false, utxos: [], keys: { payment: [] }, get contacts() { return env.contacts; }, get config() { return env.config; } },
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
  env.config = {};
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

it('says so when the wallet cannot approve payment requests at all', async () => {
  await show(listed({ supported: false }));
  expect(page.text()).toContain('agentWallet.proposals.unsupported');
  expect(button('miniGero.approve')).toBeUndefined();
});

// The limits and where requests ask are set in the settings dialogs (`AgentSettingsDialog.spec.ts`),
// for all apps or for one. This tab only shows requests and answers them.
it('holds no setting: no limits and no "Ask me on", with the approval route on or off', async () => {
  for (const state of [listed(), listed({ route: route() })]) {
    await show(state);
    expect(page.find('[data-test="proposal-limits"]').exists()).toBe(false);
    expect(page.find('[data-test="proposal-route"]').exists()).toBe(false);
    expect(page.findAll('input[inputmode=decimal]')).toHaveLength(0);
    expect(page.find('textarea').exists()).toBe(false);
    page.unmount();
  }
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
it('reads as before while the approval route is off: "Approve on my phone", and no "Send to my phone"', async () => {
  await show();
  expect(button('agentWallet.proposals.approvePhone')).toBeDefined();
  expect(button('agentWallet.route.sendToPhone')).toBeUndefined();
});

// With the setting gone from this tab, the reason this computer cannot approve is said under the
// request itself, with the approval route on as with it off.
it('says under the request why only the phone can approve, with the approval route on too', async () => {
  await show(listed({ route: route({ mode: 'phone', chosen: 'computer', computer: 'policy' }), phone: { available: true, required: true, unknown: false } }));
  expect(button('miniGero.approve')).toBeUndefined();
  expect(page.get('[data-test="proposal-p1"]').text()).toContain('crossDevice.settings.policyRequireHint');
  page.unmount();
  await show(listed({ route: route({ mode: 'phone', computer: 'policy_unknown' }), phone: { available: true, required: true, unknown: true } }));
  expect(page.get('[data-test="proposal-p1"]').text()).toContain('agentWallet.proposals.policyUnknown');
  expect(page.get('[data-test="proposal-p1"]').text()).not.toContain('crossDevice.settings.policyRequireHint');
});

it('says that a wallet takes no requests at all, and nothing about a phone', async () => {
  await show(listed({ supported: false, password: false, proposals: [], route: route({ mode: 'computer', computer: 'wallet', phone: 'none' }) }));
  expect(page.text()).toContain('agentWallet.proposals.unsupported');
  expect(page.text()).not.toContain('agentWallet.proposals.needsPhone');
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

it('in Gero Mini shows no heading and, of the answered requests, only one answered a moment ago', async () => {
  const answered = { ...open, id: 'p0', state: 'submitted', settledAt: undefined, approvedAt: NOW - 3_000 };
  const old = { ...open, id: 'p-old', state: 'rejected', settledAt: NOW - 3_600_000 };
  env.proposals.mockResolvedValue(listed({ proposals: [answered, old] }));
  page = mount(AgentProposals, { props: { walletId: 7, now: NOW, compact: true }, global: { plugins: [createTestVuetify()] } });
  await flushPromises();
  expect(page.find('h2').exists()).toBe(false);
  expect(page.text()).not.toContain('agentWallet.proposals.intro');
  expect(page.text()).not.toContain('agentWallet.proposals.recent');
  const rows = page.findAll('[data-test="proposals-recent"] .recent-row');
  expect(rows).toHaveLength(1);
  expect(rows[0].text()).toContain('agentWallet.proposals.state.submitted');
});

it('in Gero Mini keeps the same review and buttons for a request that waits', async () => {
  env.proposals.mockResolvedValue(listed());
  page = mount(AgentProposals, { props: { walletId: 7, now: NOW, compact: true }, global: { plugins: [createTestVuetify()] } });
  await flushPromises();
  expect(page.text()).toContain(ADDRESS);
  expect(button('miniGero.reject')).toBeTruthy();
  expect(button('miniGero.approve')).toBeTruthy();
});

// Gero Mini's sheet is narrow and is a frame already: a card inside it only costs room, and
// the request then needs a scroll bar.
it('in Gero Mini draws a request flat, with no card of its own, and on the page as a card', async () => {
  env.proposals.mockResolvedValue(listed());
  page = mount(AgentProposals, { props: { walletId: 7, now: NOW, compact: true }, global: { plugins: [createTestVuetify()] } });
  await flushPromises();
  const inMini = page.get('[data-test="proposal-p1"]');
  expect(inMini.classes()).toContain('request--flat');
  expect(inMini.classes()).not.toContain('glass-tier');
  expect(page.get('section.proposals').classes()).toContain('proposals--compact');
  page.unmount();

  await show();
  expect(page.get('[data-test="proposal-p1"]').classes()).toContain('glass-tier');
  expect(page.get('[data-test="proposal-p1"]').classes()).not.toContain('request--flat');
  expect(page.get('section.proposals').classes()).not.toContain('proposals--compact');
});

// The address is checked character by character, so it keeps the whole width. Every other value
// sits beside its label on a narrow page (the style's rule), which is what saves the lines.
it('gives the address a row of its own and leaves every other value beside its label', async () => {
  await show();
  const terms = page.findAll('[data-test="proposal-p1"] dt');
  expect(terms.map(term => term.classes().includes('wide'))).toEqual([true, false, false, false, false]);
  const values = page.findAll('[data-test="proposal-p1"] dd');
  expect(values.map(value => value.classes().includes('wide'))).toEqual([true, false, false, false, false]);
  expect(values[0].text()).toContain(ADDRESS);
});

// One group for the buttons of a request: on a narrow page it is two equal halves, and the odd
// one out takes the whole row (the style's rule), so the row never ends ragged.
it('keeps the buttons of a request in one group, whatever they are', async () => {
  const names = () => page.findAll('[data-test="proposal-p1"] .actions > button').map(b => b.text());
  await show(listed({ route: route() }));
  expect(names()).toEqual(['miniGero.reject', 'agentWallet.route.sendToPhone', 'miniGero.approve']);
  page.unmount();
  // No phone to ask: two buttons, still the one group.
  await show(listed({ phone: { available: false, required: false, unknown: false } }));
  expect(names()).toEqual(['miniGero.reject', 'miniGero.approve']);
});

it('says when the phone could not be notified: it is still being waited for, so it is not asked twice', async () => {
  await show(listed({ proposals: [{ ...open, phone: 'unreachable' }] }));
  expect(page.text()).toContain('agentWallet.proposals.phoneUnreachable');
  // The request to the phone is still open: a second one would be dropped by the worker.
  expect(button('agentWallet.proposals.approvePhone')?.attributes('disabled')).toBeDefined();
  expect(button('miniGero.approve')?.attributes('disabled')).toBeUndefined();
});

it('says when no phone could be reached, and lets the owner send the request again', async () => {
  await show(listed({ proposals: [{ ...open, phone: 'undelivered' }] }));
  expect(page.text()).toContain('agentWallet.proposals.phoneUndelivered');
  expect(button('agentWallet.proposals.approvePhone')?.attributes('disabled')).toBeUndefined();
});

it('draws nothing about a payment while balances are hidden, until its owner asks to see it', async () => {
  env.config = { hideBalances: true };
  const answered = { ...open, id: 'p0', state: 'rejected', settledAt: NOW };
  await show(listed({ proposals: [open, answered] }));
  expect(page.text()).toContain('agentWallet.proposals.detailsHidden');
  expect(page.text()).not.toContain(ADDRESS);
  expect(page.text()).not.toContain('2 tTEST');
  // Nothing is approved unseen; rejecting needs no look.
  expect(button('miniGero.approve')?.attributes('disabled')).toBeDefined();
  expect(button('miniGero.reject')?.attributes('disabled')).toBeUndefined();

  await page.find('[data-test="proposal-reveal"]').trigger('click');
  expect(page.find('[data-test="proposal-p1"]').text()).toContain(ADDRESS);
  expect(button('miniGero.approve')?.attributes('disabled')).toBeUndefined();
  // The answered request stays covered.
  expect(page.find('[data-test="proposals-recent"]').text()).not.toContain(ADDRESS);
});

it('covers an open confirmation when hide balances is enabled in another window', async () => {
  const { reactive } = await import('vue');
  env.config = reactive({ hideBalances: false });
  await show();
  await button('miniGero.approve')!.trigger('click');
  expect(page.get('.dialog').text()).toContain(ADDRESS);
  env.config.hideBalances = true;
  await flushPromises();
  expect(page.find('[data-test="proposal-hidden"]').exists()).toBe(true);
  expect(page.text()).not.toContain(ADDRESS);
});
