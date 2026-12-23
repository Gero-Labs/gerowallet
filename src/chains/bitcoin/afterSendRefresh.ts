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

/** Time for the broadcast to reach the server Gero Sync reads, before it is asked. */
const PROPAGATION_MS = 3_000;

/**
 * Brings a sent payment into the wallet. Gero Sync pushes it by itself within its poll (about
 * 30 s), so it is only asked to look sooner. Reading every address here instead took 80 and more
 * explorer requests a send, which stalled the status check of a Speed up started meanwhile.
 * `poll` is for a wallet that Gero Sync does not serve.
 */
export async function refreshAfterSend(
  io: { pushed: boolean; ask: () => void; poll: () => Promise<void> },
  delayMs = PROPAGATION_MS,
): Promise<void> {
  if (!io.pushed) return io.poll();
  await new Promise<void>((resolve) => { setTimeout(resolve, delayMs); });
  io.ask();
}
