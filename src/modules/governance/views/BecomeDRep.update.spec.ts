// Become a DRep, for a DRep that is already registered from this wallet's own key: "Update profile"
// runs the three steps again and ends in an `update_drep_cert` (a new anchor, no deposit). What is
// asserted: when the update is offered, what the form starts from, which builder is asked and with
// which anchor, what the review says, and that a build made for an earlier anchor is never signed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { ref } from 'vue';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import blockchainApi from '@/api/blockchain-api';
import { nexusTxApi } from '@/api/nexus-tx-api';
import { WalletType } from '@/models/types';
import { networkStore } from '@/stores/networkStore';
import { walletStore } from '@/stores/walletStore';
import { anchorHashOfBytes, encodeCip119 } from '@/shared/utils/cip119';
import us from '@/plugins/i18n/us';
import { resetOwnDRepForTests } from '@/modules/governance/composables/useOwnDRep';

const DREP_ID = 'drep1ytestkeyhashtestkeyhashtestkeyhashtestkeyhashtestkey';
const DREP_HASH = 'ab'.repeat(28);
/** SHA-256 of the three bytes "abc": the published test vector. */
const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const keyCred = (c: string) => ({ type: Cardano.CredentialType.KeyHash, hash: c.repeat(56) as Cardano.Credential['hash'] });
const address = (pay: string, stake: string): string =>
  Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Testnet, keyCred(pay), keyCred(stake)).toAddress().toBech32();
const OWN = address('a', 'b');
const PUBLISHED_ADDRESS = address('c', 'd');
const TX = '9'.repeat(64);
const FEE = 171_000n;

/** A registered DRep's directory row, as gero-backend's `/api/dreps/{id}` carries the profile. */
const published = (body: Record<string, unknown> | null = {
  givenName: 'GeroWallet',
  objectives: 'Fund what builds Cardano.',
  motivations: { '@value': 'We are builders.' },
  qualifications: 'We ship a wallet.',
  paymentAddress: PUBLISHED_ADDRESS,
  image: { '@type': 'ImageObject', contentUrl: 'https://gerowallet.io/logo.png', sha256: ABC_SHA256 },
  references: [
    { '@type': 'Link', label: 'Website', uri: 'https://gerowallet.io' },
    { '@type': 'Identity', label: 'X', uri: 'https://x.com/GeroWallet' },
  ],
}) => ({
  registered: true,
  drep_id: DREP_ID,
  url: 'https://gerowallet.io/drep.jsonld',
  metadata: body ? { meta_json: { body } } : null,
});

vi.mock('vue-router', async importOriginal => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ params: {}, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

// The signing composable, reduced to the contract the screen relies on: the transaction it is
// given, and `beforeSign`, which it asks before every signature and obeys.
type SigningOptions = {
  tx: { value: Cardano.Tx | undefined };
  successMessageKey: string;
  onSuccess?: (txId: string) => void;
  beforeSign?: (tx: Cardano.Tx) => Promise<string | null>;
};
const signing = vi.hoisted(() => ({ options: null as unknown, signed: [] as unknown[], refused: [] as string[] }));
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
      handleSign: async () => {
        const tx = given.tx.value;
        if (!tx) return;
        const refusal = await given.beforeSign?.(tx);
        if (refusal) signing.refused.push(refusal);
        else signing.signed.push(tx);
      },
    };
  },
}));

import BecomeDRep from './BecomeDRep.vue';

enableAutoUnmount(afterEach);

// The template's `$t` is this stand-in, so what the template prints is the key. What the script
// builds goes through the real translator, so that is compared with the English text.
const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const english = (key: string): string => (us as Record<string, string>)[key];

/** Real transaction CBOR carrying one certificate, as Nexus returns it. */
function builtWith(certificate: Record<string, unknown>): { tx_cbor: string; tx_hash: string } {
  const core = {
    id: TX,
    body: {
      inputs: [{ txId: TX, index: 0 }],
      outputs: [{ address: OWN as Cardano.PaymentAddress, value: { coins: 99_829_000n } }],
      fee: FEE,
      certificates: [certificate],
    },
    witness: { signatures: new Map() },
  } as unknown as Cardano.Tx;
  return { tx_cbor: Serialization.Transaction.fromCore(core).toCbor(), tx_hash: TX };
}
const updateOf = (anchor: { url: string; dataHash: string }) =>
  builtWith({ __typename: Cardano.CertificateType.UpdateDelegateRepresentative, dRepCredential: keyCred('a'), anchor });

