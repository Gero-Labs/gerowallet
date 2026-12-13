// The proposal screens driven as two owners would, each on their own device: Adam builds a new
// proposal and sends it to the co-owners; Dana finds it in the vault's Proposals tab, opens it (a
// dialog over the vault screen), checks the sheet and signs; either submits at threshold. Each
// device's page talks to its own worker service (the real one, through the real handlers) over one
// fake gero-sync; only the messaging, the spending password and the wallet's key are stood in for.
// Template text shows its keys; text composed in script is the English message.
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished as afterTest, vi } from 'vitest';
import { DOMWrapper, enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h, KeepAlive, ref, type VNode } from 'vue';
import { Serialization } from '@cardano-sdk/core';
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { VAULT_PROPOSAL_ROUTES, vaultProposalHandler } from '@/chrome/vaultProposalHandlers';
import type { VaultProposalMessage } from '@/chrome/vaultProposalMessages';
import { walletStore } from '@/stores/walletStore';
import { networkStore } from '@/stores/networkStore';
import type { VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_CHAIN_READER, GEROVAULT_CHAIN_TICK } from '@/modules/gerovault/detail/context';
import { TIP_SETTLE_MS } from '@/modules/gerovault/detail/useVaultChain';
import { GEROVAULT_IMPORT_SIGNATURES_ROUTE, GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_SPEND_ROUTE, GEROVAULT_TAB_ROUTES, GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { parseWitnessFile } from '@/modules/gerovault/spend/witnesses';
import { signingFileText } from '@/modules/gerovault/spend/bundle';
import { VAULT_CHAIN_READER_KEY } from '@/modules/gerovault/spend/chainReader';
import { clearSpendSession, spendSessionKey } from '@/modules/gerovault/spend/spendSession';
import { spendContextOf } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, testReader } from '@/modules/gerovault/spend/__fixtures__/testVault';
import GerovaultSpend from '@/modules/gerovault/views/GerovaultSpend.vue';
import { FakeRooms } from '@/services/vaultProposals/__fixtures__/fakeRooms';
import { RIGHT, TIP, TIP_MS, makeDevice, witnessBy, type HarnessDevice } from '@/services/vaultProposals/__fixtures__/proposalHarness';
import { PROPOSAL_RETENTION_MS } from '@/services/vaultProposals/proposalService';
import { testRoom, type TestRoom } from '@/shared/gerovault/proposals/__fixtures__/room';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import ProposalsTab from './ProposalsTab.vue';
import { GEROVAULT_PROPOSAL_CLIENT, createProposalClient } from './proposalClient';
import { shortAddress } from './proposalDisplay';
import { vaultHardwareList } from '@/modules/gerovault/__fixtures__/vaultHardwareList';

