// The Midnight and Solana connect calls on a worker that is still logging its wallet back in.
// background.ts cannot be loaded in a unit test, so each handler is cut out of its source and run
// against a stubbed wallet, panel and response channel; the worker start itself is the real one.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isMidnightNetworkMismatch } from '@/chains/midnight/midnightSdkNetwork';
import { parseSolanaPanelError, solanaChainId, solanaDappError, SolanaDappErrorCode } from '@/chains/solana/solanaDappProtocol';
import { MIDNIGHT_METHOD, MidnightErrorCode, SENDER, SOLANA_METHOD, TARGET } from '@/chrome/config';
import { readConnectApproval } from '@/chrome/connectApproval';
import { ParkedConnects } from '@/chrome/midnightParkedPrompts';
import { Blockchain, Network } from '@/models/types';
import { createWorkerStart, WORKER_START_CAP_MS } from './workerStart';

type Handler = (request: unknown, sendResponse: (response: unknown) => void) => unknown;

const source = readFileSync(join(__dirname, 'background.ts'), 'utf8').replace(/\r\n/g, '\n');

function cut(from: string, to: string): string {
  const start = source.indexOf(from);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf(to, start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end + to.length);
}

const SITE = 'https://dapp.example';
const TAB = 7;
/** Longer than the wait's poll, far shorter than its cap. */
const SOON_MS = 200;

const CHAINS = {
  Midnight: {
    method: MIDNIGHT_METHOD.connect,
    code: () => cut('app.add(MIDNIGHT_METHOD.connect,', '\n});\n'),
    wallet: { id: 1, chain: Blockchain.MIDNIGHT, network: Network.PREPROD, publicKey: 'midnight-key' },
    data: { networkId: 'preprod' },
    connected: { data: true },
    noWallet: { error: { reason: 'No Midnight wallet is currently active' } },
    locked: { error: { reason: 'Wallet is locked' } },
    failed: { error: { reason: 'Failed to complete the connection request' } },
  },
  Solana: {
    method: SOLANA_METHOD.connect,
    code: () => cut('function solanaDappWallet()', '\n}\n') + cut('app.add(SOLANA_METHOD.connect,', '\n});\n'),
    wallet: { id: 1, chain: Blockchain.SOLANA, network: Network.MAINNET, publicKey: 'solana-key' },
    data: {},
    connected: { data: { address: 'solana-key' } },
    noWallet: { error: { message: 'No Solana wallet is active in Gero' } },
    locked: { error: { message: 'Gero is locked' } },
    failed: { error: { message: 'Failed to complete the connection request' } },
  },
};

