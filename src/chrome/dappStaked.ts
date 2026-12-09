// Reduction of a wallet's dApp-staked UTxOs (display only, never spendable).
//
// The UTxOs are those the partition kept out of `utxos` as `dapp-staked`: at an allowlisted
// staking contract under the wallet's own stake key. Anyone can pay a token to such an
// address, so a UTxO counts only when it carries exactly one proof token (quantity 1) of the
// deployment's proof policy, the token the contract mints when staking. Only the deployment's
// staked units are summed; the proof token and anything else are ignored.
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
): DappStakedHoldings {
  const byScript = new Map(deployments.map((d) => [d.scriptHash, d]));
  const out: DappStakedHoldings = {};
  for (const [, txOut] of utxos) {
    const deployment = byScript.get(paymentScriptHash(txOut.address as string) ?? '');
    if (!deployment) continue;
    const assets = txOut.value.assets ?? new Map<Cardano.AssetId, bigint>();
    let proofs = 0;
    let proofQuantity = 0n;
    for (const [unit, qty] of assets) {
      if ((unit as string).startsWith(deployment.proofPolicy)) {
        proofs++;
        proofQuantity += qty;
      }
    }
    if (proofs !== 1 || proofQuantity !== 1n) continue;
    const holding = (out[deployment.id] ??= { dappName: deployment.dappName, lovelace: '0', units: {} });
    holding.lovelace = (BigInt(holding.lovelace) + txOut.value.coins).toString();
    for (const [unit, qty] of assets) {
      if (!isStakedUnit(unit as string, deployment.stakedUnits)) continue;
      holding.units[unit as string] = (BigInt(holding.units[unit as string] ?? '0') + qty).toString();
    }
  }
  return out;
}
