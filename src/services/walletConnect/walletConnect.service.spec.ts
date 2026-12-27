import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const init = vi.fn();
vi.mock('@reown/walletkit', () => ({ WalletKit: { init: (...args: unknown[]) => init(...args) } }));
vi.mock('@walletconnect/core', () => ({ Core: class { constructor(public opts: unknown) {} } }));
vi.mock('./chromeStorageAdapter', () => ({ ChromeStorageAdapter: class {} }));

const URI = 'wc:7f6e5d@2?relay-protocol=irn&symKey=0123456789abcdef';

async function freshService() {
  vi.resetModules();
  const { walletConnectService } = await import('./walletConnect.service');
  return walletConnectService;
}

function logged(): string {
  const spies = [console.log, console.warn, console.error] as unknown as Array<{ mock: { calls: unknown[][] } }>;
  return spies.flatMap(spy => spy.mock.calls.flat()).map(String).join('\n');
}

describe('walletConnectService pairing errors', () => {
  beforeEach(() => {
    init.mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('reports a missing project ID, not a generic "not initialized"', async () => {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', '');
    const service = await freshService();
    await service.initialize();
    await expect(service.pair(URI)).rejects.toMatchObject({ code: 'WC_NO_PROJECT_ID' });
    expect(init).not.toHaveBeenCalled();
  });

  it('treats a blank project ID as missing', async () => {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', '   ');
    const service = await freshService();
    await service.initialize();
    await expect(service.pair(URI)).rejects.toMatchObject({ code: 'WC_NO_PROJECT_ID' });
  });

  it('reports a failed WalletKit start apart from a missing ID, and logs neither the ID nor the SDK text', async () => {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', 'project-id-4242');
    init.mockRejectedValue(new Error('Unauthorized: invalid key project-id-4242'));
    const service = await freshService();
    await service.initialize();
    await expect(service.pair(URI)).rejects.toMatchObject({ code: 'WC_INIT_FAILED' });
    expect(logged()).not.toContain('project-id-4242');
  });

  it('turns an SDK pair failure into a code and never passes the URI on', async () => {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', 'project-id-4242');
    const pair = vi.fn().mockRejectedValue(new Error(`Pairing already exists: ${URI}`));
    init.mockResolvedValue({ on: vi.fn(), pair, getActiveSessions: () => ({}) });
    const service = await freshService();
    await service.initialize();
    const error = await service.pair(URI).then(() => new Error('pair() did not fail'), (e: unknown) => e as Error);
    expect(error).toMatchObject({ code: 'WC_PAIR_USED' });
    expect(error.message).not.toContain('symKey');
    expect(logged()).not.toContain('symKey');
    expect(logged()).not.toContain('project-id-4242');
  });
});

describe('logout and the next login', () => {
  beforeEach(() => {
    init.mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('ends every session but keeps the one WalletKit, which the next login uses', async () => {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', 'project-id-4242');
    const disconnectSession = vi.fn().mockResolvedValue(undefined);
    const pair = vi.fn().mockResolvedValue(undefined);
    const on = vi.fn();
    init.mockResolvedValue({ on, pair, disconnectSession, getActiveSessions: () => ({ a: {}, b: {} }) });
    const service = await freshService();
    await service.initialize();
    const listeners = on.mock.calls.length;

    await service.disconnectAllSessions();
    expect(disconnectSession.mock.calls.map(([{ topic }]) => topic)).toEqual(['a', 'b']);

    await service.initialize();
    await service.pair(URI);
    expect(init).toHaveBeenCalledOnce();
    expect(on).toHaveBeenCalledTimes(listeners);
    expect(pair).toHaveBeenCalledOnce();
  });

  it('the service offers no way to drop a running WalletKit: a second one would answer the same requests', async () => {
    expect(await freshService()).not.toHaveProperty('destroy');
  });
});

describe('walletConnectService.approveSession', () => {
  const MAINNET = 'cip34:1-764824073';
  const ADDR = 'addr1qexample';

  async function serviceWith(proposals: unknown[]) {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', 'project-id-4242');
    const approve = vi.fn().mockResolvedValue({ topic: 't' });
    init.mockResolvedValue({ on: vi.fn(), getActiveSessions: () => ({}), getPendingSessionProposals: () => proposals, approveSession: approve });
    const service = await freshService();
    await service.initialize();
    return { service, approve };
  }

  beforeEach(() => {
    init.mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('approves only the active chain when the proposal allows it', async () => {
    const { service, approve } = await serviceWith([{ id: 7, optionalNamespaces: { eip155: { chains: ['eip155:1'] }, cip34: { chains: [MAINNET] } } }]);
    await service.approveSession(7, { cardano: [ADDR] }, 'Cardano', 'Mainnet');
    expect(approve).toHaveBeenCalledWith({ id: 7, namespaces: { cip34: expect.objectContaining({ chains: [MAINNET], accounts: [`${MAINNET}:${ADDR}`] }) } });
  });

  it('refuses a proposal that requires a chain this wallet does not serve', async () => {
    const { service, approve } = await serviceWith([{ id: 7, requiredNamespaces: { eip155: { chains: ['eip155:1'] } }, optionalNamespaces: { cip34: { chains: [MAINNET] } } }]);
    await expect(service.approveSession(7, { cardano: [ADDR] }, 'Cardano', 'Mainnet')).rejects.toThrow('REQUIRED_UNSUPPORTED');
    expect(approve).not.toHaveBeenCalled();
  });

  it('refuses a proposal that does not name the wallet\'s network', async () => {
    const { service, approve } = await serviceWith([{ id: 7, optionalNamespaces: { cip34: { chains: [MAINNET] } } }]);
    await expect(service.approveSession(7, { cardano: ['addr_test1x'] }, 'Cardano', 'Preprod')).rejects.toThrow('NO_MATCHING_CHAIN');
    expect(approve).not.toHaveBeenCalled();
  });

  it('refuses a proposal id it does not hold', async () => {
    const { service, approve } = await serviceWith([{ id: 8, optionalNamespaces: { cip34: { chains: [MAINNET] } } }]);
    await expect(service.approveSession(7, { cardano: [ADDR] }, 'Cardano', 'Mainnet')).rejects.toThrow('Unknown session proposal');
    expect(approve).not.toHaveBeenCalled();
  });

  it('approves a Bitcoin wallet by its fixed address and hands over its address list', async () => {
    const BTC = 'bip122:000000000019d6689c085ae165831e93';
    const { service, approve } = await serviceWith([{ id: 7, optionalNamespaces: { bip122: { chains: [BTC] } } }]);
    const properties = { bip122_getAccountAddresses: '[]' };
    await service.approveSession(7, { bitcoin: ['bc1qfirst'] }, 'Bitcoin', 'Mainnet', properties);
    expect(approve).toHaveBeenCalledWith({
      id: 7,
      namespaces: { bip122: expect.objectContaining({ accounts: [`${BTC}:bc1qfirst`], methods: expect.arrayContaining(['sendTransfer', 'getAccountAddresses']) }) },
      sessionProperties: properties,
    });
  });

  it('emits a session event on the session\'s chain', async () => {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', 'project-id-4242');
    const emitSessionEvent = vi.fn().mockResolvedValue(undefined);
    init.mockResolvedValue({ on: vi.fn(), getActiveSessions: () => ({}), emitSessionEvent });
    const service = await freshService();
    await service.initialize();
    await service.emitEvent('topic', 'bip122:x', 'bip122_addressesChanged', [{ address: 'a' }]);
    expect(emitSessionEvent).toHaveBeenCalledWith({ topic: 'topic', chainId: 'bip122:x', event: { name: 'bip122_addressesChanged', data: [{ address: 'a' }] } });
  });

  it('knows whether a request still waits for its answer', async () => {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', 'project-id-4242');
    const at = (seconds: number) => ({ request: { expiryTimestamp: Math.floor(Date.now() / 1000) + seconds } });
    init.mockResolvedValue({ on: vi.fn(), getActiveSessions: () => ({}), getPendingSessionRequests: () => [
      { id: 1, topic: 't', params: at(60) }, { id: 2, topic: 't', params: at(-1) }, { id: 3, topic: 't', params: { request: {} } },
    ] });
    const service = await freshService();
    await service.initialize();
    expect([1, 2, 3, 4].map((id) => service.isRequestPending('t', id))).toEqual([true, false, true, false]);
    expect(service.isRequestPending('other', 1)).toBe(false);
    // In milliseconds, for the approval screens; nothing when the request names no deadline
    expect(service.requestExpiresAt('t', 1)).toBe(at(60).request.expiryTimestamp * 1000);
    expect([3, 4].map((id) => service.requestExpiresAt('t', id))).toEqual([undefined, undefined]);
  });
});

describe('walletConnectService answers', () => {
  beforeEach(() => {
    init.mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function answered(result: unknown): Promise<unknown> {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', 'project-id-4242');
    const respondSessionRequest = vi.fn();
    init.mockResolvedValue({ on: vi.fn(), respondSessionRequest, getActiveSessions: () => ({}) });
    const service = await freshService();
    await service.initialize();
    await service.respondSuccess('topic', 7, result);
    expect(respondSessionRequest).toHaveBeenCalledTimes(1);
    return respondSessionRequest.mock.calls[0][0];
  }

  it('sends an answer the relay carries as it is', async () => {
    const result = Array.from({ length: 383 }, () => 'a'.repeat(195)); // 198 bytes each in a list
    expect(await answered(result)).toEqual({ topic: 'topic', response: { id: 7, result, jsonrpc: '2.0' } });
    expect(await answered(null)).toEqual({ topic: 'topic', response: { id: 7, result: null, jsonrpc: '2.0' } });
  });

  it('answers with an error when the relay would refuse the message', async () => {
    const error = { code: -32000, message: 'The answer is too large for WalletConnect. Ask for it in smaller pages.' };
    const result = Array.from({ length: 384 }, () => 'a'.repeat(195));
    expect(await answered(result)).toEqual({ topic: 'topic', response: { id: 7, error, jsonrpc: '2.0' } });
  });
});
