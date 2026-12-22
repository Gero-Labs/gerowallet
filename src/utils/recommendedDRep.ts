/**
 * The DRep Gero recommends: its own.
 *
 * A reviewed constant, NOT env config and NOT a flag value. Whatever is listed here is shown to
 * users as "Recommended" beside a Delegate button, so a wrong id would point people's voting
 * power at someone else under Gero's name. One id per network; a network with none has no
 * recommendation (fails closed).
 *
 * What the app may do with it (useRecommendedDRep.ts): show it as a labelled suggestion in the
 * places where the user is already choosing a DRep (RecommendedDRepCard.vue), and mention it in
 * one closable line on the dashboard and the staking page (RecommendedDRepNudge.vue), where a
 * wallet with no DRep is told so and a wallet that delegates elsewhere is asked to consider it.
 * The rules, which the specs hold:
 *
 *  - It always says it is Gero's own DRep: the card's line starts "Our own DRep", and the line on
 *    the dashboard and the staking card names Gero. The tag alone ("Recommended") does not say
 *    it, so neither of those may be dropped. A recommendation that hides who benefits is an ad.
 *  - It is never preselected and never delegated to without the user pressing Delegate and
 *    signing, like any other DRep.
 *  - It never enters, reorders or sits inside the directory's ranked rows: those are facts off
 *    the chain (see DRepDirectory.vue), and this is an opinion.
 *  - The other choices (any other DRep, abstain, no confidence) stay beside it at the same weight.
 *  - It is not shown to a wallet that already delegates to it, to the DRep's own wallet, or once
 *    the DRep is retired or inactive.
 *  - Outside the governance screens it is one line and nothing more until the user presses it:
 *    no banner, nothing that opens by itself. Pressed, its reasons open in a dialog, so the page
 *    under it never moves. The reasons are facts a user can check
 *    (who runs it, what it votes for, that votes are public and a DRep can be changed).
 *  - X hides it across the device until the browser restarts. Only "Don’t show this again"
 *    hides it across restarts.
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
