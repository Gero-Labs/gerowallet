// Reduction of a wallet's dApp-staked UTxOs (display only, never spendable).
//
// The UTxOs are those the partition kept out of `utxos` as `dapp-staked`: at an allowlisted
// staking contract under the wallet's own stake key. Anyone can pay a token to such an
// address, so a UTxO counts only when it carries exactly one proof token (quantity 1) of the
// deployment's proof policy, the token the contract mints when staking. Only the deployment's
// staked units are summed; the proof token and anything else are ignored.
//
// Where the contract hands the staker a receipt NFT (`receiptPolicy`, same asset name as the
// proof token), the receipt is what unstakes the position, and it can move to another wallet
// while the staked UTxO keeps the original stake key. Such a position counts only while this
// wallet holds the matching receipt (`heldUnits`), so a sold or sent position is not shown.
//
// Where the dApp's own pools are reviewed (`pools`), a position counts only once it is verified to
// come from one of them (dappStakedPool.ts, dappStakedPoolGate.ts); until then it is not shown.
import { Cardano } from '@cardano-sdk/core';
import type { DappStakingDeployment } from '@/utils/dappStakingDeployments';

export interface DappStakedHolding {
  dappName: string;
  lovelace: string;
  units: Record<string, string>;
}

/** Keyed by deployment id. */
export type DappStakedHoldings = Record<string, DappStakedHolding>;

const POLICY_LENGTH = 56;

function paymentScriptHash(address: string): string | null {
  try {
    const part = Cardano.Address.fromString(address)?.getProps().paymentPart;
    return part && part.type === Cardano.CredentialType.ScriptHash ? String(part.hash) : null;
  } catch {
    return null;
  }
}

export function isStakedUnit(unit: string, stakedUnits: readonly string[]): boolean {
  return stakedUnits.some((s) => unit === s || (s.length === POLICY_LENGTH && unit.startsWith(s)));
}

/** A UTxO that passes the proof-token and receipt rules, with what it is a position of. */
export interface DappStakedPosition {
  utxo: Cardano.Utxo;
  deployment: DappStakingDeployment;
  /** The proof token's asset name (hex). */
  proofName: string;
}

/** The UTxOs that pass the proof-token rule and, where the deployment names one, the receipt rule. */
export function dappStakedPositions(
  utxos: Cardano.Utxo[],
  deployments: readonly DappStakingDeployment[],
  heldUnits: ReadonlySet<string> = new Set(),
): DappStakedPosition[] {
  const byScript = new Map(deployments.map((d) => [d.scriptHash, d]));
  const out: DappStakedPosition[] = [];
  for (const utxo of utxos) {
    const txOut = utxo[1];
    const deployment = byScript.get(paymentScriptHash(txOut.address as string) ?? '');
    if (!deployment) continue;
    let proofs = 0;
    let proofQuantity = 0n;
    let proofUnit = '';
    for (const [unit, qty] of txOut.value.assets ?? new Map<Cardano.AssetId, bigint>()) {
      if ((unit as string).startsWith(deployment.proofPolicy)) {
        proofs++;
        proofQuantity += qty;
        proofUnit = unit as string;
      }
    }
    if (proofs !== 1 || proofQuantity !== 1n) continue;
    const proofName = proofUnit.slice(POLICY_LENGTH);
    if (deployment.receiptPolicy && !heldUnits.has(deployment.receiptPolicy + proofName)) continue;
    out.push({ utxo, deployment, proofName });
  }
  return out;
}

/**
 * The holdings to show. A position of a deployment with reviewed `pools` counts only when
 * `poolVerified` says it was staked through one of them (dappStakedPool.ts); without a verdict it
 * is not shown (fails closed).
 */
export function reduceDappStaked(
  utxos: Cardano.Utxo[],
  deployments: readonly DappStakingDeployment[],
  heldUnits: ReadonlySet<string> = new Set(),
  poolVerified: (position: DappStakedPosition) => boolean = () => false,
): DappStakedHoldings {
  const out: DappStakedHoldings = {};
  for (const position of dappStakedPositions(utxos, deployments, heldUnits)) {
    const { deployment, utxo: [, txOut] } = position;
    if (deployment.pools && !poolVerified(position)) continue;
    const holding = (out[deployment.id] ??= { dappName: deployment.dappName, lovelace: '0', units: {} });
    holding.lovelace = (BigInt(holding.lovelace) + txOut.value.coins).toString();
    for (const [unit, qty] of txOut.value.assets ?? new Map<Cardano.AssetId, bigint>()) {
      if (!isStakedUnit(unit as string, deployment.stakedUnits)) continue;
      holding.units[unit as string] = (BigInt(holding.units[unit as string] ?? '0') + qty).toString();
    }
  }
  return out;
}

/**
 * Lovelace in every dApp-staked UTxO, shown or not (decimal string). None of it is spendable, and
 * all of it is inside the provider's stake-level `controlled_amount`, so all of it comes off the
 * spendable balance.
 */
export function dappStakedLockedLovelace(utxos: readonly Cardano.Utxo[]): string {
  let total = 0n;
  for (const [, txOut] of utxos) total += BigInt(txOut.value?.coins ?? 0n);
  return total.toString();
}
