import { Key, Keys } from '@/models/types';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { hdPathToArray, toStakeAddress, getPublicKey } from '@/chrome/serialization';
import TrezorConnect from '@trezor/connect-webextension';
import type * as Trezor from '@trezor/connect-webextension';
// The protobuf enums only: the package root also builds a ProtobufManager.
import * as PROTO from '@trezor/protobuf/lib/definitions';
import {
  AccountKeyDerivationPath,
  AddressType,
  errors,
  GroupedAddress,
  KeyPurpose,
  KeyRole,
  util,
} from '@cardano-sdk/key-management';
import { bech32 } from 'bech32';
import { NetworkInfo } from '@/utils/networks';
import { BIP32Path, Ed25519PublicKeyHex, Ed25519SignatureHex } from '@cardano-sdk/crypto';
import { areStringsEqualInConstantTime, HexBlob } from '@cardano-sdk/util';
import type { BitcoinHardwareAccount } from '@/chains/bitcoin/bitcoinKeyManager';
// Static: this module lives in the background's single bundle, where a dynamic import
// splits nothing and is read before it is declared (scripts/check-bundle-tdz.mjs).
import { mergeTrezorSignatures, parseBitcoinPsbt, trezorSignTransactionParams } from '@/chains/bitcoin/trezorPsbt';
import { toAccountXpub } from '@/chains/bitcoin/bitcoinKeyManager';
import { bitcoinAccountPath, bitcoinAddressPath, trezorCoin } from '@/chains/bitcoin/bitcoinPaths';
import {
  accountKeyIndices,
  assertTrezorCanSign,
  extraWitnessRequests,
  requestSigningPaths,
  trezorKeyContext,
  walletWitnessPaths,
} from '@/shared/utils/trezorWitnesses';
// The request mapping, apart so the vault's own Trezor entry can use it without Connect (GV-107).
import { bip32PathToString, txToTrezor } from '@/shared/utils/trezorTxMapping';
import { solanaAccountPath } from '@/chains/solana/solanaPaths';
import { solanaDeviceAccount, type SolanaDeviceAccount } from '@/chains/solana/solanaHardwarePolicy';
import { isValidSolanaAddress } from '@/chains/solana/solanaKeyManager';
import { accountIndexFromKeys, assertAccountIndices, cardanoAccountPath, accountXpub } from '@/shared/utils/walletAccount';
import { isTrezorDerivationType, type TrezorDerivationAccounts, type TrezorDerivationType } from '@/shared/utils/trezorDerivation';
import { assertMultisigPathsAllowed, assertNoVaultSignature } from '@/shared/utils/vaultSignGuard';

/**
 * Trezor Connect Wrapper
 * Clean wrapper around @trezor/connect-webextension (Connect 10) for Cardano and Bitcoin.
 * Connect 10 is a thin client: Trezor Suite runs the core and shows every prompt.
 * It reaches Suite desktop over ws://127.0.0.1:21335 when it is running, otherwise
 * it opens Suite Web (https://suite.trezor.io/web/connect-popup) in a tab or window
 * and talks to it through `externally_connectable` (scripts/manifest.ts). Both work
 * from the service worker and from an extension page, so this one module serves both.
 */

/**
 * The error of a failed Connect call. Connect 10 answers `{ success: false, error: { message, code } }`
 * (Connect 9 put a string in `payload.error`). Read through this, because the union does not narrow
 * on `success` under this project's compiler settings.
 */
const connectError = (result: { success: boolean; error?: { message?: string; code?: string } }): { message: string; code?: string } =>
  ({ message: result.error?.message ?? '', code: result.error?.code });

/**
 * How soon a `Method_Interrupted` ("Popup closed") answer counts as the previous call's popup
 * closing rather than the user's. Without Suite desktop, Connect closes its Suite Web popup when a
 * call ends; a call sent straight after goes to that closing tab and fails within milliseconds
 * (issue 1653). Nobody closes the popup on purpose this fast.
 */
export const POPUP_CLOSE_RACE_MS = 1500;

/**
 * Run a Connect call that follows another one, sending it again once if it met the previous
 * call's popup closing. A popup the user closes, or any other failure, is answered as it came.
 */
export async function callAfterPopup<T extends { success: boolean; error?: { message?: string; code?: string } }>(
  call: () => Promise<T>,
  now: () => number = Date.now,
): Promise<T> {
  const sentAt = now();
  const result = await call();
  const metClosingPopup = !result.success && connectError(result).code === 'Method_Interrupted' && now() - sentAt <= POPUP_CLOSE_RACE_MS;
  return metClosingPopup ? call() : result;
}

