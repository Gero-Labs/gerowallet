/**
 * The vault hardware flags as the worker reads them (`vaultHardware.ts`): from the mirror the pages
 * keep in the extension-origin private store (`featureFlagMirror.ts`), which no content script can
 * write, never from `chrome.storage.local`. An empty or unreadable mirror (no page has loaded the
 * flags yet) reads as every device closed. The mirror holds the last values a page LOADED: while
 * the flag service cannot be reached it keeps them, as for every mirrored flag, and the page,
 * whose own reading is closed then, holds the action back before it reaches the worker.
 *
 * Asked only where a NEW key goes into a vault (the invitation service's Create, Join and Link this
 * device). Background only.
 */
import { readFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';
import { mayAddVaultKey } from '@/modules/gerovault/vaultHardware';

/** Whether a wallet of this type may put a new key into a vault now. A software wallet reads nothing. */
export async function newVaultKeyOpenInWorker(walletType: string | null | undefined): Promise<boolean> {
  if (mayAddVaultKey(walletType, {}, [])) return true;
  return mayAddVaultKey(walletType, await readFeatureFlagMirror());
}
