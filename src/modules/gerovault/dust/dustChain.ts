/**
 * What the vault screen reads about a vault's stake credential and its DUST generation. Each read
 * is a display: a provider's answer is never proof. The builder refuses on what these say (a second
 * registration, a registration before the stake one), and the ledger is the judge of the rest.
 *
 * - The stake account: Nexus `GET /api/account/{reward address}/info` (registered, withdrawable
 *   rewards, deposit), through the same client the vault's address reads use.
 * - Registrations: every UTxO under the mapping validator's payment credential, at any address
 *   shape, from Nexus's uncached credential read (`/api/addresses/cred/{hash}/utxos`), kept when its
 *   datum names this vault's stake credential (Nexus's own registration list reads key credentials
 *   only). Before a registration is proposed or submitted, and before the stake credential is
 *   deregistered, they are read again, with Midnight's own view as a second source; any read error
 *   refuses (`confirmNoDustRegistration`).
 * - Generation on Midnight: Nexus `dust/status` for the vault's reward address, the Midnight
 *   indexer's `dustGenerationStatus`, which takes script reward addresses as well.
 * - The proposer's collateral: the UTxOs of this wallet's own first address.
 * - Script evaluation before signing: Nexus `POST /api/transactions/evaluate` (the node's evaluator).
 */
import axios from 'axios';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { toNexusNetwork } from '@/api/nexus-tx-api';
import { getMidnightApi, type MidnightDustRegistrationStatusDto } from '@/api/midnight-api';
import { Network } from '@/models/types';
import type { AxiosInstance } from 'axios';
import { createNexusReadClient, type VaultReadHttp } from '@/modules/gerovault/chain/vaultChainReader';
import type { VaultNetwork } from '@/shared/gerovault';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { accountFirstAddress } from '@/modules/gerovault/spend/signer';
import { vaultRegistrations, type EvaluatedRedeemer, type ScriptEvaluator, type StakeChainState } from './buildOperation';
import { cnightAssetOf, dustAddressOf, mappingValidatorFor, paysValidator, readMappingDatum } from './mappingValidator';
import { convertNexusUtxos } from '@/services/nexusUtxo';
import { spendError } from '@/modules/gerovault/spend/errors';

const WALLET_NETWORK: Readonly<Record<VaultNetwork, string>> = {
  mainnet: Network.MAINNET,
  preprod: Network.PREPROD,
  preview: Network.PREVIEW,
};

export interface StakeAccountState {
  /** Null when the provider could not say. */
  readonly registered: boolean | null;
  readonly rewards: bigint;
  readonly deposit?: bigint;
}

const lovelace = (value: unknown): bigint | undefined => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^[0-9]{1,20}$/.test(value)) return BigInt(value);
  return undefined;
};

/** The vault's stake account, as Nexus reports it. An address Nexus does not know is not registered. */
export async function readStakeAccount(network: VaultNetwork, rewardAccount: string, http: VaultReadHttp = createNexusReadClient()): Promise<StakeAccountState> {
  let data: Record<string, unknown>;
  try {
    ({ data } = await http.get(`/api/account/${encodeURIComponent(rewardAccount)}/info`, { params: { network: toNexusNetwork(WALLET_NETWORK[network]) } }));
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 404) return { registered: false, rewards: 0n };
    throw error;
  }
  const field = (name: string): unknown => (data && typeof data === 'object' ? data[name] : undefined);
  const registered = typeof field('registered') === 'boolean' ? (field('registered') as boolean) : null;
  const rewards = lovelace(field('withdrawable_amount') ?? field('withdrawableAmount')) ?? 0n;
  const deposit = lovelace(field('deposit'));
  return { registered, rewards, ...(deposit !== undefined && deposit > 0n ? { deposit } : {}) };
}

/** The credential read's largest page, and how many pages are read before refusing. */
const CREDENTIAL_PAGE_SIZE = 100;
const MAX_CREDENTIAL_PAGES = 20;

/**
 * This vault's registrations under the mapping validator's payment credential, at any address
 * shape. Throws when a page cannot be read or the validator holds more than can be read.
 */
export async function readVaultRegistrations(
  context: Pick<VaultSpendContext, 'network' | 'stakeScriptHash'>,
  http: VaultReadHttp = createNexusReadClient(),
): Promise<Cardano.Utxo[]> {
  const validator = mappingValidatorFor(context.network);
  if (!validator) return [];
  const found: Cardano.Utxo[] = [];
  for (let page = 1; page <= MAX_CREDENTIAL_PAGES; page++) {
    const { data: rows } = await http.get(`/api/addresses/cred/${validator.scriptHash}/utxos`, {
      params: { network: toNexusNetwork(WALLET_NETWORK[context.network]), page, pageSize: CREDENTIAL_PAGE_SIZE },
    });
    if (!Array.isArray(rows)) throw new Error('Nexus answered the credential read with something other than a list');
    for (const utxo of convertNexusUtxos(rows)) if (paysValidator(String(utxo[1].address), validator)) found.push(utxo);
    if (rows.length < CREDENTIAL_PAGE_SIZE) return vaultRegistrations(found, context);
  }
  throw new Error('The mapping validator holds more UTxOs than this read takes');
}

