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
  DROP_CLAIM_EXPIRED_MESSAGE,
  DROP_CLAIM_SIGN_REFUSAL_MESSAGE,
  DROP_CLAIM_SIGN_TTL_MS,
  DROP_CLAIM_TOMBSTONE_CAP,
  DROP_CLAIM_TOMBSTONE_TTL_MS,
  DROP_CLAIM_TOMBSTONE_KEY,
  clearDropClaimSigning,
  forgetDropClaimMemory,
  isPreparedDropClaim,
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
  storage: { local: { set: vi.fn(), get: vi.fn() }, session: undefined as unknown },
  runtime: {},
};

/** chrome.storage.session as the worker sees it: survives a worker restart, not a browser close. */
let session: Record<string, unknown> = {};
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the stand-in above
(globalThis as any).chrome.storage.session = {
  get: vi.fn(async (key: string) => (key in session ? { [key]: structuredClone(session[key]) } : {})),
  set: vi.fn(async (items: Record<string, unknown>) => { session = { ...session, ...structuredClone(items) }; }),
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
    forgetDropClaimMemory();
    session = {};
  });

  it('plans witnesses from the verified inputs only, whatever UTxOs the page sends', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, change, feeUtxo } = claim(bg);
    await registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    // The page says the treasury input is the wallet's own, at its change key.
    const pageUtxos = [feeUtxo, utxo(TREASURY_TX, 0, change, 9_000_000n)];

    const { witnesses } = await bg.signTx(txCbor, '', pageUtxos, keys, rootKeyBytes);
    expect(signingKeys(witnesses)).toEqual([pub(keys, 'payment'), stakePub()].sort());
  });

  it('uses the verified key set, not the page\'s', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, feeUtxo } = claim(bg);
    await registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    const pageKeys = { ...keys, stake: [] } as Keys;

    const { witnesses } = await bg.signTx(txCbor, '', [], pageKeys, rootKeyBytes);
    expect(signingKeys(witnesses)).toEqual([pub(keys, 'payment'), stakePub()].sort());
  });

  it('refuses a transaction that also spends a wallet UTxO outside the verified inputs, at the same key', async () => {
    const bg = bootWallet();
    // The claim's id with the unlisted input: the record names only the fee input and the treasury.
    const { txCbor, txId, keys, receive, feeUtxo } = claim(bg, [{ txId: Cardano.TransactionId(UNLISTED_TX), index: 0 }]);
    await registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    const pageUtxos = [feeUtxo, utxo(UNLISTED_TX, 0, receive, 50_000_000n)];

    await expect(bg.signTx(txCbor, '', pageUtxos, keys, rootKeyBytes)).rejects.toThrow(DROP_CLAIM_SIGN_REFUSAL_MESSAGE);
    // The record is not used up by a refused request.
    expect(peekDropClaimSigning(bg.id, txId)).not.toBeNull();
  });

  it('is used up by the signature', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, feeUtxo } = claim(bg);
    await registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    await bg.signTx(txCbor, '', [feeUtxo], keys, rootKeyBytes);
    expect(peekDropClaimSigning(bg.id, txId)).toBeNull();
  });

  it('is kept when the signer is not authorized', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, feeUtxo } = claim(bg);
    await registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    const unauthorized = () => { throw new Error('session ended'); };
    await expect(bg.signTx(txCbor, '', [feeUtxo], keys, rootKeyBytes, unauthorized)).rejects.toThrow('session ended');
    expect(peekDropClaimSigning(bg.id, txId)).not.toBeNull();
  });

  it('refuses its id for another wallet: a record names one wallet', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, change, feeUtxo } = claim(bg);
    const pageUtxos = [feeUtxo, utxo(TREASURY_TX, 0, change, 9_000_000n)];
    await registerDropClaimSigning({ walletId: bg.id + 1, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    await expect(bg.signTx(txCbor, '', pageUtxos, keys, rootKeyBytes)).rejects.toThrow(DROP_CLAIM_EXPIRED_MESSAGE);
    expect(peekDropClaimSigning(bg.id + 1, txId)).not.toBeNull();
  });

  it('signs a transaction that was never prepared as before, whatever record is held', async () => {
    const bg = bootWallet();
    const { txCbor, keys, change, feeUtxo } = claim(bg);
    const pageUtxos = [feeUtxo, utxo(TREASURY_TX, 0, change, 9_000_000n)];
    await registerDropClaimSigning({ walletId: bg.id, txId: 'cd'.repeat(32), walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    const { witnesses } = await bg.signTx(txCbor, '', pageUtxos, keys, rootKeyBytes);
    // The ordinary path: the page's UTxOs decide, so the change key signs too.
    expect(signingKeys(witnesses)).toEqual([pub(keys, 'payment'), pub(keys, 'change'), stakePub()].sort());
  });

  it('retries a signature that threw under the same restriction, never the wide path', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, change, feeUtxo } = claim(bg);
    await registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    const pageUtxos = [feeUtxo, utxo(TREASURY_TX, 0, change, 9_000_000n)];
    const fails = () => { throw new Error('session ended'); };
    await expect(bg.signTx(txCbor, '', pageUtxos, keys, rootKeyBytes, fails)).rejects.toThrow('session ended');
    const { witnesses } = await bg.signTx(txCbor, '', pageUtxos, keys, rootKeyBytes);
    expect(signingKeys(witnesses)).toEqual([pub(keys, 'payment'), stakePub()].sort());
  });

  it('refuses the id once its record is used up', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, change, feeUtxo } = claim(bg);
    await registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    await bg.signTx(txCbor, '', [feeUtxo], keys, rootKeyBytes);
    await expect(bg.signTx(txCbor, '', [feeUtxo, utxo(TREASURY_TX, 0, change, 9_000_000n)], keys, rootKeyBytes))
      .rejects.toThrow(DROP_CLAIM_EXPIRED_MESSAGE);
  });

  it('refuses the id once its record expired', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, feeUtxo } = claim(bg);
    const now = Date.now();
    await registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys }, now - DROP_CLAIM_SIGN_TTL_MS);
    expect(peekDropClaimSigning(bg.id, txId, now - 1)).not.toBeNull();
    await expect(bg.signTx(txCbor, '', [feeUtxo], keys, rootKeyBytes)).rejects.toThrow(DROP_CLAIM_EXPIRED_MESSAGE);
  });

  it('refuses the id once a later claim replaced its record', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, feeUtxo } = claim(bg);
    await registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    await registerDropClaimSigning({ walletId: bg.id, txId: 'ef'.repeat(32), walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    await expect(bg.signTx(txCbor, '', [feeUtxo], keys, rootKeyBytes)).rejects.toThrow(DROP_CLAIM_EXPIRED_MESSAGE);
  });

  it('refuses the id after a lock, logout or switch cleared the record', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, feeUtxo } = claim(bg);
    await registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    clearDropClaimSigning();
    await expect(bg.signTx(txCbor, '', [feeUtxo], keys, rootKeyBytes)).rejects.toThrow(DROP_CLAIM_EXPIRED_MESSAGE);
  });

  it('refuses the id after a worker restart (memory lost, session storage kept)', async () => {
    const bg = bootWallet();
    const { txCbor, txId, keys, feeUtxo } = claim(bg);
    await registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys });
    forgetDropClaimMemory();
    expect(await isPreparedDropClaim(txId)).toBe(true);
    await expect(bg.signTx(txCbor, '', [feeUtxo], keys, rootKeyBytes)).rejects.toThrow(DROP_CLAIM_EXPIRED_MESSAGE);
  });

  const idOf = (i: number) => i.toString(16).padStart(64, '0');
  const stored = () => session[DROP_CLAIM_TOMBSTONE_KEY] as { txId: string; until: number }[];

  it('keeps every id of two overlapping prepares', async () => {
    const bg = bootWallet();
    const { keys, feeUtxo } = claim(bg);
    await Promise.all([
      registerDropClaimSigning({ walletId: bg.id, txId: idOf(1), walletInputs: [feeUtxo], foreignInputRefs: [], keys }),
      registerDropClaimSigning({ walletId: bg.id, txId: idOf(2), walletInputs: [feeUtxo], foreignInputRefs: [], keys }),
    ]);
    expect(stored().map((entry) => entry.txId).sort()).toEqual([idOf(1), idOf(2)]);
    forgetDropClaimMemory();
    expect(await isPreparedDropClaim(idOf(1))).toBe(true);
    expect(await isPreparedDropClaim(idOf(2))).toBe(true);
  });

  it('keeps an id until its time passes, whatever is prepared after it', async () => {
    const bg = bootWallet();
    const { keys, feeUtxo } = claim(bg);
    const t0 = Date.now();
    await registerDropClaimSigning({ walletId: bg.id, txId: idOf(0), walletInputs: [feeUtxo], foreignInputRefs: [], keys }, t0);
    for (let i = 1; i <= 120; i++) {
      await registerDropClaimSigning({ walletId: bg.id, txId: idOf(i), walletInputs: [feeUtxo], foreignInputRefs: [], keys }, t0 + i);
    }
    forgetDropClaimMemory();
    expect(await isPreparedDropClaim(idOf(0), t0 + DROP_CLAIM_TOMBSTONE_TTL_MS - 1)).toBe(true);
    expect(await isPreparedDropClaim(idOf(0), t0 + DROP_CLAIM_TOMBSTONE_TTL_MS)).toBe(false);
  });

  it('prunes ids whose time passed', async () => {
    const bg = bootWallet();
    const { keys, feeUtxo } = claim(bg);
    const t0 = Date.now();
    await registerDropClaimSigning({ walletId: bg.id, txId: idOf(1), walletInputs: [feeUtxo], foreignInputRefs: [], keys }, t0);
    await registerDropClaimSigning({ walletId: bg.id, txId: idOf(2), walletInputs: [feeUtxo], foreignInputRefs: [], keys }, t0 + DROP_CLAIM_TOMBSTONE_TTL_MS);
    expect(stored().map((entry) => entry.txId)).toEqual([idOf(2)]);
  });

  it('refuses a new prepare when the list is full of unexpired ids, evicting none', async () => {
    const bg = bootWallet();
    const { txId, keys, feeUtxo } = claim(bg);
    const now = Date.now();
    const full = Array.from({ length: DROP_CLAIM_TOMBSTONE_CAP }, (_, i) => ({ txId: idOf(i), until: now + 60_000 }));
    session[DROP_CLAIM_TOMBSTONE_KEY] = full;
    await expect(registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys }, now))
      .rejects.toThrow();
    expect(peekDropClaimSigning(bg.id, txId, now)).toBeNull();
    expect(stored()).toEqual(full);
    // Once one lapses there is room again.
    session[DROP_CLAIM_TOMBSTONE_KEY] = [{ txId: idOf(0), until: now }, ...full.slice(1)];
    await registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys }, now);
    expect(stored()).toHaveLength(DROP_CLAIM_TOMBSTONE_CAP);
    expect(await isPreparedDropClaim(idOf(0), now)).toBe(false);
  });

  it('ignores malformed stored entries', async () => {
    session[DROP_CLAIM_TOMBSTONE_KEY] = ['ab'.repeat(32), { txId: 1, until: 9e15 }, { txId: 'cd'.repeat(32), until: 'later' }, null];
    expect(await isPreparedDropClaim('ab'.repeat(32))).toBe(false);
    expect(await isPreparedDropClaim('cd'.repeat(32))).toBe(false);
  });

  it('a failed write does not stop the next one', async () => {
    const bg = bootWallet();
    const { keys, feeUtxo } = claim(bg);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the stand-in above
    const area = (globalThis as any).chrome.storage.session;
    area.set.mockRejectedValueOnce(new Error('quota'));
    const first = registerDropClaimSigning({ walletId: bg.id, txId: idOf(1), walletInputs: [feeUtxo], foreignInputRefs: [], keys });
    const second = registerDropClaimSigning({ walletId: bg.id, txId: idOf(2), walletInputs: [feeUtxo], foreignInputRefs: [], keys });
    await expect(first).rejects.toThrow('quota');
    await second;
    expect(stored().map((entry) => entry.txId)).toEqual([idOf(2)]);
  });

  it('registers nothing when session storage cannot be written', async () => {
    const bg = bootWallet();
    const { txId, keys, feeUtxo } = claim(bg);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the stand-in above
    const area = (globalThis as any).chrome.storage.session;
    area.set.mockRejectedValueOnce(new Error('quota'));
    await expect(registerDropClaimSigning({ walletId: bg.id, txId, walletInputs: [feeUtxo], foreignInputRefs: [TREASURY_REF], keys }))
      .rejects.toThrow('quota');
    expect(peekDropClaimSigning(bg.id, txId)).toBeNull();
  });
});
