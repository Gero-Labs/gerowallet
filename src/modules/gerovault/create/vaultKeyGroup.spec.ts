// Index allocation across the wallet records of one recovery phrase (GV-15): two records of the
// same CIP-1854 account key never give two vaults the same index, records of other phrases stay
// independent, and a record that cannot be read refuses instead of counting as empty. Driven
// against the real vault store (fake IndexedDB) with test keys.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { effectScope, type EffectScope } from 'vue';
import { Blockchain } from '@/models/types';
import { multisigAccountPublicKey, type MultisigAccountPublicKey } from '@/shared/gerovault';
import { testAccounts } from '@/shared/gerovault/__fixtures__/manifest';
import { clearDbCache } from '@/db/wallet-db';
import { vaultStore } from '@/db/vaultStore';
import type { VaultStore } from '@/modules/gerovault/contracts';
import { candidateInput, ownVaultKeys, readCosigner, saveCreatedVault, shareText, buildCreatedVault } from './createVault';
import { saveProblemKey, UNLOCK_PROBLEM_KEYS } from './messages';
import { useCreateVault, type CreateVaultDeps } from './useCreateVault';
import { VaultKeyGroupError, indexesOfKeyGroup, resolveSameKeyWalletIds, sameVaultKeyWalletIds, vaultsOfRecords, type KeyGroupWallet } from './vaultKeyGroup';

let accounts: MultisigAccountPublicKey[];
let texts: string[];

beforeAll(async () => {
  accounts = (await testAccounts()).map(a => multisigAccountPublicKey(a.toPublic().hex()));
  texts = await Promise.all(accounts.map(async (a, i) => shareText((await ownVaultKeys(a, { index: i + 1, reused: false })).encoded)));
});

// Stand-ins for the CIP-1852 account #0 keys of two recovery phrases (128 hex characters).
const PHRASE_A = 'ab'.repeat(64);
const PHRASE_B = 'cd'.repeat(64);

let nextWallet = 431700;
const dbs: number[] = [];
const scopes: EffectScope[] = [];

afterEach(async () => {
  for (const scope of scopes.splice(0)) scope.stop();
  for (const id of dbs.splice(0)) {
    clearDbCache(id);
    await Dexie.delete(`wallet-${id}`);
  }
});

function walletIds(count: number): number[] {
  const ids = Array.from({ length: count }, () => nextWallet++);
  dbs.push(...ids);
  return ids;
}

function cardano(id: number, publicKey: string | undefined, chain: string = Blockchain.CARDANO): KeyGroupWallet {
  return { id, chain, publicKey } as KeyGroupWallet;
}

/** A create flow of `walletId` whose wallet list is `list()`, unlocked with `account`. */
function start(walletId: number, list: () => Promise<readonly KeyGroupWallet[]>, overrides: Partial<CreateVaultDeps> = {}, account = 0) {
  const unlockAccountKey = vi.fn(async () => accounts[account]);
  const scope = effectScope();
  scopes.push(scope);
  const flow = scope.run(() => useCreateVault({
    store: vaultStore,
    walletId,
    network: 'preprod',
    unlockAccountKey,
    registeredKeyHashes: async () => new Set<string>(),
    sameKeyWalletIds: async () => sameVaultKeyWalletIds(walletId, await list()),
    now: () => 1_790_000_000_000,
    ...overrides,
  }))!;
  return { flow, unlockAccountKey };
}

/** Unlocks, enters `cosigners` (indexes into `texts`) as Gero wallets and builds the vault. */
async function toVerify(flow: ReturnType<typeof start>['flow'], cosigners: readonly number[]) {
  flow.setOwners(cosigners.length + 1);
  flow.template.acknowledged = true;
  flow.goToCosigners();
  await flow.unlock('right');
  flow.drafts.value.forEach((row, i) => flow.updateDraft(row.id, { label: `Owner ${i + 1}`, keys: texts[cosigners[i]] }));
  await vi.waitFor(() => expect(flow.cosignersReady.value).toBe(true));
  await flow.goToVerify();
  expect(flow.step.value).toBe('verify');
}

