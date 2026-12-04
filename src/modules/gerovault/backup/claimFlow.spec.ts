// The claim end to end without any Gero service (GV-71): the Koios reader taking only UTxO references
// from the provider and every output from its proven creating transaction, the claim's state machine
// (nothing before the date, prepare, sign here, other holders' files, send in order with the staking
// ended last), and the countdown card offering a backup holder the claim instead of Renew.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { backupPathOpensAtMs } from '@/shared/gerovault';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { backupSpendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { fundingTransaction, lovelaceOutput, payeeAddress, testOwner, testVaultRecord, type FundingTx, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { ownerWitnessFile } from '@/modules/gerovault/governance/__fixtures__/govFixture';
import { vaultFacts } from '@/modules/gerovault/detail/vaultFacts';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { KOIOS_BASES, createKoiosChainReader, type IndependentChainReader } from '@/modules/gerovault/chain/koiosChainReader';
import { useBackupClaim } from './useBackupClaim';
import { needsBackupReminder, vaultBackupStatus } from './backupCountdown';
import VaultBackupCountdown from './VaultBackupCountdown.vue';
import VaultBackupClaimDialog from './VaultBackupClaimDialog.vue';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { afterEach } from 'vitest';

const AFTER = 140_000_000;
const AFTER_MS = backupPathOpensAtMs('preprod', AFTER) as number;
let owners: TestOwner[];
let holders: TestOwner[];
let record1: VaultRecord;
let record2: VaultRecord;
let holder: VaultSpendContext;
let funding: FundingTx;

beforeAll(async () => {
  owners = await Promise.all([1, 2].map(testOwner));
  holders = await Promise.all([3, 4].map(testOwner));
  record1 = await testVaultRecord(owners, 2, owners.length, { backup: { holders, threshold: 1, afterSlot: AFTER }, status: 'candidate', name: 'Ops treasury' });
  record2 = await testVaultRecord(owners, 2, owners.length, { backup: { holders, threshold: 2, afterSlot: AFTER }, status: 'candidate' });
  holder = await backupSpendContextOf(record1);
  funding = fundingTransaction([lovelaceOutput(holder.baseAddress, 30_000_000n), lovelaceOutput(holder.baseAddress, 12_000_000n), lovelaceOutput(payeeAddress(), 5_000_000n)]);
});

/** A fake Koios: one funding transaction, the vault's stake as given. */
function fakeKoios(address: string, fundingTx: FundingTx, stake: { status: string; rewards_available: string; deposit: string }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const submitted: Uint8Array[] = [];
  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const path = url.slice(KOIOS_BASES.preprod.length);
    if (path.startsWith('/address_utxos')) {
      return ok(fundingTx.utxos.map(([i, o]) => ({ tx_hash: String(i.txId), tx_index: i.index, address: o.address, is_spent: false }))
        .filter(r => r.address === address).concat([{ tx_hash: 'ff'.repeat(32), tx_index: 0, address, is_spent: true }]));
    }
    if (path === '/tx_cbor') return ok([{ tx_hash: fundingTx.id, cbor: fundingTx.cbor }]);
    if (path === '/account_info') return ok([{ status: stake.status, rewards_available: stake.rewards_available, deposit: stake.deposit }]);
    if (path === '/tip') return ok([{ epoch_no: 328 }]);
    if (path.startsWith('/epoch_params')) return ok([{ min_fee_a: 44, min_fee_b: 155381, coins_per_utxo_size: '4310', max_tx_size: 16384, max_val_size: 5000, price_mem: 0.0577, price_step: 0.0000721, min_fee_ref_script_cost_per_byte: 15 }]);
    if (path === '/submittx') {
      submitted.push(init.body as Uint8Array);
      const { Serialization } = await import('@cardano-sdk/core');
      return ok(Serialization.Transaction.fromCbor(Serialization.TxCBOR(Buffer.from(init.body as Uint8Array).toString('hex'))).body().hash());
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => 'no' };
  });
  return { reader: createKoiosChainReader('preprod', fetchImpl), calls, submitted };
}

