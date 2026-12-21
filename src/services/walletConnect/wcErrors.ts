/**
 * Fixed WalletConnect pairing error codes. The worker answers WC_PAIR with one of
 * these, never with an SDK message: those can carry the pairing URI (its symKey
 * opens the pairing) and are English only. The pair dialog maps a code to an
 * i18n key with pairErrorKey().
 *
 * Kept apart from walletConnect.service.ts so a page can import it without
 * pulling the WalletKit SDK into its bundle.
 */
export const WC_ERROR = {
  /** The isWalletConnectEnabled flag is off. */
  DISABLED: 'WC_DISABLED',
  /** This build has no VITE_WALLETCONNECT_PROJECT_ID. */
  NO_PROJECT_ID: 'WC_NO_PROJECT_ID',
  /** WalletKit did not start (relay unreachable, project ID refused, …). */
  INIT_FAILED: 'WC_INIT_FAILED',
  /** The URI's pairing has expired. */
  PAIR_EXPIRED: 'WC_PAIR_EXPIRED',
  /** The URI was already used for a pairing. */
  PAIR_USED: 'WC_PAIR_USED',
  /** Any other pairing failure. */
  PAIR_FAILED: 'WC_PAIR_FAILED',
} as const;

export type WcErrorCode = typeof WC_ERROR[keyof typeof WC_ERROR];

const CODES = new Set<string>(Object.values(WC_ERROR));

export class WcError extends Error {
  constructor(public readonly code: WcErrorCode) {
    super(code);
    this.name = 'WcError';
  }
}

/** The code to answer a page with. Anything that is not a WcError is a generic failure. */
export function wcErrorCode(error: unknown): WcErrorCode {
  return error instanceof WcError ? error.code : WC_ERROR.PAIR_FAILED;
}

/**
 * Sorts an SDK pair() failure into a code. Reads the message only to choose the
 * code; the message itself goes nowhere.
 */
export function classifyPairFailure(error: unknown): WcErrorCode {
  const message = error instanceof Error ? error.message : '';
  if (/already exists/i.test(message)) return WC_ERROR.PAIR_USED;
  if (/expired/i.test(message)) return WC_ERROR.PAIR_EXPIRED;
  return WC_ERROR.PAIR_FAILED;
}

const KEYS: Record<string, string> = {
  locked: 'walletConnect.unlockToPair',
  [WC_ERROR.DISABLED]: 'walletConnect.error.disabled',
  [WC_ERROR.NO_PROJECT_ID]: 'walletConnect.error.noProjectId',
  [WC_ERROR.INIT_FAILED]: 'walletConnect.error.initFailed',
  [WC_ERROR.PAIR_EXPIRED]: 'walletConnect.error.uriExpired',
  [WC_ERROR.PAIR_USED]: 'walletConnect.error.uriUsed',
  [WC_ERROR.PAIR_FAILED]: 'walletConnect.pairingFailed',
};

/** The i18n key for a WC_PAIR error answer. Unknown text is never shown. */
export function pairErrorKey(error: string | undefined): string {
  if (error && (CODES.has(error) || error === 'locked')) return KEYS[error];
  return 'walletConnect.pairingFailed';
}
