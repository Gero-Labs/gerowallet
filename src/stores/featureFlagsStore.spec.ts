import { expect, test, vi } from 'vitest';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import featureFlagService from '@/services/featureFlag.service';
import { writeFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';

// The background's copy of the flags lives in the extension-only private store, not chrome.storage.local.
vi.mock('@/shared/utils/featureFlagMirror', () => ({ writeFeatureFlagMirror: vi.fn(async () => undefined) }));

vi.mock('@/services/featureFlag.service', () => ({
  default: {
    initialize: vi.fn(async () => undefined),
    getFlag: vi.fn((_key: string, fallback: unknown) => fallback),
    onFlagChange: vi.fn(),
    isReady: vi.fn(() => true),
    onReady: vi.fn(),
  },
}));

test('isTrezorWebUsbEnabled defaults to false', () => {
  expect(featureFlagsStore.state.flags.isTrezorWebUsbEnabled).toBe(false);
});

test('exposes isGovernanceEnabled, defaulting to false', () => {
  expect(featureFlagsStore.isGovernanceEnabled()).toBe(false);
});

test('exposes isGovernanceVotingEnabled, defaulting to false', () => {
  expect(featureFlagsStore.isGovernanceVotingEnabled()).toBe(false);
});

test('reflects a remote isGovernanceEnabled flag once loaded', () => {
  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isGovernanceEnabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isGovernanceEnabled()).toBe(true);
});

test('reflects a remote isGovernanceVotingEnabled flag once loaded', () => {
  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isGovernanceVotingEnabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isGovernanceVotingEnabled()).toBe(true);
});

test('reset() turns isGovernanceVotingEnabled back off', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isGovernanceVotingEnabled()).toBe(false);
});

test('exposes isCip45Enabled, defaulting to false', () => {
  expect(featureFlagsStore.isCip45Enabled()).toBe(false);
});

test('reflects a remote isCip45Enabled flag once loaded', () => {
  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isCip45Enabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isCip45Enabled()).toBe(true);
});

test('reset() turns isCip45Enabled back off', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isCip45Enabled()).toBe(false);
});

test('exposes isSubmitApiEnabled, defaulting to false', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isSubmitApiEnabled()).toBe(false);
});

test('reflects a remote isSubmitApiEnabled flag once loaded', () => {
  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isSubmitApiEnabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isSubmitApiEnabled()).toBe(true);
});

test('reset() turns isSubmitApiEnabled back off', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isSubmitApiEnabled()).toBe(false);
});

test('exposes isMultiAccountEnabled, defaulting to false', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isMultiAccountEnabled()).toBe(false);
});

test('reflects a remote isMultiAccountEnabled flag once loaded, and follows a live flip', () => {
  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isMultiAccountEnabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isMultiAccountEnabled()).toBe(true);

  featureFlagsStore.subscribeToFlagChanges();
  const listener = vi.mocked(featureFlagService.onFlagChange).mock.calls.find(([key]) => key === 'isMultiAccountEnabled')?.[1];
  listener?.(false, true);
  expect(featureFlagsStore.isMultiAccountEnabled()).toBe(false);
});

test('reset() turns isMultiAccountEnabled back off', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isMultiAccountEnabled()).toBe(false);
});

test('exposes isCip113Enabled, defaulting to false, following the remote flag and a live flip', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isCip113Enabled()).toBe(false);

  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isCip113Enabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isCip113Enabled()).toBe(true);

  featureFlagsStore.subscribeToFlagChanges();
  const listener = vi.mocked(featureFlagService.onFlagChange).mock.calls.find(([key]) => key === 'isCip113Enabled')?.[1];
  listener?.(false, true);
  expect(featureFlagsStore.isCip113Enabled()).toBe(false);

  featureFlagsStore.reset();
  expect(featureFlagsStore.isCip113Enabled()).toBe(false);
});

test('exposes isMidnightSponsoredFeesEnabled, defaulting to false, following the remote flag and a live flip', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isMidnightSponsoredFeesEnabled()).toBe(false);

  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isMidnightSponsoredFeesEnabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isMidnightSponsoredFeesEnabled()).toBe(true);

  featureFlagsStore.subscribeToFlagChanges();
  const listener = vi.mocked(featureFlagService.onFlagChange).mock.calls.find(([key]) => key === 'isMidnightSponsoredFeesEnabled')?.[1];
  listener?.(false, true);
  expect(featureFlagsStore.isMidnightSponsoredFeesEnabled()).toBe(false);

  featureFlagsStore.reset();
  expect(featureFlagsStore.isMidnightSponsoredFeesEnabled()).toBe(false);
});

