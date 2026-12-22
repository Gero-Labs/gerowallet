import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  wallet: null as null | { chain: string; network: string },
  send: vi.fn(),
}));
vi.mock('@/plugins/i18n', () => ({ default: { locale: 'en' } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { get loggedWallet() { return h.wallet; } } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: h.send } }));

type Mod = typeof import('./trackFunnel');
async function load(): Promise<Mod> { vi.resetModules(); return import('./trackFunnel'); }

beforeEach(() => {
  h.wallet = null;
  h.send.mockReset().mockResolvedValue({ data: { success: true } });
  vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '2.9.0' }) } });
  vi.stubGlobal('navigator', {});
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('trackFunnel', () => {
  it('sends the step with the page report, and only the closed-list fields', async () => {
    const { trackFunnel } = await load();
    trackFunnel({ type: 'network_chosen', subject: 'bitcoin' });
    expect(h.send).toHaveBeenCalledWith({
      method: 'USAGE_FUNNEL',
      data: {
        event: { type: 'network_chosen', subject: 'bitcoin' },
        report: { surface: 'dashboard', chain: 'none', network: 'none', locale: 'en-US', browser: 'other', os: 'other', privacySignal: false },
      },
    });
  });

  it('sends each step once per page lifetime, per subject', async () => {
    const { trackFunnel } = await load();
    trackFunnel({ type: 'onboarding_start' });
    trackFunnel({ type: 'onboarding_start' });
    trackFunnel({ type: 'hardware_started', subject: 'ledger' });
    trackFunnel({ type: 'hardware_started', subject: 'trezor' });
    trackFunnel({ type: 'hardware_started', subject: 'ledger' });
    expect(h.send.mock.calls.map((c) => (c[0] as { data: { event: unknown } }).data.event)).toEqual([
      { type: 'onboarding_start' },
      { type: 'hardware_started', subject: 'ledger' },
      { type: 'hardware_started', subject: 'trezor' },
    ]);
  });

  it('carries the browser privacy signal for the worker to honour (it still records wallet_ready)', async () => {
    vi.stubGlobal('navigator', { globalPrivacyControl: true });
    h.wallet = { chain: 'Cardano', network: 'Mainnet' };
    const { trackFunnel } = await load();
    trackFunnel({ type: 'wallet_ready', subject: 'create' });
    expect(h.send).toHaveBeenCalledWith({
      method: 'USAGE_FUNNEL',
      data: {
        event: { type: 'wallet_ready', subject: 'create' },
        report: { surface: 'dashboard', chain: 'cardano', network: 'mainnet', locale: 'en-US', browser: 'other', os: 'other', privacySignal: true },
      },
    });
  });

  it('never sends a type outside the funnel', async () => {
    const { trackFunnel } = await load();
    trackFunnel({ type: 'feature_done', subject: 'wallet_add' } as never);
    trackFunnel({ type: 'active_day' } as never);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('never throws when the message fails', async () => {
    h.send.mockRejectedValue(new Error('no worker'));
    const { trackFunnel } = await load();
    expect(() => trackFunnel({ type: 'first_send_done' })).not.toThrow();
    h.send.mockImplementation(() => { throw new Error('sync'); });
    expect(() => trackFunnel({ type: 'first_receive_view' })).not.toThrow();
  });

  it('maps a blockchain and a device type to their closed-list subjects, and drops anything else', async () => {
    const { trackNetworkChosen, trackHardwareStarted } = await load();
    trackNetworkChosen('Midnight');
    trackNetworkChosen('Ethereum');
    trackNetworkChosen(undefined);
    trackHardwareStarted('Keystone');
    trackHardwareStarted('Watch');
    expect(h.send.mock.calls.map((c) => (c[0] as { data: { event: unknown } }).data.event)).toEqual([
      { type: 'network_chosen', subject: 'midnight' },
      { type: 'hardware_started', subject: 'keystone' },
    ]);
  });
});
