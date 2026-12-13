/**
 * A Cardano transaction body as a Trezor Connect request (`cardanoSignTransaction`), without Connect:
 * moved here unchanged from `trezor.ts` so that the vault's own Trezor entry
 * (`gerovault/trezor/trezorVaultTx.ts`) can map and check a body before any device call, and on a
 * page that never loads Connect. `trezor.ts` imports it for the wallet's own signer.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import type * as Trezor from '@trezor/connect-webextension';
// The protobuf enums only: the package root also builds a ProtobufManager.
import * as PROTO from '@trezor/protobuf/lib/definitions';
import { AddressType, GroupedAddress, KeyPurpose, KeyRole, util } from '@cardano-sdk/key-management';
import type { BIP32Path } from '@cardano-sdk/crypto';
import {
  trezorCertificates,
  trezorInputs,
  trezorReferenceInputs,
  trezorRequiredSigners,
  trezorWithdrawals,
  type TrezorKeyContext,
} from '@/shared/utils/trezorWitnesses';

/**
 * Trezor transaction transformer context
 * Contains all information needed to transform Cardano SDK transactions to Trezor format
 */
export interface TrezorTxTransformerContext {
  accountIndex: number;
  chainId: {
    networkId: number;
    networkMagic: number;
  };
  knownAddresses: GroupedAddress[];
  /** The key set and UTxOs that decide which keys sign (trezorWitnesses.ts). */
  keyContext: TrezorKeyContext;
  outputsFormat?: PROTO.CardanoTxOutputSerializationFormat[];
  collateralReturnFormat?: PROTO.CardanoTxOutputSerializationFormat;
  tagCborSets?: boolean;
}

/**
 * Convert BIP32 path array to string format
 * Example: [2147485500, 2147485463, 2147483648, 0, 0] -> "m/1852'/1815'/0'/0/0"
 */
export const bip32PathToString = (path: BIP32Path): string => {
  return 'm/' + path.map((index) => {
    // Hardened indices have bit 31 set (>= 0x80000000)
    const isHardened = index >= 0x80000000;
    const value = isHardened ? index - 0x80000000 : index;
    return isHardened ? `${value}'` : `${value}`;
  }).join('/');
};

/**
 * Compare asset names canonically for sorting
 * Shorter asset names come first, then lexicographic order
 */
const compareAssetNameCanonically = (a: Trezor.CardanoToken, b: Trezor.CardanoToken): number => {
  if (a.assetNameBytes.length === b.assetNameBytes.length) {
    return a.assetNameBytes > b.assetNameBytes ? 1 : -1;
  } else if (a.assetNameBytes.length > b.assetNameBytes.length) {
    return 1;
  }
  return -1;
};

/**
 * Compare policy IDs canonically for sorting
 * Policy IDs are always the same length, so direct lexicographic comparison
 */
const comparePolicyIdCanonically = (a: Trezor.CardanoAssetGroup, b: Trezor.CardanoAssetGroup): number =>
  a.policyId > b.policyId ? 1 : -1;

/**
 * Convert TokenMap to Trezor AssetGroups with canonical sorting
 * Matches official SDK implementation from @cardano-sdk/hardware-trezor/transformers/assets.ts
 */
const mapTokenMap = (tokenMap?: Cardano.TokenMap, isMint?: boolean): Trezor.CardanoAssetGroup[] | undefined => {
  if (!tokenMap || tokenMap.size === 0) return undefined;

  const groupedByPolicy = new Map<string, Trezor.CardanoToken[]>();

  // Group tokens by policy ID
  for (const [assetId, amount] of tokenMap.entries()) {
    const policyId = Cardano.AssetId.getPolicyId(assetId);
    const assetName = Cardano.AssetId.getAssetName(assetId);

    if (!groupedByPolicy.has(policyId)) {
      groupedByPolicy.set(policyId, []);
    }

    groupedByPolicy.get(policyId)!.push({
      assetNameBytes: assetName,
      ...(isMint ? { mintAmount: amount.toString() } : { amount: amount.toString() }),
    });
  }

  // Build asset groups with canonical sorting
  const assetGroups: Trezor.CardanoAssetGroup[] = [];
  for (const [policyId, tokens] of groupedByPolicy.entries()) {
    // Sort tokens within each policy group by asset name
    tokens.sort(compareAssetNameCanonically);

    assetGroups.push({
      policyId,
      tokenAmounts: tokens,
    });
  }

  // Sort asset groups by policy ID
  assetGroups.sort(comparePolicyIdCanonically);

  return assetGroups;
};

/**
 * The output's reference script, as the bytes it has in the transaction.
 */
const getScriptHex = (output: Serialization.TransactionOutput): string | undefined => {
  const scriptRef = output.scriptRef();
  if (!scriptRef) return undefined;
  return scriptRef.toCbor();
};

/**
 * The output's inline datum, as the bytes it has in the transaction.
 */
const getInlineDatum = (output: Serialization.TransactionOutput): string | undefined =>
  output.datum()?.asInlineData()?.toCbor();

/**
 * `Trezor.CardanoOutput` is a union: an output carries EITHER a plain `address`
 * string OR `addressParameters`, never both. The builder below fills the shared
 * fields first and picks the branch afterwards, so it needs a shape where both
 * are optional; the return re-asserts the union once exactly one is set.
 */
type MutableCardanoOutput = Omit<Trezor.CardanoOutput, 'address' | 'addressParameters'> & {
  address?: string;
  addressParameters?: Trezor.CardanoAddressParameters;
};

