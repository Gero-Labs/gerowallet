/**
 * The DRep Gero recommends: its own.
 *
 * A reviewed constant, NOT env config and NOT a flag value. Whatever is listed here is shown to
 * users as "Gero recommends" beside a Delegate button, so a wrong id would point people's voting
 * power at someone else under Gero's name. One id per network; a network with none has no
 * recommendation (fails closed).
 *
 * What the app may do with it (useRecommendedDRep.ts, RecommendedDRepCard.vue): show it as a
 * labelled suggestion in the places where the user is already choosing a DRep. The rules, which
 * the specs hold:
 *
 *  - It always says it is Gero's own DRep. A recommendation that hides who benefits is an ad.
 *  - It is never preselected and never delegated to without the user pressing Delegate and
 *    signing, like any other DRep.
 *  - It never enters, reorders or sits inside the directory's ranked rows: those are facts off
 *    the chain (see DRepDirectory.vue), and this is an opinion.
 *  - The other choices (any other DRep, abstain, no confidence) stay beside it at the same weight.
 *  - It is not shown to a wallet that already delegates to it, to the DRep's own wallet, or once
 *    the DRep is retired or inactive.
 *
 * KEEP THE PROVENANCE IN STEP when an id changes.
 */
import { Network } from '@/models/types';
import { parseDRepId } from '@/shared/utils/drepId';

/**
 * Mainnet: A.D. Labs' DRep "Gero", a key-hash DRep registered on 2026-12-21 in transaction
 * 0e6c1764ed2195c775c1ad826ffbfe2f00b223eab4e01fc52aba0acf8952c0d2. Its profile files are in
 * the public repository Gero-Labs/drep.
 */
export const RECOMMENDED_DREP_MAINNET = 'drep1ygnp6kkhcydfm46jphar96pf2tzaghvlfw7f8f025995l7gsnndg3';

const BY_NETWORK: Readonly<Record<string, string>> = Object.freeze({
  [Network.MAINNET]: RECOMMENDED_DREP_MAINNET,
});

/** The recommended DRep's id on `network`, or null where there is none or the entry is malformed. */
export function recommendedDRepId(network: string | null | undefined): string | null {
  const id = network ? BY_NETWORK[network] : undefined;
  if (!id) return null;
  return parseDRepId(id)?.form === 'cip129' ? id : null;
}
