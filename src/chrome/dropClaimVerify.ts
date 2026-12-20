// The wallet's own check of a Gero Drops claim transaction Nexus built, before anything is
// signed. Pure and fail closed: every rule below either holds or the claim is refused with a
// DropClaimVerifyError naming the rule. Nothing Nexus says about the transaction is trusted;
// only the CBOR is read, against the quote and the wallet's own UTxOs.
//
// The wallet keeps no list of treasury addresses, so the claim is checked by CONSERVATION of the
// wallet's own value. Every input must be resolved by the caller: either one of the wallet's
// proven UTxOs (at one of its key addresses) or a hash-proven foreign output (the treasury): a
// plain output (no datum, no reference script) at a KEY payment credential that is no listed key
// of the wallet. `walletPaymentKeyHashes` must therefore be EVERY payment and change key the
// signer would sign with, and `walletSignableKeyHashes` every key of every group it holds
// (stake, DRep, CC ...), taken from the same key set given to signTx; a key missing from them
// is a key whose UTxOs could pass as treasury. What a claim that passes can do to the wallet:
//  - spend some of its own UTxOs, every lovelace of which comes back to one of its own key
//    addresses except at most the network fee (<= maxNetworkFee) plus Gero's fee
//    (<= maxProjectFee, paid exactly, once, to the quoted fee address);
//  - return every token those UTxOs hold, and add at least the quoted amount of each quoted
//    token, to its own key addresses, in plain outputs (no datum, no reference script);
//  - require exactly the wallet's stake key as signer, until exactly the quoted TTL.
// It cannot mint, burn, certify, withdraw, vote, propose, donate, carry metadata, use
// collateral, reference inputs or scripts. What the treasury's own value does is not the
// wallet's business: conservation already bounds what the wallet pays.
//
// Why every input must be resolved: a vkey witness for key K authorises EVERY input at K, not
// only the ones the signer looked at. An input the wallet did not list (unsynced, confirming,
// withheld) but that sits at one of its keys would be spent by the signature the wallet gives
// for a listed one, and its value could leave as "treasury change". So an unresolved input is
// refused, and a foreign input at any of the wallet's keys (payment keys or stake key) too.
// A foreign input at a SCRIPT credential is refused as well: Babbage lets a spent input carry
// the reference script, so a native script such as sig(K_wallet) would be satisfied by the
// wallet's own witness while its value stays outside conservation. Foreign inputs carrying a
// reference script or a datum are refused for the same reason: the treasury's are plain.
// The transaction must also balance exactly against the resolved values (ADA and every token),
// which catches a resolution that lies about a foreign input's value.

import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { forEachAsset } from '@/api/nexusInputSelection';
import type { DropClaimBuilt } from '@/api/drops-api';
import { checkForbiddenFields, outputNetwork, paysOwnKey, readTransaction, refOf } from '@/chrome/txVerifyCommon';

export type DropClaimVerifyCode =
  | 'CONTEXT'
  | 'TX_ID'
  | 'QUOTE'
  | 'NETWORK'
  | 'FORBIDDEN_FIELD'
  | 'COLLATERAL'
  | 'WITNESS'
  | 'VALIDITY'
  | 'SIGNERS'
  | 'INPUTS'
  | 'NETWORK_FEE'
  | 'PROJECT_FEE'
  | 'OUTPUTS'
  | 'FEE_OUTPUT'
  | 'WALLET_TOKENS'
  | 'TOKENS'
  | 'ADA'
  | 'BALANCE';

export class DropClaimVerifyError extends Error {
  constructor(readonly code: DropClaimVerifyCode, detail: string) {
    super(`Drop claim refused (${code}): ${detail}`);
    this.name = 'DropClaimVerifyError';
  }
}

function refuse(code: DropClaimVerifyCode, detail: string): never {
  throw new DropClaimVerifyError(code, detail);
}

/** One of the wallet's own UTxOs, as the background holds it. */
export interface WalletUtxoValue {
  /** Bech32 address. */
  address: string;
  lovelace: bigint;
  /** Unit (policy id + asset name, lowercase hex) to quantity. */
  assets: ReadonlyMap<string, bigint>;
}

/** A foreign output the claim spends, read from its hash-proven creating transaction. */
export interface ResolvedOutput extends WalletUtxoValue {
  hasDatum: boolean;
  hasScriptRef: boolean;
}

