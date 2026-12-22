/**
 * Bitcoin Transaction Signer
 *
 * Signs Bitcoin PSBTs using private keys for software wallets.
 * Supports:
 * - Password-encrypted wallets
 * - PRF-encrypted wallets
 * - BIP32 key derivation (secp256k1)
 * - SegWit (P2WPKH) signing
 * - Multi-input signing
 */

import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { HDKey } from '@scure/bip32';
import * as bip39 from 'bip39';
import { getBitcoinNetwork, isTaprootScript, spentAddress } from './bitcoinPsbtBuilder';
import {
  deriveBitcoinAddressSetFromXpubs,
  deriveBitcoinRootKey,
  type BitcoinAddressTypeName,
  type BitcoinDerivationInfo,
  type BitcoinSeedSource,
} from './bitcoinKeyManager';
import { openSeedText } from '@/shared/utils/seedSecret';
import type { ISignedTx } from '@/chains/common/interfaces';
import { deriveSilentPaymentKeys, hexToBytes, silentPaymentSpendKey, type SilentPaymentInputKey, type SilentPaymentRecipient } from './silentPayments';
import { silentPaymentKeyPathSigner, withSilentPaymentOutputs } from './silentPaymentPsbt';

// Initialize ECC library for bitcoinjs-lib
bitcoin.initEccLib(ecc);

/**
 * Bitcoin derivation paths
 */
const BITCOIN_DERIVATION_PATHS = {
  BIP44_LEGACY: 44,    // P2PKH (1...)
  BIP84_SEGWIT: 84,    // P2WPKH (bc1q...) - DEFAULT
  BIP86_TAPROOT: 86,   // P2TR (bc1p...)
};

/**
 * Get BIP32 derivation purpose based on address type
 */
function getDerivationPurpose(addressType: string): number {
  switch (addressType.toLowerCase()) {
    case 'legacy':
      return BITCOIN_DERIVATION_PATHS.BIP44_LEGACY;
    case 'taproot':
      return BITCOIN_DERIVATION_PATHS.BIP86_TAPROOT;
    case 'segwit':
    default:
      return BITCOIN_DERIVATION_PATHS.BIP84_SEGWIT;
  }
}

/**
 * Derive Bitcoin account key from the root key
 * Path: m/purpose'/coin'/account'
 */
function deriveAccountKey(
  rootKey: HDKey,
  network: string,
  addressType: string = 'segwit',
  accountIndex: number = 0
): HDKey {
  const purpose = getDerivationPurpose(addressType);
  const coinType = network.toLowerCase() === 'mainnet' ? 0 : 1; // 0 for mainnet, 1 for testnet

  // Derive account key: m/purpose'/coinType'/account'
  const path = `m/${purpose}'/${coinType}'/${accountIndex}'`;
  return rootKey.derive(path);
}

/**
 * Derive signing key for a specific address index
 * Path: m/purpose'/coin'/account'/chain/index
 */
function deriveSigningKey(
  accountKey: HDKey,
  chain: number = 0,  // 0 = external (receive), 1 = internal (change)
  index: number = 0
): HDKey {
  const path = `m/${chain}/${index}`;
  return accountKey.derive(path);
}

/**
 * Signer for the key-path spend of the BIP86 Taproot output of `key`
 * BIP340 Schnorr signatures made with the private key tweaked by its internal key
 * alone (no script tree), per BIP341. `publicKey` is the tweaked output key
 */
export function taprootKeyPathSigner(key: { privateKey: Uint8Array; publicKey: Uint8Array }): bitcoin.Signer {
  const tweakedKey = tweakedTaprootPrivateKey(key);
  const outputKey = ecc.pointFromScalar(tweakedKey);
  if (!outputKey) {
    throw new Error('Taproot tweak produced an invalid key');
  }
  return {
    publicKey: Buffer.from(outputKey),
    sign: () => {
      throw new Error('A Taproot input takes a Schnorr signature');
    },
    signSchnorr: (hash: Buffer) => Buffer.from(ecc.signSchnorr(hash, tweakedKey)),
  };
}

