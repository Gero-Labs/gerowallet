/**
 * Proposing a staking action of the vault itself (GV-17, GV-31): register its stake script and
 * delegate to a pool, move the delegation, withdraw its rewards, or stop staking and get the
 * deposit back. And, as its own proposal, delegating the vault's vote (GV-92): to a DRep, Always
 * abstain or No confidence, with the registration when the vault is not registered yet. Each is a vault transaction like a spend: the vault's own UTxOs pay the fee (and
 * the deposit), change goes back to the vault's full address, and the threshold of owners signs.
 *
 * Every certificate is in its Conway form, which states its deposit (tags 11, 2, 8, 9 and 12), so the
 * approval sheet shows the amount from the body itself. Each acts on the vault's stake script, so
 * each owner signs with their stake key too, and the stake script goes in the witness set
 * (`stakeWitness.ts`); the fee is sized for that witness set.
 *
 * The chain state an action depends on (whether the vault is registered, its deposit, its reward
 * balance) is the caller's to read. A wrong figure gives a transaction the ledger refuses: a
 * withdrawal must be the whole balance, and a refund must be the deposit paid.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import {
  InputSelectionError,
  roundRobinRandomImprove,
  type ChangeAddressResolver,
  type SelectionSkeleton,
} from '@cardano-sdk/input-selection';
import { computeMinimumCoinQuantity, computeSelectionLimit, minFee, tokenBundleSizeExceedsLimit } from '@cardano-sdk/tx-construction';
import { HexBlob } from '@cardano-sdk/util';
import { parseDRepId } from '@/shared/utils/drepId';
import { estimatedWitness, FEE_PADDING_BYTES, normalizedUtxo, vaultUtxos, type BuiltSpend, type SpendProtocolParameters } from './buildSpend';
import { DEFAULT_VALIDITY_SLOTS, MAX_VALIDITY_SLOTS, NATIVE_FEE_MAX_LOVELACE } from './constants';
import { spendError, VaultSpendError } from './errors';
import type { VaultSpendContext } from './vaultSpendContext';

/** What the proposal does with the vault's stake. */
export type VaultStakeAction =
  /** Register the stake script, paying `depositLovelace` (the protocol's stake key deposit), and delegate to `poolId`. */
  | { readonly kind: 'register_delegate'; readonly poolId: string; readonly depositLovelace: bigint }
  /** Move the delegation of a registered vault to `poolId`. */
  | { readonly kind: 'delegate'; readonly poolId: string }
  /** Withdraw the whole reward balance into the vault. */
  | { readonly kind: 'withdraw'; readonly rewardsLovelace: bigint }
  /** Withdraw the whole reward balance and deregister, getting back the deposit paid. */
  | { readonly kind: 'deregister'; readonly depositLovelace: bigint; readonly rewardsLovelace: bigint }
  /** Delegate the vote of a registered vault: a DRep id, or `drep_always_abstain` / `drep_always_no_confidence`. */
  | { readonly kind: 'vote_delegate'; readonly drep: string }
  /** Register the vault and delegate its vote, in one certificate (an unregistered vault). */
  | { readonly kind: 'register_vote'; readonly drep: string; readonly depositLovelace: bigint };

export interface BuildStakeInput {
  readonly context: VaultSpendContext;
  /** UTxOs a chain reader returned for the vault's address. Others are ignored. */
  readonly utxos: readonly Cardano.Utxo[];
  readonly action: VaultStakeAction;
  readonly protocolParameters: SpendProtocolParameters;
  /** The chain tip's slot: the proposal is valid until `currentSlot + validitySlots`. */
  readonly currentSlot: number;
  /** Default 48 hours, at most 7 days. */
  readonly validitySlots?: number;
  /** Coin selection's randomness; tests pass a seeded one. */
  readonly random?: () => number;
}

/** The vault's stake script as a credential. */
export function vaultStakeCredential(context: Pick<VaultSpendContext, 'stakeScriptHash'>): Cardano.Credential {
  return { type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(context.stakeScriptHash) };
}

/** The vault's reward account (stake…/stake_test…). */
export function vaultRewardAccount(context: Pick<VaultSpendContext, 'stakeScriptHash' | 'networkId'>): Cardano.RewardAccount {
  return Cardano.RewardAccount.fromCredential(vaultStakeCredential(context), context.networkId);
}

/** A pool id as typed (pool1…). Throws `INVALID_STAKE_ACTION`. */
export function readPoolId(text: string): Cardano.PoolId {
  try {
    return Cardano.PoolId(typeof text === 'string' ? text.trim() : '');
  } catch {
    return spendError('INVALID_STAKE_ACTION', 'Not a pool id', 'pool');
  }
}