/**
 * Everything the verifier compares the transaction against. Keys of `walletUtxos` and
 * `foreignInputs` are `txHash#index` (64 hex, case-insensitive, index without leading zeros).
 *
 * The CALLER (W4) must fill the two maps from proven data only:
 *  - `walletUtxos`: only outputs the UTxO proof gate has proven (`partition`, provenInputs.ts),
 *    never `walletStore.utxos` as such (it holds reports still being confirmed);
 *  - `foreignInputs`: only outputs read from a creating transaction whose CBOR hashes to the
 *    output's tx id (the gero-backend CBOR client, as provenInputs.ts does).
 * Every input of the transaction must be in exactly one of them.
 */
export interface DropClaimVerifyContext {
  /** The wallet's proven spendable UTxOs by `txHash#index`. */
  walletUtxos: ReadonlyMap<string, WalletUtxoValue>;
  /** Every other input (the treasury's), hash-proven, by `txHash#index`. */
  foreignInputs: ReadonlyMap<string, ResolvedOutput>;
  /** Bech32 of the wallet's own key-payment addresses. */
  walletAddresses: ReadonlySet<string>;
  /** The wallet's own payment key hashes: where value counts as back to the wallet. */
  walletPaymentKeyHashes: ReadonlySet<string>;
  /**
   * EVERY key hash the signer holds, of every group of its key set (payment, change, stake,
   * DRep, CC cold and hot, ...). A foreign input at any of them is refused: the wallet's witness
   * for that key would authorise it. Must include walletPaymentKeyHashes and stakeKeyHash.
   */
  walletSignableKeyHashes: ReadonlySet<string>;
  /** The wallet's stake key hash: the one required signer. */
  stakeKeyHash: string;
  /** What Nexus said it built. */
  quoted: DropClaimBuilt;
  /** Highest network fee accepted (1 ADA). */
  maxNetworkFee: bigint;
  /** Highest Gero fee accepted (2 ADA). */
  maxProjectFee: bigint;
}

/** What the review screen shows, read from the verified transaction. */
export interface DropClaimSummary {
  txId: string;
  networkFee: bigint;
  claimFeeLovelace: bigint;
  /** Null when no Gero fee is due (the quote named no fee address). */
  feeAddress: string | null;
  /** Every unit the wallet gains (back-to-wallet outputs minus wallet inputs), sorted by unit. */
  tokensReceived: { unit: string; amount: bigint }[];
  /** Lovelace the wallet's inputs hold minus what comes back to it; negative when the treasury tops it up. */
  walletLovelaceOut: bigint;
}

const HEX56 = /^[0-9a-f]{56}$/;
const ASSET_NAME = /^(?:[0-9a-f]{2}){0,32}$/;
const UNIT = /^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/;
const REF = /^[0-9a-f]{64}#(?:0|[1-9][0-9]{0,9})$/;

const add = (map: Map<string, bigint>, unit: string, quantity: bigint) => map.set(unit, (map.get(unit) ?? 0n) + quantity);

/**
 * Check `txCbor` against the claim quote and return what it does, or throw DropClaimVerifyError.
 * `txId` is the id the signer is about to sign; it must equal the id computed here from the body's
 * own bytes, and the quote's `txHash`.
 */
