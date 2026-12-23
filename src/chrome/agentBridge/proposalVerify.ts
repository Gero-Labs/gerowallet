/**
 * What a proposed payment may be, checked on its bytes (pure, no chrome APIs, no store).
 *
 * An assistant passes a recipient and an amount. Nexus builds the transaction, as for Send, and
 * nothing it returns is trusted: `verifyProposedPayment` accepts exactly one payment of the coin
 * to that address from the wallet's own inputs, change back to the wallet, the validity end the
 * worker asked for, and nothing else. That is also the only shape both phone apps show for
 * approval (their approver refuses a certificate, a withdrawal, a mint, collateral, a vote, a
 * datum or script on an output, and an input they do not hold).
 *
 * `requiredSignatures` reads an answer's witness set, from the wallet's own signer or from the
 * phone: it keeps only the signatures by the keys of the spent inputs, each checked against this
 * exact body. The phone apps always add a stake-key signature, which a payment does not need and
 * which the fee was not sized for, so it is left out.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import * as ed25519 from '@noble/ed25519';
import { blake2bHex } from 'blakejs';
import { MAX_BUILT_TX_FEE_LOVELACE, verifyTxIntent } from '@/shared/utils/txIntentGuard';

/** A coin amount in its smallest unit: whole, above zero, at most 17 digits. */
const AMOUNT = /^[1-9]\d{0,16}$/;

export function proposalAmount(value: unknown): bigint | null {
  return typeof value === 'string' && AMOUNT.test(value) ? BigInt(value) : null;
}

const KEY_ADDRESS_TYPES: readonly Cardano.AddressType[] = [
  Cardano.AddressType.BasePaymentKeyStakeKey,
  Cardano.AddressType.BasePaymentKeyStakeScript,
  Cardano.AddressType.EnterpriseKey,
];

/**
 * The address as a payment may be sent to it: a key address of the network whose id the wallet's
 * registry gives, written in its one canonical form. A script address is refused (money sent to
 * one without the datum it expects can be lost), and so is anything else.
 */
export function payableAddress(to: unknown, networkId: number): string | null {
  if (typeof to !== 'string' || to.length === 0 || to.length > 128) return null;
  try {
    const parsed = Cardano.Address.fromBech32(to);
    if (parsed.toBech32() !== to || parsed.getNetworkId() !== networkId) return null;
    return KEY_ADDRESS_TYPES.includes(parsed.getType()) ? to : null;
  } catch {
    return null;
  }
}

/** The key that spends from a key address, as its hash; null for any other address. */
function paymentKeyHash(address: string): string | null {
  try {
    const parsed = Cardano.Address.fromBech32(address);
    const credential = parsed.asBase()?.getPaymentCredential() ?? parsed.asEnterprise()?.getPaymentCredential();
    return credential && credential.type === Cardano.CredentialType.KeyHash ? String(credential.hash) : null;
  } catch {
    return null;
  }
}

export interface PaymentExpectation {
  /** The recipient, as `payableAddress` returned it. */
  to: string;
  lovelace: bigint;
  /** The wallet's own key addresses: where change may go. */
  ownAddresses: ReadonlySet<string>;
  /** The wallet's spendable outputs, `txId#index` to the address that holds each. */
  ownInputs: ReadonlyMap<string, string>;
  /** The last slot the transaction may be valid in, as the worker asked. */
  validUntilSlot: number;
}

export interface VerifiedPayment {
  txId: string;
  fee: bigint;
  /** Hashes of the keys that must sign: one per address an input sits at. */
  signers: ReadonlySet<string>;
}

export class PaymentMismatchError extends Error {
  constructor(readonly reason: string) {
    super(`The built transaction is not the payment that was asked for (${reason})`);
  }
}

const refOf = (input: { txId: unknown; index: unknown }) => `${String(input.txId).toLowerCase()}#${Number(input.index)}`;
const empty = (value: unknown): boolean => value === undefined || value === null
  || (Array.isArray(value) && value.length === 0)
  || (value instanceof Map && value.size === 0) || (value instanceof Set && value.size === 0);

