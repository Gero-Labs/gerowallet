export const WC_ERROR = {
  DISABLED: 'WC_DISABLED',
  NO_PROJECT_ID: 'WC_NO_PROJECT_ID',
  INIT_FAILED: 'WC_INIT_FAILED',
  PAIR_EXPIRED: 'WC_PAIR_EXPIRED',
  PAIR_USED: 'WC_PAIR_USED',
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

export function wcErrorCode(error: unknown): WcErrorCode {
  return error instanceof WcError ? error.code : WC_ERROR.PAIR_FAILED;
}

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

export function pairErrorKey(error: string | undefined): string {
  if (error && (CODES.has(error) || error === 'locked')) return KEYS[error];
  return 'walletConnect.pairingFailed';
}