/** The DUST address a registration UTxO names, bech32m, or undefined. */
export function registrationDustAddress(utxo: Cardano.Utxo, network: VaultNetwork): string | undefined {
  try {
    const datum = utxo[1].datum ? readMappingDatum(Serialization.PlutusData.fromCore(utxo[1].datum).toCbor()) : null;
    return datum && datum.dustAddressHex.length === 66 ? dustAddressOf(network, datum.dustAddressHex) : undefined;
  } catch {
    return undefined;
  }
}

export interface FreshReadDeps {
  readonly http?: VaultReadHttp;
  readonly generation?: (network: VaultNetwork, rewardAccount: string) => Promise<MidnightDustRegistrationStatusDto>;
}

/**
 * Reads again, right now, whether the vault's stake credential has a DUST registration: the
 * validator's UTxOs (uncached) and Midnight's own view. Throws `DUST_ALREADY_REGISTERED` when
 * either says so, and `CHAIN_STATE_UNAVAILABLE` when either cannot be read: the wallet never
 * builds or submits a second registration for a credential on a stale or partial read.
 */
export async function confirmNoDustRegistration(
  context: Pick<VaultSpendContext, 'network' | 'stakeScriptHash' | 'rewardAccount'>,
  deps: FreshReadDeps = {},
): Promise<void> {
  let registrations: Cardano.Utxo[];
  let midnight: MidnightDustRegistrationStatusDto;
  try {
    [registrations, midnight] = await Promise.all([
      readVaultRegistrations(context, deps.http),
      (deps.generation ?? readGeneration)(context.network, context.rewardAccount),
    ]);
  } catch {
    return spendError('CHAIN_STATE_UNAVAILABLE', 'The registrations could not be read again');
  }
  if (registrations.length > 0 || midnight?.registered === true) spendError('DUST_ALREADY_REGISTERED', 'This stake credential already has a DUST registration');
}

/** The stake account and registrations read again right now; throws `CHAIN_STATE_UNAVAILABLE` on any error. */
export async function freshStakeChainState(
  context: Pick<VaultSpendContext, 'network' | 'stakeScriptHash' | 'rewardAccount'>,
  deps: FreshReadDeps = {},
): Promise<StakeChainState> {
  try {
    const [account, registrations] = await Promise.all([
      readStakeAccount(context.network, context.rewardAccount, deps.http),
      readVaultRegistrations(context, deps.http),
    ]);
    return stakeChainState(account, registrations);
  } catch {
    return spendError('CHAIN_STATE_UNAVAILABLE', 'The stake account or the registrations could not be read again');
  }
}

/** DUST generation of the vault's reward address on the Midnight chain paired with `network`. */
export async function readGeneration(network: VaultNetwork, rewardAccount: string): Promise<MidnightDustRegistrationStatusDto> {
  return getMidnightApi(WALLET_NETWORK[network]).getDustStatus(rewardAccount);
}

/** The chain state the builder takes, from the reads above. */
export function stakeChainState(account: StakeAccountState, registrations: readonly Cardano.Utxo[]): StakeChainState {
  return { stakeRegistered: account.registered, rewards: account.rewards, ...(account.deposit !== undefined ? { deposit: account.deposit } : {}), registrations };
}

/** The cNIGHT a set of vault UTxOs holds, in base units. */
export function cnightHeld(utxos: readonly Cardano.Utxo[], network: VaultNetwork): bigint {
  const asset = cnightAssetOf(network);
  if (!asset) return 0n;
  const unit = Cardano.AssetId(`${asset.policyId}${asset.assetNameHex}`);
  return utxos.reduce((sum, [, output]) => sum + BigInt(output.value.assets?.get(unit) ?? 0n), 0n);
}

/** This wallet's first address from its account public key, bech32 (`accountFirstAddress`). */
export async function walletFirstAddress(accountPublicKey: unknown, network: VaultNetwork): Promise<string | undefined> {
  return (await accountFirstAddress(accountPublicKey, network))?.bech32;
}

const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined);

/** One entry of Nexus's evaluation answer, in either field style, or undefined. */
function evaluatedRedeemer(row: unknown): EvaluatedRedeemer | undefined {
  if (!row || typeof row !== 'object') return undefined;
  const entry = row as Record<string, unknown>;
  const units = (entry['exUnits'] ?? entry['ex_units']) as Record<string, unknown> | undefined;
  const purpose = entry['redeemerTag'] ?? entry['redeemer_tag'];
  const index = count(entry['index']);
  const memory = count(units?.['mem'] ?? units?.['memory']);
  const steps = count(units?.['steps'] ?? units?.['cpu']);
  if (typeof purpose !== 'string' || index === undefined || memory === undefined || steps === undefined) return undefined;
  return { purpose, index, memory, steps };
}

/**
 * The chain's own evaluator through Nexus. Throws when the evaluation fails, the service cannot be
 * reached, or an answer does not read: the builder then refuses the proposal.
 */
export function nexusScriptEvaluator(network: VaultNetwork, http: Pick<AxiosInstance, 'post'> = createNexusReadClient()): ScriptEvaluator {
  return async (txCbor: string) => {
    const { data } = await http.post('/api/transactions/evaluate', { cbor: txCbor }, { params: { network: toNexusNetwork(WALLET_NETWORK[network]) } });
    if (!Array.isArray(data)) throw new Error('The evaluator answered with something other than a list');
    const rows = data.map(evaluatedRedeemer);
    if (rows.some(row => row === undefined)) throw new Error('An evaluation entry does not read');
    return rows as EvaluatedRedeemer[];
  };
}
