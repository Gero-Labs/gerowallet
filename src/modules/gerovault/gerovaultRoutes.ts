/**
 * Route names of GeroVault (multisig vaults), kept apart from the perpetuals
 * "Vaults" in the side panel. The records themselves live in the options router;
 * these names are what its flag and chain gates and the vault shell's tabs read.
 */

/** The vault screen's tabs, in display order. */
export const GEROVAULT_TABS = ['home', 'assets', 'proposals', 'staking', 'governance', 'policy', 'history', 'settings'] as const;
export type GerovaultTab = (typeof GEROVAULT_TABS)[number];

/** Route name of each tab, a child of `/vaults/:vaultId`. */
export const GEROVAULT_TAB_ROUTES: Readonly<Record<GerovaultTab, string>> = {
  /** The vault's home: its Overview, the tab a vault opens on. */
  home: 'gerovaultHome',
  /** Every token and NFT the vault holds, valued with market data (GV-97). */
  assets: 'gerovaultAssets',
  proposals: 'gerovaultProposals',
  staking: 'gerovaultStaking',
  governance: 'gerovaultGovernance',
  policy: 'gerovaultPolicy',
  history: 'gerovaultHistory',
  settings: 'gerovaultSettings',
};

export const GEROVAULT_OVERVIEW_ROUTE = 'gerovault';
export const GEROVAULT_CREATE_ROUTE = 'gerovaultCreate';
/** `/vaults/:vaultId` itself, which redirects to the first tab. */
export const GEROVAULT_VAULT_ROUTE = 'gerovaultVault';
/** `/vaults/:vaultId/spend`: build a spend and save its unsigned bundle. A page of its own, outside the tabs. */
export const GEROVAULT_SPEND_ROUTE = 'gerovaultSpend';
/** `/vaults/:vaultId/import-signatures`: load witness files and submit. A page of its own, outside the tabs. */
export const GEROVAULT_IMPORT_SIGNATURES_ROUTE = 'gerovaultImportSignatures';
/**
 * `/vaults/:vaultId/proposal/:proposalId`: one proposal from the vault's room, to review, sign and
 * submit. A child of the vault screen: it shows the Proposals tab with that proposal's dialog open,
 * so a deep link or a notification lands on the vault with the proposal over it.
 */
export const GEROVAULT_PROPOSAL_ROUTE = 'gerovaultProposal';
/**
 * `/vaults/:vaultId/vote/:txHash/:index`: one governance action, with the vault's vote card in place of
 * the single-key vote (GV-93). The governance action page itself, opened for the vault.
 */
export const GEROVAULT_VOTE_ROUTE = 'gerovaultVote';

/**
 * `/vaults/following/:vaultId`: a vault this wallet holds no key of (GV-153), as a viewer or a
 * proposer. A page of its own: none of the keyed vault screen's tabs, signing or deposits.
 */
export const GEROVAULT_KEYLESS_ROUTE = 'gerovaultKeyless';

/** Every GeroVault route name: all of them share one gate. */
export const GEROVAULT_ROUTE_NAMES: readonly string[] = [
  GEROVAULT_OVERVIEW_ROUTE,
  GEROVAULT_CREATE_ROUTE,
  GEROVAULT_VAULT_ROUTE,
  ...Object.values(GEROVAULT_TAB_ROUTES),
  GEROVAULT_SPEND_ROUTE,
  GEROVAULT_IMPORT_SIGNATURES_ROUTE,
  GEROVAULT_PROPOSAL_ROUTE,
  GEROVAULT_VOTE_ROUTE,
  GEROVAULT_KEYLESS_ROUTE,
];

/** The tab a GeroVault tab route shows, or null for any other route. */
export function gerovaultTabOf(name: string | null | undefined): GerovaultTab | null {
  if (name === GEROVAULT_PROPOSAL_ROUTE) return 'proposals';
  return GEROVAULT_TABS.find(tab => GEROVAULT_TAB_ROUTES[tab] === name) ?? null;
}
