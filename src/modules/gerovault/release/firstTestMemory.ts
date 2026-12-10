/**
 * Whether an owner skipped the recommended first test of a vault on this device (GV-21, amended
 * 8 Dec 2026). The vault page suggests the test until the vault has spent once: a hint, never a gate.
 * Kept in this page's local storage by vault id: no secret and no key, and losing it only shows the
 * suggestion again.
 */
const KEY = (vaultId: string) => `gerovault.firstTestSkipped.${vaultId}`;

export function skipFirstTest(vaultId: string, store: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try { store?.setItem(KEY(vaultId), '1'); } catch { /* storage unavailable: the suggestion stays */ }
}

export function firstTestSkipped(vaultId: string, store: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
  try { return store?.getItem(KEY(vaultId)) === '1'; } catch { return false; }
}
