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
  /**
   * Policy of the receipt NFT the contract gives the staker, named like the proof token (same
   * asset name). When set, a position counts only while the wallet holds that receipt: the
   * receipt, not the stake key on the staked UTxO, is what unstakes it.
   */
  receiptPolicy?: string;
  evidence: { stakingTx: string; source: string; reviewedAt: string };
}

export const DAPP_STAKING_MAINNET: readonly DappStakingDeployment[] = [
  // FluidTokens FLDT staking. COMMENTED OUT: mainnet stays empty until every item below is
  // confirmed and recorded in the review (spec: Blocker). Read from the reporter's staking
  // transaction and two unrelated unstakes.
  //
  // Review checklist, before this entry is uncommented:
  //  1. Script hash: confirmed 2026-12-10 by two mainnet unstakes found without this one
  //     (IOG cardano-blaster-lab LiveScripts, txs 1a781a18... and 3a990f9d...: same script,
  //     FLDT unit, config script 66994f43... and proof policy). FluidTokens publishes no
  //     contract list; still worth asking them to confirm.
  //  2. Proof policy (checked 2026-12-10 by replaying the mainnet stake 749f00ee... and unstake
  //     1a781a18... through the scripts, then mutating them): a proof token is minted only
  //     inside a new UTxO at the staking script, with one receipt of the same name, while a
  //     UTxO at config script 66994f43... is spent and re-created. But no script checks that
  //     the config UTxO is a real FluidTokens pool (the bdda596c... pool NFT is never
  //     required), so anyone can mint a genuine proof token through a fake pool, staking as
  //     little as 1 base unit, under any stake key. The proof token therefore proves "made by
  //     the staking script", not "a FluidTokens pool". Still a valid filter for stray tokens
  //     paid to the script, and only the UTxO's own FLDT is counted. Residual risk: someone
  //     sends a user a receipt for a fake-pool position holding their own FLDT; the user sees
  //     it as staked but may not be able to unstake it. Display only, and it costs the sender
  //     that FLDT. Decide whether that is acceptable. Real pools also stake HOSKY and BTC under
  //     these scripts; only `stakedUnits` are shown.
  //  3. Ownership is the receipt NFT, not the stake key (checked 2026-12-10 on mainnet): staking
  //     mints a pair under one asset name, the proof token at the script and a receipt
  //     (`receiptPolicy`, policy e1cc6498...) to the staker; unstaking burns both and pays
  //     whoever holds the receipt. Unstakes 1a781a18... and 3a990f9d... spent positions under
  //     stake key 46c4ebef... and paid a wallet under 1f4156f8... that held the receipts. So
  //     `receiptPolicy` must stay set: a position counts only while the wallet holds its
  //     receipt. Still open: a receipt held for a position under ANOTHER stake key is not found
  //     (the stake-anchored sync never returns that UTxO).
  //  4. On a real staked wallet, confirm the provider's stake-level `controlled_amount`
  //     includes the lovelace at the script (as it does for CIP-113 and listings). If it does
  //     not, spendableControlledAmount() subtracts that ADA twice and the balance reads low.
  //  5. Say in the release notes that this network's wallets move to the stake-anchored
  //     subscription (subscriptionCredentials() sends []), the same change CIP-113 made.
  //  6. Record the source and set `reviewedAt` to the review date.
  //
  // {
  //   id: 'fluidtokens-fldt-v1',
  //   dappName: 'FluidTokens',
  //   scriptHash: 'feaa5db64fbf8e2ec9d9913af3ceac45139ae0ca608966412eadb4f1',
  //   stakedUnits: ['577f0b1342f8f8f4aed3388b80a8535812950c7a892495c0ecdf0f1e0014df10464c4454'],
  //   proofPolicy: '6cbe83f55737c61f654d5e8f7a0c04fb6e208e76aaa0a7dc4519d36e',
  //   receiptPolicy: 'e1cc6498cdaa972c3dc7b374b6b7cc5e05fb0fe4955a4dd380e4ff0d',
  //   evidence: {
  //     stakingTx: '749f00eefd1b8d414894c9ee04277f8f9f97ff14157e1737d000ca6e228ac919',
  //     source: 'staking tx 749f00ee...: FLDT and one proof token paid to the script under the staker\'s own stake key',
  //     reviewedAt: 'YYYY-MM-DD',
  //   },
  // },
];

export const DAPP_STAKING_PREPROD: readonly DappStakingDeployment[] = [];

export const DAPP_STAKING_PREVIEW: readonly DappStakingDeployment[] = [];

const HASH_56 = /^[0-9a-f]{56}$/;
const UNIT = /^[0-9a-f]{56}(?:[0-9a-f]{2})*$/;
const TX_ID = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The review evidence, trimmed, or null when any part is missing or malformed. */
function validEvidence(evidence: DappStakingDeployment['evidence'] | undefined): DappStakingDeployment['evidence'] | null {
  if (!evidence || typeof evidence !== 'object') return null;
  const stakingTx = String(evidence.stakingTx ?? '').trim().toLowerCase();
  const source = String(evidence.source ?? '').trim();
  const reviewedAt = String(evidence.reviewedAt ?? '').trim();
  if (!TX_ID.test(stakingTx) || !source || !DATE.test(reviewedAt)) return null;
  return { stakingTx, source, reviewedAt };
}

/**
 * Keeps only well-formed entries: script hash and proof policy (and the receipt policy, when
 * given, which must differ from the proof policy) are 56 lowercase hex, every
 * staked unit is 56+ hex (policy id plus optional asset name), the dApp name is not blank, the
 * evidence names a 64-hex staking tx, a non-empty source and a YYYY-MM-DD review date (an entry
 * without review evidence is not reviewed), ids are unique (the first wins). Values are trimmed
 * and hashes lower-cased. Everything downstream takes the result as granted.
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
    const receiptPolicy = entry.receiptPolicy === undefined
      ? undefined
      : String(entry.receiptPolicy).trim().toLowerCase();
    const units = (entry.stakedUnits ?? []).map((u) => String(u).trim().toLowerCase());
    const dappName = String(entry.dappName ?? '').trim();
    const evidence = validEvidence(entry.evidence);
    if (!id || ids.has(id)) continue;
    if (!dappName || !evidence) continue;
    if (!HASH_56.test(scriptHash) || !HASH_56.test(proofPolicy)) continue;
    if (receiptPolicy !== undefined && (!HASH_56.test(receiptPolicy) || receiptPolicy === proofPolicy)) continue;
    if (units.length === 0 || !units.every((u) => UNIT.test(u))) continue;
    ids.add(id);
    out.push({
      ...entry,
      id,
      dappName,
      scriptHash,
      proofPolicy,
      ...(receiptPolicy !== undefined ? { receiptPolicy } : {}),
      stakedUnits: units,
      evidence,
    });
  }
  return out;
}
