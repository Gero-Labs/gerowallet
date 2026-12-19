// The two spend screens driven as a user would, with a chain reader provided to them: the
// proposer builds, checks the sheet, signs and saves the bundle; a cosigner opens the file, signs
// and saves a signature file; the proposer adds it and submits through the reader at threshold.
// Signing runs through the real background flow (signBundleFlow.ts) on keys generated here; only
// the messaging, the password check and the stored key are stood in for. Errors and file
// results are composed in script with the English messages; template text shows its keys.
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { KeepAlive, defineComponent, h } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { walletStore } from '@/stores/walletStore';
import { networkStore } from '@/stores/networkStore';
import type { VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_IMPORT_SIGNATURES_ROUTE, GEROVAULT_SPEND_ROUTE, GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import GerovaultSpend from '@/modules/gerovault/views/GerovaultSpend.vue';
import GerovaultImportSignatures from '@/modules/gerovault/views/GerovaultImportSignatures.vue';
import { VAULT_CHAIN_READER_KEY } from './chainReader';
import { clearSpendSession, spendSession, spendSessionKey, startSpendSession } from './spendSession';
import { buildVaultSpend } from './buildSpend';
import { createUnsignedBundle } from './bundle';
import SpendApprovalSheet from './components/SpendApprovalSheet.vue';
import { spendContextOf } from './vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, testOwner, testReader, testVaultRecord, type TestOwner } from './__fixtures__/testVault';
import { vaultHardwareList } from '@/modules/gerovault/__fixtures__/vaultHardwareList';

vi.mock('@/modules/gerovault/vaultHardware', async original =>
  (await import('@/modules/gerovault/__fixtures__/vaultHardwareList')).listedVaultHardware(original));

const files = vi.hoisted(() => ({ saved: [] as { name: string; text: string }[] }));
vi.mock('./files', async (original) => ({
  ...(await original<typeof import('./files')>()),
  saveTextFile: (name: string, text: string) => files.saved.push({ name, text }),
}));

const store = vi.hoisted(() => ({ records: new Map<number, VaultRecord[]>() }));
vi.mock('@/db/vaultStore', () => ({
  vaultStore: {
    get: async (walletId: number, vaultId: string) => store.records.get(walletId)?.find(r => r.vaultId === vaultId),
    list: async (walletId: number) => store.records.get(walletId) ?? [],
  },
}));

// The page asks the background (GEROVAULT_SIGN_VAULT_BUNDLE); here the message runs the real
// background flow, with "right" as the password and the owner's generated root key as the stored one.
const keys = vi.hoisted(() => ({ rootKey: new Uint8Array() as Uint8Array }));
vi.mock('./signClient', async (original) => {
  const real = await original<typeof import('./signClient')>();
  const { signVaultBundleFlow } = await import('./signBundleFlow');
  const { walletStore: wallets } = await import('@/stores/walletStore');
  return {
    ...real,
    requestVaultWitnessFile: (input: Parameters<typeof real.requestVaultWitnessFile>[0]) => real.requestVaultWitnessFile(input, async ({ data }) => {
      try {
        const witnessFile = await signVaultBundleFlow(data as never, {
          wallet: () => wallets.loggedWallet as never,
          verifyPassword: async (password: string) => password === 'right',
          decryptRootKey: () => Uint8Array.from(keys.rootKey),
          getVault: async (walletId: number, vaultId: string) => store.records.get(walletId)?.find(r => r.vaultId === vaultId),
          acceptedVaults: async (walletId: number) => store.records.get(walletId) ?? [],
          currentSlot: () => TIP,
        });
        return { data: { success: true, witnessFile } };
      } catch (error) {
        const { code, detail } = error as { code?: string; detail?: string };
        return { data: { success: false, error: code, detail } };
      }
    }),
  };
});

enableAutoUnmount(afterEach);

const TIP = 90_000_000;
const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const blank = { render: () => null };

let owners: TestOwner[];
let records: VaultRecord[];
let reader: VaultChainReader;
let submitted: string[];

beforeAll(async () => {
  owners = [await testOwner(1), await testOwner(2), await testOwner(3)];
  records = await Promise.all(owners.map((_, i) => testVaultRecord(owners, 2, i, { name: 'Ops' })));
});

beforeEach(async () => {
  files.saved.length = 0;
  for (const walletId of [10, 11, 12]) clearSpendSession(spendSessionKey(walletId, records[0].vaultId));
  const base = (await import('./vaultSpendContext')).vaultBaseAddress('preprod', records[0].paymentScriptHash, records[0].stakeScriptHash).bech32;
  const funding = fundingTransaction([lovelaceOutput(base, 40_000_000n), lovelaceOutput(base, 30_000_000n)]);
  ({ reader, submitted } = testReader([funding]));
  networkStore.epochParams = { ...TEST_PARAMS } as never;
  networkStore.tip = { slot: TIP, time: 0, epoch: 1, epoch_slot: 0 } as never;
});

/** Opens `path` as the wallet of owner `who`. */
async function openAs(who: number, path: string): Promise<VueWrapper> {
  walletStore.loggedWallet = { id: 10 + who, network: 'Preprod', type: 'Normal', encryptionMethod: 'password', encryptedPrivateKey: 'sealed' };
  store.records.set(10 + who, [records[who]]);
  keys.rootKey = owners[who].rootKey;
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: blank },
      { path: '/vaults/:vaultId', name: GEROVAULT_VAULT_ROUTE, component: blank },
      { path: '/vaults/:vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: GerovaultSpend },
      { path: '/vaults/:vaultId/import-signatures', name: GEROVAULT_IMPORT_SIGNATURES_ROUTE, component: GerovaultImportSignatures },
    ],
  });
  await router.push(path);
  await router.isReady();
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
    attachTo: document.body,
    global: {
      plugins: [createTestVuetify(), router],
      provide: { [VAULT_CHAIN_READER_KEY as symbol]: () => reader },
      config: { globalProperties: mockGlobalProperties({ $t }) },
    },
  });
  await settle();
  return wrapper;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await flushPromises();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

