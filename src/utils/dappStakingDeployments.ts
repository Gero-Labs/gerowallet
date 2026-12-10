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
  /**
   * The dApp's own pools, where anyone can mint a genuine proof token through a pool of their
   * own. When set, a position counts only when the transaction that staked it spent a UTxO at
   * `configScriptHash` holding exactly one NFT of `poolNftPolicy` named in `poolNftNames`, and
   * that spent UTxO is the one the proof token is named after (dappStakedPool.ts). A pool not
   * in the list stays hidden until it is reviewed and added. Fails closed.
   */
  pools?: DappStakingPools;
  evidence: { stakingTx: string; source: string; reviewedAt: string };
}

export interface DappStakingPools {
  /** Payment script hash of the address a pool's config UTxO sits at (56 lowercase hex). */
  configScriptHash: string;
  /** Policy of the pool NFT a real pool's config UTxO holds (56 lowercase hex). */
  poolNftPolicy: string;
  /** Asset names (hex) of the dApp's own pool NFTs under that policy. */
  poolNftNames: readonly string[];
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
  //  2. Proof policy and real pools (checked 2026-12-10 by replaying the mainnet stake 749f00ee...
  //     and unstake 1a781a18... through the scripts, then mutating them): a proof token is minted
  //     only inside a new UTxO at the staking script, with one receipt of the same name, while a
  //     UTxO at config script 66994f43... is spent and re-created. No script checks that the config
  //     UTxO is a real FluidTokens pool (the bdda596c... pool NFT is never required), so anyone can
  //     mint a genuine proof token through a fake pool. Real pools are therefore REQUIRED (`pools`):
  //     the proof token's name is sha256(byte(idx) || txid) of the config out-ref the stake spent,
  //     and a position counts only when that out-ref was at the config script holding exactly one
  //     pool NFT named below (dappStakedPool.ts, verified in the background from the transactions'
  //     own bytes). The fake-pool risk is closed; a new FluidTokens pool stays hidden until its NFT
  //     name is reviewed and added here. No one can mint a second token under a listed name
  //     (checked 2026-12-10): bdda596c... is a one-shot Plutus V2 policy (script from its creation
  //     tx 3dbcf506..., decoded with aiken uplc) that names the token sha256(byte(idx) || txid),
  //     idx < 256, of an out-ref the minting transaction must spend exactly once; an out-ref is
  //     spent only once, so a name can never be minted again. All 64 names match an input their
  //     minting transaction spent, each minted once with supply 1. The 64 names are every asset under bdda596c... on
  //     2026-12-10 (Koios policy_asset_list); each was minted once, quantity 1, by a transaction
  //     whose inputs all sat under FluidTokens' operator stake key
  //     stake1u87n56luuvxhw39v2h5uly2xmz32qnk8lvkw9mnfscnqv5ch8qxpy (Koios asset_history +
  //     tx_info, mints 2024-02-19 to 2026-02-23). Real pools also stake HOSKY and BTC under these
  //     scripts; only `stakedUnits` are shown. A position is shown only when the transaction that
  //     created it also minted its proof token (and receipt): the name then speaks about that
  //     transaction's inputs. FluidTokens DOES re-create positions (checked 2026-12-10,
  //     Koios asset_utxos/asset_txs over all 1162 live proof tokens): 84 sit in a later
  //     transaction that spent the position and the config UTxO and paid the same proof token,
  //     same stake key and more FLDT back to the script, minting nothing (rewards added). Moves
  //     per position: 1 (49), 2 (20), 3 (12), 4 (2), 11 (1). The check follows such a position
  //     back to its mint (dappStakedPool.ts): every transaction on the way must hold exactly one
  //     proof token over its outputs (so a mint spends no earlier holder, and a move spends exactly
  //     one), a move mints nothing of it and its one holder input sits at the staking script with
  //     quantity 1, per that input's hash-proven creating transaction; the walk goes on there until
  //     the transaction that minted it, which gets the pool checks above. A move's inputs that a
  //     spend redeemer names are read first (the position is a Plutus script input, so it has
  //     one), so the wallet inputs funding a move are not fetched. A run reads at most 32
  //     transactions and the next run resumes from the deepest proven holder (kept per wallet),
  //     inside that holder's move when the run stopped among its inputs; only more than 256
  //     moves in all is final. Verified chains are remembered, so the next
  //     move stops one hop back. Checked on mainnet move ef2c5d4d...#1 (minted by 395e311e...).
  //     Known gap (2026-12-10, fails closed): a move that spent a collateral-return output (an
  //     input created by a transaction marked invalid) is asked for again with backoff and never
  //     verified, because the is-valid flag is outside the id the bytes are proven against.
  //  3. Ownership is the receipt NFT, not the stake key (checked 2026-12-10 on mainnet): staking
  //     mints a pair under one asset name, the proof token at the script and a receipt
  //     (`receiptPolicy`, policy e1cc6498...) to the staker; unstaking burns both and pays
  //     whoever holds the receipt. Unstakes 1a781a18... and 3a990f9d... spent positions under
  //     stake key 46c4ebef... and paid a wallet under 1f4156f8... that held the receipts. So
  //     `receiptPolicy` must stay set: a position counts only while the wallet holds its
  //     receipt. Still open: a receipt held for a position under ANOTHER stake key is not found
  //     (the stake-anchored sync never returns that UTxO).
  //  4. Confirmed 2026-12-10 on a mainnet wallet holding one FluidTokens position: Nexus's
  //     `controlledAmount` (via gero-backend) equals its `utxoBalance` plus withdrawable
  //     rewards, and `utxoBalance` is the sum of all five UTxOs under the stake key, the
  //     position's 2.61186 ADA at the staking script included (matches Koios account_utxos).
  //     So subtracting that lovelace in spendableControlledAmount() is right, not a double count.
  //     Same result on two more mainnet wallets with seven positions each (18 and 94 UTxOs):
  //     `utxoBalance` equals the sum of every UTxO under the stake key, all seven included.
  //  5. Release note: no subscription change to announce. CIP-113 is live on mainnet, preprod
  //     and preview, so subscriptionCredentials() already sends [] on every network (checked
  //     2026-12-10). Announce the feature with the line drafted in PR 2004's description.
  //  6. Source and `reviewedAt` recorded below (review of 2026-12-10, PR 2004).
  //
  // {
  //   id: 'fluidtokens-fldt-v1',
  //   dappName: 'FluidTokens',
  //   scriptHash: 'feaa5db64fbf8e2ec9d9913af3ceac45139ae0ca608966412eadb4f1',
  //   stakedUnits: ['577f0b1342f8f8f4aed3388b80a8535812950c7a892495c0ecdf0f1e0014df10464c4454'],
  //   proofPolicy: '6cbe83f55737c61f654d5e8f7a0c04fb6e208e76aaa0a7dc4519d36e',
  //   receiptPolicy: 'e1cc6498cdaa972c3dc7b374b6b7cc5e05fb0fe4955a4dd380e4ff0d',
  //   pools: {
  //     configScriptHash: '66994f43c47764fc3fdedec722c9b00b6fad18c6ebe7d6829d8a53bb',
  //     poolNftPolicy: 'bdda596c88f334673c6da8804b133d447f4218a7a8d4dfa372e8a187',
  //     poolNftNames: [
  //       '03838619984177c73cc173b1b0a9aea61058b16ebb297df29550d4a44dfe4560',
  //       '04df1f8f54c66b86472ef95a0141f7e6d5606d0701e449c5e1cc07f45c5e3b8a',
  //       '0705a2edbea8a91bdfc118970e1725b24a824b6bc2600738bd68fce0f470dd4d',
  //       '081b3244749f11edf6884beb9505c308dcb9fa579e51f220e5ef0abfaac436e6',
  //       '0a7c009c50c1ed1492713a71a936f60ebc1507839c88eb9471a57e77d5f19778',
  //       '0dfba918c7c8a219f13baa3e6ed862e8179e3a4b588b92f63faa5af65c8b53c3',
  //       '0e39634c73fed76196e1d143644bbfa36bdc74c656a7c712dddefe2682a69831',
  //       '0e6a76f9da7865fb326d4fd3ea314e194b84af171361e3f0137836c7feec9fc0',
  //       '0fe1bad1bbe65b29ae8993ec0f91e64182aa86791631e83f6925173472b3a4a0',
  //       '146fa54438fdefbedba28932526054ef68e8cebc351db7ceeb05801d76a0c0bf',
  //       '17e1461cd422e7de75d7b03e49d30187637d4247647caf80fdc14b71d9e57c34',
  //       '22139b71985659e9c9e3303b5a8513abadd9f93943adf2d415ad514e2344c18b',
  //       '2388af97a43d82a28e556f3543c0c3bd3e99b7c8c34a72662670175a7da2c77d',
  //       '2625bf561d002f7c65770bd18166e1c70ac8f9f501dcd8bd2fbdf2bd3568b9e1',
  //       '2884de51af5d28ac87437201c94c3e60c91524ae3dc40997617dbe4bbc56d2a0',
  //       '291521f15ff3f0a5f8a2fccdb5c99f7e697c657a5739e6fc492ae187ab974ff8',
  //       '2ae381406bd8d4de94595d21766086472cb5c3060ff00739662be7657a835dea',
  //       '2d8852d3c0209251d989780acbf4d062bef0daa5287ac6cffdd5e701fba6a5c6',
  //       '39962381c62ca2b5318cddacea7cafbfbedca99b3f4472cbde183cfb4fee9ff3',
  //       '4096dc7220c00a1e5dda1d108d599b9d1049038038cc157f2cd275e10e3d712c',
  //       '45fc40447868f92279f7be6105e3a7999cb1afa74cd72181f9ca461bee4ca102',
  //       '4d3e6e4f6f48b6a9d4c836ea63dbdf381bc4f4480e4ed58b5c01af3f03cbd14d',
  //       '56ce63734c2778b321d1355ed58d941cf3ee2ad58feffe9808d4aa70c374b0a3',
  //       '5813982b85ce11fc7bef3729a1adc3a47cd24345a3c7ce3bd83c24327d59a668',
  //       '5b9fd94a72e614f16e2d28e61a9151cb6a91fc297f1d34b50d9ecf033ebfafdc',
  //       '5c77e3e43a7ddbaaa961519f66eddf2fed2a29a88b028e6a31407eb08ea1c3ff',
  //       '667cde965d0d331b1743fa3e9561097ef8f919f577e2aaaf58dbdccc568ded26',
  //       '69fb5604cee24172a751de64e16daea1867f1731bb2e2a306c3e221b73370c6f',
  //       '6e1b23108fabf94948a08c0c4cd3160166bf3014e1508c41543a035a3ac7e64c',
  //       '705efe2e47da39f262c90604a9825922a7975ba0e0fedfe0974ea97bac2507f0',
  //       '74e667798e3c799ac5fbde8043174b0c27581198436ce3fdce90c3415ffa5ccb',
  //       '7b9fcb72be695c9c2627d3b5c523ea217ec10e59e553669ae1f499f963433b01',
  //       '7c290135aeffd1df71a8d17ca3b5240b21bbff030170b6544704727626e3e18a',
  //       '82895db8ca305b365a906e5c811a9840c1d6b8b82beb8ea8cabf32f1ac71d437',
  //       '850e67485f75b32ac70365d433774c45eaa05b70d4ebd931282cc849c547b408',
  //       '8704442a7dab4a56c4c473b977071e0e97c794c21155a36e2b304fdb92c2d5f7',
  //       '89545f6535362608d03523ff3137b50d269a7d1b345d75821b5492902f315eb7',
  //       '8a8b8d868cc1edd26e37090561434f1099442a14d559b8388c2dd7a1397509c8',
  //       '8c2221aab4a65b57b1da26f45b89fd2e73ca286be4dbf1f43fd3b5ccefd75e5a',
  //       '919592464c6347a6ea8195078131726dc83a3fa6ab1619987810594d2c93bae7',
  //       '99a74674872d05c9c46d253dba8d2749118d4442294b19994402db48d53e3ac0',
  //       '9b6ac747b111a092f254a34a01638ff89a8c35cdf46e7d64bfd0bc304b9a67f7',
  //       '9f192bb37263dabf95a92b6d6054afd7dcdb4a919eb8d4cba5abdda6c702fbc8',
  //       'a2efcce9ebfafd81516583495607664ee7a0f377a2b38e97be90374eb37445e3',
  //       'a4a2baa58adbb56768eadfcfe7230d1716edd912775043fc397d80f05225595b',
  //       'a5cd71226a90b3a7eef4b8292238b30f2bc438b0c8d2ced5dec0ff6f0ac95c85',
  //       'abbe8230b83942a97eea72f6f85b96fab6f9e8bed1798b4471c040d3d09ea45f',
  //       'b1fd82595efbc5a4481ccc1f54f7cda3ce0b311dccd498b5e2fc8f530e6bfebd',
  //       'b3047ac559e9b0e3344d3758531c8351c8a70eb70a8bb6950581658e1310dda9',
  //       'c04dbded2f9f96537e9e9f0ba4f22586dda64e396926a9907f4c274c29a5d9eb',
  //       'c54fffae7a421e5292212b7bb04d5ac9b545246b6e9c35c2902782337394d66a',
  //       'c77ee9cc87d24cc4bdb5565f70eea931527442e7f9bb32ee3d5914148a12486d',
  //       'c82228182bca26da7b6d414e122f5732379bfafeeaa4441a325a3460e1347fbf',
  //       'd01f58b745d05e2cca94fe46944c5cf19af682e56aabda824a51a75cea99c7bc',
  //       'd75741ccf659137c07d848c2fb1d31b831b6bc260364fa5d86f3e43370cced81',
  //       'dc3f1a6963f303a94310fec9e0295f585f7924f6ef3487016925c405844437aa',
  //       'dd7babd6efc2ace05fdda10bedc082c6fcf4a8f995bdbe3b19081c56a2e954ce',
  //       'e58a75ac0cd1b81a34a4011288485a3665c554f3b040a3edefcdcd1dd8ebcedf',
  //       'e78c5c1f88ac3a3a4f49575db5ab204df5f5d8bc5602f6021520286ad48e9fbb',
  //       'eefacb08582c5a158415ce3be119fb5f74b14d00810dcaa57263fb74137ad182',
  //       'f02cd91996dbcbbe9c536d5dd0bb783051ec449f68d6a87250792688c524e1fe',
  //       'f2b422347f9c277238ec751b2f4e7c2f388397756d199ee53a2411001fe5b83e',
  //       'f49e05c442bfce1edc3b9065289f3b33e3e930228dd5322dc9e9ce431582efe3',
  //       'f9d0b20898fd8072c3b0b38a7ad7f66d49cee3f83b34bb35ae965a5d2f383061',
  //     ],
  //   },
  //   evidence: {
  //     stakingTx: '749f00eefd1b8d414894c9ee04277f8f9f97ff14157e1737d000ca6e228ac919',
  //     source: 'mainnet chain data (Koios, Nexus) and the scripts replayed with aiken: stake 749f00ee..., unstakes 1a781a18... and 3a990f9d..., move ef2c5d4d...; pool NFT policy bdda596c... decoded; PR 2004',
  //     reviewedAt: '2026-12-10',
  //   },
  // },
];