test('exposes isNftMarketEnabled, defaulting to false, following the remote flag and a live flip', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isNftMarketEnabled()).toBe(false);

  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isNftMarketEnabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isNftMarketEnabled()).toBe(true);

  featureFlagsStore.subscribeToFlagChanges();
  const listener = vi.mocked(featureFlagService.onFlagChange).mock.calls.find(([key]) => key === 'isNftMarketEnabled')?.[1];
  listener?.(false, true);
  expect(featureFlagsStore.isNftMarketEnabled()).toBe(false);

  featureFlagsStore.reset();
  expect(featureFlagsStore.isNftMarketEnabled()).toBe(false);
});

test('exposes isTaxViewEnabled, off until the service says true exactly, following a live flip', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isTaxViewEnabled()).toBe(false);

  for (const value of ['true', 1, 'yes', null]) {
    vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
      key === 'isTaxViewEnabled' ? value : fallback,
    );
    featureFlagsStore.loadFlags();
    expect(featureFlagsStore.isTaxViewEnabled()).toBe(false);
  }
  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isTaxViewEnabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isTaxViewEnabled()).toBe(true);

  featureFlagsStore.subscribeToFlagChanges();
  const listener = vi.mocked(featureFlagService.onFlagChange).mock.calls.find(([key]) => key === 'isTaxViewEnabled')?.[1];
  listener?.(false, true);
  expect(featureFlagsStore.isTaxViewEnabled()).toBe(false);
  listener?.(true, false);
  expect(featureFlagsStore.isTaxViewEnabled()).toBe(true);

  featureFlagsStore.reset();
  expect(featureFlagsStore.isTaxViewEnabled()).toBe(false);
  vi.mocked(featureFlagService.getFlag).mockImplementation((_key: string, fallback: unknown) => fallback);
});

test('exposes isDeveloperToolsEnabled, off until the service says true exactly, following a live flip', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isDeveloperToolsEnabled()).toBe(false);

  for (const value of ['true', 1, 'yes', null]) {
    vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
      key === 'isDeveloperToolsEnabled' ? value : fallback,
    );
    featureFlagsStore.loadFlags();
    expect(featureFlagsStore.isDeveloperToolsEnabled()).toBe(false);
  }
  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isDeveloperToolsEnabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isDeveloperToolsEnabled()).toBe(true);

  featureFlagsStore.subscribeToFlagChanges();
  const listener = vi.mocked(featureFlagService.onFlagChange).mock.calls.find(([key]) => key === 'isDeveloperToolsEnabled')?.[1];
  listener?.(false, true);
  expect(featureFlagsStore.isDeveloperToolsEnabled()).toBe(false);
  listener?.(true, false);
  expect(featureFlagsStore.isDeveloperToolsEnabled()).toBe(true);

  featureFlagsStore.reset();
  expect(featureFlagsStore.isDeveloperToolsEnabled()).toBe(false);
  vi.mocked(featureFlagService.getFlag).mockImplementation((_key: string, fallback: unknown) => fallback);
});

test('exposes isPhoneProvingEnabled, off until the service says true exactly, following a live flip', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isPhoneProvingEnabled()).toBe(false);

  for (const value of ['true', 1, 'yes', null]) {
    vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
      key === 'isPhoneProvingEnabled' ? value : fallback,
    );
    featureFlagsStore.loadFlags();
    expect(featureFlagsStore.isPhoneProvingEnabled()).toBe(false);
  }
  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isPhoneProvingEnabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isPhoneProvingEnabled()).toBe(true);

  featureFlagsStore.subscribeToFlagChanges();
  const listener = vi.mocked(featureFlagService.onFlagChange).mock.calls.find(([key]) => key === 'isPhoneProvingEnabled')?.[1];
  listener?.(false, true);
  expect(featureFlagsStore.isPhoneProvingEnabled()).toBe(false);
  listener?.(true, false);
  expect(featureFlagsStore.isPhoneProvingEnabled()).toBe(true);

  featureFlagsStore.reset();
  expect(featureFlagsStore.isPhoneProvingEnabled()).toBe(false);
  vi.mocked(featureFlagService.getFlag).mockImplementation((_key: string, fallback: unknown) => fallback);
});

test('exposes isEternlImportEnabled, off until the service says true exactly, following a live flip', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isEternlImportEnabled()).toBe(false);

  for (const value of ['true', 1, 'yes', null]) {
    vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
      key === 'isEternlImportEnabled' ? value : fallback,
    );
    featureFlagsStore.loadFlags();
    expect(featureFlagsStore.isEternlImportEnabled()).toBe(false);
  }
  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isEternlImportEnabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isEternlImportEnabled()).toBe(true);

  featureFlagsStore.subscribeToFlagChanges();
  const listener = vi.mocked(featureFlagService.onFlagChange).mock.calls.find(([key]) => key === 'isEternlImportEnabled')?.[1];
  listener?.(false, true);
  expect(featureFlagsStore.isEternlImportEnabled()).toBe(false);
  listener?.(true, false);
  expect(featureFlagsStore.isEternlImportEnabled()).toBe(true);

  featureFlagsStore.reset();
  expect(featureFlagsStore.isEternlImportEnabled()).toBe(false);
  vi.mocked(featureFlagService.getFlag).mockImplementation((_key: string, fallback: unknown) => fallback);
});

