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

export function reduceDappStaked(
  utxos: Cardano.Utxo[],
  deployments: readonly DappStakingDeployment[],
  heldUnits: ReadonlySet<string> = new Set(),
): DappStakedHoldings {
  const byScript = new Map(deployments.map((d) => [d.scriptHash, d]));
  const out: DappStakedHoldings = {};
  for (const [, txOut] of utxos) {
    const deployment = byScript.get(paymentScriptHash(txOut.address as string) ?? '');
    if (!deployment) continue;
    const assets = txOut.value.assets ?? new Map<Cardano.AssetId, bigint>();
    let proofs = 0;
    let proofQuantity = 0n;
    let proofUnit = '';
    for (const [unit, qty] of assets) {
      if ((unit as string).startsWith(deployment.proofPolicy)) {
        proofs++;
        proofQuantity += qty;
        proofUnit = unit as string;
      }
    }
    if (proofs !== 1 || proofQuantity !== 1n) continue;
    if (deployment.receiptPolicy) {
      const receipt = deployment.receiptPolicy + proofUnit.slice(POLICY_LENGTH);
      if (!heldUnits.has(receipt)) continue;
    }
    const holding = (out[deployment.id] ??= { dappName: deployment.dappName, lovelace: '0', units: {} });
    holding.lovelace = (BigInt(holding.lovelace) + txOut.value.coins).toString();
    for (const [unit, qty] of assets) {
      if (!isStakedUnit(unit as string, deployment.stakedUnits)) continue;
      holding.units[unit as string] = (BigInt(holding.units[unit as string] ?? '0') + qty).toString();
    }
  }
  return out;
}
