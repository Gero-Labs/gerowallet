/**
 * The wallet refresh after a Bitcoin send, started without being waited for.
 *
 * Once the transaction is broadcast the send is done; the refresh only brings the balance and
 * history up to date. Waiting for it held the Send screen on its spinner for as long as the
 * address reads took (a 30 s timeout per address on a slow Esplora), and on the software path a
 * failed read turned a sent payment into an error. It runs on its own and its failure is only
 * logged: the next sync brings the same data.
 */
export function startAfterSendRefresh(refresh: () => Promise<void>, log: (message: string) => void = console.warn): void {
  void Promise.resolve()
    .then(refresh)
    .catch((error: unknown) => log(`Bitcoin refresh after send failed: ${error instanceof Error ? error.message : String(error)}`));
}
