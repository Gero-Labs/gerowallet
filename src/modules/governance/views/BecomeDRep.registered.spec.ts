// Become a DRep: whether this wallet's DRep is registered, and the waiting state after a
// registration or a retirement. The DRep directory refreshes every few hours, so read alone it
// offered a just-registered DRep the registration form again, and the "syncing" panel never ended.
// Here the wallet's own history decides first (ownDRep.ts), and the wait ends by itself.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h, KeepAlive, ref } from 'vue';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import blockchainApi from '@/api/blockchain-api';
import { nexusTxApi } from '@/api/nexus-tx-api';
import { WalletType } from '@/models/types';
import { networkStore } from '@/stores/networkStore';
import { walletStore } from '@/stores/walletStore';
import { resetOwnDRepForTests } from '@/modules/governance/composables/useOwnDRep';
import { RECHECK_DELAYS_MS } from '@/modules/governance/utils/ownDRep';

const DREP_ID = 'drep1ytestkeyhashtestkeyhashtestkeyhashtestkeyhashtestkey';
const DREP_HASH = 'ab'.repeat(28);
const HASH_OLD = '11'.repeat(32);
const HASH_NEW = '22'.repeat(32);
const keyCred = (c: string) => ({ type: Cardano.CredentialType.KeyHash, hash: c.repeat(56) as Cardano.Credential['hash'] });
const OWN = Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Testnet, keyCred('a'), keyCred('b')).toAddress().toBech32();
const id = (n: number): string => n.toString(16).padStart(64, '0');
const SUBMITTED = id(0xabc);

const route = vi.hoisted(() => ({ query: {} as Record<string, string> }));
const replace = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('vue-router', async importOriginal => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ params: {}, query: route.query }),
  useRouter: () => ({ push: vi.fn(), replace }),
}));

type SigningOptions = { tx: { value: Cardano.Tx | undefined }; onSuccess?: (txId: string) => void };
const signing = vi.hoisted(() => ({ options: null as unknown }));
const options = (): SigningOptions => signing.options as SigningOptions;
vi.mock('@/shared/composables/useTransactionSigning', () => ({
  useTransactionSigning: (given: SigningOptions) => {
    signing.options = given;
    const noop = () => undefined;
    return {
      loading: ref(false), spendingPassword: ref(''), isSubmit: ref(false), isBT: ref(false), passwordRules: [],
      isPrfWallet: ref(false), overlay: ref(false), keystoneType: ref(''), keystoneCbor: ref(''),
      resetState: noop, handlePassKeySuccess: noop, handlePassKeyError: noop, handlePassKeyAuthSuccess: noop,
      handlePassKeyAuthError: noop, setPasswordFieldRef: noop, onKeystoneScan: noop, onKeystoneError: noop, onKeystoneProgress: noop,
      handleSign: noop,
    };
  },
}));

import BecomeDRep from './BecomeDRep.vue';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);

// ── What the wallet's own history holds ──
const ownCred = { type: Cardano.CredentialType.KeyHash, hash: DREP_HASH };
const registerCert = (anchorHash = HASH_OLD) => ({
  __typename: Cardano.CertificateType.RegisterDelegateRepresentative, dRepCredential: ownCred, deposit: '500000000',
  anchor: { url: 'https://gerowallet.io/drep-1.jsonld', dataHash: anchorHash },
});
const updateCert = (anchorHash = HASH_NEW) => ({
  __typename: Cardano.CertificateType.UpdateDelegateRepresentative, dRepCredential: ownCred,
  anchor: { url: 'https://gerowallet.io/drep-2.jsonld', dataHash: anchorHash },
});
const retireCert = () => ({ __typename: Cardano.CertificateType.UnregisterDelegateRepresentative, dRepCredential: ownCred, deposit: '500000000' });
const confirmed = (txId: string, height: number, certificates: unknown[]) => ({
  id: txId, tx_hash: txId, pending: false, isValid: true, block_height: height, tx_timestamp: 1_700_000_000 + height,
  body: { inputs: [], outputs: [], fee: '0', certificates },
});
/** As a transaction is stored for the first minutes after it confirms: no body, so no certificate to read. */
const confirmedWithoutBody = (txId: string, height: number) => ({ id: txId, tx_hash: txId, pending: false, block_height: height, tx_timestamp: 1_700_000_000 + height, cbor: null });
const pendingRow = (txId: string, certificates: unknown[]) => ({ ...confirmed(txId, 0, certificates), pending: true });
const setHistory = async (rows: unknown[]): Promise<void> => {
  walletStore.transactions = rows as never;
  await flushPromises();
};