// Trezor Connect manifest. Connect 10 requires appName; Suite shows it, the icon
// and the origin in its permission prompt.
const TREZOR_MANIFEST = {
  appName: 'Gero Dashboard',
  appIcon: 'https://raw.githubusercontent.com/Gero-Labs/staking-pool/refs/heads/main/logo-64.png',
  appUrl: `chrome-extension://${chrome.runtime.id}`,
  email: 'support@gerowallet.io',
};

/**
 * The CIP-1854 multisig witness of the wallet's own account (the SDK's agent always asks for account 0's).
 * Only key 0/0: any other 1854' key is a vault owner's, signed for on the vault screen alone (vaultSignGuard.ts).
 */
const multiSigWitnessPaths = (accountIndex: number): BIP32Path[] => [
  util.accountKeyDerivationPathToBip32Path(accountIndex, { index: 0, role: KeyRole.External }, KeyPurpose.MULTI_SIG)
];

const stakeCredentialCert = (certificateType: PROTO.CardanoCertificateType): boolean =>
  certificateType === PROTO.CardanoCertificateType.STAKE_REGISTRATION ||
  certificateType === PROTO.CardanoCertificateType.STAKE_DEREGISTRATION ||
  certificateType === PROTO.CardanoCertificateType.STAKE_DELEGATION;

const containsOnlyScriptHashCredentials = (tx: Omit<Trezor.CardanoSignTransaction, 'signingMode'>): boolean => {
  if (tx['certificates']) {
    for (const cert of tx['certificates']) {
      if (!stakeCredentialCert(cert.type) || !cert.scriptHash) return false;
    }
  }
  return !tx['withdrawals']?.some((withdrawal) => !withdrawal.scriptHash);
};

const isMultiSig = (tx: Omit<Trezor.CardanoSignTransaction, 'signingMode'>): boolean => {
  const allThirdPartyInputs = !tx['inputs'].some((input) => input.path);
  const allThirdRequiredSigner = !tx['requiredSigners']?.some((signer) => signer.keyPath);
  // Trezor doesn't allow change outputs to address controlled by your keys and instead you have to use script address for change out
  const allThirdPartyOutputs = !tx['outputs'].some((out) => 'addressParameters' in out);

  return (
    allThirdPartyInputs &&
    allThirdPartyOutputs &&
    allThirdRequiredSigner &&
    !tx['collateralInputs'] &&
    !tx['collateralReturn'] &&
    !tx['totalCollateral'] &&
    !tx['referenceInputs'] &&
    containsOnlyScriptHashCredentials(tx)
  );
};

/**
 * Transform transport errors to proper error types
 */
const transportTypedError = (error: unknown): Error => {
  if (error instanceof Error) {
    return error;
  }
  const message =
    typeof error === 'object' && error !== null && 'message' in error
      ? String((error as { message?: unknown }).message ?? '')
      : '';
  return new Error(message || 'Unknown transport error');
};

