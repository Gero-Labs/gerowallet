// A vault removed from a wallet (GV-90) is still refused by the generic signers: its tombstone keeps
// the script hashes and the wallet's index, which is all the guard reads (knownVaults.ts). Real
// stores here, no mock of the provider.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { VAULT_SIGN_REFUSAL_MESSAGE } from '@/chrome/config';
import type { Keys } from '@/models/types';
import { buildVaultFromParticipants, vaultId, type VaultScripts } from '@/shared/gerovault';
import { testParticipants, type TestParticipant } from '@/shared/gerovault/__fixtures__/manifest';
import { geroDBSchema, geroDBVersion, geroWalletDbName } from '@/db/schema';
import { clearDbCache } from '@/db/wallet-db';
import { vaultStore } from '@/db/vaultStore';
import { assertNoVaultSignature } from './vaultSignGuard';

const WALLET = 207600;
// Synthetic hashes for the wallet's own keys, never a real wallet's.
const WALLET_PAYMENT = '11'.repeat(28);
const WALLET_STAKE = '22'.repeat(28);

let people: TestParticipant[];
let vault: VaultScripts;

beforeAll(async () => {
  people = await testParticipants();
  vault = await buildVaultFromParticipants({ template: { kind: 'standard', threshold: 2 }, owners: people.slice(0, 3).map(p => ({ vaultKeys: p.vaultKeys })) });
});

afterEach(async () => {
  clearDbCache(WALLET);
  await Dexie.delete(`wallet-${WALLET}`);
  await Dexie.delete(geroWalletDbName);
});

async function storeAndRemove(ownIndex: number): Promise<void> {
  const db = new Dexie(geroWalletDbName);
  db.version(geroDBVersion).stores(geroDBSchema);
  await db.open();
  await db.table('wallets').put({ id: WALLET, name: 'wallet' });
  db.close();
  const id = vaultId(vault, 'preprod');
  await vaultStore.addCandidate(WALLET, {
    vaultId: id,
    network: 'preprod',
    origin: 'created',
    paymentScriptCbor: vault.payment.cbor,
    stakeScriptCbor: vault.stake.cbor,
    participants: people.slice(0, 3).map((p, i) => ({ role: 'owner', vaultKeys: p.vaultKeys, self: i === 0 })),
    ownIndex,
  });
  await vaultStore.accept(WALLET, id);
  await vaultStore.remove(WALLET, id);
  expect(await vaultStore.list(WALLET)).toEqual([]);
}

const key = (hash: string) => ({ type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(hash) });
const script = (hash: string) => ({ type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(hash) });
const base = (payment: Cardano.Credential, stake: Cardano.Credential) =>
  Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Testnet, payment, stake).toAddress().toBech32() as Cardano.PaymentAddress;
const reward = (stake: Cardano.Credential) =>
  Cardano.RewardAddress.fromCredentials(Cardano.NetworkId.Testnet, stake).toAddress().toBech32() as Cardano.RewardAccount;
const walletAddress = () => base(key(WALLET_PAYMENT), key(WALLET_STAKE));
const vaultAddress = () => base(script(vault.payment.hash), script(vault.stake.hash));

const txIn = (byte: string) => ({ txId: Cardano.TransactionId(byte.repeat(32)), index: 0 });
const WALLET_IN = txIn('f1');
const VAULT_IN = txIn('b1');
const utxo = (input: Cardano.TxIn, address: Cardano.PaymentAddress): Cardano.Utxo => [{ ...input, address }, { address, value: { coins: 5_000_000n } }];
const tx = (inputs: Cardano.TxIn[]): Cardano.Tx => ({
  id: Cardano.TransactionId('00'.repeat(32)),
  body: { inputs, outputs: [{ address: walletAddress(), value: { coins: 2_000_000n } }], fee: 200_000n },
  witness: { signatures: new Map() },
});
const keys = (paymentPath: string): Keys => ({
  payment: [{ address: walletAddress(), cred: WALLET_PAYMENT, path: paymentPath }],
  change: [],
  stake: [{ address: reward(key(WALLET_STAKE)), cred: WALLET_STAKE, path: "m/1852'/1815'/0'/2/0" }],
  script: [], ccCold: [], ccHot: [], drep105: [], drep129: [],
});

describe('a removed vault and the generic signers', () => {
  it('still refuses a transaction that spends from the removed vault', async () => {
    await storeAndRemove(1);
    const utxos = [utxo(VAULT_IN, vaultAddress()), utxo(WALLET_IN, walletAddress())];
    await expect(assertNoVaultSignature(tx([VAULT_IN, WALLET_IN]), keys("m/1852'/1815'/0'/0/0"), utxos)).rejects.toThrow(VAULT_SIGN_REFUSAL_MESSAGE);
    // The wallet's own spend still passes.
    await expect(assertNoVaultSignature(tx([WALLET_IN]), keys("m/1852'/1815'/0'/0/0"), utxos)).resolves.toBeUndefined();
  });

  it('still refuses the 0/0 multisig key when the removed vault was at index 0', async () => {
    await storeAndRemove(0);
    const utxos = [utxo(WALLET_IN, walletAddress())];
    await expect(assertNoVaultSignature(tx([WALLET_IN]), keys("m/1854'/1815'/0'/0/0"), utxos)).rejects.toThrow(VAULT_SIGN_REFUSAL_MESSAGE);
  });
});
