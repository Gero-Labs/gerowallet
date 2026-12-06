/**
 * A token its issuer is winding down (issue 1780: COTI ends DJED and SHEN on 2026-12-31 23:59 UTC).
 *
 * The market-data service says which tokens and when, on each price row as `sunset`; the list
 * lives in its config (`market-data.token-sunsets`), so nothing here names a token or a date.
 * From `sunsetAt` the swap API refuses any swap that RECEIVES the token (422 `TOKEN_WOUND_DOWN`);
 * selling it is never refused, since swapping out (or redeeming with the issuer) is how a holder
 * exits.
 */
export interface TokenSunset {
  /** When the issuer winds the token down (ISO 8601). */
  sunsetAt: string;
  /** The server's notice, shown as it is. */
  notice: string;
  /** Where the issuer explains it (https only). */
  url: string | null;
  /** The server's verdict when it built the row; `isWoundDown` also checks the clock. */
  woundDown: boolean;
}

/** The swap API's refusal to buy a wound-down token. Its `message` is the text to show. */
export const TOKEN_WOUND_DOWN = 'TOKEN_WOUND_DOWN';

const MAX_NOTICE_LENGTH = 500;

/** Only an https link to a host is offered: the row comes from a server, not from the wallet. */
// OX Agent: [javascript-xss-prevention] server-supplied link must parse as https, so javascript: and data: URLs never reach an href
const httpsUrl = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.hostname ? url.href : null;
  } catch {
    return null;
  }
};

/**
 * The `sunset` of a price row, or null when the row has none or it is unusable. Missing or
 * `null` is no wind-down; a date that does not parse or an empty notice is treated the same,
 * rather than showing a notice with nothing in it.
 */
export function parseTokenSunset(raw: unknown): TokenSunset | null {
  if (!raw || typeof raw !== 'object') return null;
  const { sunsetAt, notice, url, woundDown } = raw as Record<string, unknown>;
  if (typeof sunsetAt !== 'string' || Number.isNaN(Date.parse(sunsetAt))) return null;
  if (typeof notice !== 'string' || !notice.trim()) return null;
  return {
    sunsetAt,
    notice: notice.trim().slice(0, MAX_NOTICE_LENGTH),
    url: httpsUrl(url),
    woundDown: woundDown === true,
  };
}

/**
 * Whether buying the token is over. The server flips `woundDown` at `sunsetAt`, but its rows are
 * cached and the wallet polls, so the clock is checked too. The swap API stays the authority: a
 * user whose clock is behind still gets its 422.
 */
export function isWoundDown(sunset: TokenSunset | null | undefined, now: number = Date.now()): boolean {
  if (!sunset) return false;
  return sunset.woundDown || now >= Date.parse(sunset.sunsetAt);
}

/** A swap API error body's refusal message for a wound-down token, or null. */
export function woundDownMessage(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const { errorCode, message } = body as Record<string, unknown>;
  return errorCode === TOKEN_WOUND_DOWN && typeof message === 'string' && message.trim() ? message.trim() : null;
}
