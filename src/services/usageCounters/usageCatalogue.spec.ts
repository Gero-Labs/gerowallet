import { describe, expect, it } from 'vitest';
import fixtureJson from './catalogue.fixture.json';
import {
  COHORT, ERROR_CODES, FEATURE_KEYS, SOURCE_TYPES, USAGE_BROWSERS, USAGE_CHAINS, USAGE_LOCALES, USAGE_NETWORKS, USAGE_SOURCES, USAGE_SURFACES,
  USAGE_SYSTEMS, USAGE_TRAFFIC, USAGE_VERSION,
  networkClass, toUsageWire, usageTypeSubjects,
  type UsageContext, type UsageEventInput,
} from './usageCatalogue';

const ctx: UsageContext = { surface: 'dashboard', chain: 'cardano', network: 'mainnet', locale: 'en-US', version: '2.9.0', browser: 'chrome', os: 'windows' };
const bad = (event: unknown, c: unknown = ctx, cohort?: string) =>
  toUsageWire(event as UsageEventInput, c as UsageContext, cohort);

describe('toUsageWire', () => {
  it('accepts feature_open with a listed key', () => {
    expect(toUsageWire({ type: 'feature_open', subject: 'swap' }, ctx)).toEqual({
      type: 'feature_open', subject: 'swap', surface: 'dashboard', chain: 'cardano', network: 'mainnet', version: '2.9.0', locale: 'en-US',
      browser: 'chrome', os: 'windows',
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

  it('keeps the source only on a feature open and done, and drops an event whose source is not listed', () => {
    const from = { ...ctx, source: 'menu' as const };
    expect(toUsageWire({ type: 'feature_open', subject: 'help_open' }, from)?.source).toBe('menu');
    expect(toUsageWire({ type: 'feature_done', subject: 'send' }, from)?.source).toBe('menu');
    for (const event of [{ type: 'error', subject: 'other' }, { type: 'installed' }, { type: 'onboarding_start' }, { type: 'wallet_ready', subject: 'create' }] as UsageEventInput[]) {
      const wire = toUsageWire(event, from);
      expect(wire).not.toBeNull();
      expect(wire).not.toHaveProperty('source');
    }
    expect(toUsageWire({ type: 'active_day' }, from, 'pre')).not.toHaveProperty('source');
    // No source known (the worker): the field is left off, never sent empty.
    expect(toUsageWire({ type: 'feature_open', subject: 'send' }, ctx)).not.toHaveProperty('source');
    expect(bad({ type: 'feature_open', subject: 'send' }, { ...ctx, source: 'notification' })).toBeNull();
    expect(bad({ type: 'feature_open', subject: 'send' }, { ...ctx, source: '/help/articles/backup' })).toBeNull();
    expect(bad({ type: 'installed' }, { ...ctx, source: 'https://dapp.example' })).toBeNull();
  });

  it('carries the browser and system family on every type and drops anything outside the lists', () => {
    for (const browser of USAGE_BROWSERS) expect(toUsageWire({ type: 'installed' }, { ...ctx, browser })?.browser).toBe(browser);
    for (const os of USAGE_SYSTEMS) expect(toUsageWire({ type: 'installed' }, { ...ctx, os })?.os).toBe(os);
    expect(toUsageWire({ type: 'active_day' }, ctx, 'pre')).toMatchObject({ browser: 'chrome', os: 'windows' });
    expect(bad({ type: 'installed' }, { ...ctx, browser: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })).toBeNull();
    expect(bad({ type: 'installed' }, { ...ctx, browser: 'Chrome' })).toBeNull();
    expect(bad({ type: 'installed' }, { ...ctx, browser: undefined })).toBeNull();
    expect(bad({ type: 'installed' }, { ...ctx, os: 'Windows 11' })).toBeNull();
    expect(bad({ type: 'installed' }, { ...ctx, os: undefined })).toBeNull();
  });

  it('carries the mark of a test run on every type, and nothing for a person', () => {
    const test = { ...ctx, traffic: 'test' as const };
    for (const event of [{ type: 'feature_open', subject: 'send' }, { type: 'error', subject: 'other' }, { type: 'installed' }, { type: 'onboarding_start' }] as UsageEventInput[]) {
      expect(toUsageWire(event, test)?.traffic).toBe('test');
      expect(toUsageWire(event, ctx)).not.toHaveProperty('traffic');
    }
    expect(toUsageWire({ type: 'active_day' }, test, 'pre')?.traffic).toBe('test');
    // A mark nobody knows drops the event: sent without it, a test run would be counted as a person.
    expect(bad({ type: 'installed' }, { ...ctx, traffic: 'qa' })).toBeNull();
    expect(bad({ type: 'installed' }, { ...ctx, traffic: true })).toBeNull();
    expect(bad({ type: 'installed' }, { ...ctx, traffic: '' })).toBeNull();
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
      sources: [...USAGE_SOURCES].sort(),
      sourceTypes: [...SOURCE_TYPES].sort(),
      browsers: [...USAGE_BROWSERS].sort(),
      systems: [...USAGE_SYSTEMS].sort(),
      traffic: [...USAGE_TRAFFIC].sort(),
      versionPattern: USAGE_VERSION.source,
      cohortPattern: COHORT.source,
    });
    expect((fixture['types'] as Record<string, string[]>)['feature_open']).toEqual([...FEATURE_KEYS].sort());
    expect((fixture['types'] as Record<string, string[]>)['error']).toEqual([...ERROR_CODES].sort());
  });
});
