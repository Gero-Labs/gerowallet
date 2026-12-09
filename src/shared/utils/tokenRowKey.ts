/**
 * Row key for a holdings row. A unit can appear more than once — spendable, locked in a
 * CIP-113 UTxO, and (for ADA) held in the wallet's own Gero listings or staked in a dApp — so
 * the key carries the partition as well as the unit. Every surface that renders holdings must
 * agree on it, or the rows collide and one is silently dropped.
 */
export function tokenRowKey(unit: string, isProgrammable?: boolean, isListed?: boolean, isDappStaked?: boolean): string {
  if (isProgrammable) return `${unit}#locked`;
  if (isDappStaked) return `${unit}#dapp`;
  return isListed ? `${unit}#listed` : unit;
}
