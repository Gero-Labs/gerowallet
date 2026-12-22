import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

import { WalletBg } from './walletBg';
import WalletStore, { walletStore } from '@/stores/walletStore';
import { Blockchain, type Wallet } from '@/models/types';
import { TX_SUBMIT_UNCONFIRMED_MESSAGE } from '@/chrome/config';
import { getPaymentKeyExternal } from '@/chrome/serialization';
import type { Ed25519PublicKeyHex, Ed25519SignatureHex } from '@cardano-sdk/crypto';

vi.stubGlobal('chrome', {
  alarms: {
    getAll: (cb: (alarms: unknown[]) => void) => cb([]), clear: vi.fn(), create: vi.fn(),
    onAlarm: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: () => false },
  },
  storage: { local: { set: vi.fn(), get: vi.fn() } }, runtime: {},
});

const XPUB = 'acct_xvk14hczmhwlqeadp0f3m7vzgda9suxdpl73hvwzk9jhmfm3kzv05hwhyxdd40a0hac6u39ws58ek3y0kkcvwx08ds6s80qhasqqgmtgyzcreur64';
let sequence = 970000;
const wallets: WalletBg[] = [];

afterEach(async () => {
  for (const wallet of wallets.splice(0)) {
    wallet.unsubscribeAll();
    await (await wallet.getDb()).delete();
  }
});

describe('submitted transaction visibility', () => {
  it.each(['send', 'swap', 'delegation', 'withdrawal'])('stores and publishes a pending %s, then replaces it on confirmation', async (kind) => {
    WalletStore.clearForWalletSwitch();
    const bg = new WalletBg({ id: ++sequence, name: 'pending-test', chain: Blockchain.CARDANO, network: 'Preprod', publicKey: XPUB } as Wallet);
    wallets.push(bg);
    bg.syncService.syncAssets = vi.fn().mockResolvedValue(undefined);
    const input: Cardano.Utxo = [
      { txId: Cardano.TransactionId('1'.repeat(64)), index: 0, address: bg.baseAddress as Cardano.PaymentAddress },
      { address: bg.baseAddress as Cardano.PaymentAddress, value: { coins: 10_000_000n } },
    ];
    await WalletStore.setUtxos([input]);
    await bg.loadTransactions();
    const certificates: Cardano.Certificate[] | undefined = kind === 'delegation' ? [{
      __typename: Cardano.CertificateType.StakeDelegation,
      stakeCredential: Cardano.BaseAddress.fromAddress(Cardano.Address.fromBech32(bg.baseAddress)).getStakeCredential(),
      poolId: Cardano.PoolId.fromKeyHash('a'.repeat(56) as Parameters<typeof Cardano.PoolId.fromKeyHash>[0]),
    }] : undefined;
    const outputs = [{ address: input[1].address, value: { coins: kind === 'swap' ? 8_800_000n : kind === 'withdrawal' ? 10_800_000n : 9_800_000n } }];
    if (kind === 'swap') outputs.push({
      address: Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, {
        type: Cardano.CredentialType.ScriptHash,
        hash: 'b'.repeat(56) as Cardano.Credential['hash'],
      }).toAddress().toBech32(), value: { coins: 1_000_000n },
    });
    const tx = Serialization.Transaction.fromCore({
      // Serialization derives the submitted hash from the body, not this core fixture ID.
      id: Cardano.TransactionId('0'.repeat(64)),
      body: { inputs: [input[0]], outputs, fee: 200_000n, certificates,
        withdrawals: kind === 'withdrawal' ? [{ stakeAddress: bg.stakeAddress as Cardano.RewardAccount, quantity: 1_000_000n }] : undefined,
      },
      witness: { signatures: new Map() }, isValid: true,
    });
    const hash = tx.body().hash();
    vi.spyOn(bg.api, 'submitTx').mockResolvedValue(hash);
    const expectStakeChange = vi.spyOn(bg.syncService, 'expectStakeAccountChange');
    expect(await bg.submitTx(tx.toCbor(), [input])).toBe(hash);
    await vi.waitFor(() => expect(walletStore.transactions).toHaveLength(1));
    // Only a certificate changes the delegation the account push never carries.
    if (kind === 'delegation') expect(expectStakeChange).toHaveBeenCalledWith(hash);
    else expect(expectStakeChange).not.toHaveBeenCalled();
    expect(walletStore.transactions[0]).toMatchObject({ id: hash, pending: true, ada: kind === 'swap' ? -1_200_000 : kind === 'withdrawal' ? 800_000 : -200_000 });
    const db = await bg.getDb();
    const stored = await db.table('transactions').get(hash);
    await bg.setAccountTransactions([{ ...stored, pending: false, block_height: 100, tx_timestamp: stored.tx_timestamp + 20 }]);
    await vi.waitFor(() => expect(walletStore.transactions[0].pending).toBe(false));
    expect(walletStore.transactions).toHaveLength(1);
  });

  const scriptAddress = (hash: string) => Cardano.BaseAddress.fromCredentials(
    Cardano.NetworkId.Testnet,
    { type: Cardano.CredentialType.ScriptHash, hash: hash.repeat(56) as Cardano.Credential['hash'] },
    { type: Cardano.CredentialType.ScriptHash, hash: hash.repeat(56) as Cardano.Credential['hash'] },
  ).toAddress().toBech32();
  // A signature the node would refuse is fine here: only the witness's KEY decides the row.
  const witness = (key: string) => ({ signatures: new Map([[key as Ed25519PublicKeyHex, '00'.repeat(64) as Ed25519SignatureHex]]) });

  it.each([
    ['witnessed by one of its payment keys, paying someone else', true],
    ['not the wallet’s own (a vault proposal: another key, the vault’s script)', false],
  ])('a submitted transaction %s gets a pending row: %s', async (_case, own) => {
    WalletStore.clearForWalletSwitch();
    const bg = new WalletBg({ id: ++sequence, name: 'pending-test', chain: Blockchain.CARDANO, network: 'Preprod', publicKey: XPUB } as Wallet);
    wallets.push(bg);
    await bg.loadTransactions();
    const signer = own ? getPaymentKeyExternal(XPUB, 0).hex() : 'c'.repeat(64);
    const tx = Serialization.Transaction.fromCore({
      id: Cardano.TransactionId('0'.repeat(64)),
      body: {
        inputs: [{ txId: Cardano.TransactionId('2'.repeat(64)), index: 0 }],
        outputs: [{ address: scriptAddress(own ? 'd' : 'e') as Cardano.PaymentAddress, value: { coins: 5_000_000n } }],
        fee: 200_000n,
      },
      witness: witness(signer), isValid: true,
    });
    const hash = tx.body().hash();
    vi.spyOn(bg.api, 'submitTx').mockResolvedValue(hash);
    const setTxs = vi.spyOn(bg, 'setAccountTransactions');
    expect(await bg.submitTx(tx.toCbor(), [])).toBe(hash);
    if (own) {
      await vi.waitFor(async () => expect(await (await bg.getDb()).table('transactions').get(hash)).toMatchObject({ pending: true }));
    } else {
      // recordSubmittedTx returns before any write; give a stray one the chance to land.
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(setTxs).not.toHaveBeenCalled();
      expect(await (await bg.getDb()).table('transactions').get(hash)).toBeUndefined();
    }
  });
});

