import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  i18n: { locale: 'es' },
  wallet: { chain: 'Midnight', network: 'Preprod' } as null | { chain: string; network: string },
  send: vi.fn(),
}));
vi.mock('@/plugins/i18n', () => ({ default: h.i18n }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { get loggedWallet() { return h.wallet; } } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: h.send } }));
vi.mock('@/db/gero-db', () => ({ getConfiguration: vi.fn(async () => undefined) }));
vi.mock('@/shared/utils/featureFlagMirror', () => ({ readFeatureFlagMirror: vi.fn(async () => ({})) }));

import { reportPageOpened } from './reportPageOpened';
import { setUsageSurface } from './usagePageContext';

beforeEach(() => {
  h.send.mockReset().mockResolvedValue({ data: { success: true } });
  vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '2.9.0' }) } });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('reportPageOpened', () => {
  it('tells the worker this is a test run when a test tool drives the browser, so the worker marks its own counts', () => {
    vi.stubGlobal('navigator', { webdriver: true });
    reportPageOpened();
    const report = (h.send.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(report['traffic']).toBe('test');
    expect(report['privacySignal']).toBe(false);
  });

  it('says nothing about traffic for a person', () => {
    vi.stubGlobal('navigator', {});
    reportPageOpened();
    expect((h.send.mock.calls[0]![0] as { data: Record<string, unknown> }).data).not.toHaveProperty('traffic');
  });

  it('sends the closed-list context and the browser privacy signal, nothing else', () => {
    setUsageSurface('popup');
    vi.stubGlobal('navigator', { doNotTrack: '1' });
    reportPageOpened();
    expect(h.send).toHaveBeenCalledWith({
      method: 'USAGE_PAGE_OPENED',
      data: { surface: 'popup', chain: 'midnight', network: 'testnet', locale: 'es-ES', browser: 'other', os: 'other', privacySignal: true },
    });
  });

  it('never throws when the message fails', () => {
    h.send.mockRejectedValue(new Error('no worker'));
    expect(() => reportPageOpened()).not.toThrow();
  });
});