export function verifyDropClaim(txCbor: string, txId: string, ctx: DropClaimVerifyContext): DropClaimSummary {
  const wallet = readContext(ctx);
  const { serialized, tx, txId: computedId } = readTransaction(txCbor, txId, refuse);
  if (String(ctx.quoted?.txHash ?? '').toLowerCase() !== computedId) refuse('TX_ID', 'the id differs from the quoted tx hash');
  // The SDK keeps the LAST of a repeated map key (a second fee or TTL) where the bytes say both.
  checkNoRepeatedKeys(serialized.body().toCbor(), 'body');
  checkNoRepeatedKeys(serialized.witnessSet().toCbor(), 'witness set');
  const body = tx.body;
  const quoted = ctx.quoted;

  // The quote itself.
  const claimFee = quotedClaimFee(quoted.claimFeeLovelace);
  const owed = quotedTokens(quoted.tokens);
  // No fee address is accepted only for a Gero fee of exactly 0: then no fee output is allowed at
  // all, and every output must go to the wallet or back to a spent treasury output's address.
  const noFeeAddress = quoted.feeAddress === null;
  if (noFeeAddress && claimFee !== 0n) refuse('QUOTE', 'a Gero fee is quoted without a fee address');
  const feeAddress = noFeeAddress ? null : String(quoted.feeAddress ?? '');
  const network = wallet.network;
  if (feeAddress !== null) {
    const feeNetwork = outputNetwork(feeAddress);
    if (feeNetwork === null) refuse('QUOTE', 'the fee address cannot be read');
    if (wallet.addresses.has(normaliseAddress(feeAddress)) || paysOwnKey(feeAddress, wallet.paymentKeys)) {
      refuse('QUOTE', "the fee address is the wallet's own");
    }
    // Network: the fee address and any body network id are the wallet's network.
    if (feeNetwork !== network) refuse('NETWORK', 'the fee address is of another network');
  }
  if (body.networkId !== undefined && body.networkId !== network) refuse('NETWORK', 'body network id differs');

  // Nothing but the claim.
  checkForbiddenFields(tx, refuse, 'claim');
  if (body.referenceInputs?.length) refuse('FORBIDDEN_FIELD', 'has reference inputs');
  if (body.scriptIntegrityHash !== undefined) refuse('FORBIDDEN_FIELD', 'has a script integrity hash');
  if (body.collaterals?.length || body.collateralReturn !== undefined || body.totalCollateral !== undefined) {
    refuse('COLLATERAL', 'a claim never needs collateral');
  }
  const witnessSet = serialized.witnessSet();
  if (
    witnessSet.nativeScripts()?.size()
    || witnessSet.plutusV1Scripts()?.size()
    || witnessSet.plutusV2Scripts()?.size()
    || witnessSet.plutusV3Scripts()?.size()
    || witnessSet.redeemers()?.size()
    || witnessSet.plutusData()?.size()
  ) {
    refuse('WITNESS', 'the witness set carries scripts, redeemers or datums');
  }

  // Validity: exactly the quoted TTL, no start.
  const validity = body.validityInterval;
  if (validity?.invalidBefore !== undefined) refuse('VALIDITY', 'has a validity start');
  if (validity?.invalidHereafter === undefined || Number(validity.invalidHereafter) !== quoted.ttlSlot) {
    refuse('VALIDITY', 'the TTL is missing or not the quoted one');
  }

  // Required signers: exactly the wallet's stake key, which the quote names too.
  const stake = wallet.stake;
  if (String(quoted.requiredSigner ?? '').toLowerCase() !== stake) {
    refuse('SIGNERS', 'the quoted required signer is not the wallet stake key');
  }
  const signers = (body.requiredExtraSignatures ?? []).map((s) => String(s).toLowerCase());
  if (signers.length !== 1 || signers[0] !== stake) refuse('SIGNERS', 'must require exactly the wallet stake key');

  // Inputs: every one resolved, either the wallet's own at its key addresses or foreign (the
  // treasury) at none of the wallet's keys.
  const inputRefs = body.inputs.map((input) => refOf(input).toLowerCase());
  if (new Set(inputRefs).size !== inputRefs.length) refuse('INPUTS', 'repeats an input');
  let walletIn = 0n;
  const walletTokensIn = new Map<string, bigint>();
  let totalIn = 0n;
  const tokensIn = new Map<string, bigint>();
  let walletInputs = 0;
  for (const ref of inputRefs) {
    const own = wallet.utxos.get(ref);
    const foreign = wallet.foreign.get(ref);
    if (own && foreign) refuse('INPUTS', `${ref} is resolved both as the wallet's and as foreign`);
    if (own) {
      // OX Agent: [javascript-authorization-security] Refuses a wallet input that is not at one of the wallet's own key addresses
      if (!wallet.addresses.has(normaliseAddress(own.address)) || !paysOwnKey(own.address, wallet.paymentKeys)) {
        refuse('INPUTS', `${ref} is not at a key address of the wallet`);
      }
      walletInputs++;
      walletIn += own.lovelace;
      for (const [unit, quantity] of own.assets) add(walletTokensIn, unit, quantity);
    } else if (foreign) {
      checkForeignInput(ref, foreign, wallet, network);
    } else {
      refuse('INPUTS', `${ref} is not resolved`);
    }
    const value = (own ?? foreign)!;
    totalIn += value.lovelace;
    for (const [unit, quantity] of value.assets) add(tokensIn, unit, quantity);
  }
  if (walletInputs === 0) refuse('INPUTS', 'spends none of the wallet UTxOs');
  if (walletInputs === inputRefs.length) refuse('INPUTS', 'spends no treasury UTxO');

  // The addresses of the spent treasury outputs: where the treasury's change may go.
  const foreignAddresses = new Set(
    inputRefs.flatMap((ref) => {
      const foreign = wallet.foreign.get(ref);
      return foreign ? [normaliseAddress(foreign.address)] : [];
    }),
  );

  // Fees.
  if (body.fee > ctx.maxNetworkFee) refuse('NETWORK_FEE', 'the network fee is above the cap');
  if (claimFee > ctx.maxProjectFee) refuse('PROJECT_FEE', 'the Gero fee is above the cap');

  // Outputs: what comes back to the wallet, and Gero's fee.
  let walletBack = 0n;
  const walletTokensBack = new Map<string, bigint>();
  let feeOutputs = 0;
  let totalOut = body.fee;
  const tokensOut = new Map<string, bigint>();
  for (const output of body.outputs) {
    const address = String(output.address);
    totalOut += output.value.coins;
    forEachAsset(output, (unit, quantity) => add(tokensOut, unit.toLowerCase(), quantity));
    // OX Agent: [javascript-authorization-security] Counts an output as returned to the wallet only at one of the wallet's own key addresses
    if (wallet.addresses.has(normaliseAddress(address)) && paysOwnKey(address, wallet.paymentKeys)) {
      if (output.datum !== undefined || output.datumHash !== undefined || output.scriptReference !== undefined) {
        refuse('OUTPUTS', 'an output to the wallet carries a datum or a reference script');
      }
      walletBack += output.value.coins;
      forEachAsset(output, (unit, quantity) => add(walletTokensBack, unit.toLowerCase(), quantity));
      continue;
    }
    if (feeAddress !== null && address === feeAddress) {
      let assets = 0;
      forEachAsset(output, () => assets++);
      if (
        claimFee === 0n
        || output.value.coins !== claimFee
        || assets > 0
        || output.datum !== undefined
        || output.datumHash !== undefined
        || output.scriptReference !== undefined
      ) {
        refuse('FEE_OUTPUT', 'the fee output is not exactly the quoted Gero fee');
      }
      feeOutputs++;
      continue;
    }
    // OX Agent: [javascript-authorization-security] Refuses any output that is not the wallet, Gero's fee or a spent treasury output's own address (the treasury's change)
    if (!foreignAddresses.has(normaliseAddress(address))) refuse('OUTPUTS', 'pays an address that is neither the wallet, the Gero fee nor the treasury');
  }
  if (feeOutputs !== (claimFee > 0n ? 1 : 0)) refuse('FEE_OUTPUT', 'needs exactly one fee output when a Gero fee is due, none otherwise');

  // Tokens: the wallet loses none and gains at least the quoted amounts.
  for (const [unit, quantity] of walletTokensIn) {
    if ((walletTokensBack.get(unit) ?? 0n) < quantity) refuse('WALLET_TOKENS', `the wallet would lose ${unit}`);
  }
  const gained = (unit: string) => (walletTokensBack.get(unit) ?? 0n) - (walletTokensIn.get(unit) ?? 0n);
  for (const [unit, amount] of owed) {
    if (gained(unit) < amount) refuse('TOKENS', `does not pay the quoted ${unit} to the wallet`);
  }

  // ADA: the wallet pays at most the network fee plus Gero's fee.
  const walletLovelaceOut = walletIn - walletBack;
  if (walletLovelaceOut > body.fee + claimFee) refuse('ADA', 'the wallet pays more than the fees');

  // Balance: inputs equal outputs plus fee exactly, in ADA and in every token (nothing is minted),
  // so the resolved values cannot be lies the ledger would contradict.
  if (totalIn !== totalOut) refuse('BALANCE', 'ADA in and out do not balance against the resolved inputs');
  const units = new Set([...tokensIn.keys(), ...tokensOut.keys()]);
  for (const unit of units) {
    if ((tokensIn.get(unit) ?? 0n) !== (tokensOut.get(unit) ?? 0n)) refuse('BALANCE', `${unit} in and out do not balance`);
  }

  const tokensReceived = [...walletTokensBack.keys()]
    .filter((unit) => gained(unit) > 0n)
    .sort()
    .map((unit) => ({ unit, amount: gained(unit) }));

  return {
    txId: computedId,
    networkFee: body.fee,
    claimFeeLovelace: claimFee,
    feeAddress,
    tokensReceived,
    walletLovelaceOut,
  };
}