async function signWith(wrapper: VueWrapper, password: string): Promise<void> {
  await wrapper.get('[data-test="sign-panel"] input[type="password"]').setValue(password);
  await wrapper.get('[data-test="sign-panel"] form').trigger('submit');
  await settle();
}

async function chooseFile(wrapper: VueWrapper, selector: string, name: string, text: string): Promise<void> {
  const input = wrapper.get(selector).element as HTMLInputElement;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([text], name, { type: 'application/json' })] });
  await wrapper.get(selector).trigger('change');
  await settle();
}

describe('sending tokens and NFTs from a vault (GV-100)', () => {
  const TOKEN = `${'cc'.repeat(28)}534e454b`;
  const NFT = `${'dd'.repeat(28)}4b657930313432`;

  async function fundWithAssets(): Promise<void> {
    const base = (await import('./vaultSpendContext')).vaultBaseAddress('preprod', records[0].paymentScriptHash, records[0].stakeScriptHash).bech32;
    const funding = fundingTransaction([
      lovelaceOutput(base, 40_000_000n, new Map([[TOKEN as never, 1_000n], [NFT as never, 1n]])),
      lovelaceOutput(base, 30_000_000n),
    ]);
    ({ reader, submitted } = testReader([funding]));
  }

  /** Clicks something the picker dialog shows (it is teleported out of the page wrapper). */
  async function clickInDialog(selector: string): Promise<void> {
    const element = document.body.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`nothing matches ${selector}`);
    element.click();
    await settle();
  }

  it('pays two recipients ADA, a token and an NFT, and the sheet shows exactly that', async () => {
    await fundWithAssets();
    const spend = await openAs(0, `/vaults/${records[0].vaultId}/spend`);

    // Recipient 1: 5 ADA and 250 of the token (its asset row never answered here, so base units).
    await spend.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await spend.get('[data-test="recipient-ada"] input').setValue('5');
    await spend.get('[data-test="recipient-add-assets"]').trigger('click');
    await settle();
    await clickInDialog('[data-test="asset-picker-token"] input');
    await clickInDialog('[data-test="asset-picker-add"]');
    await spend.get('[data-test="recipient-asset-amount"] input').setValue('250');

    // Recipient 2: the NFT alone; the minimum ADA goes with it.
    await spend.get('.gerovault-spend__add').trigger('click');
    await settle();
    const second = spend.findAll('[data-test="recipient"]')[1];
    await second.get('[data-test="recipient-address"] input').setValue(payeeAddress('b2'));
    await second.get('[data-test="recipient-add-assets"]').trigger('click');
    await settle();
    await clickInDialog('[data-test="asset-picker-view-nfts"]');
    await clickInDialog('[data-test="asset-picker-nft"]');
    await clickInDialog('[data-test="asset-picker-add"]');
    expect(spend.findAll('[data-test="recipient-asset-fixed"]')).toHaveLength(1);

    // The summary measures the proposal on a trial build a moment after the last change (GV-100).
    await new Promise(resolve => setTimeout(resolve, 800));
    await settle();
    expect(spend.get('[data-test="spend-size-text"]').text()).toMatch(/gerovault\.send\.size\.share|% of the space in one transaction/);
    expect(spend.get('[data-test="spend-summary-fee"]').text()).toContain('gerovault.spend.ada');
    expect(spend.find('[data-test="spend-size-too-big"]').exists()).toBe(false);

    await spend.get('[data-test="spend-form"] form').trigger('submit');
    await settle();
    expect(spend.find('[data-test="build-error"]').exists()).toBe(false);

    // The sheet is read from the transaction: each payment with its address and every asset.
    const outputs = spend.findAll('[data-test="sheet-output"]');
    expect(outputs).toHaveLength(2);
    const byAddress = new Map(outputs.map(o => [o.get('[data-test="chunked-address"]').attributes('aria-label'), o]));
    const first = byAddress.get(payeeAddress());
    expect(first?.get('[data-test="vault-asset-line-ada"]').text()).toContain('"amount":"5"');
    expect(first?.findAll('[data-test="vault-asset-line"]').map(line => line.text())).toEqual([expect.stringContaining('250')]);
    const nftPayment = byAddress.get(payeeAddress('b2'));
    expect(nftPayment?.findAll('[data-test="vault-asset-line"]').map(line => line.text())).toEqual([expect.stringContaining('gerovault.assets.nft')]);
  });

  it('reads the coins again when the kept-alive form is shown again, so a later deposit can be sent', async () => {
    const base = (await import('./vaultSpendContext')).vaultBaseAddress('preprod', records[0].paymentScriptHash, records[0].stakeScriptHash).bech32;
    const before = fundingTransaction([lovelaceOutput(base, 40_000_000n)]);
    const after = fundingTransaction([lovelaceOutput(base, 40_000_000n), lovelaceOutput(base, 2_000_000n, new Map([[TOKEN as never, 5n]]))], 1);
    let funding = [before];
    const live = testReader([before, after]);
    live.reader.utxos = vi.fn(async () => funding.flatMap(f => f.utxos));
    reader = live.reader;

    walletStore.loggedWallet = { id: 10, network: 'Preprod', type: 'Normal', encryptionMethod: 'password', encryptedPrivateKey: 'sealed' };
    store.records.set(10, [records[0]]);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: blank },
        { path: '/vaults/:vaultId', name: GEROVAULT_VAULT_ROUTE, component: blank },
        { path: '/vaults/:vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: GerovaultSpend },
        { path: '/vaults/:vaultId/import-signatures', name: GEROVAULT_IMPORT_SIGNATURES_ROUTE, component: blank },
      ],
    });
    await router.push(`/vaults/${records[0].vaultId}/spend`);
    await router.isReady();
    // As RouteContent.vue does: every route page inside <keep-alive>.
    const shell = defineComponent({ render: () => h(RouterView, null, { default: ({ Component }: { Component: unknown }) => h(KeepAlive, null, [Component ? h(Component as never) : null]) }) });
    const wrapper = mount(shell, {
      attachTo: document.body,
      global: {
        plugins: [createTestVuetify(), router],
        provide: { [VAULT_CHAIN_READER_KEY as symbol]: () => reader },
        config: { globalProperties: mockGlobalProperties({ $t }) },
      },
    });
    await settle();
    expect(wrapper.find('[data-test="recipient-add-assets"]').exists()).toBe(false);

    // A token arrives while the owner is elsewhere; back on the form, it can be added.
    funding = [after];
    await router.push(`/vaults/${records[0].vaultId}`);
    await settle();
    await router.push(`/vaults/${records[0].vaultId}/spend`);
    await settle();
    expect(reader.utxos).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-test="recipient-add-assets"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('refuses more than the vault holds, counted across recipients, before anything is built', async () => {
    await fundWithAssets();
    const spend = await openAs(0, `/vaults/${records[0].vaultId}/spend`);
    await spend.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await spend.get('[data-test="recipient-add-assets"]').trigger('click');
    await settle();
    await clickInDialog('[data-test="asset-picker-token"] input');
    await clickInDialog('[data-test="asset-picker-add"]');
    await spend.get('[data-test="recipient-asset-amount"] input').setValue('1001');
    await spend.get('[data-test="spend-form"] form').trigger('submit');
    await settle();
    expect(spend.get('[data-test="recipient"]').text()).toContain('The vault only holds 1,000');
    expect(reader.txCbor).not.toHaveBeenCalled();

    // Max fills what the vault holds.
    await spend.get('[data-test="recipient-asset-max"]').trigger('click');
    expect((spend.get('[data-test="recipient-asset-amount"] input').element as HTMLInputElement).value).toBe('1000');
  });
});

