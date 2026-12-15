// The GeroVault proposal requests: one answer per request on every path, the arguments handed on
// as they came (the service checks them), a spending-password back-off passed through, every
// request extension-page-only, and each registered in the worker.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { UnlockThrottledError } from './unlockGuards';
import { EXTENSION_PAGE_ONLY_METHODS, isOptionsSenderAllowed } from './senderTrust';
import { VAULT_PROPOSAL_MESSAGES } from './vaultProposalMessages';
import { VAULT_PROPOSAL_ROUTES, vaultProposalHandler } from './vaultProposalHandlers';
import { ProposalServiceError, type ProposalService } from '@/services/vaultProposals/proposalService';

describe('vault proposal handlers', () => {
  it('answers once with the result, or once with the code, its details and the signing flow\'s detail', async () => {
    const service = {
      list: vi.fn(async () => ({ room: { available: true }, proposals: [] })),
      propose: vi.fn(async () => { throw new ProposalServiceError('NO_ROOM', { reason: 'no_manifest' }); }),
      sign: vi.fn(async () => { throw Object.assign(new Error('refused'), { code: 'bundle-refused', detail: 'expired' }); }),
      cancel: vi.fn(async () => { throw new Error('unexpected'); }),
      reject: vi.fn(async () => { throw new UnlockThrottledError(4000); }),
    } as unknown as ProposalService;
    const send = vi.fn();
    const run = async (method: Parameters<typeof vaultProposalHandler>[0], data?: unknown) => {
      send.mockClear();
      await vaultProposalHandler(method, async () => service)({ id: 1, data }, send);
      expect(send).toHaveBeenCalledTimes(1);
      return send.mock.calls[0][0].data as Record<string, unknown>;
    };
    expect(await run('GEROVAULT_PROPOSAL_LIST', { walletId: 1, vaultId: 'v' })).toEqual({ success: true, result: { room: { available: true }, proposals: [] } });
    expect(service.list).toHaveBeenCalledWith({ walletId: 1, vaultId: 'v' });
    expect(await run('GEROVAULT_PROPOSAL_PROPOSE', { walletId: 1 })).toEqual({ success: false, error: 'NO_ROOM', details: { reason: 'no_manifest' } });
    expect(await run('GEROVAULT_PROPOSAL_SIGN', { password: 'p' })).toEqual({ success: false, error: 'bundle-refused', detail: 'expired' });
    expect(await run('GEROVAULT_PROPOSAL_CANCEL')).toEqual({ success: false, error: 'SERVER' });
    expect(await run('GEROVAULT_PROPOSAL_REJECT', 'not an object')).toEqual({ success: false, error: 'throttled', retryAfterMs: 4000 });
  });

  it('hands a page\'s arguments to the service by name, and nothing else', async () => {
    const seen: Record<string, unknown> = {};
    const service = new Proxy({}, { get: (_t, name: string) => async (input: unknown) => { seen[name] = input; return null; } }) as unknown as ProposalService;
    const data = { walletId: 3, vaultId: 'v', proposalId: 'p', txId: 't', password: 'pw', reason: 'expired', bundle: { a: 1 }, memo: 'm', witnessFile: 'w', address: 'addr', label: 'Acme', sync: true, extra: 'ignored' };
    for (const method of VAULT_PROPOSAL_MESSAGES) await VAULT_PROPOSAL_ROUTES[method](service, data);
    expect(seen).toEqual({
      list: { walletId: 3, vaultId: 'v' },
      sync: { walletId: 3, vaultId: 'v' },
      get: { walletId: 3, vaultId: 'v', proposalId: 'p' },
      propose: { walletId: 3, vaultId: 'v', bundle: { a: 1 }, memo: 'm', witnessFile: 'w' },
      sign: { walletId: 3, vaultId: 'v', proposalId: 'p', txId: 't', password: 'pw', witnessFile: 'w' },
      addWitness: { walletId: 3, vaultId: 'v', proposalId: 'p', witnessFile: 'w' },
      reject: { walletId: 3, vaultId: 'v', proposalId: 'p', reason: 'expired' },
      cancel: { walletId: 3, vaultId: 'v', proposalId: 'p' },
      markSubmitted: { walletId: 3, vaultId: 'v', proposalId: 'p' },
      announceDRepKey: { walletId: 3, vaultId: 'v' },
      leave: { walletId: 3, vaultId: 'v' },
      activity: { walletId: 3, vaultId: 'v' },
      exportActivity: { walletId: 3, vaultId: 'v' },
      notes: { walletId: 3, vaultId: 'v' },
      addNote: { walletId: 3, vaultId: 'v', txId: 't' },
      addressBook: { walletId: 3, vaultId: 'v', sync: true },
      setAddressBookEntry: { walletId: 3, vaultId: 'v', address: 'addr', label: 'Acme' },
      removeAddressBookEntry: { walletId: 3, vaultId: 'v', address: 'addr' },
    });
  });

  it('has a route for every message, all extension-page-only and registered in the worker', () => {
    expect(Object.keys(VAULT_PROPOSAL_ROUTES).sort()).toEqual([...VAULT_PROPOSAL_MESSAGES].sort());
    for (const method of VAULT_PROPOSAL_MESSAGES) {
      expect(method.startsWith('GEROVAULT_PROPOSAL_')).toBe(true);
      expect(EXTENSION_PAGE_ONLY_METHODS.has(method)).toBe(true);
      // A content script (an http page's sender) is refused, even with the extension's own id.
      expect(isOptionsSenderAllowed(method, { id: 'ext', url: 'https://example.com/' } as chrome.runtime.MessageSender, { id: 'ext', root: 'chrome-extension://ext/' })).toBe(false);
    }
    const bg = readFileSync('src/chrome/background.ts', 'utf8');
    expect(bg).toContain('for (const method of VAULT_PROPOSAL_MESSAGES) app.addToOptions(method, vaultProposalHandler(method, vaultProposals));');
    expect(bg).not.toMatch(/addToWebpage\([^)]*GEROVAULT_PROPOSAL/);
    // The worker joins and reads the rooms on a start and on the notify alarm.
    expect(bg.match(/vaultProposalHooks\.resume\(\)/g)).toHaveLength(2);
  });
});