function quotedClaimFee(value: unknown): bigint {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) refuse('QUOTE', 'the Gero fee is not a whole number of lovelace');
  return BigInt(value);
}

function quotedTokens(tokens: DropClaimBuilt['tokens'] | undefined): Map<string, bigint> {
  if (!Array.isArray(tokens) || tokens.length === 0) refuse('QUOTE', 'names no token');
  const owed = new Map<string, bigint>();
  for (const token of tokens) {
    const policyId = String(token?.policyId ?? '').toLowerCase();
    const assetName = String(token?.assetNameHex ?? '').toLowerCase();
    if (!HEX56.test(policyId) || !ASSET_NAME.test(assetName)) refuse('QUOTE', 'names an unreadable token');
    if (typeof token.amount !== 'bigint' || token.amount <= 0n) refuse('QUOTE', 'names a token amount that is not positive');
    const unit = `${policyId}${assetName}`;
    if (owed.has(unit)) refuse('QUOTE', 'names a token twice');
    owed.set(unit, token.amount);
  }
  return owed;
}

interface WalletContext {
  utxos: Map<string, WalletUtxoValue>;
  foreign: Map<string, ResolvedOutput>;
  addresses: Set<string>;
  paymentKeys: Set<string>;
  /** Every key hash the signer holds (payment and stake keys included). */
  signableKeys: Set<string>;
  stake: string;
  network: Cardano.NetworkId;
}