vi.mock('@/modules/gerovault/vaultHardware', async original =>
  (await import('@/modules/gerovault/__fixtures__/vaultHardwareList')).listedVaultHardware(original));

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
  /** The wallet is a Ledger: the device signs, no credential is asked. */
  ledger: false,
}));
vi.mock('@/modules/gerovault/spend/signClient', async (original) => {
  const { VaultSpendError } = await import('@/modules/gerovault/spend/errors');
  return {
    ...(await original<typeof import('@/modules/gerovault/spend/signClient')>()),
    requestVaultWitnessFile: async (input: { bundle: unknown; password?: string; privateKeyBytes?: number[] }) => {
      signer.requests.push({ password: input.password, privateKeyBytes: input.privateKeyBytes ? [...input.privateKeyBytes] : undefined });
      const keyBytes = Array.isArray(input.privateKeyBytes) && input.privateKeyBytes.length === 96;
      if ((!signer.ledger && input.password !== 'right' && !keyBytes) || !signer.sign) throw new VaultSpendError('WRONG_PASSWORD', 'wrong');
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
const PRF = { network: 'Preprod', type: 'Normal', encryptionMethod: 'prf', prfEncryptedPrivateKey: 'sealed-by-prf', webAuthnCredentialId: 'credential' };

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
  signer.ledger = false;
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

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await flushPromises();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

/** Everything on screen: the page and whatever dialog is open over it. */
const screen = () => new DOMWrapper(document.body);
const dialog = () => screen().find('[data-test="proposal-dialog"]');

interface Opened { wrapper: VueWrapper; router: Router }

/**
 * Opens `path` as the wallet of owner `who`, on that owner's device. The vault's Proposals tab
 * serves both its own route and a proposal's (the dialog over it), as the vault screen does.
 */
async function openAs(who: number, path: string, record?: VaultRecord, keepAlive = false): Promise<Opened> {
  const d = become(who);
  const utxos = await reader.utxos(base);
  const Tab = defineComponent({
    render: () => h(ProposalsTab, { record: record ?? (d.records.get(room.id) as VaultRecord), walletId: d.walletId, utxos, utxosKnown: true }),
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: blank },
      { path: '/vaults/:vaultId', name: GEROVAULT_VAULT_ROUTE, component: blank },
      { path: '/vaults/:vaultId/proposals', name: GEROVAULT_TAB_ROUTES.proposals, component: Tab },
      { path: '/vaults/:vaultId/policy', name: GEROVAULT_TAB_ROUTES.policy, component: blank },
      { path: '/vaults/:vaultId/history', name: GEROVAULT_TAB_ROUTES.history, component: blank },
      { path: '/vaults/:vaultId/proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: Tab },
      { path: '/vaults/:vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: GerovaultSpend },
      { path: '/vaults/:vaultId/import-signatures', name: GEROVAULT_IMPORT_SIGNATURES_ROUTE, component: blank },
    ],
  });
  await router.push(path);
  await router.isReady();
  // `keepAlive`: pages stay mounted when left, as the extension keeps them.
  const view = keepAlive
    ? () => h(RouterView, null, { default: ({ Component }: { Component?: VNode }) => h(KeepAlive, null, { default: () => Component }) })
    : () => h(RouterView);
  const wrapper = mount(defineComponent({ render: view }), {
    attachTo: document.body,
    global: {
      plugins: [createTestVuetify(), router],
      provide: {
        [GEROVAULT_PROPOSAL_CLIENT as symbol]: clientOf(d),
        [VAULT_CHAIN_READER_KEY as symbol]: () => reader,
        [GEROVAULT_CHAIN_READER as symbol]: () => reader,
        [GEROVAULT_CHAIN_TICK as symbol]: () => chainTip.value,
      },
      config: { globalProperties: mockGlobalProperties({ $t }) },
    },
  });
  await settle();
  return { wrapper, router };
}

const tabOf = (who: number, record?: VaultRecord) => openAs(who, `/vaults/${room.id}/proposals`, record);
const proposalOf = (who: number, proposalId: string) => openAs(who, `/vaults/${room.id}/proposal/${proposalId}`);

/** Types the spending password on the Spend screen's own sign panel. */
async function signOnSpend(wrapper: VueWrapper, password: string): Promise<void> {
  await wrapper.get('[data-test="sign-panel"] input[type="password"]').setValue(password);
  await wrapper.get('[data-test="sign-panel"] form').trigger('submit');
  await settle();
}

/** Types the spending password at the foot of the open proposal dialog. */
async function signInDialog(password: string): Promise<void> {
  await screen().get('[data-test="proposal-sign"] input[type="password"]').setValue(password);
  await screen().get('[data-test="proposal-sign"] form').trigger('submit');
  await settle();
}

async function click(selector: string): Promise<void> {
  await screen().get(selector).trigger('click');
  await settle();
}

/** Adam builds 25 ADA to a payee under New proposal, signs, and sends it to the co-owners. */
async function proposeFromSpend(memo = 'December rent', keepAlive = false): Promise<Opened & { proposalId: string }> {
  const { wrapper, router } = await openAs(0, `/vaults/${room.id}/spend`, undefined, keepAlive);
  await wrapper.get('[data-test="recipient-address"] input').setValue(payeeAddress());
  await wrapper.get('[data-test="recipient-ada"] input').setValue('25');
  await wrapper.get('[data-test="spend-form"] form').trigger('submit');
  await settle();
  expect(wrapper.find('[data-test="build-error"]').exists()).toBe(false);
  await signOnSpend(wrapper, 'right');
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

const ownerRows = () => screen().findAll('[data-test="owner-row"]').map(row => ({
  text: row.text(),
  status: row.find('[data-test="owner-status"]').exists() ? row.get('[data-test="owner-status"]').text() : null,
}));

describe('GeroVault proposals, two owners on two devices', () => {
  it('sends a new proposal to the co-owners, shows it in their inbox, collects their signature and submits', async () => {
    const adam = await proposeFromSpend();
    // The proposer lands on the vault's Proposals tab with the proposal open over it.
    expect(adam.router.currentRoute.value.name).toBe(GEROVAULT_PROPOSAL_ROUTE);
    expect(adam.proposalId).toMatch(/^[0-9a-f]{32}$/);
    expect(dialog().exists()).toBe(true);
    expect(screen().find('[data-test="proposals"]').exists()).toBe(true);
    expect([...rooms.rooms.values()][0].items.map(i => i.kind)).toEqual(['freeze', 'chunk', 'sign']);
    expect(screen().get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.collecting');
    expect(screen().get('[data-test="signers-progress"]').text()).toBe('1/2');
    expect(screen().find('[data-test="submit-proposal"]').exists()).toBe(false);
    expect(screen().find('[data-test="cancel-proposal"]').exists()).toBe(true);
    // He already signed: nothing asks him again, and the dialog only closes.
    expect(screen().find('[data-test="proposal-sign"]').exists()).toBe(false);
    expect(screen().find('[data-test="close-proposal"]').exists()).toBe(true);
    // Behind it, his own row waits for the other owner: View, and Dana "Waiting" in the owners card.
    expect(screen().find('[data-test="proposal-action-view"]').exists()).toBe(true);
    expect(ownerRows().map(o => o.status)).toEqual(['gerovault.spend.signers.signed', 'gerovault.spend.signers.waiting']);
    adam.wrapper.unmount();

    // Dana's vault screen: the row as the canvas draws it.
    const dana = await tabOf(1);
    expect(dialog().exists()).toBe(false);
    const row = dana.wrapper.get(`[data-test="proposal-row-${adam.proposalId}"]`);
    expect(row.get('[data-test="proposal-title"]').text()).toContain('December rent');
    expect(row.get('[data-test="proposal-sub"]').text()).toContain('25');
    expect(row.get('[data-test="proposal-sub"]').text()).toContain(shortAddress(payeeAddress()));
    expect(row.get('[data-test="proposal-sub"]').text()).not.toContain(payeeAddress());
    expect(row.get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.collecting');
    expect(row.get('[data-test="proposal-meter"]').text()).toContain('"signed":1,"threshold":2');
    expect(row.findAll('.proposals__bar--on')).toHaveLength(1);
    expect(row.get('[data-test="proposal-expiry"]').text()).toMatch(/gerovault\.proposals\.row\.exp \{"time":"\dd \d+h"\}/);
    expect(row.get('[data-test="proposal-who"]').text()).toContain('Adam');
    // The row opens the proposal, and its one action is Sign.
    expect(row.get('[data-test="proposal-title"]').attributes('href')).toContain(`/vaults/${room.id}/proposal/${adam.proposalId}`);
    const action = row.get('[data-test="proposal-action-sign"]');
    expect(action.classes()).toContain('g-btn--primary');
    expect(action.text()).toBe('common.sign');
    // The filter chips, as the canvas: All and Needs me with their counts, Closed without.
    expect(dana.wrapper.get('[data-test="proposals-filter-all"]').text()).toMatch(/gerovault\.proposals\.filter\.all\s*1/);
    expect(dana.wrapper.get('[data-test="proposals-filter-needsMe"]').text()).toMatch(/needsMe\s*1/);
    expect(dana.wrapper.get('[data-test="proposals-filter-closed"]').text()).toBe('gerovault.proposals.filter.closed');
    await dana.wrapper.get('[data-test="proposals-filter-closed"]').trigger('click');
    expect(dana.wrapper.find('[data-test="proposals-list"]').exists()).toBe(false);
    expect(dana.wrapper.text()).toContain('gerovault.proposals.empty.closed');
    await dana.wrapper.get('[data-test="proposals-filter-needsMe"]').trigger('click');
    expect(dana.wrapper.findAll('[data-test^="proposal-row-"]')).toHaveLength(1);

    // Beside the list: the owners on this proposal, the policy, the recovery package.
    const owners = ownerRows();
    expect(owners[0].text).toContain('Adam');
    expect(owners[0].status).toBe('gerovault.spend.signers.signed');
    expect(owners[1].text).toContain('gerovault.spend.signers.you');
    expect(owners[1].text).toContain('gerovault.proposals.owners.kind.phrase');
    expect(owners[1].status).toBe('gerovault.spend.signers.yourTurn');
    expect(dana.wrapper.findAll('[data-test="owner-kind"]')).toHaveLength(1);
    expect(dana.wrapper.get('[data-test="policy-signatures"]').text()).toContain('"threshold":2,"owners":2');
    expect(dana.wrapper.get('[data-test="policy-link"]').attributes('href')).toContain(`/vaults/${room.id}/policy`);
    expect(dana.wrapper.get('[data-test="recovery-card-status"]').text()).toContain('gerovault.detail.recovery.neverExported');
    expect(dana.wrapper.find('[data-test="recovery-card-export"]').exists()).toBe(true);

    // Sign opens the proposal as a dialog over the vault screen: the sheet is computed on her device.
    await action.trigger('click');
    await settle();
    expect(dana.router.currentRoute.value.name).toBe(GEROVAULT_PROPOSAL_ROUTE);
    expect(dialog().exists()).toBe(true);
    expect(document.body.textContent).toContain('gerovault.proposals.dialog.title');
    expect(document.body.textContent).toContain('December rent');
    const sheet = screen().get('[data-test="approval-sheet"]');
    expect(sheet.find('[data-test="sheet-refused"]').exists()).toBe(false);
    expect(sheet.get('[data-test="chunked-address"]').text()).toBe(payeeAddress());
    expect(screen().get('[data-test="proposal-expiry"]').text()).toContain('gerovault.proposals.dialog.expiresIn');
    expect(screen().get('[data-test="proposal-expiry"]').text()).toMatch(/\dd \d+h/);
    // Reject on the left, in the error tier; the sign action on the right; no Cancel for a co-owner.
    expect(screen().get('[data-test="reject-proposal"]').classes()).toContain('g-btn--destructive');
    expect(screen().find('[data-test="cancel-proposal"]').exists()).toBe(false);
    expect(screen().find('[data-test="check-again"]').exists()).toBe(false);
    await signInDialog('wrong');
    expect(screen().get('[data-test="proposal-message"]').text()).toContain('Wrong spending password');
    await signInDialog(RIGHT);
    expect(screen().get('[data-test="signers-progress"]').text()).toBe('2/2');
    expect(screen().get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.ready');
    expect(screen().find('[data-test="proposal-sign"]').exists()).toBe(false);
    // The inbox behind the dialog followed: ready, and its action is Submit.
    expect(screen().find('[data-test="proposal-action-submit"]').exists()).toBe(true);

    // At threshold either owner submits; Dana does, through the chain reader.
    await click('[data-test="submit-proposal"]');
    expect(screen().get('[data-test="proposal-message"]').text()).toBe('');
    expect(submitted).toHaveLength(1);
    expect(screen().get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.submitted');
    expect(screen().find('[data-test="submit-proposal"]').exists()).toBe(false);
    expect([...rooms.rooms.values()][0].items.map(i => i.kind)).toEqual(['freeze', 'chunk', 'sign', 'sign', 'submitted']);
    dana.wrapper.unmount();

    // Adam's inbox follows: sent, View, and no longer waiting for him.
    const after = await tabOf(0);
    const sent = after.wrapper.get(`[data-test="proposal-row-${adam.proposalId}"]`);
    expect(sent.get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.submitted');
    expect(sent.get('[data-test="proposal-action-view"]').classes()).toContain('g-btn--tertiary');
    expect(after.wrapper.get('[data-test="proposals-filter-needsMe"]').text()).toMatch(/needsMe\s*0/);
    // Nothing is open any more: the owners card shows no status.
    expect(ownerRows().map(o => o.status)).toEqual([null, null]);
  });

  it('opens a proposal from its route (a deep link, a notification) over the vault screen, and closing leads back to the tab', async () => {
    const adam = await proposeFromSpend();
    adam.wrapper.unmount();
    const dana = await proposalOf(1, adam.proposalId);
    expect(dialog().exists()).toBe(true);
    // The vault's tab is there behind it, not a page of its own.
    expect(dana.wrapper.find(`[data-test="proposal-row-${adam.proposalId}"]`).exists()).toBe(true);
    expect(dana.wrapper.find('[data-test="owners-card"]').exists()).toBe(true);
    await click('.close-button');
    expect(dana.router.currentRoute.value.name).toBe(GEROVAULT_TAB_ROUTES.proposals);
    expect(dana.router.currentRoute.value.path).toBe(`/vaults/${room.id}/proposals`);
    expect(dialog().exists()).toBe(false);
  });

  it('refuses to sign what the sheet refuses: the sign action is disabled and Check again is the way on', async () => {
    const adam = await proposeFromSpend();
    adam.wrapper.unmount();
    // Dana's device reads a chain tip past the transaction's validity: her sheet refuses it.
    networkStore.tip = { slot: TIP + 60 + 49 * 3600, time: 0, epoch: 1, epoch_slot: 0 } as never;
    await proposalOf(1, adam.proposalId);
    expect(screen().get('[data-test="approval-sheet"]').find('[data-test="sheet-refused"]').exists()).toBe(true);
    expect(screen().get('[data-test="proposal-sign"] input[type="password"]').attributes('disabled')).toBeDefined();
    expect(screen().get('[data-test="proposal-sign"] [data-test="sign-button"]').attributes('disabled')).toBeDefined();
    const again = screen().get('[data-test="check-again"]');
    expect(again.classes()).toContain('g-btn--primary');
    // Reject stays where it is, and starts on what this device found.
    expect(screen().get('[data-test="reject-proposal"]').classes()).toContain('g-btn--destructive');
    expect(screen().find('[data-test="submit-proposal"]').exists()).toBe(false);
    expect(devices[1].signs).toBe(0);

    // The tip was this device's own lag: once it reads the real one, Check again clears the refusal.
    networkStore.tip = { slot: TIP + 60, time: 0, epoch: 1, epoch_slot: 0 } as never;
    await click('[data-test="check-again"]');
    expect(screen().get('[data-test="approval-sheet"]').find('[data-test="sheet-refused"]').exists()).toBe(false);
    expect(screen().find('[data-test="check-again"]').exists()).toBe(false);
    expect(screen().get('[data-test="proposal-sign"] input[type="password"]').attributes('disabled')).toBeUndefined();
  });

  it('rebuilds an expired proposal: New proposal opens with the same payment and note, and nothing is signed by that', async () => {
    const adam = await proposeFromSpend('December rent');
    adam.wrapper.unmount();
    const { expiresAt } = await devices[0].service.get({ walletId: devices[0].walletId, vaultId: room.id, proposalId: adam.proposalId });
    // Two days later nobody else signed: it expired.
    vi.setSystemTime((expiresAt as number) * 1000 + 60_000);
    networkStore.tip = { slot: TIP + 60 + 48 * 3600 + 120, time: 0, epoch: 1, epoch_slot: 0 } as never;
    const tab = await tabOf(0);
    const row = tab.wrapper.get(`[data-test="proposal-row-${adam.proposalId}"]`);
    expect(row.get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.expired');
    const rebuild = row.get('[data-test="proposal-action-rebuild"]');
    expect(rebuild.classes()).toContain('g-btn--secondary');
    expect(rebuild.attributes('href')).toContain(`/vaults/${room.id}/spend?rebuild=${adam.proposalId}`);
    const frames = [...rooms.rooms.values()][0].items.length;
    signer.requests.length = 0;
    await rebuild.trigger('click');
    await settle();

    // New proposal, filled in from the old one.
    expect(tab.router.currentRoute.value.name).toBe(GEROVAULT_SPEND_ROUTE);
    expect(tab.wrapper.find('[data-test="rebuild-note"]').exists()).toBe(true);
    // Filled in as a picked recipient: the address in full (GV-99).
    expect(tab.wrapper.get('[data-test="recipient-chosen"] [data-test="chunked-address"]').attributes('aria-label')).toBe(payeeAddress());
    expect((tab.wrapper.get('[data-test="recipient-ada"] input').element as HTMLInputElement).value).toBe('25');
    expect(tab.wrapper.findAll('[data-test="recipient"]')).toHaveLength(1);
    // Nothing was signed or sent by opening it.
    expect(signer.requests).toHaveLength(0);
    expect([...rooms.rooms.values()][0].items.length).toBe(frames);

    // Built, signed and sent, it is a new proposal with the same note; the old one stays closed.
    await tab.wrapper.get('[data-test="spend-form"] form').trigger('submit');
    await settle();
    expect(tab.wrapper.find('[data-test="build-error"]').exists()).toBe(false);
    await signOnSpend(tab.wrapper, 'right');
    expect((tab.wrapper.get('[data-test="proposal-memo-input"] input').element as HTMLInputElement).value).toBe('December rent');
    await tab.wrapper.get('[data-test="send-to-cosigners"]').trigger('click');
    await settle();
    const rebuiltId = String(tab.router.currentRoute.value.params['proposalId'] ?? '');
    expect(rebuiltId).toMatch(/^[0-9a-f]{32}$/);
    expect(rebuiltId).not.toBe(adam.proposalId);
    const listing = await devices[0].service.list({ walletId: devices[0].walletId, vaultId: room.id });
    expect(listing.proposals.map(p => p.proposalId).sort()).toEqual([adam.proposalId, rebuiltId].sort());
    expect(listing.proposals.find(p => p.proposalId === rebuiltId)).toMatchObject({ memo: 'December rent', status: 'open' });
    // The old one was rebuilt on this device: it is only viewed now, and is not offered for rebuilding twice.
    expect(listing.proposals.find(p => p.proposalId === adam.proposalId)?.rebuilt).toBe(true);
    expect(screen().find(`[data-test="proposal-row-${adam.proposalId}"] [data-test="proposal-action-rebuild"]`).exists()).toBe(false);
    expect(screen().find(`[data-test="proposal-row-${adam.proposalId}"] [data-test="proposal-action-view"]`).exists()).toBe(true);
  });

  it('does not overwrite a form somebody started: the earlier proposal is offered, and fills it only when asked', async () => {
    const adam = await proposeFromSpend('December rent');
    adam.wrapper.unmount();
    const d = devices[0];
    const { expiresAt } = await d.service.get({ walletId: d.walletId, vaultId: room.id, proposalId: adam.proposalId });
    vi.setSystemTime((expiresAt as number) * 1000 + 60_000);
    networkStore.tip = { slot: TIP + 60 + 48 * 3600 + 120, time: 0, epoch: 1, epoch_slot: 0 } as never;
    // The old proposal is read a moment after the form is shown; the owner types meanwhile.
    const real = d.service.get.bind(d.service);
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    d.service.get = async input => {
      await gate;
      return real(input);
    };
    const { wrapper } = await openAs(0, `/vaults/${room.id}/spend?rebuild=${adam.proposalId}`);
    await wrapper.get('[data-test="recipient-ada"] input').setValue('7');
    release();
    await settle();
    expect(wrapper.find('[data-test="rebuild-note"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="rebuild-offer"]').exists()).toBe(true);
    expect((wrapper.get('[data-test="recipient-ada"] input').element as HTMLInputElement).value).toBe('7');
    expect((wrapper.get('[data-test="recipient-address"] input').element as HTMLInputElement).value).toBe('');

    await wrapper.get('[data-test="rebuild-offer-use"]').trigger('click');
    await settle();
    expect(wrapper.find('[data-test="rebuild-offer"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="rebuild-note"]').exists()).toBe(true);
    expect((wrapper.get('[data-test="recipient-ada"] input').element as HTMLInputElement).value).toBe('25');
    expect(wrapper.get('[data-test="recipient-chosen"] [data-test="chunked-address"]').attributes('aria-label')).toBe(payeeAddress());
  });

  it('turns an open proposal to Confirmed once a new block holds the transaction, without a reload', async () => {
    const adam = await proposeFromSpend();
    adam.wrapper.unmount();
    const dana = await proposalOf(1, adam.proposalId);
    await signInDialog(RIGHT);
    await click('[data-test="submit-proposal"]');
    expect(screen().get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.submitted');

    // The transaction lands: the chain now serves it, and the tip moves. Nothing else happens on the page.
    const sent = submitted[0];
    const sentId = String(Serialization.Transaction.fromCbor(sent as Serialization.TxCBOR).getId());
    vi.mocked(reader.txCbor).mockImplementation(async (ids: string[]) => new Map(ids.includes(sentId) ? [[sentId, sent]] : []));
    chainTip.value = `tip-${Date.now()}`;
    await new Promise(resolve => setTimeout(resolve, TIP_SETTLE_MS + 100));
    await settle();
    expect(screen().get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.confirmed');
    expect(screen().get('[data-test="proposal-banner"]').classes()).toContain('g-note--success');
    // On chain, the dialog leads to the transaction's row in the vault's History.
    expect(screen().get('[data-test="proposal-history-link"]').attributes('href')).toContain(`/vaults/${room.id}/history?tx=${sentId}`);
    // And the row behind the dialog.
    expect(dana.wrapper.get(`[data-test="proposal-row-${adam.proposalId}"] [data-test="proposal-state"]`).text()).toBe('gerovault.proposals.state.confirmed');

    // A rollback: the inputs are still in the vault and the chain no longer serves the transaction.
    vi.mocked(reader.txCbor).mockImplementation(async () => new Map());
    chainTip.value = `tip-${Date.now()}-rollback`;
    await new Promise(resolve => setTimeout(resolve, TIP_SETTLE_MS + 100));
    await settle();
    expect(screen().get('[data-test="proposal-state"]').text()).not.toBe('gerovault.proposals.state.confirmed');
    // And the row in the list behind it, a submitted request whose transaction is gone.
    expect(dana.wrapper.get(`[data-test="proposal-row-${adam.proposalId}"] [data-test="proposal-state"]`).text()).not.toBe('gerovault.proposals.state.confirmed');
    dana.wrapper.unmount();
  }, 20_000);

  it('rejects with a reason the proposer sees, which does not stop the proposal', async () => {
    const adam = await proposeFromSpend('');
    adam.wrapper.unmount();
    const dana = await proposalOf(1, adam.proposalId);
    await click('[data-test="reject-proposal"]');
    const sheet = document.body.querySelector('[data-test="proposal-reject-dialog"]') as HTMLElement;
    expect(sheet).not.toBeNull();
    expect(sheet.textContent).toContain('gerovault.proposals.reject.text');
    (sheet.querySelector('[data-test="reject-reason-policy_violation"] input') as HTMLInputElement).click();
    await settle();
    (sheet.querySelector('[data-test="proposal-decision-confirm"]') as HTMLElement).click();
    await settle();
    expect(screen().get('[data-test="proposal-rejects"]').text()).toContain('gerovault.proposals.reason.policy_violation');
    expect(screen().find('[data-test="reject-proposal"]').exists()).toBe(false);
    // Still open: Dana can sign after all. Her row no longer says it needs her.
    expect(screen().find('[data-test="proposal-sign"] form').exists()).toBe(true);
    expect(screen().find('[data-test="proposal-action-view"]').exists()).toBe(true);
    dana.wrapper.unmount();

    await proposalOf(0, adam.proposalId);
    expect(screen().get('[data-test="proposal-rejects"]').text()).toContain('gerovault.proposals.reason.policy_violation');
    expect(screen().get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.collecting');
  });

  it('cancels as a request to stop: the co-owner is told signatures stay valid, and is not offered Sign', async () => {
    const adam = await proposeFromSpend('');
    await click('[data-test="cancel-proposal"]');
    const sheet = document.body.querySelector('[data-test="proposal-cancel-dialog"]') as HTMLElement;
    // Advisory wording: a request, never a revocation.
    expect(sheet.textContent).toContain('gerovault.proposals.cancel.advisory');
    (sheet.querySelector('[data-test="proposal-decision-confirm"]') as HTMLElement).click();
    await settle();
    expect(screen().get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.cancelled');
    expect(screen().find('[data-test="cancel-proposal"]').exists()).toBe(false);
    adam.wrapper.unmount();

    const dana = await proposalOf(1, adam.proposalId);
    expect(screen().get('[data-test="proposal-banner"]').text()).toContain('gerovault.proposals.banner.cancelled');
    expect(screen().find('[data-test="proposal-sign"]').exists()).toBe(false);
    expect(screen().find('[data-test="submit-proposal"]').exists()).toBe(false);
    expect(screen().find('[data-test="reject-proposal"]').exists()).toBe(false);
    // The dialog is not "Sign proposal" any more; the sheet is still there to read, and the file can be saved.
    expect(document.body.textContent).not.toContain('gerovault.proposals.dialog.title');
    expect(screen().find('[data-test="approval-sheet"]').exists()).toBe(true);
    await click('[data-test="save-bundle"]');
    expect(files.saved).toHaveLength(1);
    // A cancelled proposal is closed: View, under Closed.
    expect(dana.wrapper.find('[data-test="proposal-action-view"]').exists()).toBe(true);
    await dana.wrapper.get('[data-test="proposals-filter-closed"]').trigger('click');
    expect(dana.wrapper.findAll('[data-test^="proposal-row-"]')).toHaveLength(1);
  });

  it('revokes a cancelled proposal on chain: a new proposal where only the fee leaves, which its co-owner sees end the old one', async () => {
    // The Spend screen stays mounted behind the dialog, as in the extension: the revoke it opens must
    // show the revoke's own sheet, not the one it showed for the first proposal.
    const adam = await proposeFromSpend('December rent', true);
    const original = adam.proposalId;
    await click('[data-test="cancel-proposal"]');
    (document.body.querySelector('[data-test="proposal-decision-confirm"]') as HTMLElement).click();
    await settle();
    expect(screen().get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.cancelled');
    // Cancelled, yet its signature stays valid: Revoke on chain is offered, next to nothing else to act on.
    expect(screen().find('[data-test="revoke-proposal"]').exists()).toBe(true);

    await click('[data-test="revoke-proposal"]');
    expect(adam.router.currentRoute.value.name).toBe(GEROVAULT_SPEND_ROUTE);
    expect(adam.router.currentRoute.value.query['revokes']).toBe(original);
    const page = adam.wrapper;
    expect(page.get('[data-test="revoke-note"]').text()).toContain('gerovault.spend.revoke.note');
    expect(page.get('[data-test="revoke-note"]').text()).toContain('December rent');
    // The sheet is the revoke's: nothing goes to the payee, and no signature is counted yet.
    const sheet = page.get('[data-test="approval-sheet"]');
    expect(sheet.text()).not.toContain(payeeAddress());
    expect(page.get('[data-test="signers-progress"]').text()).toContain('"collected":0');
    await signOnSpend(page, 'right');
    expect(page.get('[data-test="proposal-memo-input"] input').element as HTMLInputElement).toHaveProperty('value', 'Revoke: December rent');
    await page.get('[data-test="send-to-cosigners"]').trigger('click');
    await settle();
    const revoke = String(adam.router.currentRoute.value.params['proposalId'] ?? '');
    expect(revoke).toMatch(/^[0-9a-f]{32}$/);
    expect(revoke).not.toBe(original);
    expect(screen().get('[data-test="proposal-inputs-note"]').text()).toContain('gerovault.proposals.revoke.note');
    // A revoke moves nothing: it is not offered for revoking in turn.
    expect(screen().find('[data-test="revoke-proposal"]').exists()).toBe(false);
    adam.wrapper.unmount();

    // Dana: the revoke names what it ends, and once signed either owner sends it.
    const dana = await proposalOf(1, revoke);
    expect(screen().get('[data-test="proposal-inputs-note"]').text()).toContain('gerovault.proposals.revoke.note');
    expect(screen().get('[data-test="proposal-inputs-note"]').text()).toContain('December rent');
    expect(screen().get('[data-test="approval-sheet"]').text()).not.toContain(payeeAddress());
    await signInDialog(RIGHT);
    expect(screen().get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.ready');
    await click('[data-test="submit-proposal"]');
    expect(submitted).toHaveLength(1);
    dana.wrapper.unmount();

    // On chain the funds moved: the first proposal says the revoke spent them, and offers nothing more.
    reader.utxos = vi.fn(async () => []);
    // The revoke is on chain: the chain serves its transaction (user-approved 30 Nov 2026, review finding M8).
    const revokeTx = submitted[0];
    const revokeId = String(Serialization.Transaction.fromCbor(revokeTx as Serialization.TxCBOR).getId());
    vi.mocked(reader.txCbor).mockImplementation(async (ids: string[]) => new Map(ids.includes(revokeId) ? [[revokeId, revokeTx]] : []));
    await proposalOf(1, original);
    expect(screen().get('[data-test="proposal-banner"]').text()).toContain('gerovault.proposals.banner.spentBy');
    expect(screen().get('[data-test="proposal-banner"]').text()).toContain('Revoke: December rent');
    expect(screen().find('[data-test="revoke-proposal"]').exists()).toBe(false);
    expect(screen().find('[data-test="submit-proposal"]').exists()).toBe(false);
  });

  it('names the proposal that spent the funds only once its transaction is on chain, not on a claim', async () => {
    const adam = await proposeFromSpend('December rent', true);
    const original = adam.proposalId;
    await click('[data-test="revoke-proposal"]');
    await signOnSpend(adam.wrapper, 'right');
    await adam.wrapper.get('[data-test="send-to-cosigners"]').trigger('click');
    await settle();
    const revoke = String(adam.router.currentRoute.value.params['proposalId'] ?? '');
    adam.wrapper.unmount();
    const dana = await proposalOf(1, revoke);
    await signInDialog(RIGHT);
    await click('[data-test="submit-proposal"]');
    dana.wrapper.unmount();

    // The funds moved, but the chain does not serve the revoke's transaction: its "sent" is only a claim.
    reader.utxos = vi.fn(async () => []);
    await proposalOf(1, original);
    expect(screen().get('[data-test="proposal-banner"]').text()).toContain('gerovault.proposals.banner.stale');
    expect(screen().get('[data-test="proposal-banner"]').text()).not.toContain('Revoke: December rent');
  });

  it('does not ask the chain about a proposal whose inputs are all still in the vault', async () => {
    const adam = await proposeFromSpend();
    adam.wrapper.unmount();
    const txId = (await devices[0].service.get({ walletId: devices[0].walletId, vaultId: room.id, proposalId: adam.proposalId })).txId as string;
    vi.mocked(reader.txCbor).mockClear();
    await tabOf(1);
    const asked = vi.mocked(reader.txCbor).mock.calls.flatMap(([ids]) => ids);
    expect(asked).not.toContain(txId);
  });

  it('counts a co-owner\'s signature file on a room proposal, and saves this wallet\'s own', async () => {
    const adam = await proposeFromSpend('');
    const detail = await devices[0].service.get({ walletId: 1, vaultId: room.id, proposalId: adam.proposalId });
    const file = signingFileText(witnessBy(room, 1, JSON.parse(detail.bundleText as string) as never));
    const input = screen().get('[data-test="witness-input"]').element as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File([file], 'dana.gvsig.json', { type: 'application/json' })] });
    await screen().get('[data-test="witness-input"]').trigger('change');
    await settle();
    expect(screen().get('[data-test="proposal-message"]').text()).toBe('Signatures added: 1');
    expect(screen().get('[data-test="signers-progress"]').text()).toBe('2/2');
    expect(screen().find('[data-test="submit-proposal"]').exists()).toBe(true);
    // Not posted again: the room still holds the proposer's frames only.
    expect([...rooms.rooms.values()][0].items.map(i => i.kind)).toEqual(['freeze', 'chunk', 'sign']);
    await click('[data-test="save-signature"]');
    expect(files.saved.pop()?.name).toMatch(/\.gvsig\.json$/);
  });

  it('keeps the signing file as the only way for a vault with no room, and says why', async () => {
    // Dana's record holds no manifest: a vault made from pasted keys.
    const d = devices[1];
    const record = { ...(d.records.get(room.id) as VaultRecord), manifest: null };
    d.records.set(room.id, record);
    const tab = await tabOf(1, record);
    expect(tab.wrapper.get('[data-test="proposals-no-room"]').text()).toContain('gerovault.proposals.noRoom.no_manifest');
    expect(tab.wrapper.find('[data-test="proposals-filter-all"]').exists()).toBe(false);
    // The owners, the policy and the recovery package are there all the same.
    expect(tab.wrapper.findAll('[data-test="owner-row"]')).toHaveLength(2);
    expect(tab.wrapper.find('[data-test="policy-card"]').exists()).toBe(true);
    expect(rooms.calls).toEqual([]);
    tab.wrapper.unmount();

    const { wrapper } = await openAs(1, `/vaults/${room.id}/spend`);
    await wrapper.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await wrapper.get('[data-test="recipient-ada"] input').setValue('25');
    await wrapper.get('[data-test="spend-form"] form').trigger('submit');
    await settle();
    await signOnSpend(wrapper, 'right');
    expect(wrapper.find('[data-test="send-to-cosigners"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="collect"]').classes()).toContain('g-btn--primary');
  });

  it('shows what this device holds when gero-sync cannot be reached, and says so', async () => {
    const adam = await proposeFromSpend('');
    adam.wrapper.unmount();
    await devices[1].service.sync({ walletId: devices[1].walletId, vaultId: room.id });
    rooms.enabled = false;
    const tab = await tabOf(1);
    expect(tab.wrapper.findAll('[data-test^="proposal-row-"]')).toHaveLength(1);
    expect(tab.wrapper.get('[data-test="proposals-status"]').text()).toBe('Sending requests between devices is not available yet. You see only the requests stored on this device.');
  });

  it('keeps the signing file as the way while gero-sync has rooms switched off', async () => {
    rooms.enabled = false;
    const { wrapper } = await openAs(0, `/vaults/${room.id}/spend`);
    await wrapper.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await wrapper.get('[data-test="recipient-ada"] input').setValue('25');
    await wrapper.get('[data-test="spend-form"] form').trigger('submit');
    await settle();
    await signOnSpend(wrapper, 'right');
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
    const page = await proposalOf(0, adam.proposalId);
    expect(screen().get('[data-test="proposal-banner"]').text()).toContain('gerovault.proposals.banner.notSent');
    expect(page.wrapper.get('[data-test="proposal-sending"]').text()).toContain('gerovault.proposals.row.notSent');
  });

  it('gives a PassKey wallet the PassKey button instead of the password field, on New proposal and on a proposal', async () => {
    const passKeyWallet = (who: number) => {
      walletStore.loggedWallet = { id: devices[who].walletId, ...PRF };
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

    // Dana's wallet is a PassKey wallet too: the dialog's sign action is her PassKey, and the worker signs.
    const dana = await proposalOf(1, proposalId);
    passKeyWallet(1);
    await settle();
    expect(screen().find('[data-test="proposal-sign"] input[type="password"]').exists()).toBe(false);
    // Her own line in the owners card names the kind of wallet she signs with.
    expect(screen().get('[data-test="owner-kind"]').text()).toBe('gerovault.proposals.owners.kind.passkey');
    const danaKey = Uint8Array.from({ length: 96 }, () => 9);
    dana.wrapper.getComponent(PassKeyAuthButton).vm.$emit('success', danaKey);
    await settle();
    expect(screen().get('[data-test="signers-progress"]').text()).toBe('2/2');
    expect(devices[1].signs).toBe(1);
    expect(danaKey.every(b => b === 0)).toBe(true);
  });

  it('posts a Ledger owner’s signature to the room, so the co-owner’s device counts it (GV-106)', async () => {
    const adam = await proposeFromSpend('December rent');
    adam.wrapper.unmount();
    const dana = await proposalOf(1, adam.proposalId);
    walletStore.loggedWallet = { id: devices[1].walletId, network: 'Preprod', type: 'Ledger' } as never;
    signer.ledger = true;
    await settle();
    const before = signer.requests.length;
    await click('[data-test="sign-ledger-button"]');
    // One request to the device, with no credential.
    expect(signer.requests.slice(before)).toEqual([{ password: undefined, privateKeyBytes: undefined }]);
    expect(screen().get('[data-test="signers-progress"]').text()).toBe('2/2');
    // The worker signed nothing itself: the device did, and the worker posted it as Dana's signature.
    expect(devices[1].signs).toBe(0);
    expect([...rooms.rooms.values()][0].items.map(i => i.kind)).toEqual(['freeze', 'chunk', 'sign', 'sign']);
    dana.wrapper.unmount();

    // Adam's device reads the room: both signatures, and he can submit.
    await proposalOf(0, adam.proposalId);
    expect(screen().get('[data-test="signers-progress"]').text()).toBe('2/2');
    expect(screen().find('[data-test="submit-proposal"]').exists()).toBe(true);
  });

  it('posts a Keystone owner’s signature to the room too, not as an imported file (GV-108)', async () => {
    const adam = await proposeFromSpend('January rent');
    adam.wrapper.unmount();
    const dana = await proposalOf(1, adam.proposalId);
    walletStore.loggedWallet = { id: devices[1].walletId, network: 'Preprod', type: 'Keystone', xfp: 'a1b2c3d4' } as never;
    signer.ledger = true;
    await settle();
    const before = signer.requests.length;
    await click('[data-test="sign-keystone-button"]');
    expect(signer.requests.slice(before)).toEqual([{ password: undefined, privateKeyBytes: undefined }]);
    expect(screen().get('[data-test="signers-progress"]').text()).toBe('2/2');
    expect(devices[1].signs).toBe(0);
    // A sign frame, as for any owner: the co-owner's device counts it.
    expect([...rooms.rooms.values()][0].items.map(i => i.kind)).toEqual(['freeze', 'chunk', 'sign', 'sign']);
    dana.wrapper.unmount();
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
    const dana = await proposalOf(1, adam.proposalId);
    walletStore.loggedWallet = { id: d.walletId, ...PRF };
    await settle();
    dana.wrapper.getComponent(PassKeyAuthButton).vm.$emit('success', Uint8Array.from({ length: 96 }, () => 9));
    await settle();
    expect(asked).toBe(1);
    expect(screen().get('[data-test="proposal-message"]').text()).toContain('This wallet also has a spending password');
    // Now the foot has the password field next to the PassKey button.
    await screen().get('[data-test="sign-passkey-password"] input').setValue('right');
    dana.wrapper.getComponent(PassKeyAuthButton).vm.$emit('success', Uint8Array.from({ length: 96 }, () => 9));
    await settle();
    expect(screen().get('[data-test="signers-progress"]').text()).toBe('2/2');
  });

  it('offers no signing to a wallet that cannot sign for a vault here: View, the reason in words, and Close', async () => {
    const adam = await proposeFromSpend('December rent');
    adam.wrapper.unmount();
    const dana = await tabOf(1);
    // A device this build does not list for vault keys (`vaultHardware.ts`): signing on it comes later.
    vaultHardwareList.types = ['Ledger'];
    afterTest(() => { vaultHardwareList.types = null; });
    walletStore.loggedWallet = { id: devices[1].walletId, network: 'Preprod', type: 'Trezor' } as never;
    await settle();
    const row = dana.wrapper.get(`[data-test="proposal-row-${adam.proposalId}"]`);
    expect(row.find('[data-test="proposal-action-sign"]').exists()).toBe(false);
    expect(row.find('[data-test="proposal-action-view"]').exists()).toBe(true);
    // Her own line in the owners card waits like the others: nothing here says it is her turn.
    expect(ownerRows().map(o => o.status)).toEqual(['gerovault.spend.signers.signed', 'gerovault.spend.signers.waiting']);

    await row.get('[data-test="proposal-title"]').trigger('click');
    await settle();
    expect(dialog().exists()).toBe(true);
    expect(screen().find('[data-test="proposal-sign"]').exists()).toBe(false);
    expect(screen().get('[data-test="proposal-cannot-sign"]').text()).toContain('gerovault.spend.sign.hardwareNotYet');
    expect(screen().find('[data-test="close-proposal"]').exists()).toBe(true);
    expect(devices[1].signs).toBe(0);
  });

  it('shows the note whole in the body, what this device proved above the sheet, and the window only with Details', async () => {
    const memo = 'December rent for the office on the second floor, as agreed in the owners call';
    const adam = await proposeFromSpend(memo);
    adam.wrapper.unmount();
    await proposalOf(1, adam.proposalId);
    expect(screen().get('[data-test="proposal-note"]').text()).toContain(memo);
    expect(screen().get('[data-test="proposal-subtitle"]').text()).toContain(memo);
    expect(screen().get('[data-test="proposal-resolved"]').text()).toContain('gerovault.spend.sheet.proven');
    expect(screen().get('[data-test="proposal-resolved"]').classes()).not.toContain('proposal-dialog__strip--blocked');
    // Inside the dialog the sheet has no heading of its own, and the change and the window are Details.
    expect(screen().find('[data-test="sheet-proven"]').exists()).toBe(false);
    expect(screen().find('.approval-sheet__title').exists()).toBe(false);
    expect(screen().find('[data-test="sheet-change"]').exists()).toBe(false);
    expect(screen().find('[data-test="sheet-expires"]').exists()).toBe(false);
    expect(screen().find('[data-test="proposal-window"]').exists()).toBe(false);
    expect(screen().get('[data-test="approval-sheet"]').classes()).toContain('glass-tier');
    expect(screen().get('[data-test="signers-card"]').classes()).toContain('glass-tier');

    // The dialog's header keeps its shape when Details turns on: the same elements in the same order.
    const headerShape = () => Array.from(screen().get('.proposal-dialog__meta').element.querySelectorAll('*')).map(el => el.tagName + '.' + String(el.getAttribute('class') ?? '').replace(/\s*details-toggle__(switch--on|key--held)/g, ''));
    const headerBefore = headerShape();
    await screen().get('.details-toggle__switch').trigger('click');
    await settle();
    expect(headerShape()).toEqual(headerBefore);
    expect(screen().find('[data-test="sheet-change"]').exists()).toBe(true);
    expect(screen().find('[data-test="sheet-expires"]').exists()).toBe(true);
    expect(screen().find('[data-test="proposal-window"]').exists()).toBe(true);
  });

  it('says a PassKey that did not confirm on the message line of the dialog, and moves nothing', async () => {
    const adam = await proposeFromSpend('');
    adam.wrapper.unmount();
    const dana = await proposalOf(1, adam.proposalId);
    walletStore.loggedWallet = { id: devices[1].walletId, ...PRF };
    await settle();
    dana.wrapper.getComponent(PassKeyAuthButton).vm.$emit('error', new Error('cancelled'));
    await settle();
    expect(screen().get('[data-test="proposal-message"]').text().length).toBeGreaterThan(0);
    expect(screen().get('[data-test="proposal-message"]').classes()).toContain('proposal-dialog__message--error');
    expect(screen().find('[data-test="proposal-sign"] [data-test="sign-error"]').exists()).toBe(false);
    expect(devices[1].signs).toBe(0);
  });

  it('lists a request whose working data was let go under Closed, and opens its record: who proposed and signed, nothing to do (GV-112)', async () => {
    const adam = await proposeFromSpend('Q4 payroll');
    adam.wrapper.unmount();
    const { expiresAt } = await devices[0].service.get({ walletId: devices[0].walletId, vaultId: room.id, proposalId: adam.proposalId });
    // It expired, and 45 days later the worker let its working data go.
    vi.setSystemTime((expiresAt as number) * 1000 + PROPOSAL_RETENTION_MS + 60_000);
    networkStore.tip = { slot: TIP + 60 + 60 * 24 * 3600, time: 0, epoch: 1, epoch_slot: 0 } as never;
    await devices[0].service.syncAll();
    expect((await devices[0].service.list({ walletId: devices[0].walletId, vaultId: room.id })).proposals).toEqual([]);

    const tab = await tabOf(0);
    // Not under All: under Closed, with View as its only action.
    expect(screen().find(`[data-test="proposal-row-${adam.proposalId}"]`).exists()).toBe(false);
    await click('[data-test="proposals-filter-closed"]');
    const row = screen().get(`[data-test="proposal-row-${adam.proposalId}"]`);
    expect(row.get('[data-test="proposal-title"]').text()).toContain('Q4 payroll');
    expect(row.get('[data-test="proposal-state"]').text()).toBe('gerovault.proposals.state.expired');
    expect(row.find('[data-test="proposal-action-view"]').exists()).toBe(true);
    expect(row.find('[data-test="proposal-action-rebuild"]').exists()).toBe(false);
    tab.wrapper.unmount();

    await proposalOf(0, adam.proposalId);
    const record = screen().get('[data-test="proposal-record"]');
    expect(record.get('[data-test="proposal-record-signers"]').text()).toContain('gerovault.proposals.record.signers');
    expect(screen().get('[data-test="proposal-note"]').text()).toContain('Q4 payroll');
    for (const action of ['proposal-sign', 'reject-proposal', 'cancel-proposal', 'revoke-proposal', 'rebuild-proposal', 'save-bundle', 'add-signatures']) {
      expect(screen().find(`[data-test="${action}"]`).exists()).toBe(false);
    }
    expect(screen().find('[data-test="close-proposal"]').exists()).toBe(true);
  });

  it('says a proposal is not on this device', async () => {
    await proposalOf(1, 'ab'.repeat(16));
    expect(screen().get('[data-test="proposal-missing"]').text()).toContain('gerovault.proposals.error.notFound');
    expect(screen().find('[data-test="close-proposal"]').exists()).toBe(true);
  });
});