/**
 * A vote delegate as typed: one of the two predefined options, or a DRep id (CIP-129, or CIP-105
 * `drep1` / `drep_vkh1` / `drep_script1`). Raw hex is refused: it does not say whether it is a key
 * or a script. Throws `INVALID_STAKE_ACTION` with `drep` as the detail.
 */
export function readDRep(text: string): Cardano.DelegateRepresentative {
  const parsed = parseDRepId(typeof text === 'string' ? text.trim() : '');
  if (!parsed || parsed.form === 'hex') return spendError('INVALID_STAKE_ACTION', 'Not a DRep id', 'drep');
  if (parsed.form === 'keyword') {
    return parsed.credentialHex === 'drep_always_abstain' ? { __typename: 'AlwaysAbstain' } : { __typename: 'AlwaysNoConfidence' };
  }
  return {
    type: parsed.credentialType === 'scriptHash' ? Cardano.CredentialType.ScriptHash : Cardano.CredentialType.KeyHash,
    hash: Hash28ByteBase16(parsed.credentialHex),
  };
}

const positive = (value: unknown, field: string): bigint => {
  if (typeof value !== 'bigint' || value <= 0n) spendError('INVALID_STAKE_ACTION', 'An amount is positive', field);
  return value;
};
const notNegative = (value: unknown, field: string): bigint => {
  if (typeof value !== 'bigint' || value < 0n) spendError('INVALID_STAKE_ACTION', 'An amount is not negative', field);
  return value;
};

interface StakeParts {
  readonly certificates: Cardano.Certificate[];
  readonly withdrawals: Cardano.Withdrawal[];
  readonly coin: { readonly deposit: bigint; readonly reclaimDeposit: bigint; readonly withdrawals: bigint };
}

function stakeParts(action: VaultStakeAction, context: VaultSpendContext): StakeParts {
  const stakeCredential = vaultStakeCredential(context);
  const stakeAddress = vaultRewardAccount(context);
  const withdraw = (quantity: bigint): Cardano.Withdrawal[] => (quantity > 0n ? [{ stakeAddress, quantity }] : []);
  switch (action?.kind) {
    case 'register_delegate': {
      const deposit = positive(action.depositLovelace, 'deposit');
      return {
        certificates: [{ __typename: Cardano.CertificateType.StakeRegistrationDelegation, stakeCredential, poolId: readPoolId(action.poolId), deposit }],
        withdrawals: [],
        coin: { deposit, reclaimDeposit: 0n, withdrawals: 0n },
      };
    }
    case 'delegate':
      return {
        certificates: [{ __typename: Cardano.CertificateType.StakeDelegation, stakeCredential, poolId: readPoolId(action.poolId) }],
        withdrawals: [],
        coin: { deposit: 0n, reclaimDeposit: 0n, withdrawals: 0n },
      };
    case 'withdraw': {
      const rewards = positive(action.rewardsLovelace, 'rewards');
      return { certificates: [], withdrawals: withdraw(rewards), coin: { deposit: 0n, reclaimDeposit: 0n, withdrawals: rewards } };
    }
    case 'deregister': {
      const deposit = positive(action.depositLovelace, 'deposit');
      const rewards = notNegative(action.rewardsLovelace, 'rewards');
      return {
        certificates: [{ __typename: Cardano.CertificateType.Unregistration, stakeCredential, deposit }],
        withdrawals: withdraw(rewards),
        coin: { deposit: 0n, reclaimDeposit: deposit, withdrawals: rewards },
      };
    }
    case 'vote_delegate':
      return {
        certificates: [{ __typename: Cardano.CertificateType.VoteDelegation, stakeCredential, dRep: readDRep(action.drep) }],
        withdrawals: [],
        coin: { deposit: 0n, reclaimDeposit: 0n, withdrawals: 0n },
      };
    case 'register_vote': {
      const deposit = positive(action.depositLovelace, 'deposit');
      return {
        certificates: [{ __typename: Cardano.CertificateType.VoteRegistrationDelegation, stakeCredential, dRep: readDRep(action.drep), deposit }],
        withdrawals: [],
        coin: { deposit, reclaimDeposit: 0n, withdrawals: 0n },
      };
    }
    default:
      return spendError('INVALID_STAKE_ACTION', 'Unknown staking action', 'kind');
  }
}