/** The private key of the BIP86 Taproot output of `key` (its key tweaked by the internal key alone). */
function tweakedTaprootPrivateKey(key: { privateKey: Uint8Array; publicKey: Uint8Array }): Uint8Array {
  const internalKey = Buffer.from(key.publicKey.subarray(1, 33));
  // BIP340 keys have an even y: negate the private key of an odd one
  const evenKey = key.publicKey[0] === 0x03 ? ecc.privateNegate(key.privateKey) : key.privateKey;
  const tweakedKey = ecc.privateAdd(evenKey, bitcoin.crypto.taggedHash('TapTweak', internalKey));
  if (!tweakedKey) {
    throw new Error('Taproot tweak produced an invalid key');
  }
  return tweakedKey;
}

/**
 * Whether a PSBT input spends a Taproot output, which takes a Schnorr signature
 */
function spendsTaproot(input: bitcoin.Psbt['data']['inputs'][number]): boolean {
  return !!(input.tapInternalKey || input.tapBip32Derivation?.length
    || (input.witnessUtxo && isTaprootScript(input.witnessUtxo.script)));
}

/**
 * BIP-352 Silent Payments in a software signature. `recipients` are the silent payment addresses
 * the PSBT pays through placeholder outputs (silentPaymentPsbt.ts); `found` names the found
 * outputs the wallet may spend, by address, with the tweak gero-sync reported and the wallet
 * verified when it stored them.
 */
export interface SilentPaymentSigning {
  recipients?: readonly SilentPaymentRecipient[];
  found?: Readonly<Record<string, string>>;
}

/** The key that signs one input: an HD key of the account, or a found silent payment output's `b + t`. */
type InputKey =
  | { kind: 'hd'; key: HDKey; taproot: boolean }
  | { kind: 'sp'; privateKey: Uint8Array };

/**
 * Sign PSBT with private key (software wallet)
 *
 * @param psbt PSBT to sign (hex or base64 string, or PSBT object)
 * @param mnemonic BIP39 mnemonic phrase, with its passphrase if the wallet has one
 * @param network Bitcoin network (Mainnet/Testnet)
 * @param addressType Address type (segwit/legacy/taproot)
 * @param accountIndex BIP32 account index (default: 0)
 * @param inputIndices Sign only these inputs (default: every input)
 * @param silentPayments Silent payment outputs to fill in and found outputs to spend
 * @returns Signed PSBT (a new object when a silent payment output was filled in)
 */
