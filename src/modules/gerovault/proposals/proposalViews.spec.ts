// The proposal screens driven as two owners would, each on their own device: Adam builds a spend
// and sends it to the co-owners from the Spend screen; Dana finds it in the vault's Proposals tab,
// opens it, checks the sheet and signs; either submits at threshold. Each device's page talks to
// its own worker service (the real one, through the real handlers) over one fake gero-sync; only
// the messaging, the spending password and the wallet's key are stood in for. Template text shows
// its keys; text composed in script is the English message.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h, ref } from 'vue';
import { Serialization } from '@cardano-sdk/core';
import { TIP_SETTLE_MS } from '@/modules/gerovault/detail/useVaultChain';
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { VAULT_PROPOSAL_ROUTES, vaultProposalHandler } from '@/chrome/vaultProposalHandlers';
import type { VaultProposalMessage } from '@/chrome/vaultProposalMessages';
import { walletStore } from '@/stores/walletStore';
import { networkStore } from '@/stores/networkStore';
import type { VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_CHAIN_READER, GEROVAULT_CHAIN_TICK } from '@/modules/gerovault/detail/context';
import { GEROVAULT_IMPORT_SIGNATURES_ROUTE, GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_SPEND_ROUTE, GEROVAULT_TAB_ROUTES, GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { parseWitnessFile } from '@/modules/gerovault/spend/witnesses';
import { signingFileText } from '@/modules/gerovault/spend/bundle';
import { VAULT_CHAIN_READER_KEY } from '@/modules/gerovault/spend/chainReader';
import { clearSpendSession, spendSessionKey } from '@/modules/gerovault/spend/spendSession';
import { spendContextOf } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, testReader } from '@/modules/gerovault/spend/__fixtures__/testVault';
import GerovaultProposal from '@/modules/gerovault/views/GerovaultProposal.vue';
import GerovaultSpend from '@/modules/gerovault/views/GerovaultSpend.vue';
import { FakeRooms } from '@/services/vaultProposals/__fixtures__/fakeRooms';
import { RIGHT, TIP, TIP_MS, makeDevice, witnessBy, type HarnessDevice } from '@/services/vaultProposals/__fixtures__/proposalHarness';
import { testRoom, type TestRoom } from '@/shared/gerovault/proposals/__fixtures__/room';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import ProposalsInbox from './ProposalsInbox.vue';
import { GEROVAULT_PROPOSAL_CLIENT, createProposalClient } from './proposalClient';

const store = vi.hoisted(() => ({ records: new Map<number, VaultRecord[]>() }));
vi.mock('@/db/vaultStore', () => ({
  vaultStore: {
    get: async (walletId: number, vaultId: string) => store.records.get(walletId)?.find(r => r.vaultId === vaultId),
    list: async (walletId: number) => store.records.get(walletId) ?? [],
  },
}));

// The Spend screen's own signature (GEROVAULT_SIGN_VAULT_BUNDLE): signed here with the test owner's vault key.
const signer = vi.hoisted(() => ({
  sign: undefined as undefined | ((bundle: unknown, password: string) => unknown),
  requests: [] as { password?: string; privateKeyBytes?: number[] }[],
}));
vi.mock('@/modules/gerovault/spend/signClient', async (original) => {
  const { VaultSpendError } = await import('@/modules/gerovault/spend/errors');
  return {
    ...(await original<typeof import('@/modules/gerovault/spend/signClient')>()),
    requestVaultWitnessFile: async (input: { bundle: unknown; password?: string; privateKeyBytes?: number[] }) => {
      signer.requests.push({ password: input.password, privateKeyBytes: input.privateKeyBytes ? [...input.privateKeyBytes] : undefined });
      const keyBytes = Array.isArray(input.privateKeyBytes) && input.privateKeyBytes.length === 96;
      if ((input.password !== 'right' && !keyBytes) || !signer.sign) throw new VaultSpendError('WRONG_PASSWORD', 'wrong');
      return signer.sign(input.bundle, input.password ?? '');
    },
  };
});