let lookup: ReturnType<typeof vi.spyOn>;
let buildUpdate: ReturnType<typeof vi.spyOn>;
let buildRegistration: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetOwnDRepForTests();
  signing.options = null;
  signing.signed = [];
  signing.refused = [];
  walletStore.loggedWallet = { id: 7, chain: 'Cardano', network: 'Preprod', type: WalletType.Normal } as never;
  walletStore.keys = { drep129: [{ cred: DREP_HASH, address: DREP_ID }], payment: [{ address: OWN }] } as never;
  walletStore.utxos = [] as never;
  walletStore.transactions = [] as never;
  networkStore.epochParams = { dRepDeposit: 500_000_000 } as never;
  lookup = vi.spyOn(blockchainApi, 'getDRepById').mockResolvedValue(published() as never);
  buildUpdate = vi.spyOn(nexusTxApi, 'buildDRepUpdateTx').mockImplementation(async (request) =>
    updateOf({ url: request.anchorUrl, dataHash: request.anchorDataHash }));
  buildRegistration = vi.spyOn(nexusTxApi, 'buildDRepRegistrationTx').mockImplementation(async (request) =>
    builtWith({
      __typename: Cardano.CertificateType.RegisterDelegateRepresentative, dRepCredential: keyCred('a'), deposit: 500_000_000n,
      anchor: { url: request.anchorUrl, dataHash: request.anchorDataHash },
    }));
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function mountPage(): Promise<VueWrapper> {
  const wrapper = mount(BecomeDRep, {
    global: {
      plugins: [createTestVuetify()],
      config: { globalProperties: mockGlobalProperties({ $t }) },
      stubs: {
        KeystoneSignDialog: true,
        TransactionAuthSection: {
          name: 'TransactionAuthSection',
          props: ['submitText'],
          emits: ['submit'],
          template: '<button data-test="wallet-auth" @click="$emit(\'submit\')">{{ submitText }}</button>',
        },
      },
    },
  });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

const updateButton = (wrapper: VueWrapper) => wrapper.find('[data-test="become-drep-update"]');
const continueButton = (wrapper: VueWrapper) => wrapper.get('.become-drep__footer .g-btn--primary');
const valueOf = (wrapper: VueWrapper, hook: string, tag = 'input'): string =>
  (wrapper.get(`[data-test="${hook}"] ${tag}`).element as HTMLInputElement).value;
const TEXTAREA = 'textarea:not(.v-textarea__sizer)';

async function startUpdate(wrapper: VueWrapper): Promise<void> {
  await updateButton(wrapper).trigger('click');
  await flushPromises();
}

/** The document step 2 hands over for hosting: the exact text its copy button carries. */
function hostedText(wrapper: VueWrapper): string {
  const text = wrapper
    .findAllComponents({ name: 'CopyButton' })
    .map(button => String(button.props('value') ?? ''))
    .find(value => value.startsWith('{'));
  expect(text).toBeDefined();
  return text!;
}
const hashOf = (text: string): string => anchorHashOfBytes(encodeCip119(text));

/** Step 2 as its owner does it: the link, the hosted file handed back, the three boxes. */
async function hostAndVerify(wrapper: VueWrapper, url: string): Promise<string> {
  const text = hostedText(wrapper);
  await wrapper.get('[data-test="become-drep-anchor-url"] input').setValue(url);
  const input = wrapper.get('[data-test="become-drep-verify-input"]');
  Object.defineProperty(input.element, 'files', { value: [new File([text], 'drep-metadata.jsonld')], configurable: true });
  await input.trigger('change');
  for (let i = 0; i < 4; i++) await flushPromises();
  for (const box of wrapper.findAll('[data-test="become-drep-acks"] input[type="checkbox"]')) await box.setValue(true);
  return hashOf(text);
}

/** From the registered panel to a built review: returns the anchor hash that was built for. */
async function toReview(wrapper: VueWrapper, url = 'https://gerowallet.io/drep-2.jsonld'): Promise<string> {
  await continueButton(wrapper).trigger('click');
  await flushPromises();
  const hash = await hostAndVerify(wrapper, url);
  await continueButton(wrapper).trigger('click');
  await flushPromises();
  await flushPromises();
  return hash;
}

describe('Become a DRep: Update profile is offered only to a registered DRep', () => {
  it('is on the registered panel, beside Retire, with no steps until it is chosen', async () => {
    const wrapper = await mountPage();
    expect(wrapper.find('.become-drep__registered').exists()).toBe(true);
    expect(updateButton(wrapper).attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-test="become-drep-retire"]').exists()).toBe(true);
    expect(wrapper.find('.become-drep__steps').exists()).toBe(false);
  });

  it.each([
    ['never registered', null],
    ['retired', { registered: false, drep_id: DREP_ID }],
  ])('is not offered to a DRep that is %s: that one gets the registration', async (_, record) => {
    lookup.mockResolvedValue(record as never);
    const wrapper = await mountPage();
    expect(updateButton(wrapper).exists()).toBe(false);
    expect(wrapper.find('.become-drep__steps').exists()).toBe(true);
    expect(wrapper.text()).toContain('navigation.becomeDRep');
    expect(wrapper.text()).not.toContain('governance.drepUpdateTitle');
  });

  it('is not offered while the registration could not be read', async () => {
    lookup.mockRejectedValue(new Error('offline'));
    const wrapper = await mountPage();
    expect(updateButton(wrapper).exists()).toBe(false);
    expect(wrapper.find('.become-drep__steps').exists()).toBe(false);
  });

  it('returns to the registered panel on Back from the first step, with nothing built', async () => {
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    expect(wrapper.find('.become-drep__steps').exists()).toBe(true);
    await wrapper.get('[data-test="become-drep-back"]').trigger('click');
    expect(wrapper.find('.become-drep__registered').exists()).toBe(true);
    expect(wrapper.find('.become-drep__steps').exists()).toBe(false);
    expect(buildUpdate).not.toHaveBeenCalled();
  });
});

describe('Become a DRep: what the update form starts from', () => {
  it('is the profile the directory holds, picture and links included, and says where it came from', async () => {
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    expect(wrapper.text()).toContain('governance.drepUpdateTitle');
    expect(wrapper.get('[data-test="become-drep-update-source"]').text()).toContain('governance.drepUpdateFromCurrent');
    expect(wrapper.find('[data-test="become-drep-update-not-carried"]').exists()).toBe(false);

    expect(valueOf(wrapper, 'become-drep-name')).toBe('GeroWallet');
    expect(valueOf(wrapper, 'become-drep-objectives', TEXTAREA)).toBe('Fund what builds Cardano.');
    expect(valueOf(wrapper, 'become-drep-motivations', TEXTAREA)).toBe('We are builders.');
    expect(valueOf(wrapper, 'become-drep-qualifications', TEXTAREA)).toBe('We ship a wallet.');
    expect(valueOf(wrapper, 'become-drep-image-url')).toBe('https://gerowallet.io/logo.png');
    expect(wrapper.get('[data-test="become-drep-image-carried"]').text()).toContain('governance.drepImageFromCurrent');
    expect(wrapper.findAll('[data-test="become-drep-link-row"]')).toHaveLength(2);

    // Untouched, it publishes the same profile again: nothing is lost by opening the form.
    await continueButton(wrapper).trigger('click');
    await flushPromises();
    expect(JSON.parse(hostedText(wrapper)).body).toEqual({
      givenName: 'GeroWallet',
      image: { '@type': 'ImageObject', contentUrl: 'https://gerowallet.io/logo.png', sha256: ABC_SHA256 },
      motivations: 'We are builders.',
      objectives: 'Fund what builds Cardano.',
      paymentAddress: PUBLISHED_ADDRESS,
      qualifications: 'We ship a wallet.',
      references: [
        { '@type': 'Link', label: 'Website', uri: 'https://gerowallet.io' },
        { '@type': 'Identity', label: 'X', uri: 'https://x.com/GeroWallet' },
      ],
    });
  });

  it('asks for the picture file again once the picture link is changed: the old fingerprint is for the old link', async () => {
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    expect(continueButton(wrapper).attributes('disabled')).toBeUndefined();
    await wrapper.get('[data-test="become-drep-image-url"] input').setValue('https://gerowallet.io/logo-2.png');
    await flushPromises();
    expect(wrapper.find('[data-test="become-drep-image-carried"]').exists()).toBe(false);
    expect(continueButton(wrapper).attributes('disabled')).toBeDefined();
    expect(wrapper.find('.become-drep__blocked').text()).toContain(english('governance.drepBlockedPicture'));
    // Typing the old link back does not bring the fingerprint back: only the file does.
    await wrapper.get('[data-test="become-drep-image-url"] input').setValue('https://gerowallet.io/logo.png');
    await flushPromises();
    expect(continueButton(wrapper).attributes('disabled')).toBeDefined();
  });

  it('never carries the link to the hosted file over: the new file is another file', async () => {
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    await continueButton(wrapper).trigger('click');
    await flushPromises();
    expect(valueOf(wrapper, 'become-drep-anchor-url')).toBe('');
    expect(continueButton(wrapper).attributes('disabled')).toBeDefined();
  });

  it('starts empty, and says so, when the directory has no document for this DRep', async () => {
    lookup.mockResolvedValue(published(null) as never);
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    expect(wrapper.get('[data-test="become-drep-update-source"]').text()).toContain('governance.drepUpdateStartsEmpty');
    expect(valueOf(wrapper, 'become-drep-name')).toBe('');
    expect(continueButton(wrapper).attributes('disabled')).toBeDefined();
  });

  it('names what the published profile holds that this form cannot publish again', async () => {
    lookup.mockResolvedValue(published({ givenName: 'GeroWallet', doNotList: true, image: { contentUrl: 'data:image/png;base64,AAAA' } }) as never);
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    const note = wrapper.get('[data-test="become-drep-update-not-carried"]').text();
    expect(note).toContain('governance.drepUpdateNotCarried');
    expect(note).toContain('doNotList, image');
    expect(valueOf(wrapper, 'become-drep-image-url')).toBe('');
  });

  it('flags a carried-over payment address that is not this wallet’s own, until it is replaced', async () => {
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    expect(wrapper.get('[data-test="become-drep-update-address-note"]').text()).toContain('governance.drepUpdateAddressNotOwn');
    await wrapper.get('.become-drep__own .g-btn').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="become-drep-update-address-note"]').exists()).toBe(false);
  });
});

