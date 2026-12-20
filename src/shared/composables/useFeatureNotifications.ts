/**
 * Feature Notification System
 *
 * Tracks new features and shows badges/dots until user interacts with them.
 * Hierarchical structure: Feature -> Tab/Page -> Dialog/Menu -> Icon
 *
 * Usage:
 * 1. Define features with their version and path
 * 2. Check if feature is new with isFeatureNew()
 * 3. Mark feature as seen when user interacts with markFeatureAsSeen()
 * 4. Use computed properties to check if parent levels should show indicators
 */

import { ref, computed } from 'vue';
// Share the version used by the UI footer and extension manifest.
import { version as currentAppVersion } from '../../../package.json';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { walletStore } from '@/stores/walletStore';
import { isOwnershipWallet } from '@/chrome/ownershipProofEligibility';
import { OWNERSHIP_ENABLED } from '@/chains/cardano/ownership/buildFlags';

// Feature definitions - add new features here
export interface FeatureDefinition {
  id: string;           // Unique feature ID (e.g., 'settings.security.passKey' or 'navigation.governance')
  version: string;      // Version when feature was added, or NEXT_RELEASE until a release ships it
  path: string[];       // Path hierarchy (e.g., ['settings', 'security', 'passKey'] or ['navigation', 'governance'])
  // Optional gate: a feature hidden behind a flag only counts as new while the flag is on
  isEnabled?: () => boolean;
}

/**
 * The version of a feature merged since the last release. Which release ships it is not
 * known when it merges, and a marker shows only in the release whose version it names: the
 * first run of any other version marks the feature seen for good. So a feature with this
 * version is new in every build, until the release that ships it writes its own version in
 * its place. useFeatureNotifications.unreleased.spec.ts fails at the version bump until
 * that is done.
 */
export const NEXT_RELEASE = 'next';
/**
 * The release the NEXT_RELEASE features were merged after: package.json's version until the
 * next one is cut. Set it to the current release when adding the first feature after one.
 */
export const LAST_RELEASE = '2.8.2';

/** Settings > Security > Import wallets, and Back up wallets beside it. */
export const IMPORT_WALLETS_FEATURE = 'settings.security.importWallets';
export const BACKUP_WALLETS_FEATURE = 'settings.security.backupWallets';

// Define all trackable features
const FEATURE_DEFINITIONS: FeatureDefinition[] = [
  // Settings > Security > Lock Settings
  {
    id: 'settings.security.lockSettings',
    version: '2.6.2',
    path: ['settings', 'security', 'lockSettings']
  },
  // Settings > Profile > German Language
  {
    id: 'settings.profile.germanLanguage',
    version: '2.6.3',
    path: ['settings', 'profile', 'germanLanguage']
  },
  // Settings > Profile > Spanish Language (ships in the release after 2.7.1)
  {
    id: 'settings.profile.spanishLanguage',
    version: '2.7.2',
    path: ['settings', 'profile', 'spanishLanguage']
  },
  // Settings > Profile > Japanese Language (merged after 2.8.2, ships in 2.8.3)
  {
    id: 'settings.profile.japaneseLanguage',
    version: '2.8.3',
    path: ['settings', 'profile', 'japaneseLanguage']
  },
  // Navigation > Governance (the governance hub and its submenu)
  {
    id: 'navigation.governance',
    version: '2.7.0',
    path: ['navigation', 'governance']
  },
  // Navigation > Pool Operator (SPO Management)
  {
    id: 'navigation.poolOperator',
    version: '2.7.0',
    path: ['navigation', 'poolOperator']
  },
  // Navigation > Market page
  {
    id: 'navigation.market',
    version: '2.7.0',
    path: ['navigation', 'market']
  },
  // Settings > Advanced > Default Extension Mode (Full/Mini Gero toggle)
  {
    id: 'settings.advanced.defaultExtensionMode',
    version: '2.7.0',
    path: ['settings', 'advanced', 'defaultExtensionMode']
  },
  // Transactions > UTxOs tab
  {
    id: 'transactions.utxos',
    version: '2.7.0',
    path: ['transactions', 'utxos']
  },
  // Settings > Profile > Profile Picture (upload / NFT picker)
  {
    id: 'settings.profile.profilePicture',
    version: '2.7.0',
    path: ['settings', 'profile', 'profilePicture']
  },
  // Settings > Collateral > Auto-detect status banner
  {
    id: 'settings.collateral.autoDetect',
    version: '2.7.0',
    path: ['settings', 'collateral', 'autoDetect']
  },
  // Settings > Advanced > Auto-withdraw staking rewards on every send
  {
    id: 'settings.advanced.autoWithdrawRewards',
    version: '2.7.0',
    path: ['settings', 'advanced', 'autoWithdrawRewards']
  },
  // Settings > Advanced > Submit API
  {
    id: 'settings.advanced.submitApi',
    version: '2.8.0',
    path: ['settings', 'advanced', 'submitApi'],
    isEnabled: () => featureFlagsStore.isSubmitApiEnabled()
  },
  // Settings > Security > Wallet ownership proof (beta). New only where the row is shown:
  // a build that has the check, and a wallet that can run it.
  {
    id: 'settings.security.ownershipProof',
    version: '2.8.2',
    path: ['settings', 'security', 'ownershipProof'],
    isEnabled: () => OWNERSHIP_ENABLED && isOwnershipWallet(walletStore.loggedWallet)
  },
  // Settings > Security > Import wallets and Back up wallets (wallet backup files, 2.8.3). The
  // rows are shown to a logged-in wallet only, so the marker is too.
  {
    id: IMPORT_WALLETS_FEATURE,
    version: '2.8.3',
    path: ['settings', 'security', 'importWallets'],
    isEnabled: () => !!walletStore.loggedWallet
  },
  {
    id: BACKUP_WALLETS_FEATURE,
    version: '2.8.3',
    path: ['settings', 'security', 'backupWallets'],
    isEnabled: () => !!walletStore.loggedWallet
  },
  // Add more features here as needed
];