const files = vi.hoisted(() => ({ saved: [] as { name: string; text: string }[] }));
vi.mock('@/modules/gerovault/spend/files', async (original) => ({
  ...(await original<typeof import('@/modules/gerovault/spend/files')>()),
  saveTextFile: (name: string, text: string) => files.saved.push({ name, text }),
}));

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const blank = { render: () => null };

let room: TestRoom;
let rooms: FakeRooms;
let devices: HarnessDevice[];
let reader: VaultChainReader;
/** The chain tip the pages watch; a test moves it to stand for a new block. */
const chainTip = ref('tip-0');
let submitted: string[];
let base: string;

beforeAll(async () => {
  room = await testRoom(2, 2);
}, 60_000);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(TIP_MS + 60_000);
  files.saved.length = 0;
  signer.requests.length = 0;
  rooms = new FakeRooms(() => Date.now());
  devices = await Promise.all(room.people.map((_, i) => makeDevice(rooms, () => Date.now(), room, i, room.devices[i])));
  base = (await spendContextOf(devices[0].records.get(room.id) as VaultRecord)).baseAddress;
  ({ reader, submitted } = testReader([fundingTransaction([lovelaceOutput(base, 60_000_000n)])]));
  networkStore.epochParams = { ...TEST_PARAMS } as never;
  networkStore.tip = { slot: TIP + 60, time: 0, epoch: 1, epoch_slot: 0 } as never;
  for (const d of devices) clearSpendSession(spendSessionKey(d.walletId, room.id));
});

afterEach(() => {
  vi.useRealTimers();
});

/** The page-to-worker messenger of one device: the real handlers over that device's service. */
function clientOf(d: HarnessDevice) {
  return createProposalClient(async ({ method, data }) => {
    if (!(method in VAULT_PROPOSAL_ROUTES)) return undefined;
    let answer: unknown;
    await vaultProposalHandler(method as VaultProposalMessage, async () => d.service)({ id: 1, data }, response => { answer = response; });
    // As a message arrives: through JSON.
    return JSON.parse(JSON.stringify(answer)) as unknown;
  });
}

function become(who: number): HarnessDevice {
  const d = devices[who];
  walletStore.loggedWallet = { id: d.walletId, network: 'Preprod', type: 'Normal', encryptionMethod: 'password', encryptedPrivateKey: 'sealed' };
  store.records.set(d.walletId, [...d.records.values()]);
  signer.sign = bundle => parseWitnessFile(signingFileText(witnessBy(room, who, bundle as never, Date.now())));
  return d;
}