describe('Become a DRep: the update that is built, reviewed and signed', () => {
  it('asks the update builder, never the registration builder, with the anchor of the edited profile', async () => {
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    await continueButton(wrapper).trigger('click');
    await flushPromises();
    const before = hashOf(hostedText(wrapper));

    // Back to the profile, one edit: the document, and with it the anchor, is another one.
    await wrapper.get('[data-test="become-drep-back"]').trigger('click');
    await wrapper.get(`[data-test="become-drep-objectives"] ${TEXTAREA}`).setValue('Fund what builds Cardano, and say why.');
    const hash = await toReview(wrapper);
    expect(hash).not.toBe(before);

    expect(buildRegistration).not.toHaveBeenCalled();
    expect(buildUpdate).toHaveBeenCalledTimes(1);
    expect(buildUpdate.mock.calls[0][0]).toMatchObject({
      drepCredentialHash: DREP_HASH,
      changeAddress: OWN,
      anchorUrl: 'https://gerowallet.io/drep-2.jsonld',
      anchorDataHash: hash,
    });
    expect(buildUpdate.mock.calls[0][0]).not.toHaveProperty('deregister');
    expect(buildUpdate.mock.calls[0][1]).toBe('Preprod');
  });

  it('reviews it as an update: named as one, no deposit, both halves of the anchor, the signed fee', async () => {
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    const hash = await toReview(wrapper);

    const certificate = wrapper.get('[data-test="become-drep-review-certificate"]').text();
    expect(certificate).toContain('governance.drepUpdateCertificateName');
    expect(certificate).toContain('update_drep_cert');
    expect(wrapper.text()).not.toContain('reg_drep_cert');
    expect(wrapper.get('[data-test="become-drep-review-deposit"]').text()).toContain('governance.drepUpdateNoDepositTaken');
    expect(wrapper.get('[data-test="become-drep-review-url"]').text()).toContain('https://gerowallet.io/drep-2.jsonld');
    expect(wrapper.get('[data-test="become-drep-review-hash"]').text()).toContain(hash);
    // The fee of the transaction that is signed (0.171 ADA), not a figure reported beside it.
    expect(wrapper.text()).toContain('0.171');
    expect(wrapper.get('[data-test="wallet-auth"]').text()).toBe('governance.drepUpdateSign');
    expect(options().successMessageKey).toBe('governance.drepUpdateTxSubmitted');

    await wrapper.get('[data-test="wallet-auth"]').trigger('click');
    await flushPromises();
    expect(signing.refused).toEqual([]);
    expect(signing.signed).toHaveLength(1);
    const [signed] = signing.signed as Cardano.Tx[];
    expect(signed.body.certificates).toEqual([
      expect.objectContaining({
        __typename: Cardano.CertificateType.UpdateDelegateRepresentative,
        anchor: expect.objectContaining({ url: 'https://gerowallet.io/drep-2.jsonld', dataHash: hash }),
      }),
    ]);
  });

  it('drops the build when the link changes, and builds again for the new one', async () => {
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    await toReview(wrapper);
    expect(options().tx.value).toBeDefined();

    await wrapper.get('[data-test="become-drep-back"]').trigger('click');
    await wrapper.get('[data-test="become-drep-anchor-url"] input').setValue('https://gerowallet.io/drep-3.jsonld');
    await flushPromises();
    expect(options().tx.value).toBeUndefined();

    await continueButton(wrapper).trigger('click');
    await flushPromises();
    await flushPromises();
    expect(buildUpdate).toHaveBeenCalledTimes(2);
    expect(buildUpdate.mock.calls[1][0]).toMatchObject({ anchorUrl: 'https://gerowallet.io/drep-3.jsonld' });
    expect(wrapper.get('[data-test="become-drep-review-url"]').text()).toContain('https://gerowallet.io/drep-3.jsonld');
  });

  it('never signs a build that arrives after the anchor moved on', async () => {
    // Nexus answers late: the owner has gone back and pasted another link by the time it does.
    let answer!: (built: { tx_cbor: string; tx_hash: string }) => void;
    buildUpdate.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    const hash = await toReview(wrapper, 'https://gerowallet.io/drep-old.jsonld');
    expect(options().tx.value).toBeUndefined();

    await wrapper.get('[data-test="become-drep-back"]').trigger('click');
    await wrapper.get('[data-test="become-drep-anchor-url"] input').setValue('https://gerowallet.io/drep-new.jsonld');
    answer(updateOf({ url: 'https://gerowallet.io/drep-old.jsonld', dataHash: hash }));
    await flushPromises();
    await flushPromises();

    // The late transaction is held, but it is for the old link: not shown, and refused at the signature.
    expect(options().tx.value).toBeDefined();
    expect(wrapper.find('[data-test="wallet-auth"]').exists()).toBe(false);
    expect(await options().beforeSign?.(options().tx.value!)).toBe(english('governance.noTransactionToSign'));

    // Moving on builds for the link the form holds now, and that one signs.
    await continueButton(wrapper).trigger('click');
    await flushPromises();
    await flushPromises();
    expect(buildUpdate.mock.calls.at(-1)![0]).toMatchObject({ anchorUrl: 'https://gerowallet.io/drep-new.jsonld' });
    await wrapper.get('[data-test="wallet-auth"]').trigger('click');
    await flushPromises();
    expect(signing.refused).toEqual([]);
    expect((signing.signed as Cardano.Tx[])[0].body.certificates?.[0]).toMatchObject({
      anchor: { url: 'https://gerowallet.io/drep-new.jsonld' },
    });
  });

  it('shows a refused build as an error, with nothing to sign', async () => {
    buildUpdate.mockRejectedValue(new Error('The built transaction is not what was asked for'));
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    await toReview(wrapper);
    expect(wrapper.find('[data-test="wallet-auth"]').exists()).toBe(false);
    expect(options().tx.value).toBeUndefined();
    expect(wrapper.text()).toContain('The built transaction is not what was asked for');
  });
});

