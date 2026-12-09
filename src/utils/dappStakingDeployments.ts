// Allowlist of dApp staking contracts whose staked tokens Gero shows (display only, never
// spendable) for the wallet whose stake key owns the UTxO.
//
// Reviewed protocol constants, NOT env config, at the same bar as the CIP-113 PLB hashes
// (cip113Deployments.ts): a wrong `scriptHash` badges someone else's UTxOs as the user's
// holdings. Anyone can pay any token to any script address, so an entry names:
//  - `scriptHash`: the staking contract's payment script hash (blake2b-224, 56 lowercase hex);
//  - `stakedUnits`: the policy ids (or policy + asset name) that count as staked, 56+ hex;
//  - `proofPolicy`: the policy of the proof token the contract mints when staking (56 hex);
//  - `evidence`: a real staking transaction, where the facts were read, and the review date.
//
// Empty array = unsupported on that network, fails closed. `networks.ts` re-validates every
// entry through `validDappStakingDeployments` at module scope.

export interface DappStakingDeployment {
  id: string;
  dappName: string;
  scriptHash: string;
  stakedUnits: readonly string[];
  proofPolicy: string;
  evidence: { stakingTx: string; source: string; reviewedAt: string };
}

export const DAPP_STAKING_MAINNET: readonly DappStakingDeployment[] = [
  // FluidTokens staking. Evidence: staking tx
  // 749f00eefd1b8d414894c9ee04277f8f9f97ff14157e1737d000ca6e228ac919
  // Ships when the hash and proof-policy minting are confirmed (spec: Blocker).
];

export const DAPP_STAKING_PREPROD: readonly DappStakingDeployment[] = [];

export const DAPP_STAKING_PREVIEW: readonly DappStakingDeployment[] = [];

const HASH_56 = /^[0-9a-f]{56}$/;
const UNIT = /^[0-9a-f]{56}(?:[0-9a-f]{2})*$/;

/**
 * Keeps only well-formed entries: script hash and proof policy are 56 lowercase hex, every
 * staked unit is 56+ hex (policy id plus optional asset name), ids are unique (the first
 * wins). Values are trimmed and lower-cased. Everything downstream takes the result as granted.
 */
export function validDappStakingDeployments(
  list: readonly DappStakingDeployment[],
): DappStakingDeployment[] {
  const ids = new Set<string>();
  const out: DappStakingDeployment[] = [];
  for (const entry of list) {
    const id = String(entry.id ?? '').trim();
    const scriptHash = String(entry.scriptHash ?? '').trim().toLowerCase();
    const proofPolicy = String(entry.proofPolicy ?? '').trim().toLowerCase();
    const units = (entry.stakedUnits ?? []).map((u) => String(u).trim().toLowerCase());
    if (!id || ids.has(id)) continue;
    if (!HASH_56.test(scriptHash) || !HASH_56.test(proofPolicy)) continue;
    if (units.length === 0 || !units.every((u) => UNIT.test(u))) continue;
    ids.add(id);
    out.push({ ...entry, id, scriptHash, proofPolicy, stakedUnits: units });
  }
  return out;
}