/** A worker whose start is under way: no wallet, and no connected sites read. */
function startingWorker({ code, method, wallet, data }: typeof CHAINS[keyof typeof CHAINS]) {
  const workerStart = createWorkerStart();
  const store = { isLocked: false };
  const sites = new Set<string>();
  let open: typeof wallet | null = null;
  const parkMidnightRequest = vi.fn((_method: string, _payload: unknown, _tabId: number) => new Promise<unknown>(() => {}));
  const isWhitelisted = vi.fn((origin: string) => sites.has(origin));
  let handler: Handler | undefined;
  const scope: Record<string, unknown> = {
    app: { add: (_name: string, added: Handler) => { handler = added; } },
    workerStart, parkMidnightRequest, readConnectApproval, isMidnightNetworkMismatch,
    walletManager: { getWallet: () => open },
    walletStore: store,
    WalletStore: { isWhitelisted },
    connectApproved: async () => true,
    promptSite: (origin: string) => ({ website: origin }),
    parkedMidnightConnects: new ParkedConnects<unknown>(),
    parkedSolanaConnects: new ParkedConnects<unknown>(),
    midnightApiError: (errorCode: string, reason: string) => ({ code: errorCode, reason }),
    parseMidnightMiniGeroError: (_error: unknown, errorCode: string, reason: string) => ({ code: errorCode, reason }),
    hasMidnightPermissionDenial: () => false,
    recordMidnightPermissionDenial: () => {},
    settleParkedMidnightRequests: () => {},
    isSolanaDappEnabled: async () => true,
    solanaDappError, parseSolanaPanelError, solanaChainId, SolanaDappErrorCode,
    SOLANA_NOT_AVAILABLE: 'not available', SOLANA_USER_REJECTED: 'rejected',
    Blockchain, MIDNIGHT_METHOD, MidnightErrorCode, SENDER, SOLANA_METHOD, TARGET,
  };
  const js = ts.transpileModule(code(), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function(...Object.keys(scope), js)(...Object.values(scope));

  const sendResponse = vi.fn();
  return {
    workerStart, store, sites, parkMidnightRequest, isWhitelisted, sendResponse,
    logIn: () => { open = wallet; },
    connect: (more: Record<string, unknown> = {}) =>
      handler!({ id: 'r1', method, origin: SITE, send: { tab: { id: TAB } }, data: { ...data, ...more } }, sendResponse),
  };
}

describe.each(Object.entries(CHAINS))('%s connect on a worker that is still starting', (name, chain) => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('answers a connected site once its wallet is open, with no prompt', async () => {
    const worker = startingWorker(chain);
    expect(worker.connect()).toBe(true);
    await vi.advanceTimersByTimeAsync(SOON_MS);
    // Neither the wallet nor its connected sites are known yet: nothing may be judged by them.
    expect(worker.sendResponse).not.toHaveBeenCalled();
    expect(worker.isWhitelisted).not.toHaveBeenCalled();

    worker.sites.add(SITE);
    worker.logIn();
    await vi.advanceTimersByTimeAsync(SOON_MS);
    worker.workerStart.finish();
    await vi.advanceTimersByTimeAsync(WORKER_START_CAP_MS);
    expect(worker.sendResponse).toHaveBeenCalledTimes(1);
    expect(worker.sendResponse).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1', ...matching(chain.connected) }));
    expect(worker.parkMidnightRequest).not.toHaveBeenCalled();
  });

  it('asks about a site that is not connected once, after the wallet is open', async () => {
    const worker = startingWorker(chain);
    worker.connect();
    worker.connect();
    await vi.advanceTimersByTimeAsync(SOON_MS);
    expect(worker.parkMidnightRequest).not.toHaveBeenCalled();
    worker.logIn();
    await vi.advanceTimersByTimeAsync(SOON_MS);
    expect(worker.parkMidnightRequest).toHaveBeenCalledTimes(1);
    expect(worker.parkMidnightRequest).toHaveBeenCalledWith(chain.method, { website: SITE }, TAB);
    expect(worker.sendResponse).not.toHaveBeenCalled();
  });

  it('refuses a connected site when the wallet comes back locked', async () => {
    const worker = startingWorker(chain);
    worker.connect();
    worker.store.isLocked = true;
    worker.sites.add(SITE);
    worker.logIn();
    await vi.advanceTimersByTimeAsync(SOON_MS);
    expect(worker.sendResponse).toHaveBeenCalledTimes(1);
    expect(worker.sendResponse).toHaveBeenCalledWith(expect.objectContaining(matching(chain.locked)));
  });

  it('says there is no wallet when the start ends without one', async () => {
    const worker = startingWorker(chain);
    worker.connect();
    await vi.advanceTimersByTimeAsync(SOON_MS);
    expect(worker.sendResponse).not.toHaveBeenCalled();
    worker.workerStart.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(worker.sendResponse).toHaveBeenCalledTimes(1);
    expect(worker.sendResponse).toHaveBeenCalledWith(expect.objectContaining(matching(chain.noWallet)));
  });

  it('answers once when a check fails after the wait', async () => {
    const worker = startingWorker(chain);
    worker.isWhitelisted.mockImplementation(() => { throw new Error('broken'); });
    worker.connect();
    worker.logIn();
    await vi.advanceTimersByTimeAsync(SOON_MS);
    expect(worker.sendResponse).toHaveBeenCalledTimes(1);
    expect(worker.sendResponse).toHaveBeenCalledWith(expect.objectContaining(matching(chain.failed)));
  });

  it('starts no timer when the wallet is open, so the prompt keeps the click\'s user gesture', async () => {
    const worker = startingWorker(chain);
    worker.logIn();
    worker.connect();
    // Midnight's handler has nothing asynchronous before the prompt; Solana's reads its flag first.
    if (name === 'Midnight') expect(worker.parkMidnightRequest).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(worker.parkMidnightRequest).toHaveBeenCalledTimes(1);
  });
});

describe('what each chain still checks after the wait', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('Midnight refuses a connected site that asks for another network', async () => {
    const worker = startingWorker(CHAINS.Midnight);
    worker.sites.add(SITE);
    worker.connect({ networkId: 'mainnet' });
    worker.logIn();
    await vi.advanceTimersByTimeAsync(SOON_MS);
    expect(worker.sendResponse).toHaveBeenCalledTimes(1);
    expect(worker.sendResponse).toHaveBeenCalledWith(expect.objectContaining(matching({ error: { code: MidnightErrorCode.InvalidRequest } })));
  });

  it('Solana never prompts a silent call', async () => {
    const worker = startingWorker(CHAINS.Solana);
    worker.connect({ silent: true });
    worker.logIn();
    await vi.advanceTimersByTimeAsync(SOON_MS);
    expect(worker.sendResponse).toHaveBeenCalledTimes(1);
    expect(worker.sendResponse).toHaveBeenCalledWith(expect.objectContaining(matching({ error: { message: 'This site is not connected' } })));
    expect(worker.parkMidnightRequest).not.toHaveBeenCalled();
  });
});

/** `expected` with its nested objects matched by the fields they name. */
function matching(expected: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(expected).map(([key, value]) =>
    [key, value !== null && typeof value === 'object' ? expect.objectContaining(value) : value]));
}
