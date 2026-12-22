export const GOVERNANCE_PREFIX = '/governance';
export const GOVERNANCE_HOME = '/governance/me';
export const GOVERNANCE_REGISTER = '/governance/register';

export const GOVERNANCE_TABS = [
  {
    link: GOVERNANCE_HOME, icon: 'mdi-bank-outline',
    titleKey: 'navigation.governanceMe', compactKey: 'governance.overview',
  },
  {
    link: '/governance/dreps', icon: 'mdi-account-group-outline',
    titleKey: 'governance.browseDReps', compactKey: 'governance.dReps',
  },
  {
    link: '/governance/actions', icon: 'mdi-gavel',
    titleKey: 'governance.actionsTitle', compactKey: 'governance.actionsTitle',
  },
] as const;

function matchesPath(path: string, root: string): boolean {
  return path === root || path.startsWith(root + '/');
}

export function isGovernanceRoute(path: string | null | undefined): boolean {
  return typeof path === 'string' && matchesPath(path, GOVERNANCE_PREFIX);
}

/** Profiles and action details belong to their lists. Registration belongs to My governance. */
export function activeGovernanceTab(path: string): string {
  return GOVERNANCE_TABS.find(tab => matchesPath(path, tab.link))?.link ?? GOVERNANCE_HOME;
}