test('exposes isVaultsEnabled as a kill switch: on until the service says false, following a live flip', () => {
  // On before the service answers (an outage, a fresh profile): a vault's exits and recovery never wait for it.
  featureFlagsStore.reset();
  expect(featureFlagsStore.isVaultsEnabled()).toBe(true);

  // Anything but an explicit false keeps it on.
  for (const value of [true, undefined, null, 'false', 0]) {
    vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
      key === 'isVaultsEnabled' ? value : fallback,
    );
    featureFlagsStore.loadFlags();
    expect(featureFlagsStore.isVaultsEnabled()).toBe(true);
  }
  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isVaultsEnabled' ? false : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isVaultsEnabled()).toBe(false);

  featureFlagsStore.subscribeToFlagChanges();
  const listener = vi.mocked(featureFlagService.onFlagChange).mock.calls.find(([key]) => key === 'isVaultsEnabled')?.[1];
  listener?.(true, false);
  expect(featureFlagsStore.isVaultsEnabled()).toBe(true);
  listener?.(false, true);
  expect(featureFlagsStore.isVaultsEnabled()).toBe(false);

  featureFlagsStore.reset();
  expect(featureFlagsStore.isVaultsEnabled()).toBe(true);
});

test('isVaultsMainnetEnabled is closed until the service says true, follows a live flip, and is the kill switch', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isVaultsMainnetEnabled()).toBe(false);

  // Anything but the boolean true stays closed.
  for (const value of [false, undefined, null, 'true', 1]) {
    vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
      key === 'isVaultsMainnetEnabled' ? value : fallback,
    );
    featureFlagsStore.loadFlags();
    expect(featureFlagsStore.isVaultsMainnetEnabled()).toBe(false);
  }

  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isVaultsMainnetEnabled' ? true : key === 'isVaultsEnabled' ? false : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isVaultsMainnetEnabled()).toBe(true);
  // The mainnet flag does not turn the vault screens on, and the screens' flag does not open mainnet.
  expect(featureFlagsStore.isVaultsEnabled()).toBe(false);

  featureFlagsStore.subscribeToFlagChanges();
  const listener = vi.mocked(featureFlagService.onFlagChange).mock.calls.find(([key]) => key === 'isVaultsMainnetEnabled')?.[1];
  expect(listener).toBeDefined();
  listener?.(false, true);
  expect(featureFlagsStore.isVaultsMainnetEnabled()).toBe(false);
  listener?.('true', false);
  expect(featureFlagsStore.isVaultsMainnetEnabled()).toBe(false);
  listener?.(true, false);
  expect(featureFlagsStore.isVaultsMainnetEnabled()).toBe(true);

  featureFlagsStore.reset();
  expect(featureFlagsStore.isVaultsMainnetEnabled()).toBe(false);
});