export default {
  initialized: false,

  /**
   * Initialize TrezorConnect (lazy initialization)
   * Safe to call multiple times - only initializes once
   */
  async init(): Promise<void> {
    if (this.initialized) {
      return;
    }

    try {
      // coreMode 'auto' (the default): Suite desktop when it is running, Suite Web
      // otherwise, and back to desktop as soon as it appears. No transports or
      // connectSrc: Suite owns the device connection (Connect 10 dropped Bridge).
      await TrezorConnect.init({
        manifest: TREZOR_MANIFEST,
        coreMode: 'auto',
      });
      this.initialized = true;
    } catch (error) {
      console.error('[TREZOR] Initialization failed:', error);
      throw error;
    }
  },

  /**
   * Get device features including device name/label
   */
  async getDeviceInfo(): Promise<Trezor.Features> {
    await this.init();

    const result = await callAfterPopup(() => TrezorConnect.getFeatures());
    if (!result.success) {
      throw new Error(connectError(result).message || 'Failed to get device features');
    }

    return result.payload;
  },

  /**
   * Pair Cardano accounts: one bundled request for every index and every derivation type
   * asked, so the user approves the export once (issue 1495: pairing asks for all three
   * types and keeps the one with history; a later scan, or accounts added to a paired
   * wallet, ask for that wallet's type only).
   */
  async getCardanoAccounts(accountIndices: number[], derivationTypes: readonly TrezorDerivationType[]): Promise<{
    productName: string;
    btSupported: boolean;
    derivations: TrezorDerivationAccounts[];
  }> {
    await this.init();
    const paths = assertAccountIndices(accountIndices).map(cardanoAccountPath);
    const types = [...new Set(derivationTypes)];
    if (types.length === 0 || !types.every(isTrezorDerivationType)) {
      throw new Error('Unknown Trezor derivation type');
    }
    const asked = types.flatMap((derivationType) => paths.map((path) => ({ path, derivationType })));
    const features: Trezor.Features = await this.getDeviceInfo();
    // It follows getFeatures, so it can meet that call's popup closing (issue 1653).
    const res = await callAfterPopup(() => TrezorConnect.cardanoGetPublicKey({
      bundle: asked.map(({ path, derivationType }) => ({ path, showOnTrezor: false, derivationType })),
    } as unknown as Trezor.BundledParams<Trezor.CardanoGetPublicKey>));
    if (!res.success) {
      throw new Error(connectError(res).message || 'Failed to get Trezor public keys');
    }
    if (res.payload.length !== asked.length || !res.payload.every((key) => key?.node)) {
      throw new Error('Trezor returned an incomplete public key. Please try again.');
    }
    const accounts = res.payload.map((key, i) => accountXpub(key.node.public_key, key.node.chain_code, asked[i].path));
    return {
      productName: features['label'] || 'Trezor',
      btSupported: features['model'].toLowerCase() === 'safe 7',
      derivations: types.map((derivationType, t) => ({
        derivationType,
        accounts: accounts.slice(t * paths.length, (t + 1) * paths.length),
      })),
    };
  },

  /**
   * Pair Solana accounts: one bundled `solanaGetAddress`, so the user approves the
   * export once. Each address is at `m/44'/501'/n'/0'` (solanaHardwarePolicy.ts).
   */
  async getSolanaAccounts(accountIndices: number[]): Promise<{
    productName: string;
    btSupported: boolean;
    accounts: SolanaDeviceAccount[];
  }> {
    await this.init();
    const indices = assertAccountIndices(accountIndices);
    const features: Trezor.Features = await this.getDeviceInfo();
    const res = await TrezorConnect.solanaGetAddress({
      bundle: indices.map((index) => ({ path: solanaAccountPath(index), showOnTrezor: false })),
    });
    if (!res.success) {
      throw new Error(connectError(res).message || 'Failed to get Trezor Solana addresses');
    }
    if (res.payload.length !== indices.length || !res.payload.every((row) => isValidSolanaAddress(row?.address))) {
      throw new Error('Trezor returned an incomplete Solana address. Please try again.');
    }
    return {
      productName: features['label'] || 'Trezor',
      btSupported: features['model'].toLowerCase() === 'safe 7',
      accounts: res.payload.map((row, i) => solanaDeviceAccount(indices[i], row.address)),
    };
  },

  /** The ed25519 signature (64 bytes) of a Solana transaction message by the account at `accountIndex`. */
  async signSolanaTransaction(
    accountIndex: number,
    message: Uint8Array,
    isDevnet: boolean,
    /** Token accounts the transfer names, so the device shows their owner's wallet (display only). */
    tokenAccountsInfos?: Array<{ baseAddress: string; tokenProgram: string; tokenMint: string; tokenAccount: string }>,
  ): Promise<Uint8Array> {
    await this.init();
    const additionalInfo = {
      ...(isDevnet ? { isDevnet: true } : {}),
      ...(tokenAccountsInfos?.length ? { tokenAccountsInfos } : {}),
    };
    const res = await TrezorConnect.solanaSignTransaction({
      path: solanaAccountPath(accountIndex),
      serializedTx: Buffer.from(message).toString('hex'),
      additionalInfo: Object.keys(additionalInfo).length ? additionalInfo : undefined,
    });
    if (!res.success) {
      throw new Error(connectError(res).message || 'Trezor did not sign the Solana transaction');
    }
    if (!/^[0-9a-f]{128}$/i.test(res.payload.signature)) {
      throw new Error('Trezor returned an unexpected signature');
    }
    return new Uint8Array(Buffer.from(res.payload.signature, 'hex'));
  },

  /**
   * Gets the mode in which we want to sign the transaction.
   * This function will always return the first matching type depending on the provided data
   * Data is further checked on the Trezor side
   */
  matchSigningMode(tx: Omit<Trezor.CardanoSignTransaction, 'signingMode'>): PROTO.CardanoTxSigningMode {
    if (tx['certificates']) {
      for (const cert of tx['certificates']) {
        // Represents pool registration from the perspective of a pool owner.
        if (
          cert.type === PROTO.CardanoCertificateType.STAKE_POOL_REGISTRATION &&
          cert.poolParameters?.owners.some((owner) => owner.stakingKeyPath)
        )
          return PROTO.CardanoTxSigningMode.POOL_REGISTRATION_AS_OWNER;
      }
    }

    /** Plutus signing mode has a broader usage e.g. multisig tx that contains referenceInputs is marked as plutus */
    if (tx['collateralInputs'] || tx['collateralReturn'] || tx['totalCollateral'] || tx['referenceInputs']) {
      return PROTO.CardanoTxSigningMode.PLUTUS_TRANSACTION;
    }

    // Represents a transaction controlled by native scripts.
    // Like an ordinary transaction, but stake credentials and all similar elements are given as script hashes
    if (isMultiSig(tx)) {
      return PROTO.CardanoTxSigningMode.MULTISIG_TRANSACTION;
    }

    // Represents an ordinary user transaction transferring funds.
    return PROTO.CardanoTxSigningMode.ORDINARY_TRANSACTION;
  },

  async signTransaction(
    tx: Cardano.Tx,
    keys: Keys,
    utxos: Cardano.Utxo[],
    isUsb: boolean,
    network: NetworkInfo,
    xPub: string,
    /** The wallet's own (`trezorDerivationOf`): the device derives every key it signs with by it. */
    derivationType: TrezorDerivationType,
    originalTxCbor?: string,
  ): Promise<Cardano.Signatures> {
    if (!isTrezorDerivationType(derivationType)) throw new Error('Unknown Trezor derivation type');
    await this.init();
    // Use original CBOR if provided (for multisig) to preserve exact byte representation
    // This is critical for multisig transactions where another party has already signed the original bytes
    const deserializedTx: Serialization.Transaction = originalTxCbor
      ? Serialization.Transaction.fromCbor(Serialization.TxCBOR(originalTxCbor))
      : Serialization.Transaction.fromCore(tx);
    assertTrezorCanSign(deserializedTx);
    const txCore = deserializedTx.toCore();
    // No vault owner's signature outside the vault screen (vaultSignGuard.ts), before the device is asked.
    await assertNoVaultSignature(txCore, keys, utxos);
    const accountIndex = accountIndexFromKeys(keys);
    const knownAddresses: GroupedAddress[] = this.createKnownAddressesFromKeys(keys, network);

    // Validate that we have known addresses
    if (!knownAddresses || knownAddresses.length === 0) {
      throw new Error(
        '[Trezor] No known addresses available. Cannot create transaction context. ' +
        'Please ensure your wallet is properly initialized.'
      );
    }

    // Which keys sign is the shared plan's rule (keyCreds.ts), as for software wallets and Keystone.
    const keyContext = trezorKeyContext(keys, utxos);
    const walletPaths = walletWitnessPaths(txCore, keys, utxos);

    const txBody: Serialization.TransactionBody = deserializedTx.body();
    try {
      const hash = txBody.hash() as unknown as HexBlob;

      const outputsFormat = txBody
        .outputs()
        .map((out) =>
          out.isBabbageOutput()
            ? PROTO.CardanoTxOutputSerializationFormat.MAP_BABBAGE
            : PROTO.CardanoTxOutputSerializationFormat.ARRAY_LEGACY
        );
      const collateralReturnFormat = txBody.collateralReturn()?.isBabbageOutput()
        ? PROTO.CardanoTxOutputSerializationFormat.MAP_BABBAGE
        : PROTO.CardanoTxOutputSerializationFormat.ARRAY_LEGACY;

      const trezorTxData: Omit<Trezor.CardanoSignTransaction, 'signingMode'> = await txToTrezor(txBody, {
        accountIndex,
        chainId: {
          networkId: network.networkId,
          networkMagic: network.networkParams.networkMagic
        },
        collateralReturnFormat,
        knownAddresses,
        outputsFormat,
        tagCborSets: txBody.hasTaggedSets(),
        keyContext,
      });

      const signingMode = this.matchSigningMode(trezorTxData);

      const isMultiSigMode = signingMode === PROTO.CardanoTxSigningMode.MULTISIG_TRANSACTION;
      // The device witnesses each path the request carries; ask only for the plan's others.
      const additionalWitnessRequests = isMultiSigMode
        ? multiSigWitnessPaths(accountIndex).map(path => bip32PathToString(path))
        : extraWitnessRequests(trezorTxData, walletPaths);

      const fullTrezorParams = {
        ...trezorTxData,
        additionalWitnessRequests,
        signingMode,
        derivationType,
      };
      // The device witnesses every path the request carries (a Plutus one keeps them all, below):
      // none may be a CIP-1854 key other than 0/0, nor 0/0 while a stored vault holds it.
      await assertMultisigPathsAllowed(requestSigningPaths(fullTrezorParams));

      const result = await TrezorConnect.cardanoSignTransaction(fullTrezorParams);

      // The keys the plan signs with, derived from the account xpub (a Plutus transaction keeps
      // every witness, a multisig one its multisig key, below).
      const expectedPublicKeys = isMultiSigMode || signingMode === PROTO.CardanoTxSigningMode.PLUTUS_TRANSACTION
        ? []
        : walletPaths.map((path) => this.derivePublicKeyFromXpub(xPub, accountKeyIndices(path) as AccountKeyDerivationPath));

      if (!result.success) {
        throw new errors.TransportError('Failed to export extended account public key', connectError(result));
      }

      const signedData = result.payload;

      if (!areStringsEqualInConstantTime(signedData.hash, hash)) {
        throw new errors.HwMappingError(
          `Trezor computed a different transaction id: ${signedData.hash} than expected: ${hash}`
        );
      }

      // Convert witnesses to signatures map
      const witnessesArray = signedData.witnesses || [];
      if (isMultiSigMode && witnessesArray.length > 0) {
        // The stored xpub is 1852', so it cannot identify the 1854' witness.
        // Export this account's multisig xpub and keep the same strict filter.
        // It follows the signature, so it can meet that call's popup closing (issue 1653).
        const exported = await callAfterPopup(() => TrezorConnect.cardanoGetPublicKey({
          path: `m/1854'/1815'/${accountIndex}'`,
          showOnTrezor: false,
          derivationType: fullTrezorParams.derivationType,
        }));
        if (!exported.success) {
          throw new errors.TransportError('Failed to export multisig account public key', connectError(exported));
        }
        // Connect 10: the 64-byte extended key is `xpub` (`publicKey` is the raw key).
        if (!/^[0-9a-f]{128}$/i.test(exported.payload.xpub)) {
          throw new errors.HwMappingError('Trezor returned an invalid multisig account public key');
        }
        const multisigXpub = bech32.encode('xpub', bech32.toWords(Buffer.from(exported.payload.xpub, 'hex')), 1023);
        expectedPublicKeys.splice(0, expectedPublicKeys.length,
          this.derivePublicKeyFromXpub(multisigXpub, { role: KeyRole.External, index: 0 }));
      }
      const signatures = new Map<Ed25519PublicKeyHex, Ed25519SignatureHex>();

      for (const witness of witnessesArray) {
        const publicKey = Ed25519PublicKeyHex(witness.pubKey);
        const signature = Ed25519SignatureHex(witness.signature);

        // For Plutus transactions, trust ALL signatures from Trezor
        // Trezor analyzes the transaction structure and signs with the correct keys
        // This includes script inputs, collateral, and other Plutus-specific signing requirements
        if (signingMode === PROTO.CardanoTxSigningMode.PLUTUS_TRANSACTION) {
          signatures.set(publicKey, signature);
        } else if (expectedPublicKeys.includes(publicKey)) {
          // For non-Plutus transactions, only include expected signatures (security measure)
          signatures.set(publicKey, signature);
        }
      }

      return signatures;
    } catch (error) {
      const innerCode = (error as { innerError?: { code?: string } } | null)?.innerError?.code;
      if (innerCode === 'Failure_ActionCancelled') {
        throw new errors.AuthenticationError('Transaction signing aborted', error);
      }
      throw transportTypedError(error);
    }
  },

  /**
   * Derive public key from xPub for a given derivation path
   * This avoids calling Trezor device for each public key
   */
  derivePublicKeyFromXpub(xPub: string, derivationPath: AccountKeyDerivationPath): Ed25519PublicKeyHex {
    try {
      // Get Bip32PublicKey from xPub string
      const bip32PubKey = getPublicKey(xPub);

      // Derive the child key using the derivation path
      const childKey = bip32PubKey.derive([derivationPath.role, derivationPath.index]);

      // Get the raw Ed25519 public key and convert to hex
      const rawKey = childKey.toRawKey();
      const publicKeyHex: Ed25519PublicKeyHex = rawKey.hex();

      return publicKeyHex;
    } catch (error) {
      console.error('[TREZOR] Failed to derive public key from xPub:', error);
      throw error;
    }
  },

  /**
   * Sign arbitrary data (CIP-8 / CIP-30)
   * @param address - Address to sign with
   * @param payload - Data to sign (hex)
   * @param networkId - Network Id
   * @param keys - The wallet's keys; the signing path is the matched key's
   * @param rewardHeader - Only for a stake key: put the reward address in the COSE `address`
   *   header (the device's REWARD address parameters), as software and Ledger signers do. Without
   *   it the device puts the key's hash there. Opt-in, so dApp signing is unchanged.
   */
  async signData(
    address: string,
    payload: string,
    networkId: number,
    keys: Keys,
    /** The wallet's own (`trezorDerivationOf`). */
    derivationType: TrezorDerivationType,
    rewardHeader?: { readonly protocolMagic: number },
  ): Promise<{
    signatureHex: string;
    signingPublicKeyHex: string;
    addressFieldHex: string;
  }> {
    await this.init();
    if (!isTrezorDerivationType(derivationType)) throw new Error('Unknown Trezor derivation type');

    try {
      // Normalize address to bech32 for matching against wallet keys
      // DApps may pass hex (CIP-30 spec) or bech32 — keys store bech32
      let normalizedAddress = address;
      if (!address.startsWith('addr') && !address.startsWith('stake')) {
        try {
          const addressBytes = Buffer.from(address, 'hex');
          normalizedAddress = Cardano.Address.fromBytes(addressBytes).toBech32();
        } catch {
          // Keep original if conversion fails
        }
      }

      // Only sign for an address this wallet actually owns. Search payment,
      // change, AND stake keys (mirrors the PRF signData path). A dApp-supplied
      // address that matches none must be REJECTED — never fall back to signing
      // with the stake key over an arbitrary payload for an address we don't own.
      const matchingKey =
        keys.payment.find(key => key.address === normalizedAddress) ||
        keys.change.find(key => key.address === normalizedAddress) ||
        keys.stake.find(key => key.address === normalizedAddress);

      if (!matchingKey?.path) {
        throw new Error('Address not found in wallet keys');
      }
      const derivationPath: string = matchingKey.path;
      const isStakeKey = keys.stake.some(key => key.address === normalizedAddress && key.path === derivationPath);
      if (rewardHeader && !isStakeKey) {
        throw new Error('A reward address header needs a stake key');
      }

      // Sign the message with Trezor using the correct parameter structure
      const result = await TrezorConnect.cardanoSignMessage({
        path: derivationPath,
        payload,  // Required: hex-encoded payload
        networkId,
        hashPayload: false,  // Don't hash, the payload is already in correct format
        derivationType,
        ...(rewardHeader ? {
          protocolMagic: rewardHeader.protocolMagic,
          addressParameters: { addressType: PROTO.CardanoAddressType.REWARD, stakingPath: derivationPath },
        } : {}),
      } as Trezor.CardanoSignMessage);

      if (!result.success) {
        const errorMessage = connectError(result).message || 'Failed to sign data';
        throw new Error(errorMessage);
      }

      // Convert response to expected format for CIP-8/CIP-30
      // The website expects COSE-formatted data (CBOR Object Signing and Encryption)
      // Trezor returns both plain and COSE-formatted values:
      //   - coseKey: COSE_Key formatted public key
      //   - coseSignature: COSE_Sign1 formatted signature
      return {
        signatureHex: result.payload.coseSignature,  // Use COSE_Sign1 format
        signingPublicKeyHex: result.payload.coseKey,  // Use COSE_Key format
        addressFieldHex: address,  // Address is already in hex format
      };

    } catch (error) {
      console.error('[TREZOR] Data signing failed:', error);
      throw error;
    }
  },

  /**
   * Create GroupedAddress[] from a Keys object for Trezor transaction context
   * Maps wallet keys to the format expected by TrezorTxTransformerContext
   */
  createKnownAddressesFromKeys(keys: Keys, network: NetworkInfo): GroupedAddress[] {
    const knownAddresses: GroupedAddress[] = [];
    const accountIndex = accountIndexFromKeys(keys);

    // Process payment addresses (External)
    keys.payment.forEach((key: Key, _arrayIndex: number) => {
      if (key.address && key.path) {
        try {
          const networkId = network.networkId === 1 ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet;
          const pathArray = hdPathToArray(key.path);
          const derivationIndex = pathArray[pathArray.length - 1]; // Last index in the path

          knownAddresses.push({
            type: AddressType.External, // Payment addresses are external
            index: derivationIndex,
            networkId,
            accountIndex,
            address: key.address as Cardano.PaymentAddress,
            rewardAccount: toStakeAddress(key.address, networkId) as Cardano.RewardAccount,
            stakeKeyDerivationPath: this.getStakeKeyDerivationPath(key, keys.stake)
          });
        } catch (error) {
          console.warn(`[TREZOR] Failed to process payment address ${key.address}:`, error);
        }
      }
    });

    // Process change addresses (Internal)
    keys.change.forEach((key: Key, _arrayIndex: number) => {
      if (key.address && key.path) {
        try {
          const networkId = network.networkId === 1 ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet;
          const pathArray = hdPathToArray(key.path);
          const derivationIndex = pathArray[pathArray.length - 1]; // Last index in the path
          knownAddresses.push({
            type: AddressType.Internal, // Change addresses are internal
            index: derivationIndex,
            networkId,
            accountIndex,
            address: key.address as Cardano.PaymentAddress,
            rewardAccount: toStakeAddress(key.address, networkId) as Cardano.RewardAccount,
            stakeKeyDerivationPath: this.getStakeKeyDerivationPath(key, keys.stake)
          });
        } catch (error) {
          console.warn(`[TREZOR] Failed to process change address ${key.address}:`, error);
        }
      }
    });

    // Process stake/reward addresses
    if (keys.stake && keys.stake.length > 0) {
      keys.stake.forEach((key: Key, _arrayIndex: number) => {
        if (key.address && key.path) {
          try {
            const networkId = network.networkId === 1 ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet;
            const pathArray = hdPathToArray(key.path);
            const derivationIndex = pathArray[pathArray.length - 1]; // Last index in the path

            // For stake addresses, we add them as reward accounts
            knownAddresses.push({
              type: AddressType.External, // Stake addresses use External type
              index: derivationIndex,
              networkId,
              accountIndex,
              address: key.address as Cardano.PaymentAddress, // The stake address itself
              rewardAccount: key.address as Cardano.RewardAccount, // Same as address for stake keys
              stakeKeyDerivationPath: {
                role: KeyRole.Stake,
                index: derivationIndex
              } as AccountKeyDerivationPath
            });
          } catch (error) {
            console.warn(`[TREZOR] Failed to process stake address ${key.address}:`, error);
          }
        }
      });
    }

    return knownAddresses;
  },

  /**
   * Get a stake key derivation path for a payment address
   */
  getStakeKeyDerivationPath(paymentKey: Key, stakeKeys: Key[]): AccountKeyDerivationPath | undefined {
    try {
      // Find the associated stake key for this payment address
      const paymentAddress: Cardano.Address = Cardano.Address.fromString(paymentKey.address);

      if (paymentAddress.getType() === Cardano.AddressType.BasePaymentKeyStakeKey ||
        paymentAddress.getType() === Cardano.AddressType.BasePaymentScriptStakeKey) {

        // For base addresses, we need to provide a stake key derivation path
        // Since asReward() is returning undefined, let's use the first available stake key
        if (stakeKeys && stakeKeys.length > 0 && stakeKeys[0].path) {
          const pathArray = hdPathToArray(stakeKeys[0].path);
          return {
            role: KeyRole.Stake,
            index: pathArray[pathArray.length - 1] // The last element is the index
          } as AccountKeyDerivationPath;
        }
      }

      return undefined; // No stake key derivation path for enterprise addresses
    } catch (error) {
      console.warn('[TREZOR] Failed to get stake key derivation path:', error);
      return undefined;
    }
  },

  // ============================================================================
  // BITCOIN TREZOR INTEGRATION
  // ============================================================================

  /**
   * Initialize Bitcoin Trezor connection and get the account's extended public key
   * @param addressType - Bitcoin address type ('legacy', 'segwit', 'taproot')
   * @param accountIndex - Account index (default 0)
   * @param network - The wallet's network: picks Connect's coin and the path's coin type
   * @returns Bitcoin xpub, in the wallet's form, and device info
   */
  async initBitcoinTrezor(addressType: string = 'segwit', accountIndex: number = 0, network: string = 'Mainnet'): Promise<{
    xpub: string;
    deviceLabel: string;
    firmwareVersion: string;
  }> {
    await this.init();

    const result = await TrezorConnect.getPublicKey({
      path: bitcoinAccountPath(network, addressType, accountIndex),
      coin: trezorCoin(network),
      crossChain: false,
    });

    if (!result.success) {
      throw new Error(connectError(result).message || 'Failed to get Bitcoin public key from Trezor');
    }

    // Get device features for device info
    const features = await callAfterPopup(() => TrezorConnect.getFeatures());
    const deviceLabel = features.success ? features.payload.label : 'Trezor';
    const firmwareVersion = features.success
      ? `${features.payload.major_version}.${features.payload.minor_version}.${features.payload.patch_version}`
      : 'Unknown';

    return {
      // On testnet the device answers with a tpub; the wallet stores every account key as an xpub.
      xpub: toAccountXpub(result.payload.xpub),
      deviceLabel,
      firmwareVersion,
    };
  },

  /**
   * Get Bitcoin address from Trezor with optional verification on device screen
   * @param addressType - Bitcoin address type
   * @param accountIndex - Account index
   * @param addressIndex - Address index
   * @param isChange - Internal (change) address or external (receive)
   * @param verify - Display address on device for verification
   * @param network - The wallet's network: picks Connect's coin and the path's coin type
   * @returns Bitcoin address
   */
  async getBitcoinAddress(
    addressType: string = 'segwit',
    accountIndex: number = 0,
    addressIndex: number = 0,
    isChange: boolean = false,
    verify: boolean = false,
    network: string = 'Mainnet'
  ): Promise<string> {
    await this.init();

    const path = bitcoinAddressPath(network, addressType, accountIndex, isChange, addressIndex);
    let scriptType: 'SPENDADDRESS' | 'SPENDWITNESS' | 'SPENDTAPROOT';

    switch (addressType) {
      case 'legacy':
        scriptType = 'SPENDADDRESS'; // P2PKH
        break;
      case 'taproot':
        scriptType = 'SPENDTAPROOT'; // P2TR
        break;
      case 'segwit':
      default:
        scriptType = 'SPENDWITNESS'; // P2WPKH
        break;
    }

    const result = await TrezorConnect.getAddress({
      path,
      coin: trezorCoin(network),
      showOnTrezor: verify,
      scriptType,
    });

    if (!result.success) {
      throw new Error(connectError(result).message || 'Failed to get Bitcoin address from Trezor');
    }

    return result.payload.address;
  },

  /**
   * Sign a Bitcoin transaction (PSBT) with the Trezor's account
   * @param psbt - Unsigned PSBT, hex or base64
   * @param account - The wallet's account: its xpub, network, address type and index
   * @returns The same PSBT with the device's signatures, in hex (not finalized)
   */
  async signBitcoinTransaction(psbt: string, account: BitcoinHardwareAccount): Promise<string> {
    await this.init();

    const unsigned = parseBitcoinPsbt(psbt, account.network);
    const result = await TrezorConnect.signTransaction(trezorSignTransactionParams(unsigned, account));

    if (!result.success) {
      const failure = connectError(result);
      // The code (Failure_ActionCancelled when the user rejects) is kept for the caller.
      throw new Error(failure.message || 'Failed to sign Bitcoin transaction with Trezor', { cause: { code: failure.code } });
    }

    return mergeTrezorSignatures(unsigned, result.payload.serializedTx).toHex();
  },

  /**
   * Sign a message (BIP-137) with the key of the account's first receiving address,
   * m/purpose'/coin'/account'/0/0. The device shows the message and asks to confirm.
   * @param message - UTF-8 text
   * @param account - The wallet's account: its network, address type and index
   * @returns Base64: header byte (with the native SegWit hint for such an account), then r and s
   */
  async signBitcoinMessage(message: string, account: BitcoinHardwareAccount): Promise<string> {
    await this.init();

    const addressType = account.addressType || 'segwit';
    // A message signature (BIP-137) cannot prove a Taproot address, so none is asked for.
    if (addressType === 'taproot') throw new Error('A Taproot address cannot be proven with a message signature');
    const result = await TrezorConnect.signMessage({
      path: bitcoinAddressPath(account.network, addressType, account.accountIndex, false, 0),
      coin: trezorCoin(account.network),
      message,
      scriptType: addressType === 'legacy' ? 'SPENDADDRESS' : 'SPENDWITNESS',
    });

    if (!result.success) {
      const failure = connectError(result);
      // The code (Failure_ActionCancelled when the user rejects) is kept for the caller.
      throw new Error(failure.message || 'Failed to sign the message with Trezor', { cause: { code: failure.code } });
    }

    return result.payload.signature;
  },

  /**
   * Verify Bitcoin address on Trezor device screen
   * @param addressType - Bitcoin address type
   * @param accountIndex - Account index
   * @param addressIndex - Address index
   * @param isChange - Internal or external address
   * @param network - The wallet's network
   */
  async verifyBitcoinAddress(
    addressType: string = 'segwit',
    accountIndex: number = 0,
    addressIndex: number = 0,
    isChange: boolean = false,
    network: string = 'Mainnet'
  ): Promise<string> {
    return await this.getBitcoinAddress(addressType, accountIndex, addressIndex, isChange, true, network);
  },
};
