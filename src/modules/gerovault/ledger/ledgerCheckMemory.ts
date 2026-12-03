/**
 * Whether this device's Ledger check of a vault's scripts passed once (GV-105, GV-106). The sign
 * screen suggests the check until it has: a hint, never a gate (decided 2026-12-03). Kept in this
 * page's local storage by vault id: no secret and no key, and losing it only shows the hint again.
 */
const KEY = (vaultId: string) => `gerovault.ledgerChecked.${vaultId}`;

export function rememberLedgerCheck(vaultId: string, store: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try { store?.setItem(KEY(vaultId), '1'); } catch { /* storage unavailable: the hint stays */ }
}

export function ledgerCheckedHere(vaultId: string, store: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
  try { return store?.getItem(KEY(vaultId)) === '1'; } catch { return false; }
}