export const DAPP_STAKING_PREPROD: readonly DappStakingDeployment[] = [];

export const DAPP_STAKING_PREVIEW: readonly DappStakingDeployment[] = [];

const HASH_56 = /^[0-9a-f]{56}$/;
const UNIT = /^[0-9a-f]{56}(?:[0-9a-f]{2})*$/;
const TX_ID = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A non-empty asset name: 1 to 32 bytes as lowercase hex. */
const ASSET_NAME = /^(?:[0-9a-f]{2}){1,32}$/;

/**
 * The pools, normalized (hashes and names trimmed and lower-cased, names deduplicated), or null
 * when anything is missing or malformed: the hashes must be 56 lowercase hex and the names a
 * non-empty list of 1 to 32 byte hex asset names.
 */
function validPools(pools: unknown): DappStakingPools | null {
  if (!pools || typeof pools !== 'object') return null;
  const p = pools as Partial<DappStakingPools>;
  const configScriptHash = String(p.configScriptHash ?? '').trim().toLowerCase();
  const poolNftPolicy = String(p.poolNftPolicy ?? '').trim().toLowerCase();
  if (!HASH_56.test(configScriptHash) || !HASH_56.test(poolNftPolicy)) return null;
  if (!Array.isArray(p.poolNftNames) || p.poolNftNames.length === 0) return null;
  const names = [...new Set(p.poolNftNames.map((n) => String(n).trim().toLowerCase()))];
  if (!names.every((n) => ASSET_NAME.test(n))) return null;
  return { configScriptHash, poolNftPolicy, poolNftNames: names };
}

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
 * staked unit is 56+ hex (policy id plus optional asset name), `pools`, when given, is well formed
 * (validPools; a malformed one drops the entry), the dApp name is not blank, the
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
    const pools = entry.pools === undefined ? undefined : validPools(entry.pools);
    if (!id || ids.has(id)) continue;
    if (pools === null) continue;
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
      ...(pools !== undefined ? { pools } : {}),
      stakedUnits: units,
      evidence,
    });
  }
  return out;
}
