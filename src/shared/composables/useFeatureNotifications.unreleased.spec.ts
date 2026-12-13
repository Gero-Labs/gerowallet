// A feature merged since the last release has no version to name yet. It stays new in every
// build, and the release that ships it has to give it its own version.
import { beforeEach, expect, test, vi } from 'vitest';
import { version } from '../../../package.json';

vi.mock('@/stores/featureFlagsStore');
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: null } }));

const JAPANESE = 'settings.profile.japaneseLanguage';
const STORAGE_KEY = 'gero_feature_notifications';

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

test('the first run of another version marks older features seen, and leaves an unreleased one new', async () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: '0.0.1', seenFeatures: {}, lastUpdated: '' }));
  const features = await import('./useFeatureNotifications');
  if (!features.unreleasedFeatureIds().includes(JAPANESE)) return; // released: the release spec covers it
  expect(features.isFeatureNew(JAPANESE)).toBe(true);
  expect(features.hasNewFeaturesInPath(['settings', 'profile'])).toBe(true);
  const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!) as { seenFeatures: Record<string, boolean> };
  expect(stored.seenFeatures[JAPANESE]).toBeUndefined();
  expect(stored.seenFeatures['settings.profile.spanishLanguage']).toBe(true);
});

test('the release that ships an unreleased feature gives it its version', async () => {
  const { LAST_RELEASE, unreleasedFeatureIds } = await import('./useFeatureNotifications');
  const waiting = unreleasedFeatureIds();
  if (waiting.length === 0) return;
  expect(
    version,
    `package.json is at ${version} and LAST_RELEASE is ${LAST_RELEASE} (useFeatureNotifications.ts). `
      + `Cutting ${version} now: write '${version}' in place of NEXT_RELEASE for ${waiting.join(', ')}, or the marker never goes away. `
      + `${version} was already out when they merged: set LAST_RELEASE to '${version}'.`,
  ).toBe(LAST_RELEASE);
});