test('the GeroVault test switch never opens mainnet', async () => {
  vi.stubEnv('VITE_GEROVAULT_FORCE_ON', 'true');
  vi.resetModules();
  try {
    const { featureFlagsStore: forced } = await import('@/stores/featureFlagsStore');
    const service = (await import('@/services/featureFlag.service')).default;
    expect(forced.isVaultsEnabled()).toBe(true);
    expect(forced.isVaultsMainnetEnabled()).toBe(false);
    vi.mocked(service.getFlag).mockImplementation((_key: string, fallback: unknown) => fallback);
    forced.loadFlags();
    expect(forced.isVaultsMainnetEnabled()).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});

test('a local test build with VITE_GEROVAULT_FORCE_ON keeps GeroVault on whatever the service says', async () => {
  vi.stubEnv('VITE_GEROVAULT_FORCE_ON', 'true');
  vi.resetModules();
  try {
    const { featureFlagsStore: forced } = await import('@/stores/featureFlagsStore');
    const service = (await import('@/services/featureFlag.service')).default;
    expect(forced.isVaultsEnabled()).toBe(true);
    expect(forced.isVaultsTestSwitchOn()).toBe(true);
    expect(featureFlagsStore.isVaultsTestSwitchOn()).toBe(false);

    vi.mocked(service.getFlag).mockImplementation((_key: string, fallback: unknown) => fallback);
    forced.loadFlags();
    expect(forced.isVaultsEnabled()).toBe(true);

    forced.subscribeToFlagChanges();
    const listener = vi.mocked(service.onFlagChange).mock.calls.filter(([key]) => key === 'isVaultsEnabled').at(-1)?.[1];
    expect(listener).toBeDefined();
    listener?.(false, true);
    expect(forced.isVaultsEnabled()).toBe(true);

    forced.reset();
    expect(forced.isVaultsEnabled()).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});

// After a failed first fetch the service retries (issue 1195); the store must
// pick the real values up then, and must not hand the background all-off
// fallbacks in the meantime.
test('does not mirror fallback values to the background before the service has flags', () => {
  const set = vi.mocked(writeFeatureFlagMirror);
  set.mockClear();
  vi.stubGlobal('chrome', { runtime: { id: 'gero' } });
  vi.mocked(featureFlagService.isReady).mockReturnValue(false);

  featureFlagsStore.loadFlags();
  expect(set).not.toHaveBeenCalled();

  vi.mocked(featureFlagService.isReady).mockReturnValue(true);
  featureFlagsStore.loadFlags();
  expect(set).toHaveBeenCalledTimes(1);
  vi.unstubAllGlobals();
});

test('loads the flags once a retry gets them after a failed first fetch', async () => {
  const set = vi.mocked(writeFeatureFlagMirror);
  set.mockClear();
  vi.stubGlobal('chrome', { runtime: { id: 'gero' } });
  featureFlagsStore.reset();
  vi.mocked(featureFlagService.getFlag).mockImplementation((_key: string, fallback: unknown) => fallback);
  vi.mocked(featureFlagService.isReady).mockReturnValue(false);

  await featureFlagsStore.initialize('https://flags.test');
  expect(featureFlagsStore.isGovernanceEnabled()).toBe(false);
  expect(set).not.toHaveBeenCalled();
  const onReady = vi.mocked(featureFlagService.onReady).mock.calls.at(-1)?.[0];
  expect(onReady).toBeTypeOf('function');

  vi.mocked(featureFlagService.isReady).mockReturnValue(true);
  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isGovernanceEnabled' ? true : fallback,
  );
  onReady?.();

  expect(featureFlagsStore.isGovernanceEnabled()).toBe(true);
  expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ isGovernanceEnabled: true }));
  featureFlagsStore.reset();
  vi.unstubAllGlobals();
});

test('exposes isGeroDropsEnabled, defaulting to false', () => {
  expect(featureFlagsStore.isGeroDropsEnabled()).toBe(false);
});

test('exposes isFestiveLookEnabled, off until the service says true exactly, following a live flip', () => {
  featureFlagsStore.reset();
  expect(featureFlagsStore.isFestiveLookEnabled()).toBe(false);

  for (const value of ['true', 1, 'yes', null]) {
    vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
      key === 'isFestiveLookEnabled' ? value : fallback,
    );
    featureFlagsStore.loadFlags();
    expect(featureFlagsStore.isFestiveLookEnabled()).toBe(false);
  }
  vi.mocked(featureFlagService.getFlag).mockImplementation((key: string, fallback: unknown) =>
    key === 'isFestiveLookEnabled' ? true : fallback,
  );
  featureFlagsStore.loadFlags();
  expect(featureFlagsStore.isFestiveLookEnabled()).toBe(true);

  featureFlagsStore.subscribeToFlagChanges();
  const listener = vi.mocked(featureFlagService.onFlagChange).mock.calls.find(([key]) => key === 'isFestiveLookEnabled')?.[1];
  listener?.(false, true);
  expect(featureFlagsStore.isFestiveLookEnabled()).toBe(false);
  listener?.(true, false);
  expect(featureFlagsStore.isFestiveLookEnabled()).toBe(true);

  featureFlagsStore.reset();
  expect(featureFlagsStore.isFestiveLookEnabled()).toBe(false);
  vi.mocked(featureFlagService.getFlag).mockImplementation((_key: string, fallback: unknown) => fallback);
});

test('isBitcoinUnderMaintenance is off until the service answers an exact true, and reset() turns it off', () => {
  expect(featureFlagsStore.isBitcoinUnderMaintenance()).toBe(false);
  const serve = (value: unknown) => {
    vi.mocked(featureFlagService.getFlag).mockImplementation(((key: string, fallback: unknown) =>
      key === 'isBitcoinUnderMaintenance' ? value : fallback) as never);
    featureFlagsStore.loadFlags();
  };
  serve('true');
  expect(featureFlagsStore.isBitcoinUnderMaintenance()).toBe(false);
  serve(true);
  expect(featureFlagsStore.isBitcoinUnderMaintenance()).toBe(true);
  featureFlagsStore.reset();
  expect(featureFlagsStore.isBitcoinUnderMaintenance()).toBe(false);
});
