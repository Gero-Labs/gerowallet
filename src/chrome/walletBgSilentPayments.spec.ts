// Silent payments through a real WalletBg, with and without a BIP-39 passphrase: turning receiving
// on, and spending a found coin in a plain send and in a Payjoin.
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
import NetworkStore from '@/stores/networkStore';
import { SecretPurpose } from '@/shared/utils/crypto';
import { sealTextSecret } from '@/shared/utils/secretWriters';
import { sealableSeedText } from '@/shared/utils/seedSecret';
import { deriveBitcoinAccountXpub, deriveBitcoinRootKey } from '@/chains/bitcoin/bitcoinKeyManager';
import { applySilentPaymentOutputs, readSilentPaymentState } from '@/chains/bitcoin/silentPaymentStore';
import { taprootScriptOf } from '@/chains/bitcoin/silentPaymentPsbt';
import { bytesToHex, deriveSilentPaymentKeys, silentPaymentAddressOf, silentPaymentSpendKey } from '@/chains/bitcoin/silentPayments';
import { writeFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';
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
const PASSWORD = 'public-test-password';
const network = bitcoin.networks.testnet;
const TIP = 5000;

let walletSeq = 0;
async function bitcoinWallet(passphrase: string): Promise<WalletBg> {
  walletSeq += 1;
  const encryptedMnemonic = await sealTextSecret(sealableSeedText(PHRASE, passphrase), PASSWORD, SecretPurpose.Mnemonic);
  return new WalletBg({
    id: 953_000 + walletSeq, name: `bitcoin-sp-${walletSeq}`, chain: Blockchain.BITCOIN, network: Network.TESTNET, type: WalletType.Normal,
    addressType: 'segwit', publicKey: deriveBitcoinAccountXpub({ mnemonic: PHRASE, passphrase }, Network.TESTNET, 'segwit', 0), accountIndex: 0,
    encryptionMethod: 'password' as const, encryptedMnemonic,
  });
}

/** The wallet's own keys, derived here from the phrase and passphrase. */
const ownKeys = (passphrase: string) => deriveSilentPaymentKeys(deriveBitcoinRootKey({ mnemonic: PHRASE, passphrase }), Network.TESTNET, 0);

describe.each([['', 'without a passphrase'], ['TREZOR', 'with a BIP-39 passphrase']])('WalletBg silent payments (%j, %s)', (passphrase) => {
  beforeEach(async () => {
    WalletStore.clearForWalletSwitch();
    NetworkStore.state.tip = { chain: 'BITCOIN', height: TIP, hash: '00'.repeat(32) } as unknown as typeof NetworkStore.state.tip;
    await writeFeatureFlagMirror({ isBtcSilentPaymentsEnabled: true });
  });

  it('turns receiving on with the address of this wallet', async () => {
    const bg = await bitcoinWallet(passphrase);
    const { address } = await bg.enableBitcoinSilentPayments(PASSWORD);
    expect(address).toBe(silentPaymentAddressOf(ownKeys(passphrase), Network.TESTNET));
    expect(await bg.bitcoinSilentPaymentStatus()).toEqual({ offered: true, enabled: true, address, found: 0 });
  });

  it('refuses while the flag is off, and with a wrong password', async () => {
    const bg = await bitcoinWallet(passphrase);
    await expect(bg.enableBitcoinSilentPayments('wrong')).rejects.toThrow();
    await writeFeatureFlagMirror({ isBtcSilentPaymentsEnabled: false });
    await expect(bg.enableBitcoinSilentPayments(PASSWORD)).rejects.toThrow('SILENT_PAYMENTS_UNAVAILABLE');
    expect((await bg.bitcoinSilentPaymentStatus()).enabled).toBe(false);
  });

  it('turned off, forgets the scan key and asks for no scan, also with the flag off', async () => {
    const bg = await bitcoinWallet(passphrase);
    await bg.enableBitcoinSilentPayments(PASSWORD);
    expect((await bg.silentPaymentSubscribeExtras()).silentPayments).not.toBeNull();
    await writeFeatureFlagMirror({ isBtcSilentPaymentsEnabled: false });
    await bg.disableBitcoinSilentPayments();
    await bg.disableBitcoinSilentPayments(); // a retry is harmless
    await writeFeatureFlagMirror({ isBtcSilentPaymentsEnabled: true });
    expect(await readSilentPaymentState(bg.id)).toBeNull();
    expect((await bg.silentPaymentSubscribeExtras()).silentPayments).toBeNull();
    expect((await bg.bitcoinSilentPaymentStatus()).enabled).toBe(false);
  });

  it('signs a found coin, in a plain send, as the sender of a Payjoin and in a payment a dApp asks for', async () => {
    const bg = await bitcoinWallet(passphrase);
    await bg.enableBitcoinSilentPayments(PASSWORD);
    const tweak = new Uint8Array(32).fill(6);
    const outputKey = ecc.pointFromScalar(silentPaymentSpendKey(ownKeys(passphrase).spend, tweak), true)!.slice(1);
    const script = NodeBuffer.from(taprootScriptOf(outputKey));
    const applied = await applySilentPaymentOutputs(bg.id, {
      outputs: [{
        txid: '01'.repeat(32), vout: 0, value: 10_000, address: bitcoin.address.fromOutputScript(script, network),
        output_key: bytesToHex(outputKey), tweak: bytesToHex(tweak), label: null, block_height: TIP, block_hash: '02'.repeat(32),
      }],
      scanned_to: { height: TIP },
    });
    expect(applied.added).toHaveLength(1);
    // Turning receiving off strands no coin: the signing below still works
    await bg.disableBitcoinSilentPayments();
    expect((await bg.silentPaymentSubscribeExtras()).extraAddresses).toHaveLength(1);
    const psbt = () => new bitcoin.Psbt({ network })
      .addInput({ hash: NodeBuffer.alloc(32, 1), index: 0, witnessUtxo: { script, value: 10_000 } })
      .addOutput({ script, value: 9_000 });

    const plain = bitcoin.Transaction.fromHex((await bg.signBitcoinTransaction(psbt().toHex(), PASSWORD)).txHex);
    const payjoin = await bg.signBitcoinPayjoinInputs(psbt(), [0], PASSWORD);

    const coin = { txHash: '01'.repeat(32), index: 0, value: 10_000, address: bitcoin.address.fromOutputScript(script, network) };
    const dapp = bitcoin.Transaction.fromHex(await bg.signBitcoinDappPsbt(psbt().toHex(), {}, PASSWORD, undefined, [coin]));

    for (const tx of [plain, payjoin, dapp]) {
      const digest = tx.hashForWitnessV1(0, [script], [10_000], bitcoin.Transaction.SIGHASH_DEFAULT);
      expect(ecc.verifySchnorr(digest, outputKey, tx.ins[0].witness[0].subarray(0, 64))).toBe(true);
    }
  });
});