describe('sameVaultKeyWalletIds', () => {
  it('names the other records of the same account key, whatever the network or case', () => {
    const wallets = {
      1: cardano(1, PHRASE_A),
      2: cardano(2, PHRASE_A.toUpperCase()),
      3: cardano(3, PHRASE_B),
      4: cardano(4, PHRASE_A),
      5: cardano(5, undefined),
    };
    expect(sameVaultKeyWalletIds(1, wallets)).toEqual([2, 4]);
    expect(sameVaultKeyWalletIds(3, wallets)).toEqual([]);
    expect(sameVaultKeyWalletIds(4, Object.values(wallets))).toEqual([1, 2]);
  });

  it('refuses a wallet it cannot place in a group instead of answering none', () => {
    expect(() => sameVaultKeyWalletIds(9, [cardano(1, PHRASE_A)])).toThrow(VaultKeyGroupError);
    expect(() => sameVaultKeyWalletIds(1, [cardano(1, undefined)])).toThrow(VaultKeyGroupError);
    expect(() => sameVaultKeyWalletIds(1, [cardano(1, PHRASE_A, Blockchain.BITCOIN)])).toThrow(VaultKeyGroupError);
    expect(() => sameVaultKeyWalletIds(1, null)).toThrow(VaultKeyGroupError);
    expect(() => sameVaultKeyWalletIds(1, undefined)).toThrow(VaultKeyGroupError);
  });

  it('answers none for an empty wallet list, which holds no other record', () => {
    expect(sameVaultKeyWalletIds(1, {})).toEqual([]);
    expect(sameVaultKeyWalletIds(1, [])).toEqual([]);
  });

  it('turns any failure to read the group into KEY_GROUP_UNAVAILABLE', async () => {
    await expect(resolveSameKeyWalletIds(undefined)).resolves.toEqual([]);
    await expect(resolveSameKeyWalletIds(async () => { throw new Error('db closed'); })).rejects.toMatchObject({ code: 'KEY_GROUP_UNAVAILABLE' });
    const failing: Pick<VaultStore, 'indexes'> = { indexes: async () => { throw new Error('broken'); } };
    await expect(vaultsOfRecords(failing, [1])).rejects.toMatchObject({ code: 'KEY_GROUP_UNAVAILABLE' });
    await expect(vaultsOfRecords(failing, [])).resolves.toEqual([]);
  });

  it('reads the indexes of the whole key group for an allocation made elsewhere (the invitation service)', async () => {
    const rows: Record<number, { vaultId: string; ownIndex: number; status: 'accepted' | 'removed' }[]> = {
      1: [{ vaultId: 'a', ownIndex: 1, status: 'accepted' }],
      2: [{ vaultId: 'b', ownIndex: 2, status: 'removed' }],
      3: [{ vaultId: 'c', ownIndex: 3, status: 'accepted' }],
    };
    const store: Pick<VaultStore, 'indexes'> = { indexes: async id => rows[id] ?? [] };
    const wallets = [cardano(1, PHRASE_A), cardano(2, PHRASE_A), cardano(3, PHRASE_B)];
    // The other record of the same phrase counts, a removed vault of it included; another phrase does not.
    expect((await indexesOfKeyGroup(store, 1, wallets)).map(r => r.ownIndex)).toEqual([1, 2]);
    expect((await indexesOfKeyGroup(store, 3, wallets)).map(r => r.ownIndex)).toEqual([3]);
    // No wallet list written yet: this record alone. A list without this wallet, or a broken store: refused.
    expect((await indexesOfKeyGroup(store, 1, {})).map(r => r.ownIndex)).toEqual([1]);
    await expect(indexesOfKeyGroup(store, 9, wallets)).rejects.toMatchObject({ code: 'KEY_GROUP_UNAVAILABLE' });
    const broken: Pick<VaultStore, 'indexes'> = { indexes: async id => { if (id === 2) throw new Error('broken'); return rows[id] ?? []; } };
    await expect(indexesOfKeyGroup(broken, 1, wallets)).rejects.toMatchObject({ code: 'KEY_GROUP_UNAVAILABLE' });
  });

  it('has a message for every new code in every screen that shows one', () => {
    expect(UNLOCK_PROBLEM_KEYS.KEY_GROUP_UNAVAILABLE).toBe('gerovault.create.own.problem.sameKeyWallet');
    expect(saveProblemKey('KEY_GROUP_UNAVAILABLE')).toBe('gerovault.create.own.problem.sameKeyWallet');
    expect(saveProblemKey('INDEX_TAKEN_ELSEWHERE')).toBe('gerovault.create.saveProblem.indexTakenElsewhere');
  });
});

