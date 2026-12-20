// WalletBg.signTx and the Gero Drops claim record: for the exact claim DROPS_PREPARE_CLAIM
// verified, the witness plan reads ONLY the verified wallet inputs and the key set the worker
// verified with, never the UTxOs or keys a page hands over, and any input outside the verified
// ones refuses the signature. Drives a real WalletBg (real Dexie via fake-indexeddb, real key
// derivation) with the public "abandon … art" test phrase.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bech32 } from 'bech32';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519KeyHashHex, type Bip32PrivateKey } from '@cardano-sdk/crypto';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

import { WalletBg } from './walletBg';
import WalletStore from '@/stores/walletStore';
import { getStakeKey } from './serialization';
import { resolvePrivateKey } from '@/shared/utils/resolver';
import {
  DROP_CLAIM_SIGN_REFUSAL_MESSAGE,
  DROP_CLAIM_SIGN_TTL_MS,
  clearDropClaimSigning,
  peekDropClaimSigning,
  registerDropClaimSigning,
} from './dropClaimSigning';
import { Blockchain, CoinTypes, HARDENED, Network, WalletType, WalletTypePurpose, type Keys } from '@/models/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- minimal stand-in for the chrome namespace
(globalThis as any).chrome = {
  alarms: {
    getAll: (cb: (alarms: unknown[]) => void) => cb([]),
    clear: vi.fn(),
    create: vi.fn(),
    onAlarm: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: () => false },
  },
  storage: { local: { set: vi.fn(), get: vi.fn() } },
  runtime: {},
};

const rootKey: Bip32PrivateKey = resolvePrivateKey(`${'abandon '.repeat(23)}art`);
const rootKeyBytes = Buffer.from(rootKey.bytes());
const XPUB = bech32.encode(
  'xpub',
  bech32.toWords(Buffer.from(rootKey.derive([WalletTypePurpose.CIP1852, CoinTypes.CARDANO, HARDENED]).toPublic().hex(), 'hex')),
  1023,
);
const TREASURY_TX = 'ab'.repeat(32);
const FEE_TX = 'f1'.repeat(32);
const UNLISTED_TX = 'f2'.repeat(32);
const TREASURY_REF = `${TREASURY_TX}#0`;

let walletSeq = 0;
function bootWallet(): WalletBg {
  walletSeq += 1;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture stands in for the persisted Wallet record
  return new WalletBg({ id: 950_000 + walletSeq, name: `drops-${walletSeq}`, chain: Blockchain.CARDANO, network: Network.PREPROD, type: WalletType.Normal, publicKey: XPUB } as any);
}

const utxo = (txId: string, index: number, address: string, coins: bigint): Cardano.Utxo => [
  { txId: Cardano.TransactionId(txId), index, address: address as Cardano.PaymentAddress },
  { address: address as Cardano.PaymentAddress, value: { coins } },
];

/** A claim-shaped transaction: the treasury UTxO, the wallet's fee input and `extra`, the stake key required. */
function claim(bg: WalletBg, extra: Cardano.TxIn[] = []) {
  const keys = bg.resolvePathsForMissingAddresses([]);
  const receive = keys.payment[0].address!;
  const change = keys.change[0].address!;
  const stakeHash = getStakeKey(XPUB, 0).hash().hex();
  const tx = Serialization.Transaction.fromCore({
    id: Cardano.TransactionId('00'.repeat(32)),
    body: {
      inputs: [{ txId: Cardano.TransactionId(TREASURY_TX), index: 0 }, { txId: Cardano.TransactionId(FEE_TX), index: 0 }, ...extra],
      outputs: [{ address: Cardano.PaymentAddress(receive), value: { coins: 3_000_000n } }],
      fee: 200_000n,
      requiredExtraSignatures: [Ed25519KeyHashHex(stakeHash)],
    },
    witness: { signatures: new Map() },
  });
  const feeUtxo = utxo(FEE_TX, 0, receive, 5_000_000n);
  return { txCbor: tx.toCbor(), txId: tx.getId(), keys, receive, change, feeUtxo };
}

function signingKeys(witnesses: string): string[] {
  const vkeys = Serialization.TransactionWitnessSet.fromCbor(Serialization.TxCBOR(witnesses)).vkeys()?.values() ?? [];
  return vkeys.map((witness) => witness.vkey()).sort();
}