function provide(d: HarnessDevice) {
  return {
    [GEROVAULT_PROPOSAL_CLIENT as symbol]: clientOf(d),
    [VAULT_CHAIN_READER_KEY as symbol]: () => reader,
    [GEROVAULT_CHAIN_READER as symbol]: () => reader,
    [GEROVAULT_CHAIN_TICK as symbol]: () => chainTip.value,
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await flushPromises();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

/** Opens `path` as the wallet of owner `who`, on that owner's device. */
async function openAs(who: number, path: string): Promise<{ wrapper: VueWrapper; router: Router }> {
  const d = become(who);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: blank },
      { path: '/vaults/:vaultId', name: GEROVAULT_VAULT_ROUTE, component: blank },
      { path: '/vaults/:vaultId/proposals', name: GEROVAULT_TAB_ROUTES.proposals, component: blank },
      { path: '/vaults/:vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: GerovaultSpend },
      { path: '/vaults/:vaultId/import-signatures', name: GEROVAULT_IMPORT_SIGNATURES_ROUTE, component: blank },
      { path: '/vaults/:vaultId/proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: GerovaultProposal },
    ],
  });
  await router.push(path);
  await router.isReady();
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
    attachTo: document.body,
    global: { plugins: [createTestVuetify(), router], provide: provide(d), config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
  await settle();
  return { wrapper, router };
}

/** The vault's Proposals tab of owner `who`. */
async function inboxAs(who: number, record?: VaultRecord): Promise<VueWrapper> {
  const d = become(who);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: blank },
      { path: '/vaults/:vaultId/import-signatures', name: GEROVAULT_IMPORT_SIGNATURES_ROUTE, component: blank },
      { path: '/vaults/:vaultId/proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: blank },
    ],
  });
  await router.push('/');
  await router.isReady();
  const wrapper = mount(ProposalsInbox, {
    attachTo: document.body,
    props: { record: record ?? (d.records.get(room.id) as VaultRecord), walletId: d.walletId, utxos: await reader.utxos(base), utxosKnown: true },
    global: { plugins: [createTestVuetify(), router], provide: provide(d), config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
  await settle();
  return wrapper;
}

async function signWith(wrapper: VueWrapper, password: string): Promise<void> {
  await wrapper.get('[data-test="sign-panel"] input[type="password"]').setValue(password);
  await wrapper.get('[data-test="sign-panel"] form').trigger('submit');
  await settle();
}

/** Adam builds 25 ADA to a payee on the Spend screen, signs, and sends it to the co-owners. */
async function proposeFromSpend(memo = 'December rent'): Promise<{ wrapper: VueWrapper; router: Router; proposalId: string }> {
  const { wrapper, router } = await openAs(0, `/vaults/${room.id}/spend`);
  await wrapper.get('[data-test="recipient-address"] input').setValue(payeeAddress());
  await wrapper.get('[data-test="recipient-ada"] input').setValue('25');
  await wrapper.get('[data-test="spend-form"] form').trigger('submit');
  await settle();
  expect(wrapper.find('[data-test="build-error"]').exists()).toBe(false);
  await signWith(wrapper, 'right');
  expect(wrapper.find('[data-test="sign-done"]').exists()).toBe(true);
  // The room is the main way; the signing file stays next to it.
  expect(wrapper.get('[data-test="send-to-cosigners"]').classes()).toContain('g-btn--primary');
  expect(wrapper.get('[data-test="save-bundle"]').classes()).not.toContain('g-btn--primary');
  expect(wrapper.get('[data-test="collect"]').classes()).not.toContain('g-btn--primary');
  await wrapper.get('[data-test="proposal-memo-input"] input').setValue(memo);
  await wrapper.get('[data-test="send-to-cosigners"]').trigger('click');
  await settle();
  const proposalId = String(router.currentRoute.value.params['proposalId'] ?? '');
  return { wrapper, router, proposalId };
}

describe('GeroVault proposals, two owners on two devices', () => {
  it('sends a spend to the co-owners, shows it in their inbox, collects their signature and submits', async () => {
    const adam = await proposeFromSpend();
    expect(adam.router.currentRoute.value.name).toBe(GEROVAULT_PROPOSAL_ROUTE);
    expect(adam.proposalId).toMatch(/^[0-9a-f]{32}$/);
    expect(rooms.rooms.size).toBe(1);
    expect([...rooms.rooms.values()][0].items.map(i => i.kind)).toEqual(['freeze', 'chunk', 'sign']);
    // The proposer lands on the proposal: one of two signed, nothing to submit yet.
    expect(adam.wrapper.get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.collecting');
    expect(adam.wrapper.get('[data-test="signers-progress"]').text()).toContain('"collected":1');
    expect(adam.wrapper.find('[data-test="submit-proposal"]').exists()).toBe(false);
    expect(adam.wrapper.find('[data-test="cancel-proposal"]').exists()).toBe(true);
    adam.wrapper.unmount();

    // Dana's vault screen: the proposal is there, with what leaves, the note and the meter.
    const inbox = await inboxAs(1);
    const rowEl = inbox.get(`[data-test="proposal-row-${adam.proposalId}"]`);
    expect(rowEl.get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.collecting');
    expect(rowEl.get('[data-test="proposal-meter"]').text()).toContain('"signed":1,"threshold":2');
    expect(rowEl.get('[data-test="proposal-memo"]').text()).toContain('December rent');
    expect(rowEl.text()).toContain(payeeAddress());
    expect(rowEl.text()).toContain('-25');
    expect(rowEl.attributes('href')).toContain(`/vaults/${room.id}/proposal/${adam.proposalId}`);
    // It waits for Dana; nothing is closed.
    expect(inbox.get('[data-test="proposals-filter-needsMe"]').text()).toContain('1');
    await inbox.get('[data-test="proposals-filter-closed"]').trigger('click');
    expect(inbox.find('[data-test="proposals-list"]').exists()).toBe(false);
    expect(inbox.text()).toContain('gerovault.proposals.empty.closed');
    await inbox.get('[data-test="proposals-filter-needsMe"]').trigger('click');
    expect(inbox.findAll('[data-test^="proposal-row-"]')).toHaveLength(1);
    inbox.unmount();

    // Dana opens it: the sheet is computed on her device from the bundle, and she signs.
    const dana = await openAs(1, `/vaults/${room.id}/proposal/${adam.proposalId}`);
    const sheet = dana.wrapper.get('[data-test="approval-sheet"]');
    expect(sheet.find('[data-test="sheet-refused"]').exists()).toBe(false);
    expect(sheet.text()).toContain(payeeAddress().slice(0, 5));
    expect(dana.wrapper.get('[data-test="proposal-memo"]').text()).toContain('December rent');
    expect(dana.wrapper.find('[data-test="cancel-proposal"]').exists()).toBe(false);
    expect(dana.wrapper.find('[data-test="reject-proposal"]').exists()).toBe(true);
    await signWith(dana.wrapper, 'wrong');
    expect(dana.wrapper.get('[data-test="sign-error"]').text()).toContain('The spending password was not accepted');
    await signWith(dana.wrapper, RIGHT);
    expect(dana.wrapper.find('[data-test="sign-done"]').exists()).toBe(true);
    expect(dana.wrapper.get('[data-test="signers-progress"]').text()).toContain('"collected":2');
    expect(dana.wrapper.get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.ready');

    // At threshold either owner submits; Dana does, through the chain reader.
    await dana.wrapper.get('[data-test="submit-proposal"]').trigger('click');
    await settle();
    expect(dana.wrapper.find('[data-test="proposal-error"]').exists()).toBe(false);
    expect(submitted).toHaveLength(1);
    expect(dana.wrapper.get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.submitted');
    expect(dana.wrapper.find('[data-test="submit-proposal"]').exists()).toBe(false);
    expect([...rooms.rooms.values()][0].items.map(i => i.kind)).toEqual(['freeze', 'chunk', 'sign', 'sign', 'submitted']);
    dana.wrapper.unmount();

    // Adam's inbox follows: sent, and no longer waiting for him.
    const after = await inboxAs(0);
    expect(after.get(`[data-test="proposal-row-${adam.proposalId}"] [data-test="proposal-state"]`).text()).toBe('gerovault.proposals.state.submitted');
    expect(after.get('[data-test="proposals-filter-needsMe"]').text()).toContain('0');
  });

  it('turns an open proposal page to Confirmed once a new block holds the transaction, without a reload', async () => {
    const adam = await proposeFromSpend();
    adam.wrapper.unmount();
    const dana = await openAs(1, `/vaults/${room.id}/proposal/${adam.proposalId}`);
    await signWith(dana.wrapper, RIGHT);
    await dana.wrapper.get('[data-test="submit-proposal"]').trigger('click');
    await settle();
    expect(dana.wrapper.get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.submitted');

    // The transaction lands: the chain now serves it, and the tip moves. Nothing else happens on the page.
    const sent = submitted[0];
    const sentId = String(Serialization.Transaction.fromCbor(sent as Serialization.TxCBOR).getId());
    vi.mocked(reader.txCbor).mockImplementation(async (ids: string[]) => new Map(ids.includes(sentId) ? [[sentId, sent]] : []));
    chainTip.value = `tip-${Date.now()}`;
    await new Promise(resolve => setTimeout(resolve, TIP_SETTLE_MS + 100));
    await settle();
    expect(dana.wrapper.get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.confirmed');
    expect(dana.wrapper.get('[data-test="proposal-banner"]').classes()).toContain('g-note--success');
    dana.wrapper.unmount();
  }, 20_000);

  it('rejects with a reason the proposer sees, which does not stop the proposal', async () => {
    const adam = await proposeFromSpend('');
    adam.wrapper.unmount();
    const dana = await openAs(1, `/vaults/${room.id}/proposal/${adam.proposalId}`);
    await dana.wrapper.get('[data-test="reject-proposal"]').trigger('click');
    await settle();
    const dialog = document.body.querySelector('[data-test="proposal-reject-dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('gerovault.proposals.reject.text');
    (dialog.querySelector('[data-test="reject-reason-policy_violation"] input') as HTMLInputElement).click();
    await settle();
    (dialog.querySelector('[data-test="proposal-decision-confirm"]') as HTMLElement).click();
    await settle();
    expect(dana.wrapper.get('[data-test="proposal-rejects"]').text()).toContain('gerovault.proposals.reason.policy_violation');
    expect(dana.wrapper.find('[data-test="reject-proposal"]').exists()).toBe(false);
    // Still open: Dana can sign after all.
    expect(dana.wrapper.find('[data-test="sign-panel"] form').exists()).toBe(true);
    dana.wrapper.unmount();

    const proposer = await openAs(0, `/vaults/${room.id}/proposal/${adam.proposalId}`);
    expect(proposer.wrapper.get('[data-test="proposal-rejects"]').text()).toContain('gerovault.proposals.reason.policy_violation');
    expect(proposer.wrapper.get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.collecting');
  });

  it('cancels as a request to stop: the co-owner is told signatures stay valid, and is not offered Sign', async () => {
    const adam = await proposeFromSpend('');
    await adam.wrapper.get('[data-test="cancel-proposal"]').trigger('click');
    await settle();
    const dialog = document.body.querySelector('[data-test="proposal-cancel-dialog"]') as HTMLElement;
    // Advisory wording: a request, never a revocation.
    expect(dialog.textContent).toContain('gerovault.proposals.cancel.advisory');
    (dialog.querySelector('[data-test="proposal-decision-confirm"]') as HTMLElement).click();
    await settle();
    expect(adam.wrapper.get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.cancelled');
    expect(adam.wrapper.find('[data-test="cancel-proposal"]').exists()).toBe(false);
    adam.wrapper.unmount();

    const dana = await openAs(1, `/vaults/${room.id}/proposal/${adam.proposalId}`);
    expect(dana.wrapper.get('[data-test="proposal-banner"]').text()).toContain('gerovault.proposals.banner.cancelled');
    expect(dana.wrapper.find('[data-test="proposal-sign"]').exists()).toBe(false);
    expect(dana.wrapper.find('[data-test="submit-proposal"]').exists()).toBe(false);
    expect(dana.wrapper.find('[data-test="reject-proposal"]').exists()).toBe(false);
    // The sheet is still there to read, and the file can still be saved.
    expect(dana.wrapper.find('[data-test="approval-sheet"]').exists()).toBe(true);
    await dana.wrapper.get('[data-test="save-bundle"]').trigger('click');
    expect(files.saved).toHaveLength(1);
    dana.wrapper.unmount();

    const inbox = await inboxAs(1);
    await inbox.get('[data-test="proposals-filter-closed"]').trigger('click');
    expect(inbox.findAll('[data-test^="proposal-row-"]')).toHaveLength(1);
  });

  it('counts a co-owner\'s signature file on a room proposal, and saves this wallet\'s own', async () => {
    const adam = await proposeFromSpend('');
    const detail = await devices[0].service.get({ walletId: 1, vaultId: room.id, proposalId: adam.proposalId });
    const file = signingFileText(witnessBy(room, 1, JSON.parse(detail.bundleText as string) as never));
    const input = adam.wrapper.get('[data-test="witness-input"]').element as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File([file], 'dana.gvsig.json', { type: 'application/json' })] });
    await adam.wrapper.get('[data-test="witness-input"]').trigger('change');
    await settle();
    expect(adam.wrapper.get('[data-test="proposal-feedback"]').text()).toBe('Signatures added: 1');
    expect(adam.wrapper.get('[data-test="signers-progress"]').text()).toContain('"collected":2');
    expect(adam.wrapper.find('[data-test="submit-proposal"]').exists()).toBe(true);
    // Not posted again: the room still holds the proposer's frames only.
    expect([...rooms.rooms.values()][0].items.map(i => i.kind)).toEqual(['freeze', 'chunk', 'sign']);
    await adam.wrapper.get('[data-test="save-signature"]').trigger('click');
    expect(files.saved.pop()?.name).toMatch(/\.gvsig\.json$/);
  });

  it('keeps the signing file as the only way for a vault with no room, and says why', async () => {
    // Dana's record holds no manifest: a vault made from pasted keys.
    const d = devices[1];
    const record = { ...(d.records.get(room.id) as VaultRecord), manifest: null };
    d.records.set(room.id, record);
    const inbox = await inboxAs(1, record);
    expect(inbox.get('[data-test="proposals-no-room"]').text()).toContain('gerovault.proposals.noRoom.no_manifest');
    expect(inbox.find('[data-test="proposals-filter-all"]').exists()).toBe(false);
    expect(rooms.calls).toEqual([]);
    inbox.unmount();

    const { wrapper } = await openAs(1, `/vaults/${room.id}/spend`);
    await wrapper.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await wrapper.get('[data-test="recipient-ada"] input').setValue('25');
    await wrapper.get('[data-test="spend-form"] form').trigger('submit');
    await settle();
    await signWith(wrapper, 'right');
    expect(wrapper.find('[data-test="send-to-cosigners"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="collect"]').classes()).toContain('g-btn--primary');
  });

  it('shows what this device holds when gero-sync cannot be reached, and says so', async () => {
    const adam = await proposeFromSpend('');
    adam.wrapper.unmount();
    await devices[1].service.sync({ walletId: devices[1].walletId, vaultId: room.id });
    rooms.enabled = false;
    const inbox = await inboxAs(1);
    expect(inbox.findAll('[data-test^="proposal-row-"]')).toHaveLength(1);
    expect(inbox.get('[data-test="proposals-status"]').text()).toBe('Proposals between devices are not switched on yet. This is what this device holds.');
  });

  it('keeps the signing file as the way while gero-sync has rooms switched off', async () => {
    rooms.enabled = false;
    const { wrapper } = await openAs(0, `/vaults/${room.id}/spend`);
    await wrapper.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await wrapper.get('[data-test="recipient-ada"] input').setValue('25');
    await wrapper.get('[data-test="spend-form"] form').trigger('submit');
    await settle();
    await signWith(wrapper, 'right');
    // The vault has a room, but it cannot be reached: nothing offers to send there.
    expect(wrapper.find('[data-test="send-to-cosigners"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="collect"]').classes()).toContain('g-btn--primary');
    expect([...rooms.rooms.values()]).toEqual([]);
  });

  it('never says an upload continues by itself while the room cannot be reached', async () => {
    const adam = await proposeFromSpend('');
    adam.wrapper.unmount();
    // Adam's own rejection is queued while gero-sync is switched off.
    rooms.enabled = false;
    await devices[0].service.reject({ walletId: devices[0].walletId, vaultId: room.id, proposalId: adam.proposalId, reason: 'policy_violation' });
    const page = await openAs(0, `/vaults/${room.id}/proposal/${adam.proposalId}`);
    expect(page.wrapper.get('[data-test="proposal-banner"]').text()).toContain('gerovault.proposals.banner.notSent');
    page.wrapper.unmount();
    const inbox = await inboxAs(0);
    expect(inbox.get('[data-test="proposal-sending"]').text()).toContain('gerovault.proposals.row.notSent');
  });

  it('gives a PassKey wallet the PassKey button instead of the password field, on Spend and on a proposal', async () => {
    const passKeyWallet = (who: number) => {
      walletStore.loggedWallet = { id: devices[who].walletId, network: 'Preprod', type: 'Normal', encryptionMethod: 'prf', prfEncryptedPrivateKey: 'sealed-by-prf', webAuthnCredentialId: 'credential' };
    };
    // Adam's wallet is a PassKey wallet: he builds, confirms with his PassKey, and sends to the co-owners.
    const { wrapper, router } = await openAs(0, `/vaults/${room.id}/spend`);
    passKeyWallet(0);
    await wrapper.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await wrapper.get('[data-test="recipient-ada"] input').setValue('25');
    await wrapper.get('[data-test="spend-form"] form').trigger('submit');
    await settle();
    const panel = wrapper.get('[data-test="sign-panel"]');
    expect(panel.find('[data-test="sign-not-yet"]').exists()).toBe(false);
    expect(panel.find('input[type="password"]').exists()).toBe(false);
    expect(panel.find('[data-test="sign-button"]').exists()).toBe(false);
    const button = panel.getComponent(PassKeyAuthButton);
    expect(button.text()).toContain('gerovault.spend.sign.passkeyButton');
    // The PassKey ceremony (not run here) hands over the root key bytes.
    const rootKey = Uint8Array.from({ length: 96 }, (_, i) => i + 1);
    button.vm.$emit('success', rootKey);
    await settle();
    expect(wrapper.find('[data-test="sign-done"]').exists()).toBe(true);
    expect(signer.requests).toHaveLength(1);
    expect(signer.requests[0].password).toBeUndefined();
    expect(signer.requests[0].privateKeyBytes).toHaveLength(96);
    // The page's copy is wiped once the request answered.
    expect(rootKey.every(b => b === 0)).toBe(true);
    await wrapper.get('[data-test="send-to-cosigners"]').trigger('click');
    await settle();
    const proposalId = String(router.currentRoute.value.params['proposalId'] ?? '');
    wrapper.unmount();

    // Dana's wallet is a PassKey wallet too: the proposal page asks for her PassKey, and the worker signs.
    const dana = await openAs(1, `/vaults/${room.id}/proposal/${proposalId}`);
    passKeyWallet(1);
    await settle();
    const sign = dana.wrapper.get('[data-test="proposal-sign"]');
    expect(sign.find('input[type="password"]').exists()).toBe(false);
    const danaKey = Uint8Array.from({ length: 96 }, () => 9);
    sign.getComponent(PassKeyAuthButton).vm.$emit('success', danaKey);
    await settle();
    expect(dana.wrapper.get('[data-test="signers-progress"]').text()).toContain('"collected":2');
    expect(devices[1].signs).toBe(1);
    expect(danaKey.every(b => b === 0)).toBe(true);
  });

  it('asks a PassKey wallet for its spending password as well once the background says it has one', async () => {
    const adam = await proposeFromSpend('');
    adam.wrapper.unmount();
    const d = devices[1];
    const real = d.service.sign.bind(d.service);
    let asked = 0;
    d.service.sign = async input => {
      if (!(input as { password?: unknown }).password && ++asked) throw Object.assign(new Error('needs password'), { code: 'wrong-password', detail: 'password-required' });
      return real(input);
    };
    const dana = await openAs(1, `/vaults/${room.id}/proposal/${adam.proposalId}`);
    walletStore.loggedWallet = { id: d.walletId, network: 'Preprod', type: 'Normal', encryptionMethod: 'prf', prfEncryptedPrivateKey: 'sealed-by-prf', webAuthnCredentialId: 'credential' };
    await settle();
    dana.wrapper.get('[data-test="proposal-sign"]').getComponent(PassKeyAuthButton).vm.$emit('success', Uint8Array.from({ length: 96 }, () => 9));
    await settle();
    expect(asked).toBe(1);
    expect(dana.wrapper.get('[data-test="sign-error"]').text()).toContain('This wallet also has a spending password');
    // Now the panel has the password field next to the PassKey button.
    await dana.wrapper.get('[data-test="sign-passkey-password"] input').setValue('right');
    dana.wrapper.get('[data-test="proposal-sign"]').getComponent(PassKeyAuthButton).vm.$emit('success', Uint8Array.from({ length: 96 }, () => 9));
    await settle();
    expect(dana.wrapper.get('[data-test="signers-progress"]').text()).toContain('"collected":2');
  });

  it('says a proposal is not on this device', async () => {
    const { wrapper } = await openAs(1, `/vaults/${room.id}/proposal/${'ab'.repeat(16)}`);
    expect(wrapper.get('[data-test="proposal-missing"]').text()).toContain('gerovault.proposals.error.notFound');
  });
});