describe('creating vaults from two records of one recovery phrase', () => {
  it('gives the second record\'s vault the next free index, not the first record\'s', async () => {
    const [first, second] = walletIds(2);
    const list = async () => [cardano(first, PHRASE_A), cardano(second, PHRASE_A)];

    const a = start(first, list);
    await toVerify(a.flow, [1, 2]);
    expect(a.flow.own.value?.index).toBe(1);
    expect(await a.flow.save()).toMatchObject({ ownIndex: 1 });

    const b = start(second, list);
    await toVerify(b.flow, [1, 2]);
    expect(b.flow.own.value?.index).toBe(2);
    expect(await b.flow.save()).toMatchObject({ ownIndex: 2 });
    expect(b.flow.vault.value?.vaultId).not.toBe(a.flow.vault.value?.vaultId);

    // And back: the first record now skips the second record's index too.
    const c = start(first, list);
    c.flow.goToCosigners();
    await c.flow.unlock('right');
    expect(c.flow.own.value?.index).toBe(3);
  });

  it('keeps records of different phrases independent', async () => {
    const [first, other] = walletIds(2);
    const list = async () => [cardano(first, PHRASE_A), cardano(other, PHRASE_B)];
    const a = start(first, list);
    await toVerify(a.flow, [1, 2]);
    expect(await a.flow.save()).toMatchObject({ ownIndex: 1 });

    const b = start(other, list, {}, 3);
    b.flow.goToCosigners();
    await b.flow.unlock('right');
    expect(b.flow.unlockProblem.value).toBeNull();
    expect(b.flow.own.value?.index).toBe(1);
  });

  it('refuses before asking for the credential when another record\'s vaults cannot be read', async () => {
    const [first, second] = walletIds(2);
    const list = async () => [cardano(first, PHRASE_A), cardano(second, PHRASE_A)];
    const store: VaultStore = { ...vaultStore, indexes: async id => { if (id === second) throw new Error('broken'); return vaultStore.indexes(id); } };
    const { flow, unlockAccountKey } = start(first, list, { store });
    flow.goToCosigners();
    await flow.unlock('right');
    expect(flow.unlockProblem.value).toBe('KEY_GROUP_UNAVAILABLE');
    expect(flow.own.value).toBeNull();
    expect(unlockAccountKey).not.toHaveBeenCalled();
  });

  it('refuses when the wallet list cannot be read or does not hold this wallet', async () => {
    const [first] = walletIds(1);
    const broken = start(first, async () => { throw new Error('db closed'); });
    broken.flow.goToCosigners();
    await broken.flow.unlock('right');
    expect(broken.flow.unlockProblem.value).toBe('KEY_GROUP_UNAVAILABLE');

    const missing = start(first, async () => [cardano(first + 1000, PHRASE_A)]);
    missing.flow.goToCosigners();
    await missing.flow.unlock('right');
    expect(missing.flow.unlockProblem.value).toBe('KEY_GROUP_UNAVAILABLE');
    expect(missing.unlockAccountKey).not.toHaveBeenCalled();
  });

  it('refuses the save when the other record took the index after this setup allocated it', async () => {
    const [first, second] = walletIds(2);
    const list = async () => [cardano(first, PHRASE_A), cardano(second, PHRASE_A)];
    const a = start(first, list);
    const b = start(second, list);
    await toVerify(a.flow, [1, 2]);
    // Another vault (other cosigners), so not the same vault saved twice.
    await toVerify(b.flow, [3]);
    expect(a.flow.own.value?.index).toBe(1);
    expect(b.flow.own.value?.index).toBe(1);

    expect(await a.flow.save()).toMatchObject({ ownIndex: 1 });
    expect(await b.flow.save()).toBeNull();
    expect(b.flow.saveProblem.value).toBe('INDEX_TAKEN_ELSEWHERE');
    expect(await vaultStore.list(second)).toEqual([]);
  });

  it('refuses the save when another record\'s vaults cannot be read by then', async () => {
    const [first, second] = walletIds(2);
    let broken = false;
    const store: VaultStore = { ...vaultStore, indexes: async id => { if (broken && id === second) throw new Error('broken'); return vaultStore.indexes(id); } };
    const { flow } = start(first, async () => [cardano(first, PHRASE_A), cardano(second, PHRASE_A)], { store });
    await toVerify(flow, [1, 2]);
    broken = true;
    expect(await flow.save()).toBeNull();
    expect(flow.saveProblem.value).toBe('KEY_GROUP_UNAVAILABLE');
    expect(await vaultStore.list(first)).toEqual([]);
  });
});

describe('saveCreatedVault across records', () => {
  it('accepts the same vault held by the other record at the same index', async () => {
    const [first, second] = walletIds(2);
    const cosigners = await Promise.all([texts[1], texts[2]].map(async (keys, i) => {
      const reading = await readCosigner({ source: 'gero', label: `Owner ${i}`, keys, index: '' });
      if (reading.ok === false) throw new Error(reading.problem);
      return reading.cosigner;
    }));
    const vault = await buildCreatedVault({
      network: 'preprod',
      template: { owners: 3, threshold: 2, acknowledged: false },
      own: await ownVaultKeys(accounts[0], { index: 1, reused: false }),
      cosigners,
    });
    await saveCreatedVault(vaultStore, first, candidateInput(vault, ''), [], [second]);
    // The same keys, the same scripts: one vault, held by both records of the phrase.
    await expect(saveCreatedVault(vaultStore, second, candidateInput(vault, ''), [], [first])).resolves.toMatchObject({ ownIndex: 1 });
  });
});