const pub = (keys: Keys, kind: 'payment' | 'change', index = 0) => {
  const path = keys[kind][index].path.split('/').slice(4).map(Number);
  return rootKey.derive([WalletTypePurpose.CIP1852, CoinTypes.CARDANO, HARDENED]).derive(path).toPublic().toRawKey().hex();
};
const stakePub = () => getStakeKey(XPUB, 0).hex();

describe('WalletBg.signTx with a Gero Drops claim record', () => {
  beforeEach(() => {
    WalletStore.clearForWalletSwitch();
    clearDropClaimSigning();
  });

  it('plans witnesses from the verified inputs only, whatever UTxOs the page sends', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, change, feeUtxo } = claim(bg);
    registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    // The page says the treasury input is the wallet's own, at its change key.
    const pageUtxos = [feeUtxo, utxo(TREASURY_TX, 0, change, 9_000_000n)];

    const { witnesses } = await bg.signTx(txCbor, '', pageUtxos, keys, rootKeyBytes);
    expect(signingKeys(witnesses)).toEqual([pub(keys, 'payment'), stakePub()].sort());
  });

  it('uses the verified key set, not the page\'s', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, feeUtxo } = claim(bg);
    registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    const pageKeys = { ...keys, stake: [] } as Keys;

    const { witnesses } = await bg.signTx(txCbor, '', [], pageKeys, rootKeyBytes);
    expect(signingKeys(witnesses)).toEqual([pub(keys, 'payment'), stakePub()].sort());
  });

  it('refuses a transaction that also spends a wallet UTxO outside the verified inputs, at the same key', async () => {
    const bg = bootWallet();
    // The claim's id with the unlisted input: the record names only the fee input and the treasury.
    const { txCbor, txId, keys, receive, feeUtxo } = claim(bg, [{ txId: Cardano.TransactionId(UNLISTED_TX), index: 0 }]);
    registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    const pageUtxos = [feeUtxo, utxo(UNLISTED_TX, 0, receive, 50_000_000n)];

    await expect(bg.signTx(txCbor, '', pageUtxos, keys, rootKeyBytes)).rejects.toThrow(DROP_CLAIM_SIGN_REFUSAL_MESSAGE);
    // The record is not used up by a refused request.
    expect(peekDropClaimSigning(bg.id, txId)).not.toBeNull();
  });

  it('is used up by the signature', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, feeUtxo } = claim(bg);
    registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    await bg.signTx(txCbor, '', [feeUtxo], keys, rootKeyBytes);
    expect(peekDropClaimSigning(bg.id, txId)).toBeNull();
  });

  it('is kept when the signer is not authorized', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, feeUtxo } = claim(bg);
    registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    const unauthorized = () => { throw new Error('session ended'); };
    await expect(bg.signTx(txCbor, '', [feeUtxo], keys, rootKeyBytes, unauthorized)).rejects.toThrow('session ended');
    expect(peekDropClaimSigning(bg.id, txId)).not.toBeNull();
  });

  it('ignores a record for another wallet or another transaction', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, change, feeUtxo } = claim(bg);
    const pageUtxos = [feeUtxo, utxo(TREASURY_TX, 0, change, 9_000_000n)];

    registerDropClaimSigning({ walletId: bg.id + 1, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    const other = await bg.signTx(txCbor, '', pageUtxos, keys, rootKeyBytes);
    // The ordinary path: the page's UTxOs decide, so the change key signs too.
    expect(signingKeys(other.witnesses)).toEqual([pub(keys, 'payment'), pub(keys, 'change'), stakePub()].sort());
    expect(peekDropClaimSigning(bg.id + 1, txId)).not.toBeNull();

    registerDropClaimSigning({ walletId: bg.id, txId: 'cd'.repeat(32), walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    const another = await bg.signTx(txCbor, '', pageUtxos, keys, rootKeyBytes);
    expect(signingKeys(another.witnesses)).toHaveLength(3);
  });

  it('ignores an expired record', async () => {
    const bg = bootWallet();
    const { txId, keys, feeUtxo } = claim(bg);
    const now = Date.now();
    registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys }, now);
    expect(peekDropClaimSigning(bg.id, txId, now + DROP_CLAIM_SIGN_TTL_MS - 1)).not.toBeNull();
    expect(peekDropClaimSigning(bg.id, txId, now + DROP_CLAIM_SIGN_TTL_MS)).toBeNull();
  });
});