describe('the independent reader', () => {
  it('takes only references from Koios: each output comes from its creating transaction, spent rows dropped, no credential sent', async () => {
    const { reader, calls } = fakeKoios(holder.baseAddress, funding, { status: 'registered', rewards_available: '5000000', deposit: '2000000' });
    const utxos = await reader.utxos(holder.baseAddress);
    expect(utxos.map(([i, o]) => [i.index, o.value.coins])).toEqual([[0, 30_000_000n], [1, 12_000_000n]]);
    expect(await reader.account('stake_test1x')).toEqual({ registered: true, rewardsLovelace: 5_000_000n, depositLovelace: 2_000_000n });
    expect(await reader.protocolParameters()).toMatchObject({ minFeeCoefficient: 44, coinsPerUtxoByte: 4310, maxTxSize: 16384 });
    expect(calls.every(c => c.url.startsWith(KOIOS_BASES.preprod) && c.init.credentials === 'omit')).toBe(true);
    expect(reader.provider).toBe('preprod.koios.rest');
  });

  it('refuses a creating transaction that is not the one named', async () => {
    const other = fundingTransaction([lovelaceOutput(holder.baseAddress, 9_000_000n)], 7);
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => '' });
    // Koios hands another transaction's bytes under the funding transaction's id.
    const lying = createKoiosChainReader('preprod', async url => (url.includes('/address_utxos')
      ? ok([{ tx_hash: funding.id, tx_index: 0, address: holder.baseAddress, is_spent: false }])
      : ok([{ tx_hash: funding.id, cbor: other.cbor }])));
    await expect(lying.utxos(holder.baseAddress)).rejects.toMatchObject({ code: 'OTHER_TX' });
  });
});

