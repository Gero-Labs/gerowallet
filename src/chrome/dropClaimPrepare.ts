// DROPS_PREPARE_CLAIM: turn the projects the user wants to claim into one verified, unsigned
// Gero Drops claim. Background only. The page names nothing but the project ids: the worker
// takes the stake address, the change address and the fee inputs from the LOGGED wallet, asks
// Nexus to build, resolves every input of what comes back from proven data, and checks the CBOR
// (dropClaimVerify.ts) before the page signs those exact bytes.
//
// Nexus is not trusted. The fee inputs are only UTxOs the proof gate has proven (utxoProofGate
// `partition`), plain and at a key address of the key set the signer uses; every other input
// must be read from a creating transaction whose CBOR hashes to its id (provenInputs.ts). A
// verified claim is registered for its one signature (dropClaimSigning.ts): WalletBg.signTx then
// plans its witnesses from exactly the verified inputs and keys, never from what a page sends.
//
// The claim's validity must end soon: after the worker's own chain tip and at most
// DROPS_MAX_TTL_SLOTS past it, so the one-shot signing record and the remembered claim id
// (dropClaimSigning.ts, kept 30 minutes) outlive every moment the claim could reach the chain.
// The tip is the one Gero Sync pushed to this worker (networkStore), never Nexus's word.
//
// Software wallets (password, PassKey, Google) and the hardware wallets listed in
// DROPS_HARDWARE_WALLET_TYPES (empty until each device has signed a real claim). Cardano mainnet
// and preprod. Errors are fixed words with a closed code: never Nexus's text, and nothing that
// names an address, a key or CBOR.

import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import type { Keys } from '@/models/types';
import { Blockchain, Network } from '@/models/types';
import { debugLog } from '@/utils/debug';
import { SENDER, TARGET } from '@/chrome/config';
import { DropsApiError, type DropClaimBuilt, type DropClaimRequest, type DropsErrorCode } from '@/api/drops-api';
import {
  DropClaimVerifyError,
  type DropClaimSummary,
  type DropClaimVerifyCode,
  type ResolvedOutput,
  type WalletUtxoValue,
  verifyDropClaim,
} from '@/chrome/dropClaimVerify';
import type { DropClaimSigningInput } from '@/chrome/dropClaimSigning';
import { carriesSigningCreds, credSet, paymentKeyHash } from '@/shared/utils/keyCreds';
import { outputRef, proveOutputs, tokenEntries, type TxCborSource } from '@/shared/utils/provenInputs';
import { DEFAULT_COINS_PER_UTXO_BYTE } from '@/shared/utils/txIntentGuard';
import { minUtxoOf } from '@/chrome/nftMarket/minUtxo';
import { backupPathOpensAtMs } from '@/shared/gerovault/recoveryPackage';

/** Hardware wallet types that may claim. Empty until each device has signed a real claim. */
export const DROPS_HARDWARE_WALLET_TYPES: readonly string[] = [];

const HARDWARE_WALLET_TYPES: readonly string[] = ['Ledger', 'Trezor', 'Keystone'];

/** Whether a claim may be signed by this hardware wallet type. False for every software type. */
export function isGeroDropsHardware(
  walletType: string | null | undefined,
  allowed: readonly string[] = DROPS_HARDWARE_WALLET_TYPES,
): boolean {
  return typeof walletType === 'string' && HARDWARE_WALLET_TYPES.includes(walletType) && allowed.includes(walletType);
}

/** Wallet types that sign in the worker with a key the wallet holds (a watch wallet holds none). */
const SOFTWARE_WALLET_TYPES = new Set(['Normal', 'Google']);

const DROPS_NETWORKS: Readonly<Record<string, Cardano.NetworkId>> = {
  [Network.MAINNET]: Cardano.NetworkId.Mainnet,
  [Network.PREPROD]: Cardano.NetworkId.Testnet,
};

/** Most projects one claim takes (Nexus's own limit). */
export const DROPS_MAX_PROJECTS = 10;
/** Most fee inputs sent to Nexus. */
export const DROPS_MAX_FEE_INPUTS = 20;
/** Most treasury inputs a claim may carry: one per project. */
const MAX_FOREIGN_INPUTS = DROPS_MAX_PROJECTS;
/** Highest network fee accepted. */
export const DROPS_MAX_NETWORK_FEE = 1_000_000n;
/** Highest Gero fee accepted. */
export const DROPS_MAX_PROJECT_FEE = 2_000_000n;
/** Below this much spendable proven ADA no claim can pay its way: Nexus is not asked. */
export const DROPS_MIN_SPENDABLE_LOVELACE = 2_500_000n;
/** What the fee inputs should cover: the Gero fee cap, the network fee cap and min-UTxO slack. */
export const DROPS_FEE_INPUT_TARGET_LOVELACE = DROPS_MAX_PROJECT_FEE + DROPS_MAX_NETWORK_FEE + 1_500_000n;

