import type { MarketToken } from '@/modules/market/composables/useMarketData';

type FilterRow = Pick<MarketToken, 'verified'> &
  Partial<Pick<MarketToken, 'isSnekFun' | 'isSolada' | 'isProgrammable' | 'cip113Registered' | 'stakedInDapps' | 'isDappStaked'>>;

/**
 * The rows Portfolio's verified-only filter keeps. Launchpad tokens (snek.fun, Solada) and
 * registered CIP-113 tokens are exempt: legitimate holdings that are inherently unverified. Only
 * registered CIP-113 ones, though: anything can be sent to the PLB address, and an unregistered
 * token there is an ordinary unverified one (issue 1267). Rows staked in an allowlisted dApp
 * (a token with a staked part, a staked-ADA row) are exempt too: the allowlist is a reviewed
 * constant, so what it proves staked is the user's.
 */
export function passesVerifiedFilter(tok: FilterRow): boolean {
  return tok.verified
    || !!tok.isSnekFun
    || !!tok.isSolada
    || (!!tok.isProgrammable && tok.cip113Registered === true)
    || !!tok.isDappStaked
    || (tok.stakedInDapps?.length ?? 0) > 0;
}