/**
 * Convert a transaction output to Trezor format with Babbage-era support
 * Includes inline datum and reference script handling
 *
 * Takes the output as the transaction holds it. The device serializes each output back from
 * these params and hashes the body, so the inline datum and reference script must go over as
 * their original bytes. Re-encoding them from the Core value, as @cardano-sdk/hardware-trezor
 * does, changes any not in the SDK's own encoding (a definite-length list datum comes back
 * indefinite-length), and signTransaction then fails with "Trezor computed a different
 * transaction id".
 */
const toTxOut = (output: { index: number; txOut: Serialization.TransactionOutput; isCollateral?: boolean }, context: TrezorTxTransformerContext): Trezor.CardanoOutput => {
  const txOut = output.txOut.toCore();
  const { knownAddresses, outputsFormat, collateralReturnFormat } = context;

  // Find if this is one of our addresses
  const knownAddress = knownAddresses.find((addr: GroupedAddress) => addr.address === txOut.address);

  const format = output.isCollateral ? collateralReturnFormat : outputsFormat?.[output.index];
  const isBabbage = format === PROTO.CardanoTxOutputSerializationFormat.MAP_BABBAGE;

  const baseOutput: MutableCardanoOutput = {
    amount: txOut.value.coins.toString(),
    tokenBundle: mapTokenMap(txOut.value.assets),
    format,
    // Datum hash (always included if present)
    datumHash: txOut.datumHash?.toString(),
    // Inline datum (Babbage format only)
    inlineDatum: isBabbage ? getInlineDatum(output.txOut) : undefined,
    // Reference script (Babbage format only)
    referenceScript: isBabbage ? getScriptHex(output.txOut) : undefined,
  };

  // Check if this is a script address (script addresses should always use address string, not addressParameters)
  const address = Cardano.Address.fromString(txOut.address);
  const addressType = address?.getType();
  const isScriptAddress = addressType === Cardano.AddressType.BasePaymentScriptStakeKey ||
                          addressType === Cardano.AddressType.BasePaymentScriptStakeScript ||
                          addressType === Cardano.AddressType.BasePaymentKeyStakeScript ||
                          addressType === Cardano.AddressType.EnterpriseScript ||
                          addressType === Cardano.AddressType.RewardScript;

  if (knownAddress && !isScriptAddress) {
    // Change output (our address, not a script) - use address parameters
    const stakeKeyPathArray = knownAddress.stakeKeyDerivationPath
      ? util.accountKeyDerivationPathToBip32Path(context.accountIndex, knownAddress.stakeKeyDerivationPath, KeyPurpose.STANDARD)
      : undefined;

    const paymentKeyPathArray = util.accountKeyDerivationPathToBip32Path(
      context.accountIndex,
      { role: knownAddress.type === AddressType.External ? KeyRole.External : KeyRole.Internal, index: knownAddress.index },
      KeyPurpose.STANDARD
    );

    baseOutput.addressParameters = {
      addressType: PROTO.CardanoAddressType.BASE,
      path: bip32PathToString(paymentKeyPathArray),
      stakingPath: stakeKeyPathArray ? bip32PathToString(stakeKeyPathArray) : undefined,
    };
  } else {
    // External output or script address - use address string
    baseOutput.address = txOut.address;
  }

  return baseOutput as Trezor.CardanoOutput;
};

const mapTxOuts = (outputs: Serialization.TransactionOutput[], context: TrezorTxTransformerContext): Trezor.CardanoOutput[] =>
  outputs.map((txOut, index) => toTxOut({ index, txOut }, context));

const mapAuxiliaryData = (hash: string): Trezor.CardanoAuxiliaryData => ({
  hash,
  cVoteRegistrationParameters: undefined,
});

/**
 * Transform Cardano SDK transaction body to Trezor format
 * Outputs map from the serialized body, the rest from its Core value (see toTxOut).
 */
export const txToTrezor = async (
  txBody: Serialization.TransactionBody,
  context: TrezorTxTransformerContext
): Promise<Omit<Trezor.CardanoSignTransaction, 'signingMode' | 'derivationType'>> => {
  const body = txBody.toCore();
  const collateralReturn = txBody.collateralReturn();
  return {
    inputs: trezorInputs(body.inputs, context.keyContext),
    outputs: mapTxOuts(txBody.outputs(), context),
    fee: body.fee.toString(),
    ttl: body.validityInterval?.invalidHereafter?.toString(),
    protocolMagic: context.chainId.networkMagic,
    networkId: context.chainId.networkId,
    certificates: trezorCertificates(body.certificates, context.keyContext),
    withdrawals: trezorWithdrawals(body.withdrawals, context.keyContext),
    validityIntervalStart: body.validityInterval?.invalidBefore?.toString(),
    auxiliaryData: body.auxiliaryDataHash ? mapAuxiliaryData(body.auxiliaryDataHash) : undefined,
    mint: mapTokenMap(body.mint, true),
    scriptDataHash: body.scriptIntegrityHash?.toString(),
    collateralInputs: body.collaterals ? trezorInputs(body.collaterals, context.keyContext) : undefined,
    requiredSigners: trezorRequiredSigners(body.requiredExtraSignatures, context.keyContext),
    collateralReturn: collateralReturn ? toTxOut({ index: 0, txOut: collateralReturn, isCollateral: true }, context) : undefined,
    totalCollateral: body.totalCollateral?.toString(),
    referenceInputs: body.referenceInputs ? trezorReferenceInputs(body.referenceInputs) : undefined,
    // Not `!!body.networkId`: a testnet's network id is 0, and leaving it out changes the body.
    includeNetworkId: body.networkId !== undefined,
    tagCborSets: context.tagCborSets,
  };
};