/**
 * Builds the body of a vault staking action. Throws `VaultSpendError`: `INVALID_STAKE_ACTION`,
 * `INSUFFICIENT_FUNDS`, `FEE_TOO_HIGH`, `PARAMS_UNAVAILABLE`.
 */
export async function buildVaultStake(input: BuildStakeInput): Promise<BuiltSpend> {
  const { context, protocolParameters: params } = input;
  if (!params || !Number.isSafeInteger(input.currentSlot) || input.currentSlot < 0) {
    spendError('PARAMS_UNAVAILABLE', 'Protocol parameters and the chain tip are needed to build');
  }
  const validitySlots = input.validitySlots ?? DEFAULT_VALIDITY_SLOTS;
  if (!Number.isSafeInteger(validitySlots) || validitySlots < 1 || validitySlots > MAX_VALIDITY_SLOTS) {
    spendError('PARAMS_UNAVAILABLE', 'A proposal is valid for at most seven days');
  }
  const invalidHereafter = input.currentSlot + validitySlots;
  const parts = stakeParts(input.action, context);
  const utxos = vaultUtxos(input.utxos, context).map(normalizedUtxo);
  if (utxos.length === 0) spendError('INSUFFICIENT_FUNDS', 'The vault has no UTxOs at its address');

  const changeAddress = Cardano.PaymentAddress(context.baseAddress);
  // Change carries no datum and no reference script: only that is the vault's change.
  const changeAddressResolver: ChangeAddressResolver = {
    resolve: async ({ change }) => change.map(output => ({
      address: changeAddress,
      value: { coins: output.value.coins, assets: output.value.assets ?? new Map() },
    })),
  };
  const body = (selection: SelectionSkeleton, change: Cardano.TxOut[]): Cardano.TxBody => ({
    inputs: [...selection.inputs].map(([txIn]) => ({ txId: txIn.txId, index: txIn.index })),
    outputs: [...change],
    fee: selection.fee,
    validityInterval: { invalidHereafter: Cardano.Slot(invalidHereafter) },
    ...(parts.certificates.length > 0 ? { certificates: parts.certificates } : {}),
    ...(parts.withdrawals.length > 0 ? { withdrawals: parts.withdrawals } : {}),
  });
  // Sized with both witnesses of each signing owner and both scripts, as it will be submitted.
  const witness = estimatedWitness(context, { stake: true });
  const estimated = async (selection: SelectionSkeleton): Promise<Cardano.Tx> => ({
    id: Cardano.TransactionId('0'.repeat(64)),
    body: body(selection, await changeAddressResolver.resolve(selection)),
    witness,
  });

  const selector = roundRobinRandomImprove({ changeAddressResolver, ...(input.random ? { random: input.random } : {}) });
  let selection: SelectionSkeleton;
  try {
    ({ selection } = await selector.select({
      preSelectedUtxo: new Set(),
      utxo: new Set(utxos),
      outputs: new Set(),
      implicitValue: {
        coin: {
          deposit: parts.coin.deposit,
          reclaimDeposit: parts.coin.reclaimDeposit,
          withdrawals: parts.coin.withdrawals,
          input: parts.coin.withdrawals + parts.coin.reclaimDeposit,
        },
      },
      constraints: {
        computeMinimumCost: async skeleton => ({
          fee: minFee(await estimated(skeleton), [...skeleton.inputs], params) + FEE_PADDING_BYTES * BigInt(params.minFeeCoefficient),
        }),
        computeMinimumCoinQuantity: computeMinimumCoinQuantity(params.coinsPerUtxoByte),
        tokenBundleSizeExceedsLimit: tokenBundleSizeExceedsLimit(params.maxValueSize),
        computeSelectionLimit: computeSelectionLimit(params.maxTxSize, estimated),
      },
    }));
  } catch (error) {
    if (error instanceof VaultSpendError) throw error;
    if (error instanceof InputSelectionError) spendError('INSUFFICIENT_FUNDS', 'The vault cannot cover the deposit and the fee', error.failure);
    throw error;
  }
  if (selection.fee > NATIVE_FEE_MAX_LOVELACE) spendError('FEE_TOO_HIGH', 'The fee is above the native vault bound', selection.fee.toString());

  const bodyCbor = Serialization.TransactionBody.fromCore(body(selection, selection.change)).toCbor();
  // Read back what was written: the inputs in the serialized order, and the id of these exact bytes.
  const written = Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor));
  return Object.freeze({
    bodyCbor,
    txId: written.hash(),
    inputs: Object.freeze(written.inputs().toCore().map(({ txId, index }) => Object.freeze({ txId: String(txId), index }))),
    fee: selection.fee,
    invalidHereafter,
  });
}
