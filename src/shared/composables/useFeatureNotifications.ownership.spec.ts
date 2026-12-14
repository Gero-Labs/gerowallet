// A marker with an `isEnabled` gate shows only where its feature does: the wallet ownership
// proof, in the release that shipped it (2.8.2).
import { beforeEach, expect, test, vi } from 'vitest';

vi.mock('../../../package.json', () => ({ version: '2.8.2' }));
vi.mock('@/stores/featureFlagsStore');

const state = vi.hoisted(() => ({
  build: { OWNERSHIP_ENABLED: true },
  walletStore: { loggedWallet: null as null | { chain: string; type: string; encryptionMethod?: string } },
}));
vi.mock('@/chains/cardano/ownership/buildFlags', () => state.build);
vi.mock('@/stores/walletStore', () => ({ walletStore: state.walletStore }));

import {
  hasNewFeaturesInPath, isFeatureNew, markFeatureAsSeen, resetAllFeatureNotifications,
} from './useFeatureNotifications';

const OWNERSHIP = 'settings.security.ownershipProof';
const phraseWallet = { chain: 'Cardano', type: 'Normal', encryptionMethod: 'password' };

beforeEach(() => {
  localStorage.clear();
  resetAllFeatureNotifications();
  state.build.OWNERSHIP_ENABLED = true;
  state.walletStore.loggedWallet = { ...phraseWallet };
});

test('the wallet ownership proof is new in 2.8.2, up to the Settings button', () => {
  expect(isFeatureNew(OWNERSHIP)).toBe(true);
  expect(hasNewFeaturesInPath(['settings', 'security'])).toBe(true);
  expect(hasNewFeaturesInPath(['settings'])).toBe(true);
});

test.each([
  ['a PassKey wallet', { chain: 'Cardano', type: 'Normal', encryptionMethod: 'prf' }, true],
  ['a wallet stored before encryption methods were recorded', { chain: 'Cardano', type: 'Normal' }, true],
  ['a Ledger wallet', { chain: 'Cardano', type: 'Ledger' }, false],
  ['a Google wallet', { chain: 'Cardano', type: 'Normal', encryptionMethod: 'mpc' }, false],
  ['a Bitcoin wallet', { chain: 'Bitcoin', type: 'Normal', encryptionMethod: 'password' }, false],
  ['a Midnight wallet', { chain: 'Midnight', type: 'Normal', encryptionMethod: 'password' }, false],
  ['no wallet', null, false],
])('it is marked only for a wallet that has the row: %s', (_name, wallet, expected) => {
  state.walletStore.loggedWallet = wallet;
  expect(isFeatureNew(OWNERSHIP)).toBe(expected);
  expect(hasNewFeaturesInPath(['settings'])).toBe(expected);
});

test('a build without the check marks nothing', () => {
  state.build.OWNERSHIP_ENABLED = false;
  expect(isFeatureNew(OWNERSHIP)).toBe(false);
  expect(hasNewFeaturesInPath(['settings'])).toBe(false);
});

test('the marker goes once the row was seen', () => {
  markFeatureAsSeen(OWNERSHIP);
  expect(isFeatureNew(OWNERSHIP)).toBe(false);
  expect(hasNewFeaturesInPath(['settings'])).toBe(false);
});
