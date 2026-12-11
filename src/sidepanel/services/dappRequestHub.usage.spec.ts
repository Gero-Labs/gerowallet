import { beforeEach, describe, expect, it, vi } from 'vitest';

const usage = vi.hoisted(() => ({ track: vi.fn() }));
const wallet = vi.hoisted(() => ({ loggedWallet: { type: 'Normal' } as { type: string } | null }));

vi.mock('@/services/usageCounters/trackUsage', () => ({ trackUsage: usage.track }));
vi.mock('@/stores/walletStore', () => ({ walletStore: wallet }));
// The device signers behind `signsOnDevice`'s module: not under test here, and slow to load.
vi.mock('@/shared/utils/ledger', () => ({ default: {} }));
vi.mock('@/shared/utils/keystone', () => ({}));
vi.mock('@/shared/utils/trezorDispatch', () => ({}));

type Fired = { type: string; requestId?: string; method?: string; payload?: unknown };

function makePort() {
  const listeners: Array<(m: Fired) => void> = [];
  return {
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: { addListener: (f: (m: Fired) => void) => listeners.push(f) },
    onDisconnect: { addListener: () => undefined },
    fire: (m: Fired) => listeners.forEach((f) => f(m)),
  };
}

let port: ReturnType<typeof makePort>;

async function shown(method: string, payload: unknown = { website: 'https://dapp.example' }) {
  const { initDappRequestHub, hub } = await import('./dappRequestHub');
  await initDappRequestHub();
  hub.setOverlayReady(true);
  port.fire({ type: 'dapp-request', method, requestId: 'r1', payload });
  return hub;
}

const sent = (fn: typeof usage.track) => fn.mock.calls.map(([event]) => event);

beforeEach(() => {
  vi.resetModules();
  usage.track.mockClear();
  wallet.loggedWallet = { type: 'Normal' };
  port = makePort();
  vi.stubGlobal('chrome', {
    runtime: { connect: vi.fn(() => port) },
    tabs: { query: vi.fn((_q: unknown, cb: (tabs: Array<{ id: number }>) => void) => cb([{ id: 42 }])) },
  });
});

describe('dappRequestHub usage counters', () => {
  it('counts a shown and approved connection, with the feature key only', async () => {
    const hub = await shown('enable');
    expect(sent(usage.track)).toEqual([{ type: 'feature_open', subject: 'dapp_connect' }]);
    hub.approve(true);
    expect(sent(usage.track)).toEqual([
      { type: 'feature_open', subject: 'dapp_connect' },
      { type: 'feature_done', subject: 'dapp_connect' },
    ]);
  });

  it('counts nothing done for a rejection', async () => {
    const hub = await shown('signTx');
    usage.track.mockClear();
    hub.reject();
    expect(usage.track).not.toHaveBeenCalled();
  });

  it('counts an open for every request shown, and not again for one parked and shown again', async () => {
    const hub = await shown('signTx');
    hub.setOverlayReady(false);
    hub.setOverlayReady(true);
    hub.reject();
    port.fire({ type: 'dapp-request', method: 'signData', requestId: 'r2', payload: { website: 'https://dapp.example' } });
    expect(sent(usage.track)).toEqual([
      { type: 'feature_open', subject: 'dapp_sign' },
      { type: 'feature_open', subject: 'dapp_sign' },
    ]);
  });

  it('counts an approved signature, and a hardware signature on a device wallet', async () => {
    wallet.loggedWallet = { type: 'Ledger' };
    const hub = await shown('signData');
    usage.track.mockClear();
    hub.approve({ signature: 'aa', key: 'bb' });
    expect(sent(usage.track)).toEqual([
      { type: 'feature_done', subject: 'dapp_sign' },
      { type: 'feature_done', subject: 'hardware_sign' },
    ]);
  });

  it('counts an approved WalletConnect proposal as a pairing', async () => {
    const hub = await shown('wcSessionProposal', {});
    usage.track.mockClear();
    hub.approve({ approved: true, proposalId: 1 });
    expect(sent(usage.track)).toEqual([{ type: 'feature_done', subject: 'walletconnect_pair' }]);
  });

  it('counts the Midnight proving prompts as no feature', async () => {
    const hub = await shown('midnight_provingServer', {});
    hub.approve({ action: 'retry' });
    expect(usage.track).not.toHaveBeenCalled();
  });
});