/** The directory's row for this DRep. */
const listed = (hash = HASH_OLD) => ({
  registered: true, drep_id: DREP_ID, hash,
  metadata: { meta_json: { body: { givenName: 'Gero', objectives: 'Grow Cardano.', motivations: 'We build.', qualifications: 'We ship.' } } },
});

function builtWith(certificate: Record<string, unknown>): { tx_cbor: string; tx_hash: string } {
  const core = {
    id: id(9),
    body: { inputs: [{ txId: id(9), index: 0 }], outputs: [{ address: OWN as Cardano.PaymentAddress, value: { coins: 99_000_000n } }], fee: 171_000n, certificates: [certificate] },
    witness: { signatures: new Map() },
  } as unknown as Cardano.Tx;
  return { tx_cbor: Serialization.Transaction.fromCore(core).toCbor(), tx_hash: id(9) };
}

let lookup: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetOwnDRepForTests();
  signing.options = null;
  route.query = {};
  replace.mockClear();
  walletStore.loggedWallet = { id: 7, chain: 'Cardano', network: 'Preprod', type: WalletType.Normal } as never;
  walletStore.keys = { drep129: [{ cred: DREP_HASH, address: DREP_ID }], payment: [{ address: OWN }] } as never;
  walletStore.utxos = [] as never;
  walletStore.transactions = [] as never;
  networkStore.epochParams = { dRepDeposit: 500_000_000 } as never;
  // The directory has not heard of this DRep: the state it is in for hours after a registration.
  lookup = vi.spyOn(blockchainApi, 'getDRepById').mockResolvedValue(null as never);
  vi.spyOn(nexusTxApi, 'buildDRepRegistrationTx').mockImplementation(async (request) =>
    builtWith(request.deregister
      ? { __typename: Cardano.CertificateType.UnregisterDelegateRepresentative, dRepCredential: keyCred('a'), deposit: 500_000_000n }
      : { __typename: Cardano.CertificateType.RegisterDelegateRepresentative, dRepCredential: keyCred('a'), deposit: 500_000_000n, anchor: null }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function mountPage(): Promise<VueWrapper> {
  const wrapper = mount(BecomeDRep, {
    global: {
      plugins: [createTestVuetify()],
      config: { globalProperties: mockGlobalProperties({ $t }) },
      stubs: { KeystoneSignDialog: true, TransactionAuthSection: { name: 'TransactionAuthSection', template: '<div data-test="wallet-auth" />' } },
    },
  });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

const panel = (wrapper: VueWrapper) => wrapper.find('.become-drep__registered');
const form = (wrapper: VueWrapper) => wrapper.find('.become-drep__steps');
const waiting = (wrapper: VueWrapper) => wrapper.find('.become-drep__syncing');
const lagNote = (wrapper: VueWrapper) => wrapper.find('[data-test="become-drep-directory-lag"]');

describe('Become a DRep: registered by the wallet’s own history while the directory lags', () => {
  it('shows the registered panel, never the registration form, and says the directory can take hours', async () => {
    walletStore.transactions = [confirmed(id(1), 10, [registerCert()])] as never;
    const wrapper = await mountPage();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(panel(wrapper).exists()).toBe(true);
    expect(form(wrapper).exists()).toBe(false);
    expect(lagNote(wrapper).text()).toContain('governance.drepDirectoryLag');
    // The page is this DRep's own, not an invitation to become one.
    expect(wrapper.get('h1').text()).toBe('navigation.myDRep');
    expect(wrapper.text()).not.toContain('governance.becomeDRepIntro');
  });

  it('does not need the directory at all: with the lookup failing it is still the registered panel', async () => {
    lookup.mockRejectedValue(new Error('offline'));
    walletStore.transactions = [confirmed(id(1), 10, [registerCert()])] as never;
    const wrapper = await mountPage();
    expect(panel(wrapper).exists()).toBe(true);
    expect(wrapper.text()).not.toContain('governance.drepLookupFailed');
  });

  it('drops the lag note once the directory shows the same registration', async () => {
    lookup.mockResolvedValue(listed() as never);
    walletStore.transactions = [confirmed(id(1), 10, [registerCert()])] as never;
    const wrapper = await mountPage();
    expect(panel(wrapper).exists()).toBe(true);
    expect(lagNote(wrapper).exists()).toBe(false);
  });

  it('offers the registration again after a later retirement, while the directory still lists the DRep', async () => {
    lookup.mockResolvedValue(listed() as never);
    walletStore.transactions = [confirmed(id(1), 10, [registerCert()]), confirmed(id(3), 30, [retireCert()])] as never;
    const wrapper = await mountPage();
    expect(panel(wrapper).exists()).toBe(false);
    expect(form(wrapper).exists()).toBe(true);
    expect(wrapper.get('h1').text()).toBe('navigation.becomeDRep');
  });

  it('counts only this wallet’s own credential, and nothing that is still pending', async () => {
    const other = { ...registerCert(), dRepCredential: { type: Cardano.CredentialType.KeyHash, hash: 'cd'.repeat(28) } };
    walletStore.transactions = [confirmed(id(1), 10, [other])] as never;
    const wrapper = await mountPage();
    expect(panel(wrapper).exists()).toBe(false);
    expect(form(wrapper).exists()).toBe(true);
  });

  it('still asks to retry when neither the history nor the directory says anything', async () => {
    lookup.mockRejectedValue(new Error('offline'));
    const wrapper = await mountPage();
    expect(panel(wrapper).exists()).toBe(false);
    expect(form(wrapper).exists()).toBe(false);
    expect(wrapper.text()).toContain('governance.drepLookupFailed');
  });
});

describe('Become a DRep: the wait after a registration or a retirement ends by itself', () => {
  it('goes from waiting to registered when the wallet’s own transaction confirms, with no reload and no directory row', async () => {
    const wrapper = await mountPage();
    expect(form(wrapper).exists()).toBe(true);
    options().onSuccess?.(SUBMITTED);
    await flushPromises();
    expect(waiting(wrapper).exists()).toBe(true);
    expect(form(wrapper).exists()).toBe(false);

    // Still in the mempool: nothing changes.
    await setHistory([pendingRow(SUBMITTED, [registerCert()])]);
    expect(waiting(wrapper).exists()).toBe(true);

    // In a block. For the first minutes the stored row has no body, so no certificate can be read
    // from it: the wallet's own note of what it submitted is what says "registered".
    await setHistory([confirmedWithoutBody(SUBMITTED, 50)]);
    expect(waiting(wrapper).exists()).toBe(false);
    expect(panel(wrapper).exists()).toBe(true);
    expect(form(wrapper).exists()).toBe(false);
    expect(lagNote(wrapper).exists()).toBe(true);
    // The directory was never needed for it.
    expect(lookup.mock.results.every((call) => call.type === 'return')).toBe(true);
    expect(await lookup.mock.results.at(-1)!.value).toBeNull();
  });

  it('is still registered after a reload during the lag, from what the wallet remembered', async () => {
    const first = await mountPage();
    options().onSuccess?.(SUBMITTED);
    await setHistory([confirmedWithoutBody(SUBMITTED, 50)]);
    expect(panel(first).exists()).toBe(true);
    first.unmount();

    // A reload: the page's state is gone, the wallet's note of its own transaction is not.
    const remembered = localStorage.getItem('gero.ownDRep.v1');
    resetOwnDRepForTests();
    localStorage.setItem('gero.ownDRep.v1', remembered!);
    const second = await mountPage();
    expect(panel(second).exists()).toBe(true);
    expect(form(second).exists()).toBe(false);
  });

  it('goes from waiting to the registration form when a retirement confirms, while the directory still lists the DRep', async () => {
    lookup.mockResolvedValue(listed() as never);
    const wrapper = await mountPage();
    await wrapper.get('[data-test="become-drep-retire"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="wallet-auth"]').exists()).toBe(true);
    options().onSuccess?.(SUBMITTED);
    await flushPromises();
    expect(waiting(wrapper).exists()).toBe(true);

    await setHistory([confirmedWithoutBody(SUBMITTED, 50)]);
    expect(waiting(wrapper).exists()).toBe(false);
    expect(panel(wrapper).exists()).toBe(false);
    expect(form(wrapper).exists()).toBe(true);
    // Nothing of the retirement is left to sign under the form.
    expect(options().tx.value).toBeUndefined();
  });

  it('resolves a pending registration found on load when it confirms', async () => {
    walletStore.transactions = [pendingRow(id(4), [registerCert()])] as never;
    const wrapper = await mountPage();
    expect(waiting(wrapper).exists()).toBe(true);
    expect(form(wrapper).exists()).toBe(false);

    await setHistory([confirmed(id(4), 40, [registerCert()])]);
    expect(waiting(wrapper).exists()).toBe(false);
    expect(panel(wrapper).exists()).toBe(true);
  });

  it('also ends when the directory comes to agree, if the wallet’s history never shows the transaction', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const wrapper = await mountPage();
    options().onSuccess?.(SUBMITTED);
    await flushPromises();
    expect(waiting(wrapper).exists()).toBe(true);

    lookup.mockResolvedValue(listed() as never);
    await vi.advanceTimersByTimeAsync(RECHECK_DELAYS_MS[0]);
    await flushPromises();
    expect(waiting(wrapper).exists()).toBe(false);
    expect(panel(wrapper).exists()).toBe(true);
  });
});

describe('Become a DRep: looking at the directory again', () => {
  it('looks again with growing delays while it is behind, and stops once it has caught up', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    walletStore.transactions = [confirmed(id(1), 10, [registerCert()])] as never;
    const wrapper = await mountPage();
    expect(lookup).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(RECHECK_DELAYS_MS[0] - 1);
    expect(lookup).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await flushPromises();
    expect(lookup).toHaveBeenCalledTimes(2);
    // The second look comes later than the first did.
    await vi.advanceTimersByTimeAsync(RECHECK_DELAYS_MS[0]);
    await flushPromises();
    expect(lookup).toHaveBeenCalledTimes(2);

    lookup.mockResolvedValue(listed() as never);
    await vi.advanceTimersByTimeAsync(RECHECK_DELAYS_MS[1] - RECHECK_DELAYS_MS[0]);
    await flushPromises();
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(lagNote(wrapper).exists()).toBe(false);

    await vi.advanceTimersByTimeAsync(RECHECK_DELAYS_MS.reduce((sum, delay) => sum + delay, 0));
    await flushPromises();
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it('never looks again for a DRep with nothing unresolved', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    lookup.mockResolvedValue(listed() as never);
    await mountPage();
    await vi.advanceTimersByTimeAsync(RECHECK_DELAYS_MS.reduce((sum, delay) => sum + delay, 0));
    await flushPromises();
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('gives up after the last delay instead of asking forever', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    walletStore.transactions = [confirmed(id(1), 10, [registerCert()])] as never;
    await mountPage();
    await vi.advanceTimersByTimeAsync(10 * RECHECK_DELAYS_MS.reduce((sum, delay) => sum + delay, 0));
    await flushPromises();
    expect(lookup).toHaveBeenCalledTimes(1 + RECHECK_DELAYS_MS.length);
  });
});

describe('Become a DRep: coming back to the kept-alive view', () => {
  // The app keeps its pages alive, so "mounted" happens once per session: returning to the page
  // is when its answer is most likely out of date, and nothing used to ask again.
  const Host = defineComponent({
    props: { shown: { type: Boolean, default: true } },
    setup(props) {
      return () => h(KeepAlive, null, { default: () => (props.shown ? h(BecomeDRep) : h('div', { key: 'elsewhere' })) });
    },
  });
  async function mountKept(): Promise<VueWrapper> {
    const wrapper = mount(Host, {
      global: {
        plugins: [createTestVuetify()],
        config: { globalProperties: mockGlobalProperties({ $t }) },
        stubs: { KeystoneSignDialog: true, TransactionAuthSection: true },
      },
    });
    await flushPromises();
    await flushPromises();
    return wrapper;
  }

  it('asks the directory again on a return after a while, and shows what changed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const wrapper = await mountKept();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(form(wrapper).exists()).toBe(true);

    await wrapper.setProps({ shown: false });
    vi.setSystemTime(Date.now() + 5 * 60_000);
    lookup.mockResolvedValue(listed() as never);
    await wrapper.setProps({ shown: true });
    await flushPromises();
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(panel(wrapper).exists()).toBe(true);
    expect(form(wrapper).exists()).toBe(false);
  });

  it('does not ask again on a quick return', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const wrapper = await mountKept();
    await wrapper.setProps({ shown: false });
    vi.setSystemTime(Date.now() + 5_000);
    await wrapper.setProps({ shown: true });
    await flushPromises();
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});

describe('Become a DRep: Update profile against a directory that is behind', () => {
  it('starts empty, and says why, when the wallet’s own history holds a newer profile than the directory shows', async () => {
    lookup.mockResolvedValue(listed(HASH_OLD) as never);
    walletStore.transactions = [confirmed(id(1), 10, [registerCert(HASH_OLD)]), confirmed(id(2), 20, [updateCert(HASH_NEW)])] as never;
    const wrapper = await mountPage();
    expect(lagNote(wrapper).exists()).toBe(true);
    await wrapper.get('[data-test="become-drep-update"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-test="become-drep-update-source"]').text()).toContain('governance.drepUpdateDirectoryBehind');
    expect((wrapper.get('[data-test="become-drep-name"] input').element as HTMLInputElement).value).toBe('');
  });

  it('starts from the directory’s profile when that is the newest there is', async () => {
    lookup.mockResolvedValue(listed(HASH_NEW) as never);
    walletStore.transactions = [confirmed(id(1), 10, [registerCert(HASH_OLD)]), confirmed(id(2), 20, [updateCert(HASH_NEW)])] as never;
    const wrapper = await mountPage();
    await wrapper.get('[data-test="become-drep-update"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-test="become-drep-update-source"]').text()).toContain('governance.drepUpdateFromCurrent');
    expect((wrapper.get('[data-test="become-drep-name"] input').element as HTMLInputElement).value).toBe('Gero');
  });
});

describe('Become a DRep: the link from My governance (?update=1)', () => {
  it('opens the update at once for a registered DRep, and takes the mark off the address', async () => {
    route.query = { update: '1' };
    lookup.mockResolvedValue(listed() as never);
    const wrapper = await mountPage();
    expect(form(wrapper).exists()).toBe(true);
    expect(wrapper.get('h1').text()).toBe('governance.drepUpdateTitle');
    expect(replace).toHaveBeenCalledWith({ query: {} });
  });

  it('opens nothing for a wallet that is not registered: the page is the registration', async () => {
    route.query = { update: '1' };
    const wrapper = await mountPage();
    expect(wrapper.get('h1').text()).toBe('navigation.becomeDRep');
    expect(wrapper.find('[data-test="become-drep-update-source"]').exists()).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });
});