describe('GeroVault spend screens', () => {
  it('proposes, collects a cosigner signature by file and submits at threshold through the reader', async () => {
    // The proposer builds 25 ADA to a payee and reviews the sheet.
    const spend = await openAs(0, `/vaults/${records[0].vaultId}/spend`);
    expect(reader.utxos).toHaveBeenCalled();
    await spend.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await spend.get('[data-test="recipient-ada"] input').setValue('25');
    await spend.get('[data-test="spend-form"] form').trigger('submit');
    await settle();
    expect(reader.txCbor).toHaveBeenCalled();
    expect(spend.find('[data-test="build-error"]').exists()).toBe(false);
    const sheet = spend.get('[data-test="approval-sheet"]');
    expect(sheet.find('[data-test="sheet-proven"]').exists()).toBe(true);
    expect(sheet.text()).toContain(payeeAddress().slice(0, 5));
    expect(spend.get('[data-test="signers-progress"]').text()).toContain('"collected":0');

    // A wrong password signs nothing; the right one adds this wallet's signature.
    await signWith(spend, 'wrong');
    expect(spend.get('[data-test="sign-error"]').text()).toContain('Wrong spending password');
    await signWith(spend, 'right');
    expect(spend.get('[data-test="signers-progress"]').text()).toContain('"collected":1');
    await spend.get('[data-test="save-bundle"]').trigger('click');
    expect(files.saved).toHaveLength(1);
    expect(files.saved[0].name).toMatch(/\.gvtx\.json$/);
    const bundleText = files.saved[0].text;
    spend.unmount();

    // The proposer's spend goes on at the signatures screen; the cosigner's wallet has none of it.
    const proposerSession = spendSession(spendSessionKey(10, records[0].vaultId));
    expect(proposerSession?.collection.signatures).toHaveLength(1);

    // A cosigner opens the file on their own device, checks it and signs.
    const cosigner = await openAs(1, `/vaults/${records[1].vaultId}/import-signatures`);
    await chooseFile(cosigner, '[data-test="bundle-input"]', 'proposal.gvtx.json', bundleText);
    expect(cosigner.find('[data-test="open-error"]').exists()).toBe(false);
    expect(cosigner.get('[data-test="approval-sheet"]').find('[data-test="sheet-proven"]').exists()).toBe(true);
    await signWith(cosigner, 'right');
    await cosigner.get('[data-test="save-signature"]').trigger('click');
    const witnessText = files.saved[1].text;
    expect(files.saved[1].name).toMatch(/\.gvsig\.json$/);
    expect(cosigner.get('[data-test="submit"]').attributes('disabled')).toBeDefined();
    cosigner.unmount();

    // Back as the proposer: the signature file is added and the transaction submitted.
    const collect = await openAs(0, `/vaults/${records[0].vaultId}/import-signatures`);
    expect(collect.get('[data-test="submit"]').attributes('disabled')).toBeDefined();
    await chooseFile(collect, '[data-test="witness-input"]', 'cosigner.gvsig.json', witnessText);
    expect(collect.get('[data-test="import-results"]').text()).toContain('cosigner.gvsig.json: signature from');
    expect(collect.get('[data-test="signers-progress"]').text()).toContain('"collected":2');
    await collect.get('[data-test="submit"]').trigger('click');
    await settle();
    expect(reader.submit).toHaveBeenCalledTimes(1);
    expect(submitted).toHaveLength(1);
    expect(collect.get('[data-test="submitted"]').text()).toContain(proposerSession!.bundle.txId);
  });

  it('signs nothing while a handle on the sheet points elsewhere now and its owner has not checked it (GV-102)', async () => {
    const spend = await openAs(0, `/vaults/${records[0].vaultId}/spend`);
    await spend.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await spend.get('[data-test="recipient-ada"] input').setValue('25');
    await spend.get('[data-test="spend-form"] form').trigger('submit');
    await settle();
    const sheet = spend.findComponent(SpendApprovalSheet);

    // The sheet says a handle changed: the proposal dialog's rule holds here too.
    sheet.vm.$emit('handles-blocked', true);
    await settle();
    await signWith(spend, 'right');
    expect(spend.get('[data-test="signers-progress"]').text()).toContain('"collected":0');

    // Once the owner says they checked the address, signing goes on.
    sheet.vm.$emit('handles-blocked', false);
    await settle();
    await signWith(spend, 'right');
    expect(spend.get('[data-test="signers-progress"]').text()).toContain('"collected":1');
  });

  it('shows and signs only the transaction the session holds, when another replaces it while the screen is open', async () => {
    const context = await spendContextOf(records[0]);
    const build = async (payee: string) => createUnsignedBundle(context, await buildVaultSpend({
      context,
      utxos: await reader.utxos(context.baseAddress),
      recipients: [{ address: payee, lovelace: 5_000_000n }],
      protocolParameters: TEST_PARAMS,
      currentSlot: TIP,
    }), reader.txCbor);
    const first = await build(payeeAddress());
    const second = await build(payeeAddress('b2'));
    const key = spendSessionKey(10, records[0].vaultId);
    const addresses = (page: VueWrapper) => page.get('[data-test="approval-sheet"]').findAll('[data-test="chunked-address"]').map(a => a.text().replace(/\s+/g, ''));

    startSpendSession(key, first);
    const page = await openAs(0, `/vaults/${records[0].vaultId}/import-signatures`);
    expect(addresses(page)).toContain(payeeAddress());

    // Another transaction takes the session (a new spend or a revoke built elsewhere): the sheet follows it.
    startSpendSession(key, second);
    await settle();
    expect(addresses(page)).toContain(payeeAddress('b2'));
    expect(addresses(page)).not.toContain(payeeAddress());
    await signWith(page, 'right');
    const signed = spendSession(key);
    expect(signed?.bundle.txId).toBe(second.txId);
    expect(signed?.collection.txId).toBe(second.txId);
    expect(signed?.collection.signatures).toHaveLength(1);
  });

  it('refuses a file that is not a vault transaction', async () => {
    const collect = await openAs(0, `/vaults/${records[0].vaultId}/import-signatures`);
    await chooseFile(collect, '[data-test="bundle-input"]', 'nonsense.json', '{"type":"something else"}');
    expect(collect.get('[data-test="open-error"]').text()).toContain('not a vault transaction');
  });

  it('offers a Ledger wallet Sign on Ledger, with the script check suggested until it ran on this device', async () => {
    const spend = await openAs(0, `/vaults/${records[0].vaultId}/spend`);
    walletStore.loggedWallet = { ...walletStore.loggedWallet, type: 'Ledger' };
    await spend.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await spend.get('[data-test="recipient-ada"] input').setValue('5');
    await spend.get('[data-test="spend-form"] form').trigger('submit');
    // The build first checks the body against the Ledger (`assertOwnLedgerCanSign`), which loads ledgerjs.
    await vi.waitFor(async () => {
      await settle();
      expect(spend.find('[data-test="sign-ledger-button"]').exists()).toBe(true);
    }, { timeout: 10_000 });
    expect(spend.find('[data-test="build-error"]').exists()).toBe(false);
    expect(spend.get('[data-test="sign-ledger-button"]').text()).toContain('gerovault.ledger.sign.button');
    expect(spend.find('[data-test="sign-ledger-check-hint"]').exists()).toBe(true);
    expect(spend.find('[data-test="sign-button"]').exists()).toBe(false);
    expect(spend.find('[data-test="sign-not-yet"]').exists()).toBe(false);
  });

  it('offers a Keystone wallet Sign on Keystone (GV-108) once the Keystone is listed', async () => {
    vaultHardwareList.types = ['Ledger', 'Keystone'];
    onTestFinished(() => { vaultHardwareList.types = null; });
    const spend = await openAs(0, `/vaults/${records[0].vaultId}/spend`);
    walletStore.loggedWallet = { ...walletStore.loggedWallet, type: 'Keystone' };
    await spend.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await spend.get('[data-test="recipient-ada"] input').setValue('5');
    await spend.get('[data-test="spend-form"] form').trigger('submit');
    await vi.waitFor(async () => {
      await settle();
      expect(spend.find('[data-test="sign-keystone-button"]').exists()).toBe(true);
    }, { timeout: 10_000 });
    expect(spend.get('[data-test="sign-keystone-button"]').text()).toContain('gerovault.keystone.sign.button');
    expect(spend.find('[data-test="sign-button"]').exists()).toBe(false);
    expect(spend.find('[data-test="sign-not-yet"]').exists()).toBe(false);
  });

  it('tells a Keystone wallet that vault signing is not available in a build that does not list it', async () => {
    vaultHardwareList.types = ['Ledger'];
    onTestFinished(() => { vaultHardwareList.types = null; });
    const spend = await openAs(0, `/vaults/${records[0].vaultId}/spend`);
    walletStore.loggedWallet = { ...walletStore.loggedWallet, type: 'Keystone' };
    await spend.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await spend.get('[data-test="recipient-ada"] input').setValue('5');
    await spend.get('[data-test="spend-form"] form').trigger('submit');
    await vi.waitFor(async () => {
      await settle();
      expect(spend.find('[data-test="sign-not-yet"]').exists()).toBe(true);
    }, { timeout: 10_000 });
    expect(spend.find('[data-test="sign-keystone-button"]').exists()).toBe(false);
  });

  it('offers a Trezor wallet Sign on Trezor (GV-107)', async () => {
    const spend = await openAs(0, `/vaults/${records[0].vaultId}/spend`);
    walletStore.loggedWallet = { ...walletStore.loggedWallet, type: 'Trezor' };
    await spend.get('[data-test="recipient-address"] input').setValue(payeeAddress());
    await spend.get('[data-test="recipient-ada"] input').setValue('5');
    await spend.get('[data-test="spend-form"] form').trigger('submit');
    // The build first checks the body against the Trezor (`assertOwnLedgerCanSign`), which loads the Trezor mapping.
    await vi.waitFor(async () => {
      await settle();
      expect(spend.find('[data-test="sign-trezor-button"]').exists()).toBe(true);
    }, { timeout: 10_000 });
    expect(spend.find('[data-test="build-error"]').exists()).toBe(false);
    expect(spend.get('[data-test="sign-trezor-button"]').text()).toContain('gerovault.trezor.sign.button');
    expect(spend.find('[data-test="sign-trezor-governance"]').exists()).toBe(false);
    expect(spend.find('[data-test="sign-button"]').exists()).toBe(false);
    expect(spend.find('[data-test="sign-not-yet"]').exists()).toBe(false);
  });

  it('fills the recipient and its ADA amount from a pasted payment link, and builds nothing (#1875)', async () => {
    const spend = await openAs(0, `/vaults/${records[0].vaultId}/spend`);
    await spend.get('[data-test="recipient-address"] input').setValue(`web+cardano:${payeeAddress()}?amount=12.5&memo=inv-7`);
    await settle();
    expect(spend.get('[data-test="recipient-chosen"]').text()).toContain('Pasted address');
    expect(spend.get('[data-test="chunked-address"]').attributes('aria-label')).toBe(payeeAddress());
    expect((spend.get('[data-test="recipient-ada"] input').element as HTMLInputElement).value).toBe('12.5');
    expect(spend.get('[data-test="recipient-link-note"]').text()).toContain('paymentLink.filled');
    expect(spend.get('[data-test="recipient-link-ignored"]').text()).toContain('memo');
    // A link only fills the form: nothing is built, signed, saved or proposed until the owner presses the button.
    expect(reader.txCbor).not.toHaveBeenCalled();
    expect(spend.find('[data-test="sign-panel"]').exists()).toBe(false);
    expect(spendSession(spendSessionKey(10, records[0].vaultId))).toBeFalsy();
    expect(files.saved).toEqual([]);
  });

  it('refuses a payment link for another network, with its reason, and fills nothing', async () => {
    const spend = await openAs(0, `/vaults/${records[0].vaultId}/spend`);
    await spend.get('[data-test="recipient-address"] input').setValue('web+cardano:addr1q8l7hny7x96fadvq8cukyqkcfca5xmkrvfrrkt7hp76v3qvssm7fz9ajmtd58ksljgkyvqu6gl23hlcfgv7um5v0rn8qtnzlfk?amount=12.5');
    await settle();
    expect(spend.get('[data-test="recipient"]').text()).toContain('This payment link is for another network.');
    expect(spend.find('[data-test="recipient-chosen"]').exists()).toBe(false);
    expect((spend.get('[data-test="recipient-ada"] input').element as HTMLInputElement).value).toBe('');
  });

  it('shows a form error for an address on another network', async () => {
    const spend = await openAs(0, `/vaults/${records[0].vaultId}/spend`);
    await spend.get('[data-test="recipient-address"] input').setValue('addr1vxs6pcvhlmf0wjgcuy0slzyrywl7wqv6nsytu3wu6h9vr0q4cxgrh');
    await spend.get('[data-test="recipient-ada"] input').setValue('5');
    await spend.get('[data-test="spend-form"] form').trigger('submit');
    await settle();
    // The recipient field refuses it as soon as it is entered (GV-99), and the form builds nothing.
    expect(spend.get('[data-test="recipient"]').text()).toContain('This is not a Cardano address the vault can pay.');
    expect(reader.txCbor).not.toHaveBeenCalled();
  });
});