export function signPsbtWithMnemonic(
  psbt: string | bitcoin.Psbt,
  mnemonic: BitcoinSeedSource,
  network: string,
  addressType: string = 'segwit',
  accountIndex: number = 0,
  inputIndices?: readonly number[],
  silentPayments?: SilentPaymentSigning,
): bitcoin.Psbt {
  const bitcoinNetwork = getBitcoinNetwork(network);

  // Parse PSBT if string
  let psbtObj: bitcoin.Psbt;
  if (typeof psbt === 'string') {
    try {
      // Try hex first
      psbtObj = bitcoin.Psbt.fromHex(psbt, { network: bitcoinNetwork });
    } catch {
      // Try base64
      psbtObj = bitcoin.Psbt.fromBase64(psbt, { network: bitcoinNetwork });
    }
  } else {
    psbtObj = psbt;
  }

  // Derive account key
  const rootKey = deriveBitcoinRootKey(mnemonic);
  const accountKey = deriveAccountKey(rootKey, network, addressType, accountIndex);
  // The receive and change addresses the wallet watches, built when an input first needs them
  let ownAddresses: Record<string, BitcoinDerivationInfo> | undefined;
  // The silent payment spend key, derived when a found output is spent
  let spendKey: Uint8Array | undefined;

  const inputCount = psbtObj.data.inputs.length;
  const indices = inputIndices ?? Array.from({ length: inputCount }, (_, i) => i);
  for (const i of indices) {
    if (!Number.isInteger(i) || i < 0 || i >= inputCount) {
      throw new Error(`PSBT has no input ${i}`);
    }
  }

  const resolveKey = (i: number): InputKey => {
    // Derive signing key using bip32Derivation (tapBip32Derivation on a Taproot
    // input) metadata if available. An input without it (Gero Sync UTxOs carry no
    // path, nor do most dApp PSBTs) takes the path of the wallet address it spends
    // from, or the tweak of the found silent payment output it spends; one that
    // spends from neither falls back to external chain (0) with index 0
    let chain = 0;
    let index = 0;
    const input = psbtObj.data.inputs[i];
    const taproot = spendsTaproot(input);
    const derivation = input.bip32Derivation?.[0] ?? input.tapBip32Derivation?.[0];
    if (derivation) {
      // Parse chain and index from the path (e.g. "m/0/3" or "m/1/7")
      const pathParts = derivation.path.split('/');
      if (pathParts.length >= 3) {
        chain = parseInt(pathParts[pathParts.length - 2], 10);
        index = parseInt(pathParts[pathParts.length - 1], 10);
      }
    } else {
      const address = spentAddress(psbtObj, i, bitcoinNetwork);
      const tweak = address && silentPayments?.found && Object.hasOwn(silentPayments.found, address)
        ? silentPayments.found[address]
        : undefined;
      if (tweak && taproot) {
        spendKey ??= deriveSilentPaymentKeys(rootKey, network, accountIndex).spend;
        return { kind: 'sp', privateKey: silentPaymentSpendKey(spendKey, hexToBytes(tweak)) };
      }
      ownAddresses ??= deriveBitcoinAddressSetFromXpubs(
        { [addressType.toLowerCase() as BitcoinAddressTypeName]: accountKey.publicExtendedKey },
        network
      ).derivationMap;
      if (address && Object.hasOwn(ownAddresses, address)) {
        ({ chain, index } = ownAddresses[address]);
      }
    }
    return { kind: 'hd', key: deriveSigningKey(accountKey, chain, index), taproot };
  };

  const keys = new Map<number, InputKey>(indices.map((i) => [i, resolveKey(i)]));

  if (silentPayments?.recipients?.length) {
    // The output keys depend on every input's private key, so this wallet must own them all
    if (indices.length !== inputCount) {
      throw new Error('A silent payment needs every input signed by this wallet');
    }
    const inputKeys: SilentPaymentInputKey[] = indices.map((i) => {
      const k = keys.get(i)!;
      if (k.kind === 'sp') return { privateKey: k.privateKey, taproot: true };
      return k.taproot
        ? { privateKey: tweakedTaprootPrivateKey({ privateKey: k.key.privateKey!, publicKey: k.key.publicKey! }), taproot: true }
        : { privateKey: k.key.privateKey!, taproot: false };
    });
    psbtObj = withSilentPaymentOutputs(psbtObj, bitcoinNetwork, silentPayments.recipients, inputKeys);
  }

  for (const i of indices) {
    try {
      const input = psbtObj.data.inputs[i];
      const resolved = keys.get(i)!;
      const taproot = resolved.kind === 'sp' || resolved.taproot;

      if (resolved.kind === 'sp') {
        // A found output's key is its output key (no BIP341 tweak): bitcoinjs signs a key
        // path only for an input naming an internal key, so this names the output key
        const signer = silentPaymentKeyPathSigner(resolved.privateKey);
        if (!input.tapInternalKey) {
          psbtObj.updateInput(i, { tapInternalKey: Buffer.from(signer.publicKey.subarray(1, 33)) });
        }
        psbtObj.signInput(i, signer);
      } else if (taproot) {
        const signingKey = resolved.key;
        // A key-path spend signs against the internal key: name it if the PSBT doesn't
        if (!input.tapInternalKey) {
          psbtObj.updateInput(i, { tapInternalKey: Buffer.from(signingKey.publicKey!.subarray(1, 33)) });
        }
        psbtObj.signInput(i, taprootKeyPathSigner({ privateKey: signingKey.privateKey!, publicKey: signingKey.publicKey! }));
      } else {
        const signingKey = resolved.key;
        // Create signer object compatible with bitcoinjs-lib
        const signer = {
          publicKey: Buffer.from(signingKey.publicKey!),
          sign: (hash: Buffer) => {
            return Buffer.from(ecc.sign(hash, signingKey.privateKey!));
          },
        };

        // Sign input with private key
        psbtObj.signInput(i, signer);
      }

      // Validate signature — bitcoinjs-lib calls validator(pubkey, msghash, sig)
      // but tiny-secp256k1 expects verify(hash, pubkey, sig), so wrap to reorder args
      try {
        const isValid = psbtObj.validateSignaturesOfInput(i, (pubkey, msghash, sig) =>
          taproot ? ecc.verifySchnorr(msghash, pubkey, sig) : ecc.verify(msghash, pubkey, sig)
        );
        if (!isValid) {
          console.warn(`Warning: Signature validation failed for input ${i}`);
        }
      } catch (validationError) {
        // Validation failure is non-fatal — the input was already signed
        console.warn(`Signature validation threw for input ${i}:`, validationError);
      }
    } catch (error) {
      console.error(`Failed to sign input ${i}:`, error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to sign input ${i}: ${errorMessage}`);
    }
  }

  return psbtObj;
}

/**
 * Sign PSBT and finalize to create broadcast-ready transaction
 *
 * @param psbt PSBT to sign
 * @param mnemonic BIP39 mnemonic phrase, with its passphrase if the wallet has one
 * @param network Bitcoin network
 * @param addressType Address type
 * @param accountIndex Account index
 * @returns Signed transaction with hex and txid
 */
export function signAndFinalizePsbt(
  psbt: string | bitcoin.Psbt,
  mnemonic: BitcoinSeedSource,
  network: string,
  addressType: string = 'segwit',
  accountIndex: number = 0,
  silentPayments?: SilentPaymentSigning,
): ISignedTx<{ psbt: bitcoin.Psbt; tx: bitcoin.Transaction }> {
  // Sign PSBT
  const signedPsbt = signPsbtWithMnemonic(psbt, mnemonic, network, addressType, accountIndex, undefined, silentPayments);

  // Finalize all inputs (add witness data)
  signedPsbt.finalizeAllInputs();

  // Extract final transaction
  const tx = signedPsbt.extractTransaction();
  const txHex = tx.toHex();
  const txId = tx.getId();

  return {
    raw: {
      psbt: signedPsbt,
      tx,
    },
    id: txId,
    hex: txHex,
  };
}

/**
 * Sign PSBT with PRF-encrypted mnemonic
 *
 * @param psbt PSBT to sign
 * @param prfEncryptedMnemonic PRF-encrypted mnemonic phrase (hex)
 * @param prfSecret PRF output bytes (from WebAuthn)
 * @param credentialId Base64-encoded credential ID (must match encryption)
 * @param walletId Wallet ID for key derivation (must match encryption)
 * @param network Bitcoin network
 * @param addressType Address type
 * @param accountIndex Account index
 * @returns Signed PSBT
 */
export async function signPsbtWithPrf(
  psbt: string | bitcoin.Psbt,
  prfEncryptedMnemonic: string,
  prfSecret: Uint8Array,
  credentialId: string,
  walletId: string,
  network: string,
  addressType: string = 'segwit',
  accountIndex: number = 0
): Promise<bitcoin.Psbt> {
  // Import PRF decryption utility
  const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');

  try {
    // Decrypt mnemonic with PRF output
    const seed = openSeedText(await decryptMnemonicWithPrfOutput(prfEncryptedMnemonic, prfSecret, credentialId, walletId));

    // Validate mnemonic
    if (!bip39.validateMnemonic(seed.mnemonic)) {
      throw new Error('Invalid mnemonic phrase after PRF decryption');
    }

    // Sign PSBT with the decrypted phrase (and its passphrase, if the wallet has one)
    return signPsbtWithMnemonic(psbt, seed, network, addressType, accountIndex);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (errorMessage.includes('Invalid mnemonic')) {
      throw error;
    }
    throw new Error('Failed to decrypt mnemonic with PRF secret');
  }
}

/**
 * Verify PSBT signatures without finalizing
 *
 * @param psbt Signed PSBT
 * @returns Validation result for each input
 */
export function verifyPsbtSignatures(psbt: bitcoin.Psbt): {
  allValid: boolean;
  inputResults: Array<{ index: number; valid: boolean }>;
} {
  const inputCount = psbt.data.inputs.length;
  const results: Array<{ index: number; valid: boolean }> = [];
  let allValid = true;

  for (let i = 0; i < inputCount; i++) {
    try {
      const isValid = psbt.validateSignaturesOfInput(i, ecc.verifySchnorr || ecc.verify);
      results.push({ index: i, valid: isValid });

      if (!isValid) {
        allValid = false;
      }
    } catch (error) {
      console.error(`Failed to validate input ${i}:`, error);
      results.push({ index: i, valid: false });
      allValid = false;
    }
  }

  return { allValid, inputResults: results };
}

/**
 * Extract transaction details from signed PSBT
 *
 * @param signedPsbt Finalized PSBT
 * @returns Transaction details
 */
export function extractSignedTransaction(signedPsbt: bitcoin.Psbt): {
  txId: string;
  txHex: string;
  size: number;
  weight: number;
  vsize: number;
} {
  const tx = signedPsbt.extractTransaction();

  return {
    txId: tx.getId(),
    txHex: tx.toHex(),
    size: tx.byteLength(),
    weight: tx.weight(),
    vsize: tx.virtualSize(),
  };
}

/**
 * Sign multiple PSBTs in batch (for multi-transaction operations)
 *
 * @param psbts Array of PSBTs to sign
 * @param mnemonic BIP39 mnemonic phrase, with its passphrase if the wallet has one
 * @param network Bitcoin network
 * @param addressType Address type
 * @param accountIndex Account index
 * @returns Array of signed PSBTs
 */
export function signMultiplePsbts(
  psbts: Array<string | bitcoin.Psbt>,
  mnemonic: BitcoinSeedSource,
  network: string,
  addressType: string = 'segwit',
  accountIndex: number = 0
): bitcoin.Psbt[] {
  return psbts.map((psbt, index) => {
    try {
      return signPsbtWithMnemonic(psbt, mnemonic, network, addressType, accountIndex);
    } catch (error) {
      console.error(`Failed to sign PSBT ${index}:`, error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to sign PSBT ${index}: ${errorMessage}`);
    }
  });
}

/**
 * Check if PSBT is fully signed and ready for finalization
 *
 * @param psbt PSBT to check
 * @returns True if all inputs are signed
 */
export function isPsbtFullySigned(psbt: bitcoin.Psbt): boolean {
  const inputCount = psbt.data.inputs.length;

  for (let i = 0; i < inputCount; i++) {
    const input = psbt.data.inputs[i];

    // Check if input has signatures
    const hasPartialSigs = input.partialSig && input.partialSig.length > 0;
    const hasFinalScriptSig = input.finalScriptSig && input.finalScriptSig.length > 0;
    const hasFinalScriptWitness = input.finalScriptWitness && input.finalScriptWitness.length > 0;

    if (!hasPartialSigs && !hasFinalScriptSig && !hasFinalScriptWitness) {
      return false; // Input not signed
    }
  }

  return true;
}
