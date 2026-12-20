// The wallet's own check of a Gero Drops claim transaction Nexus built, before anything is
// signed. Pure and fail closed: every rule below either holds or the claim is refused with a
// DropClaimVerifyError naming the rule. Nothing Nexus says about the transaction is trusted;
// only the CBOR is read, against the quote and the wallet's own UTxOs.
//
// The wallet keeps no list of treasury addresses, so the claim is checked by CONSERVATION of the
// wallet's own value. Every input is either one of the wallet's UTxOs (at one of its key
// addresses) or foreign (the treasury). What a claim that passes can do to the wallet:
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
// Caveat for the caller: `walletUtxos` must be the same set the signer resolves inputs against.
// An input not in it counts as foreign; the signer then has no key for it, so a wallet UTxO
// smuggled in that way is never signed for and the ledger refuses the transaction.

import { forEachAsset } from '@/api/nexusInputSelection';
import type { DropClaimBuilt } from '@/api/drops-api';
import { checkForbiddenFields, outputNetwork, paysOwnKey, readTransaction, refOf } from '@/chrome/txVerifyCommon';

export type DropClaimVerifyCode =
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
  | 'ADA';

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

export interface DropClaimVerifyContext {
  /** The wallet's spendable UTxOs by `txHash#index` (lowercase): the set the signer resolves inputs against. */
  walletUtxos: ReadonlyMap<string, WalletUtxoValue>;
  /** Bech32 of the wallet's own key-payment addresses. */
  walletAddresses: ReadonlySet<string>;
  /** The wallet's own payment key hashes. */
  walletPaymentKeyHashes: ReadonlySet<string>;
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
  feeAddress: string;
  /** Every unit the wallet gains (back-to-wallet outputs minus wallet inputs), sorted by unit. */
  tokensReceived: { unit: string; amount: bigint }[];
  /** Lovelace the wallet's inputs hold minus what comes back to it; negative when the treasury tops it up. */
  walletLovelaceOut: bigint;
}

const HEX56 = /^[0-9a-f]{56}$/;
const ASSET_NAME = /^(?:[0-9a-f]{2}){0,32}$/;

const add = (map: Map<string, bigint>, unit: string, quantity: bigint) => map.set(unit, (map.get(unit) ?? 0n) + quantity);

/**
 * Check `txCbor` against the claim quote and return what it does, or throw DropClaimVerifyError.
 * `txId` is the id the signer is about to sign; it must equal the id computed here from the body's
 * own bytes, and the quote's `txHash`.
 */
export function verifyDropClaim(txCbor: string, txId: string, ctx: DropClaimVerifyContext): DropClaimSummary {
  const { serialized, tx, txId: computedId } = readTransaction(txCbor, txId, refuse);
  if (String(ctx.quoted?.txHash ?? '').toLowerCase() !== computedId) refuse('TX_ID', 'the id differs from the quoted tx hash');
  const body = tx.body;
  const quoted = ctx.quoted;

  // The quote itself.
  const claimFee = quotedClaimFee(quoted.claimFeeLovelace);
  const owed = quotedTokens(quoted.tokens);
  const feeAddress = String(quoted.feeAddress ?? '');
  const feeNetwork = outputNetwork(feeAddress);
  if (feeNetwork === null) refuse('QUOTE', 'the fee address cannot be read');
  if (ctx.walletAddresses.has(feeAddress) || paysOwnKey(feeAddress, ctx.walletPaymentKeyHashes)) {
    refuse('QUOTE', "the fee address is the wallet's own");
  }

  // Network: the fee address and any body network id are the wallet's network.
  const walletNetworks = new Set([...ctx.walletAddresses].map(outputNetwork));
  if (walletNetworks.size !== 1 || walletNetworks.has(null)) refuse('NETWORK', 'the wallet addresses are not of one network');
  const network = [...walletNetworks][0];
  if (feeNetwork !== network) refuse('NETWORK', 'the fee address is of another network');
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
  const stake = String(ctx.stakeKeyHash ?? '').toLowerCase();
  if (!HEX56.test(stake) || String(quoted.requiredSigner ?? '').toLowerCase() !== stake) {
    refuse('SIGNERS', 'the quoted required signer is not the wallet stake key');
  }
  const signers = (body.requiredExtraSignatures ?? []).map((s) => String(s).toLowerCase());
  if (signers.length !== 1 || signers[0] !== stake) refuse('SIGNERS', 'must require exactly the wallet stake key');

  // Inputs: the wallet's own at its key addresses, and foreign ones (the treasury).
  const inputRefs = body.inputs.map((input) => refOf(input).toLowerCase());
  if (new Set(inputRefs).size !== inputRefs.length) refuse('INPUTS', 'repeats an input');
  let walletIn = 0n;
  const walletTokensIn = new Map<string, bigint>();
  let walletInputs = 0;
  // OX Agent: Authorization prevented by ownership check - a wallet input must sit at one of the wallet's key addresses
  for (const ref of inputRefs) {
    const own = ctx.walletUtxos.get(ref);
    if (!own) continue;
    if (!ctx.walletAddresses.has(own.address) || !paysOwnKey(own.address, ctx.walletPaymentKeyHashes)) {
      refuse('INPUTS', `${ref} is not at a key address of the wallet`);
    }
    walletInputs++;
    walletIn += own.lovelace;
    for (const [unit, quantity] of own.assets) add(walletTokensIn, unit.toLowerCase(), quantity);
  }
  if (walletInputs === 0) refuse('INPUTS', 'spends none of the wallet UTxOs');
  if (walletInputs === inputRefs.length) refuse('INPUTS', 'spends no treasury UTxO');

  // Fees.
  if (body.fee > ctx.maxNetworkFee) refuse('NETWORK_FEE', 'the network fee is above the cap');
  if (claimFee > ctx.maxProjectFee) refuse('PROJECT_FEE', 'the Gero fee is above the cap');

  // Outputs: what comes back to the wallet, and Gero's fee.
  let walletBack = 0n;
  const walletTokensBack = new Map<string, bigint>();
  let feeOutputs = 0;
  for (const output of body.outputs) {
    const address = String(output.address);
    // OX Agent: Authorization prevented by ownership check - only outputs at the wallet's own key addresses count as returned
    if (ctx.walletAddresses.has(address) && paysOwnKey(address, ctx.walletPaymentKeyHashes)) {
      if (output.datum !== undefined || output.datumHash !== undefined || output.scriptReference !== undefined) {
        refuse('OUTPUTS', 'an output to the wallet carries a datum or a reference script');
      }
      walletBack += output.value.coins;
      forEachAsset(output, (unit, quantity) => add(walletTokensBack, unit.toLowerCase(), quantity));
      continue;
    }
    if (address === feeAddress) {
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
    }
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