describe('Become a DRep: after the update is submitted', () => {
  it('returns to the registered panel, says the update is on its way, and starts the next one from what was published', async () => {
    const wrapper = await mountPage();
    await startUpdate(wrapper);
    await wrapper.get('[data-test="become-drep-name"] input').setValue('Gero');
    await toReview(wrapper);
    options().onSuccess?.(TX);
    await flushPromises();

    expect(wrapper.find('.become-drep__registered').exists()).toBe(true);
    expect(wrapper.find('.become-drep__syncing').exists()).toBe(false);
    expect(wrapper.get('[data-test="become-drep-update-pending"]').text()).toContain('governance.drepUpdatePending');
    expect(options().tx.value).toBeUndefined();

    // The directory still holds the profile from before; this session knows better.
    await startUpdate(wrapper);
    expect(valueOf(wrapper, 'become-drep-name')).toBe('Gero');
  });

  it('holds the next update back while one is waiting for a block, and keeps the registered panel', async () => {
    walletStore.transactions = [{
      id: TX, pending: true,
      body: { inputs: [], outputs: [], fee: '0', certificates: [{ __typename: Cardano.CertificateType.UpdateDelegateRepresentative }] },
    }] as never;
    const wrapper = await mountPage();
    expect(wrapper.find('.become-drep__registered').exists()).toBe(true);
    expect(wrapper.find('.become-drep__syncing').exists()).toBe(false);
    expect(updateButton(wrapper).attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-test="become-drep-update-pending"]').exists()).toBe(true);

    walletStore.transactions = [] as never;
    await flushPromises();
    expect(updateButton(wrapper).attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-test="become-drep-update-pending"]').exists()).toBe(false);
  });

  it('still shows a pending registration as syncing', async () => {
    walletStore.transactions = [{
      id: TX, pending: true,
      body: { inputs: [], outputs: [], fee: '0', certificates: [{ __typename: Cardano.CertificateType.RegisterDelegateRepresentative }] },
    }] as never;
    const wrapper = await mountPage();
    expect(wrapper.find('.become-drep__syncing').exists()).toBe(true);
    expect(wrapper.find('.become-drep__registered').exists()).toBe(false);
  });
});

