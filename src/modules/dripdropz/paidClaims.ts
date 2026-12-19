/**
 * Claims this browser has already paid, so a claim DripDropz still reports as `pending` (its
 * payment not seen yet) is never offered for payment again: leaving Earn and coming back, or
 * pressing Done, shows its progress instead of the review.
 *
 * Kept in the extension origin's localStorage (pages and content scripts of other sites cannot
 * write it), under the claim's UUID with the payment's tx id. Not a secret. Entries go after a
 * day: a claim is long expired by then.
 */
const KEY = 'gero.dripdropzPaid.v1';
const KEEP_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TX_ID = /^[0-9a-f]{64}$/;

interface PaidEntry { txId: string; at: number }

function read(now: number): Record<string, PaidEntry> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const kept: Record<string, PaidEntry> = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [uuid, entry] of Object.entries(raw as Record<string, unknown>)) {
        const e = entry as Partial<PaidEntry> | null;
        if (UUID.test(uuid) && e && typeof e.txId === 'string' && TX_ID.test(e.txId)
          && typeof e.at === 'number' && now - e.at < KEEP_MS) {
          kept[uuid] = { txId: e.txId, at: e.at };
        }
      }
    }
    return kept;
  } catch {
    return {};
  }
}

/** The tx id that paid this claim from this browser, or null. */
export function paidTxIdFor(uuid: string, now = Date.now()): string | null {
  return read(now)[uuid]?.txId ?? null;
}

export function rememberPaid(uuid: string, txId: string, now = Date.now()): void {
  if (!UUID.test(uuid) || !TX_ID.test(txId)) return;
  const entries = read(now);
  entries[uuid] = { txId, at: now };
  try {
    localStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    // Storage full or off: the claim is still shown as paid for this page's life.
  }
}
