// What carries a "new" marker in the release being prepared, and what no longer does.
import { beforeEach, expect, test, vi } from 'vitest';

vi.mock('../../../package.json', () => ({ version: '2.8.3' }));
vi.mock('@/stores/featureFlagsStore');

const state = vi.hoisted(() => ({
  build: { OWNERSHIP_ENABLED: true },
  walletStore: { loggedWallet: null as null | { chain: string; type: string; encryptionMethod?: string } },
}));
vi.mock('@/chains/cardano/ownership/buildFlags', () => state.build);
vi.mock('@/stores/walletStore', () => ({ walletStore: state.walletStore }));

import {
  BACKUP_WALLETS_FEATURE, IMPORT_WALLETS_FEATURE,
  hasNewFeaturesInPath, isFeatureNew, markFeatureAsSeen, resetAllFeatureNotifications,
} from './useFeatureNotifications';
import { featureFlagsStore } from '@/stores/featureFlagsStore';

const JAPANESE = 'settings.profile.japaneseLanguage';
/** Everything 2.8.3 marks as new. */
const NEW_IN_283 = [JAPANESE, IMPORT_WALLETS_FEATURE, BACKUP_WALLETS_FEATURE];
const seeAll = () => NEW_IN_283.forEach(markFeatureAsSeen);
// A wallet that has the ownership proof row, so 2.8.2's marker would show if it still could.
const phraseWallet = { chain: 'Cardano', type: 'Normal', encryptionMethod: 'password' };

beforeEach(() => {
  localStorage.clear();
  resetAllFeatureNotifications();
  state.build.OWNERSHIP_ENABLED = true;
  state.walletStore.loggedWallet = { ...phraseWallet };
  vi.mocked(featureFlagsStore.isSubmitApiEnabled).mockReturnValue(true);
});

test('the Japanese language is new in 2.8.3, up to the Settings button', () => {
  expect(isFeatureNew(JAPANESE)).toBe(true);
  expect(hasNewFeaturesInPath(['settings', 'profile'])).toBe(true);
  expect(hasNewFeaturesInPath(['settings'])).toBe(true);
});

test.each([
  ['a Ledger wallet', { chain: 'Cardano', type: 'Ledger' }],
  ['a Bitcoin wallet', { chain: 'Bitcoin', type: 'Normal', encryptionMethod: 'password' }],
  ['no wallet', null],
])('it is marked for every wallet: %s', (_name, wallet) => {
  state.walletStore.loggedWallet = wallet;
  expect(isFeatureNew(JAPANESE)).toBe(true);
  expect(hasNewFeaturesInPath(['settings'])).toBe(true);
});

test('the marker goes once the language was seen', () => {
  markFeatureAsSeen(JAPANESE);
  expect(isFeatureNew(JAPANESE)).toBe(false);
  expect(hasNewFeaturesInPath(['settings', 'profile'])).toBe(false);
});

test('Import wallets and Back up wallets are new in 2.8.3 for a logged-in wallet, up to the Settings button', () => {
  markFeatureAsSeen(JAPANESE);
  expect(isFeatureNew(IMPORT_WALLETS_FEATURE)).toBe(true);
  expect(isFeatureNew(BACKUP_WALLETS_FEATURE)).toBe(true);
  expect(hasNewFeaturesInPath(['settings', 'security'])).toBe(true);
  expect(hasNewFeaturesInPath(['settings'])).toBe(true);
});

test('each wallet row loses its marker on its own, and Settings once both were opened', () => {
  markFeatureAsSeen(JAPANESE);
  markFeatureAsSeen(IMPORT_WALLETS_FEATURE);
  expect(isFeatureNew(IMPORT_WALLETS_FEATURE)).toBe(false);
  expect(isFeatureNew(BACKUP_WALLETS_FEATURE)).toBe(true);
  expect(hasNewFeaturesInPath(['settings', 'security'])).toBe(true);
  markFeatureAsSeen(BACKUP_WALLETS_FEATURE);
  expect(hasNewFeaturesInPath(['settings', 'security'])).toBe(false);
  expect(hasNewFeaturesInPath(['settings'])).toBe(false);
});

test('the wallet rows are not marked with no wallet logged in: they are not shown then', () => {
  state.walletStore.loggedWallet = null;
  expect(isFeatureNew(IMPORT_WALLETS_FEATURE)).toBe(false);
  expect(isFeatureNew(BACKUP_WALLETS_FEATURE)).toBe(false);
});

test('nothing from an earlier release is still marked', () => {
  seeAll();
  for (const id of [
    'settings.security.lockSettings',
    'settings.security.ownershipProof',
    'settings.profile.germanLanguage',
    'settings.profile.spanishLanguage',
    'settings.profile.profilePicture',
    'settings.collateral.autoDetect',
    'settings.advanced.defaultExtensionMode',
    'settings.advanced.autoWithdrawRewards',
    'settings.advanced.submitApi',
    'navigation.governance',
    'navigation.poolOperator',
    'navigation.market',
    'transactions.utxos',
  ]) expect(isFeatureNew(id), id).toBe(false);
  for (const path of [
    ['navigation'], ['transactions'], ['settings'], ['settings', 'security'], ['settings', 'profile'],
    ['settings', 'collateral'], ['settings', 'advanced'],
  ]) {
    expect(hasNewFeaturesInPath(path), path.join('.')).toBe(false);
  }
});