/**
 * Most slots (one second each) a claim's validity may end after the current tip: 20 minutes.
 * The remembered claim id (DROP_CLAIM_TOMBSTONE_TTL_MS, 30 minutes) outlives it.
 */
export const DROPS_MAX_TTL_SLOTS = 1200;
/** Oldest a tip may be, read on its network's clock, and still be the current one. */
export const DROPS_TIP_MAX_AGE_MS = 5 * 60_000;
/** How far a tip may sit ahead of this device's clock (clock drift) and still count. */
export const DROPS_TIP_MAX_AHEAD_MS = 2 * 60_000;

const SLOT_CLOCKS: Readonly<Record<string, 'mainnet' | 'preprod'>> = {
  [Network.MAINNET]: 'mainnet',
  [Network.PREPROD]: 'preprod',
};

/**
 * The slot of the worker's stored chain `tip` when it is the current tip of `network`: a Cardano
 * tip whose slot, read on that network's clock, lies at most DROPS_TIP_MAX_AGE_MS before `nowMs`
 * (and at most DROPS_TIP_MAX_AHEAD_MS after it). Null otherwise: no tip, a Bitcoin tip, another
 * network's tip, or a stale one.
 */
export function currentTipSlot(network: string, tip: unknown, nowMs: number): number | null {
  const clock = Object.prototype.hasOwnProperty.call(SLOT_CLOCKS, network) ? SLOT_CLOCKS[network] : undefined;
  const slot = Number((tip as { slot?: unknown } | null | undefined)?.slot);
  if (!clock || !Number.isSafeInteger(slot) || slot < 0 || 'chain' in Object(tip)) return null;
  const at = backupPathOpensAtMs(clock, slot);
  if (at === undefined || nowMs - at > DROPS_TIP_MAX_AGE_MS || at - nowMs > DROPS_TIP_MAX_AHEAD_MS) return null;
  return slot;
}

export type DropClaimPrepareCode =
  | 'INVALID_REQUEST'
  | 'WALLET_UNSUPPORTED'
  | 'NETWORK_UNSUPPORTED'
  | 'INSUFFICIENT_FUNDS'
  /** An input of the built claim that no source could prove from its creating transaction. */
  | 'INPUTS_UNPROVEN'
  | 'BUILD_FAILED'
  /** The worker holds no current chain tip for this network: the claim's validity cannot be bounded. */
  | 'TIP_UNKNOWN'
  /** The built claim's validity ends at or before the tip, or more than DROPS_MAX_TTL_SLOTS after it. */
  | 'QUOTE_TTL'
  | DropsErrorCode
  | DropClaimVerifyCode;

const VERIFY_TEXT = 'The claim did not pass the wallet\'s checks, so nothing was signed.';

/** The words the page gets for each code. Fixed: never a server's or an exception's text. */
function errorText(code: DropClaimPrepareCode): string {
  switch (code) {
    case 'INVALID_REQUEST': return 'Choose the drops to claim.';
    case 'WALLET_UNSUPPORTED': return 'Claiming drops is not available for this wallet.';
    case 'NETWORK_UNSUPPORTED': return 'Claiming drops is not available on this network.';
    case 'INSUFFICIENT_FUNDS': return 'Not enough ADA to pay for the claim.';
    case 'TIP_UNKNOWN': return 'The wallet is still syncing. Try again in a moment.';
    case 'INPUTS_UNPROVEN': return 'The claim could not be checked yet. Try again in a moment.';
    case 'NOTHING_TO_CLAIM': return 'Nothing to claim yet.';
    case 'RATE_LIMITED': return 'Too many requests. Try again in a moment.';
    case 'TREASURY_BUSY':
    case 'INPUT_IN_USE': return 'The claim is busy. Try again in a moment.';
    case 'BUILD_FAILED':
    case 'QUOTE_TTL':
    case 'TOO_MANY_PROJECTS':
    case 'BAD_INPUT':
    case 'CLAIM_UNKNOWN':
    case 'CLAIM_EXPIRED':
    case 'BAD_WITNESS':
    case 'UNAVAILABLE':
    case 'BAD_RESPONSE': return 'The claim could not be prepared. Try again later.';
    default: return VERIFY_TEXT;
  }
}