/** Bech32 is case-insensitive: compare it in lower case. A Byron (base58) address is left as it is. */
function normaliseAddress(address: string): string {
  return address === address.toUpperCase() ? address.toLowerCase() : address;
}

/** The context, validated and with every ref, key hash and unit lowercased; anything malformed is CONTEXT. */
function readContext(ctx: DropClaimVerifyContext): WalletContext {
  if (!ctx || typeof ctx !== 'object') refuse('CONTEXT', 'no context');
  const stake = String(ctx.stakeKeyHash ?? '').toLowerCase();
  if (!HEX56.test(stake)) refuse('CONTEXT', 'the stake key hash is malformed');
  if (!(ctx.walletPaymentKeyHashes instanceof Set) || !(ctx.walletAddresses instanceof Set)) refuse('CONTEXT', 'the wallet keys or addresses are missing');
  const paymentKeys = new Set<string>();
  for (const key of ctx.walletPaymentKeyHashes) {
    const hash = String(key).toLowerCase();
    if (!HEX56.test(hash)) refuse('CONTEXT', 'a payment key hash is malformed');
    paymentKeys.add(hash);
  }
  if (!(ctx.walletSignableKeyHashes instanceof Set)) refuse('CONTEXT', 'the wallet signable keys are missing');
  const signableKeys = new Set<string>([...paymentKeys, stake]);
  for (const key of ctx.walletSignableKeyHashes) {
    const hash = String(key).toLowerCase();
    if (!HEX56.test(hash)) refuse('CONTEXT', 'a signable key hash is malformed');
    signableKeys.add(hash);
  }
  // Every wallet address: readable bech32, all on one network, at one of the listed payment keys.
  const addresses = new Set<string>();
  const networks = new Set<Cardano.NetworkId>();
  for (const address of ctx.walletAddresses) {
    if (typeof address !== 'string' || address.length === 0) refuse('CONTEXT', 'a wallet address is malformed');
    let parsed: Cardano.Address;
    try {
      parsed = Cardano.Address.fromBech32(normaliseAddress(address));
    } catch {
      return refuse('CONTEXT', 'a wallet address is not readable bech32');
    }
    const credential = (parsed.asBase() ?? parsed.asEnterprise() ?? parsed.asPointer())?.getPaymentCredential();
    if (credential?.type !== Cardano.CredentialType.KeyHash || !paymentKeys.has(String(credential.hash).toLowerCase())) {
      refuse('CONTEXT', 'a wallet address is not at one of the listed payment keys');
    }
    networks.add(parsed.getNetworkId());
    addresses.add(parsed.toBech32());
  }
  if (networks.size !== 1) refuse('CONTEXT', 'the wallet addresses are not of exactly one network');
  const network = [...networks][0];
  for (const cap of [ctx.maxNetworkFee, ctx.maxProjectFee]) {
    if (typeof cap !== 'bigint' || cap < 0n) refuse('CONTEXT', 'a fee cap is malformed');
  }
  const utxos = readOutputs(ctx.walletUtxos, false) as Map<string, WalletUtxoValue>;
  const foreign = readOutputs(ctx.foreignInputs, true) as Map<string, ResolvedOutput>;
  return { utxos, foreign, addresses, paymentKeys, signableKeys, stake, network };
}