describe('the claim, step by step', () => {
  const NOW = AFTER_MS + 3_600_000;

  function start(record: VaultRecord, reader: IndependentChainReader, signer = holders[0], now = NOW) {
    const sign = vi.fn(async (input: { bundle: Parameters<typeof ownerWitnessFile>[2] }) => ownerWitnessFile(signer, holder, input.bundle));
    const claim = useBackupClaim({ record, walletId: 9, reader, sign: sign as never, ownAddress: payeeAddress(), now: () => now });
    return { claim, sign };
  }

  it('reads nothing and offers nothing to sign before the date', async () => {
    const { reader, calls } = fakeKoios(holder.baseAddress, funding, { status: 'registered', rewards_available: '0', deposit: '2000000' });
    const { claim } = start(record1, reader, holders[0], AFTER_MS - 1000);
    await claim.load();
    expect(claim.phase.value).toBe('before');
    expect(calls).toHaveLength(0);
  });

  it('prepares, signs here, and sends every transaction in order, the staking ended in the last one', async () => {
    const { reader, submitted } = fakeKoios(holder.baseAddress, funding, { status: 'registered', rewards_available: '5000000', deposit: '2000000' });
    const { claim, sign } = start(record1, reader);
    await claim.load();
    expect(claim.phase.value).toBe('ready');
    expect(claim.holdings.value).toMatchObject({ lovelace: 42_000_000n, utxoCount: 2, stake: { registered: true } });
    await claim.prepare();
    expect(claim.phase.value).toBe('planned');
    expect(claim.validFrom.value).toBeGreaterThanOrEqual(AFTER);
    expect(claim.batches.value.at(-1)?.endsStaking).toBe(true);
    await claim.signHere('right');
    expect(sign).toHaveBeenCalledTimes(claim.batches.value.length);
    expect(claim.complete.value).toBe(true);
    await claim.submitAll();
    expect(claim.phase.value).toBe('done');
    expect(submitted).toHaveLength(claim.batches.value.length);
    expect(claim.submitted.value).toEqual(claim.batches.value.map(b => b.bundle.txId));
  });

  it('refuses the vault itself as the destination and stays ready', async () => {
    const { reader } = fakeKoios(holder.baseAddress, funding, { status: 'not registered', rewards_available: '0', deposit: '0' });
    const { claim } = start(record1, reader);
    await claim.load();
    claim.destination.value = holder.baseAddress;
    await claim.prepare();
    expect(claim.phase.value).toBe('ready');
    expect(claim.error.value?.code).toBe('destination');
  });

  it('with two backup holders needed: exports the bundle and takes the other holder’s file, never an owner’s', async () => {
    const two = await backupSpendContextOf(record2);
    const fundTwo = fundingTransaction([lovelaceOutput(two.baseAddress, 30_000_000n)], 3);
    const { reader } = fakeKoios(two.baseAddress, fundTwo, { status: 'not registered', rewards_available: '0', deposit: '0' });
    const sign = vi.fn(async (input: { bundle: Parameters<typeof ownerWitnessFile>[2] }) => ownerWitnessFile(holders[0], two, input.bundle));
    const claim = useBackupClaim({ record: record2, walletId: 9, reader, sign: sign as never, ownAddress: payeeAddress(), now: () => NOW });
    await claim.load();
    await claim.prepare();
    await claim.signHere('right');
    expect(claim.complete.value).toBe(false);
    expect(claim.exportBundle(0)?.name).toMatch(/\.gvtx\.json$/);
    const bundle = claim.batches.value[0].bundle;
    expect(await claim.importWitness(JSON.stringify(ownerWitnessFile(owners[0], two, bundle)))).toBe(false);
    expect(await claim.importWitness(JSON.stringify(ownerWitnessFile(holders[1], two, bundle)))).toBe(true);
    expect(claim.complete.value).toBe(true);
  });

  it('with two backup holders needed: the second holder opens the first one’s claim file on its own device, signs it, and the first holder sends it', async () => {
    const recordB = await testVaultRecord(owners, 2, owners.length + 1, { backup: { holders, threshold: 2, afterSlot: AFTER }, status: 'candidate' });
    const two = await backupSpendContextOf(record2);
    const fundTwo = fundingTransaction([lovelaceOutput(two.baseAddress, 30_000_000n)], 3);
    // Holder A builds the claim and signs it.
    const a = fakeKoios(two.baseAddress, fundTwo, { status: 'registered', rewards_available: '1000000', deposit: '2000000' });
    const signA = vi.fn(async (input: { bundle: Parameters<typeof ownerWitnessFile>[2] }) => ownerWitnessFile(holders[0], two, input.bundle));
    const claimA = useBackupClaim({ record: record2, walletId: 9, reader: a.reader, sign: signA as never, ownAddress: payeeAddress(), now: () => NOW });
    await claimA.load();
    await claimA.prepare();
    await claimA.signHere('right');
    const files = claimA.batches.value.map((_, i) => claimA.exportBundle(i)!.text);

    // Holder B, on another device with its own state, opens those files, sees the same destination, and signs.
    const twoB = await backupSpendContextOf(recordB);
    expect(twoB.self.credential).toBe(holders[1].credential);
    const b = fakeKoios(two.baseAddress, fundTwo, { status: 'registered', rewards_available: '1000000', deposit: '2000000' });
    const signB = vi.fn(async (input: { bundle: Parameters<typeof ownerWitnessFile>[2] }) => ownerWitnessFile(holders[1], twoB, input.bundle));
    const claimB = useBackupClaim({ record: recordB, walletId: 10, reader: b.reader, sign: signB as never, ownAddress: 'addr_test1_not_used', now: () => NOW });
    await claimB.load();
    expect(claimB.phase.value).toBe('ready');
    // A file of another vault, or garbage, is refused before anything is offered.
    expect(await claimB.openBundles(['{"type":"nope"}'])).toBe(false);
    expect(claimB.error.value?.code).toBe('bundle');
    // The files may come one at a time; the one that ends staking stays last.
    for (const text of [...files].reverse()) expect(await claimB.openBundles([text])).toBe(true);
    expect(claimB.phase.value).toBe('planned');
    expect(claimB.source.value).toBe('opened');
    expect(claimB.batches.value.map(tx => tx.bundle.txId)).toEqual(claimA.batches.value.map(tx => tx.bundle.txId));
    expect(claimB.destination.value).toBe(payeeAddress());
    await claimB.signHere('right');
    expect(signB).toHaveBeenCalledTimes(files.length);
    const witnesses = claimB.batches.value.map((_, i) => claimB.exportWitness(i));
    expect(witnesses.every(w => w !== null && /\.json$/.test(w.name))).toBe(true);

    // Back on A: B's witness files complete the claim, and it goes out.
    for (const w of witnesses) expect(await claimA.importWitness(w!.text)).toBe(true);
    expect(claimA.complete.value).toBe(true);
    await claimA.submitAll();
    expect(claimA.phase.value).toBe('done');
    expect(a.submitted).toHaveLength(files.length);
  });

  it('asks a PassKey wallet that also set a spending password for it, and signs once it is typed', async () => {
    const { reader } = fakeKoios(holder.baseAddress, funding, { status: 'not registered', rewards_available: '0', deposit: '0' });
    const sign = vi.fn(async (input: { password?: string; bundle: Parameters<typeof ownerWitnessFile>[2] }) => {
      if (!input.password) throw Object.assign(new Error('wrong password'), { code: 'wrong-password', detail: 'password-required' });
      return ownerWitnessFile(holders[0], holder, input.bundle);
    });
    const claim = useBackupClaim({ record: record1, walletId: 9, reader, sign: sign as never, ownAddress: payeeAddress(), now: () => NOW });
    await claim.load();
    await claim.prepare();
    await claim.signHere('', new Uint8Array(32).fill(7));
    expect(claim.error.value?.code).toBe('password_too');
    expect(claim.passwordToo.value).toBe(true);
    expect(claim.signedHere.value).toBe(false);
    await claim.signHere('typed', new Uint8Array(32).fill(7));
    expect(claim.error.value).toBeNull();
    expect(claim.passwordToo.value).toBe(false);
    expect(claim.signedHere.value).toBe(true);
  });
});

