import { describe, expect, it } from 'vitest';
import { passesVerifiedFilter } from './holdingsVerifiedFilter';

describe('passesVerifiedFilter', () => {
  it('keeps verified rows and drops ordinary unverified ones', () => {
    expect(passesVerifiedFilter({ verified: true })).toBe(true);
    expect(passesVerifiedFilter({ verified: false })).toBe(false);
  });

  it('keeps launchpad tokens and registered CIP-113 rows, not unregistered ones', () => {
    expect(passesVerifiedFilter({ verified: false, isSnekFun: true })).toBe(true);
    expect(passesVerifiedFilter({ verified: false, isSolada: true })).toBe(true);
    expect(passesVerifiedFilter({ verified: false, isProgrammable: true, cip113Registered: true })).toBe(true);
    expect(passesVerifiedFilter({ verified: false, isProgrammable: true, cip113Registered: false })).toBe(false);
  });

  // The dApp allowlist is a reviewed constant: what it proves staked is the user's, verified or not.
  it('keeps a row with tokens staked in an allowlisted dApp', () => {
    expect(passesVerifiedFilter({ verified: false, stakedInDapps: [{ dappName: 'FluidTokens', balance: 1, value: 0 }] })).toBe(true);
  });

  it('keeps a staked-ADA row', () => {
    expect(passesVerifiedFilter({ verified: false, isDappStaked: true })).toBe(true);
  });

  it('does not exempt an empty staked list', () => {
    expect(passesVerifiedFilter({ verified: false, stakedInDapps: [] })).toBe(false);
  });
});