describe('failed submission history', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    { error: { response: { status: 400, data: 'Ogmios rejected tx: Reward balance mismatch.' } }, message: 'Reward balance mismatch.' },
    { error: { response: { status: 500, data: 'Internal server error' } }, message: TX_SUBMIT_UNCONFIRMED_MESSAGE },
    { error: { response: { status: 502, data: 'Bad Gateway' } }, message: TX_SUBMIT_UNCONFIRMED_MESSAGE },
    { error: new Error('Connection reset'), message: TX_SUBMIT_UNCONFIRMED_MESSAGE },
  ])('keeps the failure reason without writing a pending transaction: $message', async ({ error, message }) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const receiver = {
      api: { submitTx: vi.fn().mockRejectedValue(error) },
      setAccountTransactions: vi.fn(),
    };

    await expect(WalletBg.prototype.submitTx.call(receiver as unknown as WalletBg, '00', []))
      .rejects.toThrow(message);
    expect(receiver.setAccountTransactions).not.toHaveBeenCalled();
  });

  it.each(['maintenance in progress', ''])('preserves an unexpected success body without writing a pending transaction: %s', async (body) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const receiver = {
      api: { submitTx: vi.fn().mockResolvedValue(body) },
      setAccountTransactions: vi.fn(),
    };

    await expect(WalletBg.prototype.submitTx.call(receiver as unknown as WalletBg, '00', []))
      .rejects.toThrow(body || 'unexpected response');
    expect(receiver.setAccountTransactions).not.toHaveBeenCalled();
  });
});