function readOutputs(
  source: ReadonlyMap<string, WalletUtxoValue | ResolvedOutput> | undefined,
  resolved: boolean,
): Map<string, WalletUtxoValue | ResolvedOutput> {
  if (!(source instanceof Map)) refuse('CONTEXT', 'a UTxO map is missing');
  const out = new Map<string, WalletUtxoValue | ResolvedOutput>();
  for (const [key, value] of source) {
    const ref = String(key).toLowerCase();
    if (!REF.test(ref)) refuse('CONTEXT', `${String(key)} is not a txHash#index`);
    if (out.has(ref)) refuse('CONTEXT', `${ref} is listed twice`);
    if (!value || typeof value.address !== 'string' || value.address.length === 0) refuse('CONTEXT', `${ref} has no address`);
    if (typeof value.lovelace !== 'bigint' || value.lovelace < 0n) refuse('CONTEXT', `${ref} has a malformed lovelace amount`);
    if (!(value.assets instanceof Map)) refuse('CONTEXT', `${ref} has no asset map`);
    const assets = new Map<string, bigint>();
    for (const [unitKey, quantity] of value.assets) {
      const unit = String(unitKey).toLowerCase();
      if (!UNIT.test(unit) || typeof quantity !== 'bigint' || quantity <= 0n || assets.has(unit)) {
        refuse('CONTEXT', `${ref} has a malformed asset`);
      }
      assets.set(unit, quantity);
    }
    if (resolved) {
      const r = value as ResolvedOutput;
      if (typeof r.hasDatum !== 'boolean' || typeof r.hasScriptRef !== 'boolean') refuse('CONTEXT', `${ref} is not a resolved output`);
      out.set(ref, { address: value.address, lovelace: value.lovelace, assets, hasDatum: r.hasDatum, hasScriptRef: r.hasScriptRef });
    } else {
      out.set(ref, { address: value.address, lovelace: value.lovelace, assets });
    }
  }
  return out;
}

/**
 * A foreign input must be a plain output (no datum, no reference script) on the wallet's network
 * at a KEY payment credential (no Byron, reward or script address) that is none of the wallet's
 * keys (payment, change, stake, DRep, CC or any other the signer holds), whatever its stake part: the signature the wallet gives would
 * authorise it too. A script credential is refused because a spent input may carry the script
 * (sig(K_wallet), say) that the wallet's own witness then satisfies.
 */
function checkForeignInput(ref: string, input: ResolvedOutput, wallet: WalletContext, network: Cardano.NetworkId): void {
  if (input.hasDatum) refuse('INPUTS', `${ref} carries a datum`);
  if (input.hasScriptRef) refuse('INPUTS', `${ref} carries a reference script`);
  let credential: Cardano.Credential | undefined;
  try {
    const parsed = Cardano.Address.fromString(input.address);
    if (!parsed || parsed.asByron()) return refuse('INPUTS', `${ref} is a bootstrap or unreadable address`);
    if (parsed.getNetworkId() !== network) refuse('INPUTS', `${ref} is of another network`);
    credential = (parsed.asBase() ?? parsed.asEnterprise() ?? parsed.asPointer())?.getPaymentCredential();
  } catch (e) {
    if (e instanceof DropClaimVerifyError) throw e;
    return refuse('INPUTS', `${ref} has an unreadable address`);
  }
  if (!credential) return refuse('INPUTS', `${ref} has no payment credential`);
  if (credential.type !== Cardano.CredentialType.KeyHash) refuse('INPUTS', `${ref} is at a script`);
  const hash = String(credential.hash).toLowerCase();
  // OX Agent: [javascript-authorization-security] Refuses a treasury input at any key the wallet can sign with, so one witness cannot also spend an unlisted wallet UTxO
  if (wallet.addresses.has(normaliseAddress(input.address)) || wallet.signableKeys.has(hash) || hash === wallet.stake) {
    refuse('INPUTS', `${ref} is at one of the wallet's keys but not one of its listed UTxOs`);
  }
}

/** Refuse a top-level CBOR map (body, witness set) that repeats a key. */
function checkNoRepeatedKeys(cbor: string, what: string): void {
  const seen = new Set<string>();
  try {
    const reader = new Serialization.CborReader(HexBlob(cbor));
    reader.readStartMap();
    while (reader.peekState() !== Serialization.CborReaderState.EndMap) {
      const key = reader.readInt().toString();
      if (seen.has(key)) refuse('TX_ID', `the ${what} repeats key ${key}`);
      seen.add(key);
      reader.skipValue();
    }
  } catch (e) {
    if (e instanceof DropClaimVerifyError) throw e;
    refuse('TX_ID', `the ${what} cannot be read`);
  }
}