describe('the countdown card for a backup holder', () => {
  it('offers the claim, never Renew, and the holder gets no owner reminder', () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { render: () => null } },
        { path: '/vaults/create', name: GEROVAULT_CREATE_ROUTE, component: { render: () => null } },
        { path: '/vaults/:vaultId/settings', name: GEROVAULT_TAB_ROUTES.settings, component: { render: () => null } },
      ],
    });
    const accepted = { ...record1, status: 'accepted' as const };
    const status = vaultBackupStatus(accepted, AFTER_MS - 10 * 86_400_000)!;
    const w = mount(VaultBackupCountdown, {
      props: { record: accepted, facts: vaultFacts(accepted)!, status, detailsVisible: false },
      global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t: (k: string) => k }) } },
    });
    expect(w.find('[data-test="vault-backup-renew"]').exists()).toBe(false);
    expect(w.find('[data-test="vault-backup-claim"]').exists()).toBe(true);
    expect(needsBackupReminder(accepted, status)).toBe(false);
  });
});

describe('the claim dialog', () => {
  enableAutoUnmount(afterEach);
  const $t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);
  const mountDialog = (now: number) => {
    const { reader, submitted } = fakeKoios(holder.baseAddress, funding, { status: 'registered', rewards_available: '5000000', deposit: '2000000' });
    const sign = vi.fn(async (input: { bundle: Parameters<typeof ownerWitnessFile>[2] }) => ownerWitnessFile(holders[0], holder, input.bundle));
    const wrapper = mount(VaultBackupClaimDialog, {
      props: { isOpen: true, record: record1, walletId: 9, reader, sign: sign as never, ownAddress: payeeAddress(), now: () => now },
      global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
      attachTo: document.body,
    });
    return { wrapper, submitted };
  };
  const byTest = (test: string) => document.body.querySelector(`[data-test="${test}"]`) as HTMLElement | null;

  it('before the date: the date, and no button to prepare or sign', async () => {
    mountDialog(AFTER_MS - 60_000);
    await flushPromises();
    expect(byTest('backup-claim-before')?.textContent).toContain('gerovault.claim.before');
    expect(byTest('backup-claim-prepare')).toBeNull();
    expect(byTest('backup-claim-checks')?.textContent).toContain('preprod.koios.rest');
  });

  it('after the date: prepares, signs with this wallet, and sends through the independent provider', async () => {
    const { wrapper, submitted } = mountDialog(AFTER_MS + 3_600_000);
    await vi.waitFor(() => expect(byTest('backup-claim-holdings')).not.toBeNull());
    byTest('backup-claim-prepare')?.click();
    await vi.waitFor(() => expect(byTest('backup-claim-receipt')?.textContent).toContain('gerovault.claim.stakingLast'));
    wrapper.findComponent(VaultSignPanel).vm.$emit('sign', 'right');
    await vi.waitFor(() => expect(byTest('backup-claim-submit')).not.toBeNull());
    byTest('backup-claim-submit')?.click();
    await vi.waitFor(() => expect(byTest('backup-claim-sent')).not.toBeNull());
    expect(submitted.length).toBeGreaterThan(0);
  });
});
