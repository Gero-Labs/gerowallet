import { describe, expect, it } from 'vitest';
import fixtureJson from './catalogue.fixture.json';
import {
  COHORT, ERROR_CODES, FEATURE_KEYS, USAGE_CHAINS, USAGE_LOCALES, USAGE_NETWORKS, USAGE_SURFACES, USAGE_VERSION,
  networkClass, toUsageWire, usageTypeSubjects,
  type UsageContext, type UsageEventInput,
} from './usageCatalogue';

const ctx: UsageContext = { surface: 'dashboard', chain: 'cardano', network: 'mainnet', locale: 'en-US', version: '2.9.0' };
const bad = (event: unknown, c: unknown = ctx, cohort?: string) =>
  toUsageWire(event as UsageEventInput, c as UsageContext, cohort);

describe('toUsageWire', () => {
  it('accepts feature_open with a listed key', () => {
    expect(toUsageWire({ type: 'feature_open', subject: 'swap' }, ctx)).toEqual({
      type: 'feature_open', subject: 'swap', surface: 'dashboard', chain: 'cardano', network: 'mainnet', version: '2.9.0', locale: 'en-US',
    });
  });

  it('accepts a listed subject for every subject-taking type', () => {
    expect(toUsageWire({ type: 'wallet_ready', subject: 'passkey' }, ctx)?.subject).toBe('passkey');
    expect(toUsageWire({ type: 'hardware_started', subject: 'keystone' }, ctx)?.subject).toBe('keystone');
    expect(toUsageWire({ type: 'network_chosen', subject: 'solana' }, ctx)?.subject).toBe('solana');
    expect(toUsageWire({ type: 'error', subject: 'other' }, ctx)?.subject).toBe('other');
    expect(toUsageWire({ type: 'feature_done', subject: 'wallet_add' }, ctx)?.subject).toBe('wallet_add');
  });

  it('drops an unlisted feature key, error code, type, surface, chain, network and locale', () => {
    expect(bad({ type: 'feature_open', subject: 'teleport' })).toBeNull();
    expect(bad({ type: 'error', subject: 'boom: seed abc' })).toBeNull();
    expect(bad({ type: 'wallet_ready', subject: 'magic' })).toBeNull();
    expect(bad({ type: 'network_chosen', subject: 'none' })).toBeNull();
    expect(bad({ type: 'feature_open' })).toBeNull();
    expect(bad({ type: 'nope' })).toBeNull();
    const ev = { type: 'installed' };
    expect(bad(ev, { ...ctx, surface: 'content' })).toBeNull();
    expect(bad(ev, { ...ctx, chain: 'dogecoin' })).toBeNull();
    expect(bad(ev, { ...ctx, network: 'preprod' })).toBeNull();
    expect(bad(ev, { ...ctx, locale: 'fr-FR' })).toBeNull();
  });

  it('drops a version that is not x.y.z', () => {
    expect(bad({ type: 'installed' }, { ...ctx, version: '2.9.0-beta' })).toBeNull();
    expect(bad({ type: 'installed' }, { ...ctx, version: '2.9' })).toBeNull();
    expect(bad({ type: 'installed' }, { ...ctx, version: '2.9.0\n' })).toBeNull();
  });

  it('keeps the cohort only on active pings, where it is required', () => {
    expect(toUsageWire({ type: 'active_week' }, ctx, '2026-W50')?.cohort).toBe('2026-W50');
    expect(toUsageWire({ type: 'active_day' }, ctx, 'pre')?.cohort).toBe('pre');
    expect(toUsageWire({ type: 'active_week' }, ctx)).toBeNull();
    expect(toUsageWire({ type: 'active_month' }, ctx, '2026-W54')).toBeNull();
    const open = toUsageWire({ type: 'feature_open', subject: 'send' }, ctx, '2026-W50');
    expect(open).not.toBeNull();
    expect(open).not.toHaveProperty('cohort');
  });

  it('rejects a subject on a subjectless type', () => {
    expect(bad({ type: 'installed', subject: 'x' })).toBeNull();
    expect(bad({ type: 'active_day', subject: 'x' }, ctx, 'pre')).toBeNull();
    expect(bad({ type: 'first_send_done', subject: 'x' })).toBeNull();
  });
});

describe('networkClass', () => {
  it('collapses every non-mainnet network to testnet and no wallet to none', () => {
    expect(networkClass('mainnet')).toBe('mainnet');
    expect(networkClass('preprod')).toBe('testnet');
    expect(networkClass('signet')).toBe('testnet');
    expect(networkClass('')).toBe('none');
  });

  it('reads the repo\'s capitalised network names', () => {
    expect(networkClass('Mainnet')).toBe('mainnet');
    expect(networkClass('Preprod')).toBe('testnet');
  });
});

describe('patterns', () => {
  it('matches only the documented shapes', () => {
    expect(USAGE_VERSION.test('12.0.345')).toBe(true);
    expect(USAGE_VERSION.test('1234.0.0')).toBe(false);
    expect(COHORT.test('2026-W01')).toBe(true);
    expect(COHORT.test('2026-W53')).toBe(true);
    expect(COHORT.test('2026-W00')).toBe(false);
    expect(COHORT.test('pre')).toBe(true);
    expect(COHORT.test('2026-W5')).toBe(false);
  });
});

describe('catalogue', () => {
  it('matches the fixture', () => {
    const fixture = fixtureJson as Record<string, unknown>;
    expect(fixture).toEqual({
      types: usageTypeSubjects(),
      surfaces: [...USAGE_SURFACES].sort(),
      chains: [...USAGE_CHAINS].sort(),
      networks: [...USAGE_NETWORKS].sort(),
      locales: [...USAGE_LOCALES].sort(),
      versionPattern: USAGE_VERSION.source,
      cohortPattern: COHORT.source,
    });
    expect((fixture['types'] as Record<string, string[]>)['feature_open']).toEqual([...FEATURE_KEYS].sort());
    expect((fixture['types'] as Record<string, string[]>)['error']).toEqual([...ERROR_CODES].sort());
  });
});