/** A feature this build introduces: the only kind that can carry a "new" marker. */
function shipsInThisBuild(feature: FeatureDefinition): boolean {
  return feature.version === currentAppVersion || feature.version === NEXT_RELEASE;
}

/** The features still waiting for a release to give them its version. */
export function unreleasedFeatureIds(): string[] {
  return FEATURE_DEFINITIONS.filter(feature => feature.version === NEXT_RELEASE).map(feature => feature.id);
}

// Storage key for persisting seen features
const STORAGE_KEY = 'gero_feature_notifications';

// Interface for stored data
interface FeatureNotificationStorage {
  version: string;
  seenFeatures: Record<string, boolean>; // featureId -> seen status
  lastUpdated: string;
}

// Load seen features from localStorage
function loadSeenFeatures(): Record<string, boolean> {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    let seen: Record<string, boolean> = {};

    if (stored) {
      const data: FeatureNotificationStorage = JSON.parse(stored);
      if (data.version === currentAppVersion) {
        return data.seenFeatures || {};
      }
      // Version changed — carry over previously seen features
      seen = data.seenFeatures || {};
    }

    // Auto-mark features from older versions as seen (only current-version features should show as new)
    for (const feature of FEATURE_DEFINITIONS) {
      if (!shipsInThisBuild(feature) && !seen[feature.id]) {
        seen[feature.id] = true;
      }
    }

    // Persist immediately so the upgrade logic only runs once
    saveSeenFeatures(seen);
    return seen;
  } catch (error) {
    console.error('Error loading feature notifications:', error);
    return {};
  }
}

// Save seen features to localStorage
function saveSeenFeatures(seenFeatures: Record<string, boolean>) {
  try {
    const data: FeatureNotificationStorage = {
      version: currentAppVersion,
      seenFeatures,
      lastUpdated: new Date().toISOString()
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch (error) {
    console.error('Error saving feature notifications:', error);
  }
}

// Reactive state
const seenFeatures = ref<Record<string, boolean>>(loadSeenFeatures());

/**
 * Check if a feature is new (not seen by user)
 */
export function isFeatureNew(featureId: string): boolean {
  const feature = FEATURE_DEFINITIONS.find(f => f.id === featureId);
  if (!feature) return false;

  // Feature is new only if:
  // 1. It was added in the current version (or since the last release)
  // 2. It hasn't been marked as seen
  // 3. It is enabled (if isEnabled gate exists)
  if (!shipsInThisBuild(feature)) return false;
  if (feature.isEnabled && !feature.isEnabled()) return false;
  return !seenFeatures.value[featureId];
}

/**
 * Mark a feature as seen (user interacted with it)
 */
export function markFeatureAsSeen(featureId: string) {
  const feature = FEATURE_DEFINITIONS.find(f => f.id === featureId);
  if (!feature) {
    console.warn(`Feature not found: ${featureId}`);
    return;
  }

  // Create a new object to trigger Vue 2 reactivity
  seenFeatures.value = {
    ...seenFeatures.value,
    [featureId]: true
  };
  saveSeenFeatures(seenFeatures.value);

  console.log(`✓ Feature marked as seen: ${featureId}`);
}

/**
 * Check if any features in a specific path are new
 * Example: hasNewFeaturesInPath(['settings', 'security']) checks if any security features are new
 */
export function hasNewFeaturesInPath(path: string[]): boolean {
  return FEATURE_DEFINITIONS.some(feature => {
    // Check if feature path starts with the given path
    const pathMatches = path.every((segment, index) => feature.path[index] === segment);
    if (!pathMatches) return false;

    // Check if feature is new
    return isFeatureNew(feature.id);
  });
}

/**
 * Get count of new features in a specific path
 */
export function getNewFeatureCount(path: string[]): number {
  return FEATURE_DEFINITIONS.filter(feature => {
    const pathMatches = path.every((segment, index) => feature.path[index] === segment);
    return pathMatches && isFeatureNew(feature.id);
  }).length;
}

/**
 * Get all features in a specific path
 */
export function getFeaturesInPath(path: string[]): FeatureDefinition[] {
  return FEATURE_DEFINITIONS.filter(feature => {
    return path.every((segment, index) => feature.path[index] === segment);
  });
}

/**
 * Get all new (unseen) features in a specific path
 */
export function getNewFeaturesInPath(path: string[]): FeatureDefinition[] {
  return getFeaturesInPath(path).filter(feature => isFeatureNew(feature.id));
}

/**
 * Reset all feature notifications (for debugging)
 */
export function resetAllFeatureNotifications() {
  seenFeatures.value = {};
  saveSeenFeatures(seenFeatures.value);
  console.log('🔄 All feature notifications reset');
}

/**
 * Export reactive computed for checking new features
 */
export function useFeatureNotifications() {
  return {
    isFeatureNew: computed(() => isFeatureNew),
    markFeatureAsSeen,
    hasNewFeaturesInPath: computed(() => hasNewFeaturesInPath),
    getNewFeatureCount: computed(() => getNewFeatureCount),
    getFeaturesInPath: computed(() => getFeaturesInPath),
    getNewFeaturesInPath: computed(() => getNewFeaturesInPath),
    resetAllFeatureNotifications,
    seenFeatures: computed(() => seenFeatures.value),
  };
}
