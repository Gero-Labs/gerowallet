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

describe('walletConnectService.approveSession', () => {
  const MAINNET = 'cip34:1-764824073';
  const ADDR = 'addr1qexample';

  // WalletKit types getPendingSessionProposals() as a record by id, but at runtime it
  // returns signClient.proposal.getAll(): an array of proposals that each carry an id.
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
});