export class DropClaimPrepareError extends Error {
  constructor(readonly code: DropClaimPrepareCode) {
    super(errorText(code));
    this.name = 'DropClaimPrepareError';
  }
}

export interface DropClaimPrepareEnv {
  walletId: number;
  chain: string;
  network: string;
  walletType: string;
  /** The wallet's spendable UTxOs the proof gate has PROVEN, never the reported set as such. */
  provenUtxos: readonly Cardano.Utxo[];
  /** The worker's key set: the one the claim is verified against and signed with. */
  keys: Partial<Keys> | null | undefined;
  /** The UTxO kept aside as dApp collateral: used last. */
  reservedCollateral: Cardano.Utxo | null | undefined;
  /** The wallet's receive address: where the tokens and the change go. */
  changeAddress: string;
  build: (request: DropClaimRequest, network: string) => Promise<DropClaimBuilt>;
  /** Where the treasury inputs' creating transactions are read from. */
  cborSources: TxCborSource[];
  /** The worker's current chain tip slot on this network (`currentTipSlot`), or null. */
  tipSlot: () => number | null;
}

export interface DropClaimPrepared {
  /** The CBOR exactly as Nexus built it: sign and submit these bytes, never a re-encoding. */
  txCbor: string;
  txId: string;
  claimId: string;
  summary: DropClaimSummary;
  /** What the one signature of this claim may use (dropClaimSigning.ts). */
  signing: DropClaimSigningInput;
}

export async function prepareDropClaim(request: unknown, env: DropClaimPrepareEnv): Promise<DropClaimPrepared> {
  const projectIds = readProjectIds(request);

  if (env.chain !== Blockchain.CARDANO || !(SOFTWARE_WALLET_TYPES.has(env.walletType) || isGeroDropsHardware(env.walletType))) {
    throw new DropClaimPrepareError('WALLET_UNSUPPORTED');
  }
  const networkId = DROPS_NETWORKS[env.network];
  if (networkId === undefined) throw new DropClaimPrepareError('NETWORK_UNSUPPORTED');

  const own = signingKeySet(env.keys, networkId);
  // OX Agent: Authorization prevented by requiring the change address to be a key address of the signing key set
  if (!own.addresses.has(env.changeAddress)) throw new DropClaimPrepareError('WALLET_UNSUPPORTED');

  const feeUtxos = chooseFeeInputs(env.provenUtxos, own.addresses, env.reservedCollateral);

  let built: DropClaimBuilt;
  try {
    built = await env.build({
      stakeAddress: own.stakeAddress,
      projectIds,
      changeAddress: env.changeAddress,
      feeInputs: feeUtxos.map(([txIn]) => ({ txHash: String(txIn.txId).toLowerCase(), outputIndex: txIn.index })),
    }, env.network);
  } catch (e) {
    throw new DropClaimPrepareError(e instanceof DropsApiError ? e.code : 'BUILD_FAILED');
  }

  // The claim must expire soon after it is built: read the tip now, after Nexus answered.
  const tip = env.tipSlot();
  if (tip === null || !Number.isSafeInteger(tip)) throw new DropClaimPrepareError('TIP_UNKNOWN');
  const ttl = built.ttlSlot;
  if (!Number.isSafeInteger(ttl) || ttl <= tip || ttl > tip + DROPS_MAX_TTL_SLOTS) {
    throw new DropClaimPrepareError('QUOTE_TTL');
  }

  let inputs: Cardano.TxIn[];
  try {
    inputs = Serialization.Transaction.fromCbor(Serialization.TxCBOR(HexBlob(built.txCbor))).toCore().body.inputs ?? [];
  } catch {
    throw new DropClaimPrepareError('TX_ID');
  }

  // The wallet's side: exactly the fee inputs it chose that the claim spends, with proven values.
  const chosen = new Map(feeUtxos.map((u) => [outputRef(u[0]), u] as const));
  const spentRefs = inputs.map(outputRef);
  const walletInputs = spentRefs.flatMap((ref) => (chosen.has(ref) ? [chosen.get(ref) as Cardano.Utxo] : []));
  // Everything else is read from its creating transaction. A wallet UTxO Nexus slipped in is
  // resolved too, and the verifier refuses it as an input at a wallet key.
  const otherRefs = [...new Set(spentRefs.filter((ref) => !chosen.has(ref)))];
  if (otherRefs.length > MAX_FOREIGN_INPUTS) throw new DropClaimPrepareError('INPUTS');
  const { proven, unproven } = await proveOutputs(otherRefs, env.cborSources);
  if (unproven.length > 0) throw new DropClaimPrepareError('INPUTS_UNPROVEN');

  let summary: DropClaimSummary;
  try {
    summary = verifyDropClaim(built.txCbor, built.txHash, {
      walletUtxos: new Map(walletInputs.map((u) => [outputRef(u[0]), walletValue(u[1])])),
      foreignInputs: new Map([...proven].map(([ref, txOut]) => [ref, resolvedOutput(txOut)])),
      walletAddresses: own.addresses,
      walletPaymentKeyHashes: own.paymentKeyHashes,
      walletSignableKeyHashes: own.signableKeyHashes,
      stakeKeyHash: own.stakeKeyHash,
      quoted: built,
      maxNetworkFee: DROPS_MAX_NETWORK_FEE,
      maxProjectFee: DROPS_MAX_PROJECT_FEE,
    });
  } catch (e) {
    // The detail may name an address: only the code leaves.
    throw new DropClaimPrepareError(e instanceof DropClaimVerifyError ? e.code : 'BUILD_FAILED');
  }

  return {
    txCbor: built.txCbor,
    txId: summary.txId,
    claimId: built.claimId,
    summary,
    signing: {
      walletId: env.walletId,
      txId: summary.txId,
      walletInputs,
      foreignInputRefs: [...proven.keys()],
      keys: own.keys,
    },
  };
}

