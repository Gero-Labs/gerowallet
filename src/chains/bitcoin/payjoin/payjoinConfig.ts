/**
 * Payjoin limits and the public services v2 uses.
 *
 * Privacy trade-off (BIP-77): a v2 sender reaches the receiver's directory only through an OHTTP
 * relay, so the directory never sees the sender's IP address and the relay never sees what is
 * sent (it forwards 8 KB of ciphertext to the directory the link names). The relay operator does
 * see the sender's IP address and when it sends; the directory sees the timing of the encrypted
 * messages. A relay operator and a directory operator who work together could link the two. The
 * directory is the receiver's choice (it is in the link); only the relay is the wallet's, picked at
 * random from the list below for each send.
 *
 * v1 (BIP-78) talks to the receiver's own HTTPS server directly: the receiver sees the sender's
 * IP address, as with any payment page.
 */

/** Public OHTTP relays that forward to any BIP-77 directory (payjoin-cli's defaults, 2026-12). */
export const PAYJOIN_OHTTP_RELAYS: readonly string[] = [
  'https://pj.benalleng.com',
  'https://payjoin.achow101.com',
];

/** v1: one POST, answered while the sender waits. */
export const PAYJOIN_V1_TIMEOUT_MS = 30_000;
/** v1: the proposal is base64 text; a larger answer is refused. */
export const PAYJOIN_V1_MAX_RESPONSE_BYTES = 256 * 1024;

/** v2: each request to the relay; a directory holds a poll open up to 30 s. */
export const PAYJOIN_V2_REQUEST_TIMEOUT_MS = 40_000;
/**
 * v2: how long the sender waits for the receiver in all, then broadcasts the Original. The
 * receiver may be offline (that is what v2 allows), but the Send screen cannot wait for hours.
 */
export const PAYJOIN_V2_TOTAL_MS = 75_000;
/** v2: a relay answer is exactly 8192 bytes; anything larger is refused unread. */
export const PAYJOIN_V2_MAX_RESPONSE_BYTES = 8192;
