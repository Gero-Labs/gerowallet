/**
 * How long the check of an output against the chain (utxoProofGate.ts, issue 1515) may stay
 * unanswered before the pages stop calling it "confirming" and say it is not confirmed yet.
 * The funds stay in the balance either way: this only changes the words and the tone.
 */
export const CONFIRMING_OVERDUE_MS = 5 * 60_000;

/** Whether funds first reported at `since` (ms, 0 for none) have waited that long by `now`. */
export function isConfirmingOverdue(since: number, now: number): boolean {
  return since > 0 && now - since >= CONFIRMING_OVERDUE_MS;
}