/** 1 to DROPS_MAX_PROJECTS distinct non-negative integer project ids. */
function readProjectIds(request: unknown): number[] {
  const raw = (request as { projectIds?: unknown } | null | undefined)?.projectIds;
  const ids: unknown[] = Array.isArray(raw) ? Array.from(raw) : [];
  if (
    ids.length < 1
    || ids.length > DROPS_MAX_PROJECTS
    || !ids.every((id) => typeof id === 'number' && Number.isSafeInteger(id) && id >= 0)
    || new Set(ids).size !== ids.length
  ) {
    throw new DropClaimPrepareError('INVALID_REQUEST');
  }
  return ids as number[];
}

interface SigningKeySet {
  keys: Keys;
  /** Bech32 of the payment and change keys' own addresses on this network. */
  addresses: Set<string>;
  paymentKeyHashes: Set<string>;
  /** Every key hash of every group of the key set (payment, change, stake, DRep, CC, ...). */
  signableKeyHashes: Set<string>;
  stakeKeyHash: string;
  stakeAddress: string;
}

const HEX56 = /^[0-9a-f]{56}$/;

/**
 * The key set the signer uses, checked: every signing cred present (`carriesSigningCreds`),
 * payment and change key hashes well formed, each address listed under the key it pays, and a
 * stake key whose reward address is that key's on this network.
 */
function signingKeySet(keys: Partial<Keys> | null | undefined, networkId: Cardano.NetworkId): SigningKeySet {
  if (!carriesSigningCreds(keys)) throw new DropClaimPrepareError('WALLET_UNSUPPORTED');
  const full = keys as Keys;
  const paymentKeyHashes = credSet(full.payment, full.change);
  if (paymentKeyHashes.size === 0 || ![...paymentKeyHashes].every((hash) => HEX56.test(hash))) {
    throw new DropClaimPrepareError('WALLET_UNSUPPORTED');
  }
  const addresses = new Set<string>();
  for (const key of [...full.payment, ...full.change]) {
    const address = typeof key?.address === 'string' ? key.address : '';
    const hash = paymentKeyHash(address);
    if (hash && hash === String(key.cred).toLowerCase() && addressNetwork(address) === networkId) addresses.add(address);
  }
  const stake = full.stake[0];
  const stakeKeyHash = String(stake?.cred ?? '').toLowerCase();
  const stakeAddress = typeof stake?.address === 'string' ? stake.address : '';
  if (!HEX56.test(stakeKeyHash) || !isRewardAddressOf(stakeAddress, stakeKeyHash, networkId)) {
    throw new DropClaimPrepareError('WALLET_UNSUPPORTED');
  }
  // Every group the key set holds, whatever its name: a key the signer has is a key whose UTxOs
  // must never pass as the treasury's.
  const signableKeyHashes = new Set<string>();
  for (const group of Object.values(full)) {
    if (!Array.isArray(group)) continue;
    for (const key of group) {
      const hash = String((key as { cred?: unknown })?.cred ?? '').toLowerCase();
      if (HEX56.test(hash)) signableKeyHashes.add(hash);
    }
  }
  return { keys: full, addresses, paymentKeyHashes, signableKeyHashes, stakeKeyHash, stakeAddress };
}

