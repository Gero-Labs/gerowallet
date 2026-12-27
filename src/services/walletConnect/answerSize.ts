/**
 * The relay refuses a message of more than 106,496 characters and closes the connection, so nobody gets an answer.
 * Encrypted and in Base64, that is some 79,800 bytes of JSON; the rest is for the envelope around the answer.
 */
export const MAX_ANSWER_BYTES = 76_000;

/** JSON-RPC's code for a server error: the wallet cannot send what was asked for. */
export const ANSWER_FAILED_CODE = -32000;
export const ANSWER_TOO_LARGE = 'The answer is too large for WalletConnect. Ask for it in smaller pages.';

/** How many bytes `value` takes as JSON. */
export function answerBytes(value: unknown): number {
  const json = JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? `${item}n` : item)) ?? '';
  return new TextEncoder().encode(json).length;
}