/** Throws `PaymentMismatchError` unless the bytes are exactly the asked payment. */
export function verifyProposedPayment(txCbor: string, expected: PaymentExpectation): VerifiedPayment {
  const fail = (reason: string): never => {
    throw new PaymentMismatchError(reason);
  };
  let transaction: Serialization.Transaction;
  let tx: Cardano.Tx;
  try {
    transaction = Serialization.Transaction.fromCbor(HexBlob(txCbor));
    tx = transaction.toCore();
  } catch {
    return fail('unreadable');
  }
  const body = tx.body;

  const violations = verifyTxIntent(tx, {
    outputs: [{ address: expected.to, lovelace: expected.lovelace, assets: new Map() }],
    ownAddresses: expected.ownAddresses,
    allowedInputs: expected.ownInputs.keys(),
    maxFeeLovelace: MAX_BUILT_TX_FEE_LOVELACE,
  });
  if (violations.length > 0) fail(violations.join(','));

  // What the shared check does not look at.
  if (!body.inputs?.length) fail('noInputs');
  for (const input of body.inputs) if (!expected.ownInputs.has(refOf(input))) fail('unknownInput');
  if (body.validityInterval?.invalidBefore !== undefined) fail('validityStart');
  if (Number(body.validityInterval?.invalidHereafter) !== expected.validUntilSlot) fail('validityEnd');
  if (tx.auxiliaryData !== undefined || body.auxiliaryDataHash !== undefined) fail('metadata');
  if (!empty(body.referenceInputs) || !empty(body.collaterals) || body.collateralReturn !== undefined
    || body.totalCollateral !== undefined || body.scriptIntegrityHash !== undefined) fail('scripts');
  if (!empty(body.mint) || !empty(body.certificates) || !empty(body.withdrawals) || !empty(body.requiredExtraSignatures)
    || body.votingProcedures !== undefined || !empty(body.proposalProcedures)
    || body.donation !== undefined || body.treasuryValue !== undefined) fail('extras');
  let paid = false;
  for (const output of body.outputs ?? []) {
    if (output.datum !== undefined || output.datumHash !== undefined || output.scriptReference !== undefined) fail('outputScript');
    if (String(output.address) === expected.to && output.value.coins === expected.lovelace && empty(output.value.assets)) paid = true;
  }
  if (!paid) fail('payment');
  const fee = BigInt(body.fee ?? 0n);
  if (fee <= 0n) fail('fee');
  const witness = tx.witness;
  if (!empty(witness?.signatures) || !empty(witness?.scripts) || !empty(witness?.redeemers)
    || !empty(witness?.datums) || !empty(witness?.bootstrap)) fail('witness');

  const signers = new Set<string>();
  for (const input of body.inputs) {
    const hash = paymentKeyHash(expected.ownInputs.get(refOf(input)) ?? '');
    if (!hash) return fail('inputKey');
    signers.add(hash);
  }
  return { txId: String(transaction.getId()), fee, signers };
}

function bytesOf(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) throw new Error('not hex');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * The signatures a witness set holds for exactly the keys in `signers`, each checked against the
 * body of `txCbor`. Throws when one is missing or signs something else. Any other signature in the
 * set, and anything that is not a key signature, is left out.
 */
export async function requiredSignatures(txCbor: string, witnessSetCbor: string, signers: ReadonlySet<string>): Promise<Map<string, string>> {
  const id = bytesOf(String(Serialization.Transaction.fromCbor(HexBlob(txCbor)).getId()));
  const offered = Serialization.TransactionWitnessSet.fromCbor(HexBlob(witnessSetCbor)).toCore().signatures ?? new Map();
  const kept = new Map<string, string>();
  const found = new Set<string>();
  for (const [publicKey, signature] of offered.entries()) {
    const key = bytesOf(String(publicKey));
    const hash = blake2bHex(key, undefined, 28);
    if (!signers.has(hash) || found.has(hash)) continue;
    if (!(await ed25519.verifyAsync(bytesOf(String(signature)), id, key))) throw new Error('A signature does not sign this transaction');
    found.add(hash);
    kept.set(String(publicKey), String(signature));
  }
  if (found.size !== signers.size) throw new Error('A needed signature is missing');
  return kept;
}

/** The transaction with these signatures on it. Its body, and so its id, must not move. */
export function assembleSigned(txCbor: string, signatures: ReadonlyMap<string, string>): string {
  const transaction = Serialization.Transaction.fromCbor(HexBlob(txCbor));
  const before = String(transaction.getId());
  const witnessSet = transaction.witnessSet();
  witnessSet.setVkeys(Serialization.CborSet.fromCore(
    [...signatures.entries()] as unknown as Array<[Parameters<typeof Serialization.VkeyWitness.fromCore>[0][0], Parameters<typeof Serialization.VkeyWitness.fromCore>[0][1]]>,
    Serialization.VkeyWitness.fromCore,
  ));
  transaction.setWitnessSet(witnessSet);
  if (String(transaction.getId()) !== before) throw new Error('The transaction changed while it was being signed');
  return transaction.toCbor();
}
