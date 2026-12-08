/** A Gero Sync frame as far as the Bitcoin cursor rule reads it. */
interface BitcoinWireFrame {
  block?: { height?: number } | null;
  [key: string]: unknown;
}

/**
 * Whether a Bitcoin frame's `block.height` may become the client's cursor (gero-sync
 * docs/bitcoin-wire.md, "Cursor"): CATCH_UP_COMPLETE, the SYNC_CHECK_OK answering a
 * SUBSCRIBE, and every SYNC whose `catch_up_total` is null (the reconnect SYNC, a live
 * SYNC, a SYNC answering a SYNC_CHECK). A catch-up batch's `block` is its last
 * transaction's, not the tip, so persisting it would claim history not yet delivered.
 */
export function isBitcoinCursorFrame(data: BitcoinWireFrame): data is BitcoinWireFrame & { block: { height: number } } {
  const height = data.block?.height;
  return data['catch_up_total'] == null && typeof height === 'number' && height > 0;
}