function addressNetwork(address: string): Cardano.NetworkId | undefined {
  try {
    return Cardano.Address.fromBech32(address).getNetworkId();
  } catch {
    return undefined;
  }
}

function isRewardAddressOf(address: string, keyHash: string, networkId: Cardano.NetworkId): boolean {
  try {
    const reward = Cardano.Address.fromBech32(address).asReward();
    const credential = reward?.getPaymentCredential();
    return !!reward
      && reward.toAddress().getNetworkId() === networkId
      && credential?.type === Cardano.CredentialType.KeyHash
      && credential.hash.toLowerCase() === keyHash;
  } catch {
    return false;
  }
}

/**
 * The fee inputs: proven UTxOs at one of the signing key set's own addresses, plain (no datum,
 * no reference script), ADA-only ones first and the dApp collateral last, largest first, as few
 * as cover DROPS_FEE_INPUT_TARGET_LOVELACE (all of them when they do not). Below
 * DROPS_MIN_SPENDABLE_LOVELACE in all, INSUFFICIENT_FUNDS before Nexus is asked.
 */
function chooseFeeInputs(
  proven: readonly Cardano.Utxo[],
  ownAddresses: ReadonlySet<string>,
  collateral: Cardano.Utxo | null | undefined,
): Cardano.Utxo[] {
  const collateralRef = collateral ? outputRef(collateral[0]) : null;
  const eligible = (proven ?? []).filter(([txIn, txOut]) =>
    !!txIn && !!txOut
    && ownAddresses.has(String(txOut.address))
    && !txOut.datum && !txOut.datumHash && !txOut.scriptReference
    && BigInt(txOut.value?.coins ?? 0n) > 0n);
  // Spendable ADA only: not the dApp collateral, and not the min-ADA a token-bearing UTxO must
  // keep to hold its tokens.
  const spendable = eligible.reduce((sum, utxo) =>
    (collateralRef !== null && outputRef(utxo[0]) === collateralRef ? sum : sum + spendableLovelace(utxo[1])), 0n);
  if (spendable < DROPS_MIN_SPENDABLE_LOVELACE) throw new DropClaimPrepareError('INSUFFICIENT_FUNDS');

  const rank = ([txIn, txOut]: Cardano.Utxo) =>
    (outputRef(txIn) === collateralRef ? 2 : 0) + (tokenEntries(txOut.value?.assets).some(([, q]) => q > 0n) ? 1 : 0);
  const ordered = [...eligible].sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    const ca = BigInt(a[1].value.coins);
    const cb = BigInt(b[1].value.coins);
    return ca === cb ? 0 : ca > cb ? -1 : 1;
  });
  const chosen: Cardano.Utxo[] = [];
  let covered = 0n;
  for (const utxo of ordered) {
    if (covered >= DROPS_FEE_INPUT_TARGET_LOVELACE || chosen.length >= DROPS_MAX_FEE_INPUTS) break;
    chosen.push(utxo);
    covered += BigInt(utxo[1].value.coins);
  }
  return chosen;
}

/** The lovelace of `txOut` beyond the min-ADA its tokens need (all of it for an ADA-only output). */
function spendableLovelace(txOut: Cardano.TxOut): bigint {
  const coins = BigInt(txOut.value?.coins ?? 0n);
  if (!tokenEntries(txOut.value?.assets).some(([, q]) => q > 0n)) return coins;
  let locked: bigint;
  try {
    locked = minUtxoOf(txOut, DEFAULT_COINS_PER_UTXO_BYTE);
  } catch {
    return 0n;
  }
  return coins > locked ? coins - locked : 0n;
}

function walletValue(txOut: Cardano.TxOut): WalletUtxoValue {
  return {
    address: String(txOut.address),
    lovelace: BigInt(txOut.value?.coins ?? 0n),
    assets: new Map(tokenEntries(txOut.value?.assets).filter(([, q]) => q !== 0n).map(([unit, q]) => [unit.toLowerCase(), q])),
  };
}

function resolvedOutput(txOut: Cardano.TxOut): ResolvedOutput {
  return {
    ...walletValue(txOut),
    hasDatum: !!txOut.datum || !!txOut.datumHash,
    hasScriptRef: !!txOut.scriptReference,
  };
}

