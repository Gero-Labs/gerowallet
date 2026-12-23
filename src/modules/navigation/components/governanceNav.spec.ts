import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { activeGovernanceTab, GOVERNANCE_PREFIX, GOVERNANCE_REGISTER, GOVERNANCE_TABS, isGovernanceRoute } from './governanceNav';

/**
 * Every governance path the router declares, read as text. Importing router.ts
 * would drag in ContentLayout and the whole dashboard; the paths are string
 * literals, and reading them is enough to catch a row that points nowhere.
 */
function routerGovernancePaths(): string[] {
  const source = readFileSync(resolve(__dirname, '../router.ts'), 'utf8');
  return [...source.matchAll(/path:\s*'(\/governance[^']*)'/g)].map(match => match[1]);
}

/** Concrete paths a user can actually be standing on, params filled in. */
const LIVE_PATHS = [
  '/governance',
  '/governance/me',
  '/governance/dreps',
  '/governance/dreps/drep1ytjyvm958ywjkp57f8wm3havj72lc653tp7ajttxxt6ftgcmcmdk2',
  '/governance/actions',
  '/governance/actions/9f8e7d6c/0',
  '/governance/register',
];

describe('governance navigation', () => {
  it('shows three destinations with registration available separately', () => {
    expect(GOVERNANCE_TABS.map(tab => tab.link)).toEqual([
      '/governance/me', '/governance/dreps', '/governance/actions',
    ]);
    expect(GOVERNANCE_REGISTER).toBe('/governance/register');
  });

  it('points every link at a declared route', () => {
    const declared = routerGovernancePaths();
    for (const link of [...GOVERNANCE_TABS.map(tab => tab.link), GOVERNANCE_REGISTER]) {
      expect(declared).toContain(link);
    }
  });

  it.each([
    ['/governance', '/governance/me'],
    ['/governance/register', '/governance/me'],
    ['/governance/dreps/drep1test', '/governance/dreps'],
    ['/governance/actions/abc/0', '/governance/actions'],
  ])('selects the parent of %s', (path, parent) => {
    expect(activeGovernanceTab(path)).toBe(parent);
  });
});

describe('isGovernanceRoute', () => {
  it('recognises every live governance path', () => {
    for (const path of LIVE_PATHS) {
      expect(isGovernanceRoute(path), path).toBe(true);
    }
  });

  it('does not treat a lookalike path as governance', () => {
    expect(isGovernanceRoute('/gov')).toBe(false);
    expect(isGovernanceRoute('/governance-extra')).toBe(false);
    expect(isGovernanceRoute('/vaults/test/governance')).toBe(false);
    expect(isGovernanceRoute('/dao/governance')).toBe(false);
    expect(isGovernanceRoute('/dao')).toBe(false);
    expect(isGovernanceRoute(null)).toBe(false);
    expect(isGovernanceRoute(undefined)).toBe(false);
  });

  it('exposes the prefix the drawer and the router agree on', () => {
    expect(GOVERNANCE_PREFIX).toBe('/governance');
    for (const path of routerGovernancePaths()) {
      expect(path.startsWith(GOVERNANCE_PREFIX), path).toBe(true);
    }
  });
});
