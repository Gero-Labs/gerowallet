// Finding 4 of the phase 1 release review: with the flag service unreachable on a fresh profile, the
// production router still lets a wallet reach its vault's exits and the independent recovery (the
// recovery import on the overview, the backup claim on the policy tab, Send and the signing file).
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/featureFlag.service', () => ({
  default: {
    // The service never answered: every flag is its fallback.
    getFlag: vi.fn((_key: string, fallback: unknown) => fallback),
    onFlagChange: vi.fn(),
    onReady: vi.fn(),
    isReady: vi.fn(() => false),
    initialize: vi.fn(async () => undefined),
  },
}));

import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { isRouteUnderMaintenance } from '@/modules/navigation/router';
import {
  GEROVAULT_IMPORT_SIGNATURES_ROUTE,
  GEROVAULT_OVERVIEW_ROUTE,
  GEROVAULT_PROPOSAL_ROUTE,
  GEROVAULT_SPEND_ROUTE,
  GEROVAULT_TAB_ROUTES,
  GEROVAULT_VAULT_ROUTE,
} from '@/modules/gerovault/gerovaultRoutes';

describe('the Multisig routes while the flag service cannot be reached', () => {
  it('stay open on a fresh profile: recovery and every way out of a vault', () => {
    featureFlagsStore.reset();
    featureFlagsStore.loadFlags();
    for (const route of [
      GEROVAULT_OVERVIEW_ROUTE,
      GEROVAULT_VAULT_ROUTE,
      GEROVAULT_TAB_ROUTES.policy,
      GEROVAULT_TAB_ROUTES.proposals,
      GEROVAULT_SPEND_ROUTE,
      GEROVAULT_IMPORT_SIGNATURES_ROUTE,
      GEROVAULT_PROPOSAL_ROUTE,
    ]) {
      expect(isRouteUnderMaintenance(route), route).toBe(false);
    }
  });
});