/** The summary as the page receives it: amounts as decimal strings (the reply goes through JSON). */
export function serializeDropClaimSummary(summary: DropClaimSummary) {
  return {
    txId: summary.txId,
    networkFee: summary.networkFee.toString(),
    claimFeeLovelace: summary.claimFeeLovelace.toString(),
    feeAddress: summary.feeAddress,
    tokensReceived: summary.tokensReceived.map(({ unit, amount }) => ({ unit, amount: amount.toString() })),
    walletLovelaceOut: summary.walletLovelaceOut.toString(),
  };
}

// ── The message handler, built from injected dependencies so a test can drive it ──

/** The logged-in wallet, as far as the handler needs it. */
export interface DropClaimHandlerWallet {
  id: number;
  chain: string;
  network: string;
  type: string;
  /** The wallet's receive address. */
  baseAddress: string;
  /** Its spendable UTxOs the proof gate has proven (WalletBg.provenSpendableUtxos). */
  provenSpendableUtxos: () => Promise<readonly Cardano.Utxo[]>;
}

export interface DropClaimHandlerDeps {
  /** Resolves once the worker has restored the wallet (background.ts `booted`). */
  booted: () => Promise<unknown>;
  getWallet: () => DropClaimHandlerWallet | null | undefined;
  /** The worker's key set and reserved collateral: the request never supplies them. */
  getState: () => { keys?: Partial<Keys> | null; collateral?: Cardano.Utxo | null };
  build: DropClaimPrepareEnv['build'];
  /** Proof sources for the treasury inputs on this network. */
  cborSources: (network: string) => TxCborSource[];
  /** Registers the verified claim for its one signature (registerDropClaimSigning); rejects when it cannot. */
  registerSigning: (input: DropClaimSigningInput) => Promise<void>;
  /** The worker's current chain tip slot on `network` (`currentTipSlot` over networkStore's tip), or null. */
  tipSlot: (network: string) => number | null;
}

/**
 * The handler of MessageTypes.DROPS_PREPARE_CLAIM (background.ts registers it on the
 * extension-pages channel; senderTrust.ts refuses every other sender). It answers
 * `{ success: true, result: { txCbor, txId, claimId, summary } }` or
 * `{ success: false, error, errorCode }` and calls `sendResponse` exactly once on every path.
 */
export function dropClaimPrepareHandler(deps: DropClaimHandlerDeps) {
  return async (request: { id?: unknown; data?: unknown }, sendResponse: (response: unknown) => void): Promise<void> => {
    let data: Record<string, unknown>;
    try {
      await deps.booted();
      const wallet = deps.getWallet();
      if (!wallet) throw new DropClaimPrepareError('WALLET_UNSUPPORTED');
      const state = deps.getState() ?? {};
      const prepared = await prepareDropClaim(request?.data, {
        walletId: wallet.id,
        chain: wallet.chain,
        network: wallet.network,
        walletType: wallet.type,
        provenUtxos: wallet.chain === Blockchain.CARDANO ? await wallet.provenSpendableUtxos() : [],
        keys: state.keys,
        reservedCollateral: state.collateral,
        changeAddress: wallet.baseAddress,
        build: deps.build,
        cborSources: deps.cborSources(wallet.network),
        tipSlot: () => deps.tipSlot(wallet.network),
      });
      // Checked again here: the wallet may have switched while Nexus was building.
      const current = deps.getWallet();
      if (current?.id !== wallet.id || current.chain !== wallet.chain || current.network !== wallet.network) {
        throw new DropClaimPrepareError('WALLET_UNSUPPORTED');
      }
      try {
        await deps.registerSigning(prepared.signing);
      } catch {
        // Unregistered, the claim could only be signed on the ordinary path: not offered.
        throw new DropClaimPrepareError('BUILD_FAILED');
      }
      data = {
        success: true,
        result: {
          txCbor: prepared.txCbor,
          txId: prepared.txId,
          claimId: prepared.claimId,
          summary: serializeDropClaimSummary(prepared.summary),
        },
      };
    } catch (error) {
      const code: DropClaimPrepareCode = error instanceof DropClaimPrepareError ? error.code : 'BUILD_FAILED';
      debugLog('Drop claim prepare refused:', code);
      data = { success: false, error: errorText(code), errorCode: code };
    }
    // Once, and outside the try: a reply that throws must not be answered with a second one.
    try {
      sendResponse({ id: request?.id, data, target: TARGET, sender: SENDER.extension });
    } catch {
      debugLog('Drop claim prepare could not reply');
    }
  };
}
