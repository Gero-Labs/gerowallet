/**
 * DUST registrations and deregistrations in a vault's History, read from each transaction's own
 * bytes, never from amounts or a provider's labels.
 *
 * A transaction is a DUST policy event of this vault when it decodes with the approval sheet's
 * decoder (`decodeVaultTransaction`, the mapping validator's mint opened, every input proven from
 * its creating transaction) and then:
 * - `dust_registered`: mints the one mapping token and creates the registration output whose datum
 *   names this vault's stake script (`registrationOutputOf`, as the sheet reads it);
 * - `dust_deregistered`: burns the token and spends a registration whose datum names this vault's
 *   stake script (`spentRegistrationOf`);
 * and in both cases withdraws from the vault's reward account, which is how the validator checks the
 * stake script's authority. A transaction the chain marked invalid registered nothing, and the
 * decoder refuses it.
 *
 * A policy event moves no value of its own: it is listed at zero value, and the transaction's own
 * flows (the fee, the ADA locked with the registration or released from it) stay what they are.
 *
 * Every history row is checked first for a mint under the validator's policy, from its bytes alone;
 * only those rows are decoded in full, which fetches their inputs' creating transactions.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { decodeVaultTransaction, type VaultTxSummary } from '@/shared/gerovault/decode';
import type { VaultNetwork } from '@/shared/gerovault';
import type { TxCborSource } from '@/shared/utils/provenInputs';
import { NATIVE_FEE_MAX_LOVELACE } from '@/modules/gerovault/spend/constants';
import { dustAddressOf, mappingValidatorFor, type MappingValidator } from './mappingValidator';
import { mappingTokenDelta, registrationOutputOf, spentRegistrationOf } from './operations';

/**
 * History receives signed transactions, including Plutus witnesses. The approval decoder
 * deliberately accepts a native witness set only. Read the original body and auxiliary
 * data here, retaining the on-chain validity bit. The caller still checks the body hash.
 * This conversion is never used by the signer or by the approval sheet.
 */
export function historicalBody(cbor: string): string {
  const tx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(cbor));
  return `84${tx.body().toCbor()}a0${tx.isValid() ? 'f5' : 'f4'}${tx.auxiliaryData()?.toCbor() ?? 'f6'}`;
}

export type DustPolicyEventKind = 'dust_registered' | 'dust_deregistered';

export interface DustPolicyEvent {
  readonly kind: DustPolicyEventKind;
  readonly txId: string;
  /** The DUST address the registration names, bech32m, in full. */
  readonly dustAddress: string;
  /** ADA locked with the mapping, or released from it. Never a payment to the DUST address. */
  readonly mappingLovelace: bigint;
  /** Only this output is a protocol lock. Preserve any other payments on the same transaction. */
  readonly registrationOutput?: number;
}

/** What detection needs to know about the vault. */
export interface PolicyEventVault {
  readonly network: VaultNetwork;
  /** The vault's stake script hash (the payment script's, for a shared stake credential). */
  readonly stakeScriptHash: string;
}

const NETWORK_ID: Readonly<Record<VaultNetwork, 0 | 1>> = { mainnet: 1, preprod: 0, preview: 0 };
const TX_HASH = /^[0-9a-f]{64}$/;

/** The DUST policy event a decoded summary is for this vault, or null. Pure. */
export function dustPolicyEventOf(summary: VaultTxSummary, vault: PolicyEventVault): DustPolicyEvent | null {
  const validator = mappingValidatorFor(vault.network);
  if (!validator) return null;
  const delta = mappingTokenDelta(summary, validator);
  if (delta !== 1n && delta !== -1n) return null;
  const authorised = summary.withdrawals.some(({ rewardAccount: { credential } }) => credential.kind === 'script' && credential.hash === vault.stakeScriptHash);
  if (!authorised) return null;
  let datum;
  let mappingLovelace: bigint;
  let registrationOutput: number | undefined;
  if (delta === 1n) {
    const registration = registrationOutputOf(summary, validator);
    if ('invalidPath' in registration) return null;
    datum = registration.datum;
    registrationOutput = registration.index;
    mappingLovelace = registration.output.value.lovelace;
  } else {
    const registration = spentRegistrationOf(summary, validator);
    if (!registration) return null;
    mappingLovelace = registration.input.output.value.lovelace;
    const spent = registration.datum;
    if (spent?.credential.kind !== 'script') return null;
    datum = { scriptHash: spent.credential.hash, dustAddressHex: spent.dustAddressHex };
  }
  if (!datum || datum.scriptHash !== vault.stakeScriptHash) return null;
  return Object.freeze({
    kind: delta === 1n ? 'dust_registered' : 'dust_deregistered',
    txId: summary.txId,
    mappingLovelace,
    ...(registrationOutput !== undefined ? { registrationOutput } : {}),
    dustAddress: dustAddressOf(vault.network, datum.dustAddressHex),
  });
}

/** Whether a transaction's bytes mint or burn anything under the validator's policy. Never throws. */
export function mintsUnderValidator(txCbor: string, validator: MappingValidator): boolean {
  try {
    const mint = Serialization.Transaction.fromCbor(Serialization.TxCBOR(txCbor)).body().mint();
    return !!mint && [...mint.keys()].some(unit => Cardano.AssetId.getPolicyId(unit) === validator.scriptHash);
  } catch {
    return false;
  }
}

/**
 * The DUST policy events among a vault's history transactions. The answer has an entry for each
 * hash whose bytes were read (null when the transaction is no such event); a hash the source did not
 * answer, or whose inputs could not be proven, is left out so a later read can try it again.
 */
export async function readDustPolicyEvents(txHashes: readonly string[], vault: PolicyEventVault, source: TxCborSource): Promise<Map<string, DustPolicyEvent | null>> {
  const examined = new Map<string, DustPolicyEvent | null>();
  const validator = mappingValidatorFor(vault.network);
  const wanted = [...new Set(txHashes.map(hash => hash.toLowerCase()))].filter(hash => TX_HASH.test(hash));
  if (!validator || wanted.length === 0) return examined;
  const found = await source(wanted);
  for (const hash of wanted) {
    const cbor = found.get(hash);
    if (typeof cbor !== 'string') continue;
    if (!mintsUnderValidator(cbor, validator)) {
      examined.set(hash, null);
      continue;
    }
    let decoded;
    try {
      decoded = await decodeVaultTransaction(historicalBody(cbor), {
        networkId: NETWORK_ID[vault.network],
        inputSources: [source],
        maxFeeLovelace: NATIVE_FEE_MAX_LOVELACE,
        plutusMintPolicies: [validator.scriptHash],
      });
    } catch {
      continue;
    }
    if (decoded.status === 'refused') {
      // An input the source failed to serve may be there next time; anything else is final.
      const retry = decoded.refusals.some(r => r.code === 'input_unresolved' && (r.detail === 'source_failed' || r.detail === 'not_served'));
      if (retry) continue;
      examined.set(hash, null);
      continue;
    }
    // Bytes that hash to another transaction prove nothing about this one.
    examined.set(hash, decoded.summary.txId === hash ? dustPolicyEventOf(decoded.summary, vault) : null);
  }
  return examined;
}
