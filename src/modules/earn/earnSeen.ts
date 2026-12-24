/**
 * What the user has already read about a wallet's claims, so the Earn menu item stops counting it.
 * Pure. A product's claim is a set of marks: what is waiting, by name, each with a number that only
 * goes up when something new is there to claim.
 */
export type ClaimMarks = Readonly<Record<string, number>>;

/**
 * Staking rewards grow every epoch until they are withdrawn. That is the same withdrawal the user
 * already read about, so the mark falls as they grow; a smaller amount than the one read means they
 * were withdrawn and new ones have come in.
 */
export function rewardsMark(lovelace: bigint): number {
  return -Number(lovelace);
}

/** Whether anything here was not there, or was less, when the user last read it. */
export function hasNews(marks: ClaimMarks, read: ClaimMarks | undefined): boolean {
  return Object.entries(marks).some(([name, value]) => !(value <= (read?.[name] ?? -Infinity)));
}

/**
 * What stays read when the claim changes: never more than what is waiting now, so a later one counts
 * again. `gone: 'forget'` also drops what is no longer listed (claimed); use it only for a source
 * whose answer is known to be complete. Returns `read` itself when nothing changes.
 */
export function settleRead(read: ClaimMarks, now: ClaimMarks, gone: 'forget' | 'keep'): ClaimMarks {
  const next: Record<string, number> = {};
  let changed = false;
  for (const [name, value] of Object.entries(read)) {
    const current = now[name];
    if (current === undefined && gone === 'forget') { changed = true; continue; }
    next[name] = current === undefined ? value : Math.min(value, current);
    if (next[name] !== value) changed = true;
  }
  return changed ? next : read;
}
