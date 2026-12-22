// Payjoin's second signature: only the sender's inputs, with the wallet's own keys, its BIP-39
// passphrase included. payjoinSend.spec.ts mocks this step, so this drives a real WalletBg.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { createRequire } from 'node:module';

// bitcoinjs-lib is externalized to Node by Vitest and checks buffers against Node's
// Buffer, while the sources get the polyfill (see bitcoinSigner.spec.ts).
vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});
vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

import { WalletBg } from './walletBg';
import WalletStore from '@/stores/walletStore';
import { SecretPurpose } from '@/shared/utils/crypto';
import { sealTextSecret } from '@/shared/utils/secretWriters';
import { sealableSeedText } from '@/shared/utils/seedSecret';
import { deriveBitcoinAccountXpub, deriveBitcoinRootKey } from '@/chains/bitcoin/bitcoinKeyManager';
import { Blockchain, Network, WalletType } from '@/models/types';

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

const { Buffer: NodeBuffer } = createRequire(import.meta.url)('node:buffer') as typeof import('node:buffer');

// Fixed test vectors, never used to hold funds.
const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const OTHER_PHRASE = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const PASSWORD = 'public-test-password';

type Seed = Parameters<typeof deriveBitcoinRootKey>[0];
const pubkeyAt = (seed: Seed) => NodeBuffer.from(deriveBitcoinRootKey(seed).derive("m/84'/1'/0'/0/0").publicKey!);
const scriptOf = (pubkey: Buffer) => bitcoin.payments.p2wpkh({ pubkey, network: bitcoin.networks.testnet }).output!;

let walletSeq = 0;
async function bitcoinWallet(passphrase: string): Promise<WalletBg> {
  walletSeq += 1;
  const encryptedMnemonic = await sealTextSecret(sealableSeedText(PHRASE, passphrase), PASSWORD, SecretPurpose.Mnemonic);
  return new WalletBg({
    id: 952_000 + walletSeq, name: `bitcoin-payjoin-${walletSeq}`, chain: Blockchain.BITCOIN, network: Network.TESTNET, type: WalletType.Normal,
    addressType: 'segwit', publicKey: deriveBitcoinAccountXpub({ mnemonic: PHRASE, passphrase }, Network.TESTNET, 'segwit', 0), accountIndex: 0,
    encryptionMethod: 'password' as const, encryptedMnemonic,
  });
}

/** The sender's coin at input 0 and the receiver's, already final, at input 1. */
function proposal(seed: Seed): bitcoin.Psbt {
  const receiver = pubkeyAt(OTHER_PHRASE);
  const key = deriveBitcoinRootKey(OTHER_PHRASE).derive("m/84'/1'/0'/0/0").privateKey!;
  const psbt = new bitcoin.Psbt({ network: bitcoin.networks.testnet })
    .addInput({ hash: NodeBuffer.alloc(32, 1), index: 0, witnessUtxo: { script: scriptOf(pubkeyAt(seed)), value: 10_000 } })
    .addInput({ hash: NodeBuffer.alloc(32, 2), index: 0, witnessUtxo: { script: scriptOf(receiver), value: 10_000 } })
    .addOutput({ script: scriptOf(receiver), value: 19_000 });
  return psbt
    .signInput(1, { publicKey: receiver, sign: (hash: Buffer) => NodeBuffer.from(ecc.sign(hash, key)) })
    .finalizeInput(1);
}

describe('WalletBg.signBitcoinPayjoinInputs', () => {
  beforeEach(() => {
    WalletStore.clearForWalletSwitch();
  });

  it.each([['', 'without a passphrase'], ['TREZOR', 'with a BIP-39 passphrase']])('signs only the sender\'s input (%j, %s)', async (passphrase) => {
    const bg = await bitcoinWallet(passphrase);
    const seed = { mnemonic: PHRASE, passphrase };
    const receiverWitness = proposal(seed).data.inputs[1].finalScriptWitness!;

    const tx = await bg.signBitcoinPayjoinInputs(proposal(seed), [0], PASSWORD);

    const [signature, publicKey] = tx.ins[0].witness;
    expect(publicKey.toString('hex')).toBe(pubkeyAt(seed).toString('hex'));
    const scriptCode = bitcoin.payments.p2pkh({ pubkey: publicKey }).output!;
    const digest = tx.hashForWitnessV0(0, scriptCode, 10_000, bitcoin.Transaction.SIGHASH_ALL);
    expect(ecc.verify(digest, publicKey, bitcoin.script.signature.decode(signature).signature)).toBe(true);
    expect(receiverWitness.includes(tx.ins[1].witness[0])).toBe(true);
  });

  it('refuses a wrong password', async () => {
    const bg = await bitcoinWallet('TREZOR');
    await expect(bg.signBitcoinPayjoinInputs(proposal({ mnemonic: PHRASE, passphrase: 'TREZOR' }), [0], 'wrong')).rejects.toThrow();
  });
});