describe('Become a DRep: a Trezor cannot sign a DRep certificate', () => {
  it('refuses the update on the registered panel, with the reason, before anything is built', async () => {
    walletStore.loggedWallet = { id: 7, chain: 'Cardano', network: 'Preprod', type: WalletType.Trezor } as never;
    const wrapper = await mountPage();
    expect(updateButton(wrapper).attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-test="become-drep-update-refused"]').text()).toBe(english('governance.drepUpdateTrezor'));
    await startUpdate(wrapper);
    expect(wrapper.find('.become-drep__steps').exists()).toBe(false);
    expect(buildUpdate).not.toHaveBeenCalled();
  });

  it.each([WalletType.Ledger, WalletType.Keystone])('offers it to a %s wallet, which signs the certificate with its DRep key', async (type) => {
    walletStore.loggedWallet = { id: 7, chain: 'Cardano', network: 'Preprod', type } as never;
    const wrapper = await mountPage();
    expect(updateButton(wrapper).attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-test="become-drep-update-refused"]').exists()).toBe(false);
  });
});

describe('Become a DRep: a registration is unchanged', () => {
  it('still asks the registration builder and reviews a registration with its deposit', async () => {
    lookup.mockResolvedValue(null as never);
    const wrapper = await mountPage();
    await wrapper.get('[data-test="become-drep-name"] input').setValue('GeroWallet');
    await wrapper.get(`[data-test="become-drep-objectives"] ${TEXTAREA}`).setValue('Fund what builds Cardano.');
    await wrapper.get(`[data-test="become-drep-motivations"] ${TEXTAREA}`).setValue('We are builders.');
    await wrapper.get(`[data-test="become-drep-qualifications"] ${TEXTAREA}`).setValue('We ship a wallet.');
    expect(wrapper.find('[data-test="become-drep-update-source"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="become-drep-back"]').exists()).toBe(false);
    const hash = await toReview(wrapper, 'https://gerowallet.io/drep.jsonld');

    expect(buildUpdate).not.toHaveBeenCalled();
    expect(buildRegistration.mock.calls[0][0]).toMatchObject({
      anchorUrl: 'https://gerowallet.io/drep.jsonld', anchorDataHash: hash, deregister: false,
    });
    expect(wrapper.text()).toContain('reg_drep_cert');
    expect(wrapper.find('[data-test="become-drep-review-certificate"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="wallet-auth"]').text()).toBe('governance.signAndRegister');
    expect(options().successMessageKey).toBe('governance.drepRegistrationTxSubmitted');
  });
});
