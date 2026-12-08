// Vault rows of "Needs you" leave it once what they asked for was answered, and only then: a row
// whose answer is unknown, or whose lookup fails, stays where it is.
import { describe, expect, it, vi } from 'vitest';
import { createNotifyStore, memoryNotifyStorage, type NotifyInboxItem } from './notifyStore';
import { settleVaultInbox } from './vaultInboxSettle';

function row(e: string, t: string, x: Record<string, unknown>, needsYou = true, d = 'vault'): NotifyInboxItem {
  return { e, t, c: t, d, x, walletId: null, walletName: null, title: 'title', body: 'body', ts: 1, readAt: null, needsYou };
}

async function storeWith(rows: NotifyInboxItem[]) {
  const store = createNotifyStore(memoryNotifyStorage());
  for (const r of [...rows].reverse()) await store.addInbox(r);
  return store;
}

const needsYouOf = async (store: Awaited<ReturnType<typeof storeWith>>) =>
  Object.fromEntries((await store.getInbox()).map(i => [i.e, i.needsYou]));

describe('settling the vault rows of "Needs you"', () => {
  it('moves answered invitations and proposals out, and keeps the ones still waiting', async () => {
    const store = await storeWith([
      row('accepted', 'vault_invite', { setupId: 'a'.repeat(32), ref: 'ref-accepted' }),
      row('open', 'vault_invite', { setupId: 'b'.repeat(32), ref: 'ref-open' }),
      row('approved', 'vault_setup_state', { setupId: 'c'.repeat(32), ref: 'ref-approved' }),
      row('signed', 'vault_proposal', { vaultId: 'v1', proposalId: 'p-signed' }),
      row('to-sign', 'vault_proposal', { vaultId: 'v1', proposalId: 'p-open' }),
      row('drep', 'vault_proposal', { vaultId: 'v1', vaultTab: 'governance' }),
    ]);
    const invite = vi.fn(async (ref: unknown) => ref === 'ref-open');
    const proposal = vi.fn(async (_vaultId: unknown, proposalId: unknown, governance: boolean) => (governance ? false : proposalId === 'p-open'));
    expect(await settleVaultInbox(store, { invite, proposal })).toBe(4);
    expect(await needsYouOf(store)).toEqual({ accepted: false, open: true, approved: false, signed: false, 'to-sign': true, drep: false });
    expect(proposal).toHaveBeenCalledWith('v1', undefined, true);
  });

  it('keeps a row whose answer is unknown, or whose lookup failed', async () => {
    const store = await storeWith([
      row('unknown', 'vault_invite', { ref: 'ref-x' }),
      row('failed', 'vault_proposal', { vaultId: 'v2', proposalId: 'p' }),
      row('generic', 'vault_invite', {}),
    ]);
    const log = vi.fn();
    const settled = await settleVaultInbox(store, {
      invite: async () => null,
      proposal: async () => { throw new Error('store unreadable'); },
    }, log);
    expect(settled).toBe(0);
    expect(await needsYouOf(store)).toEqual({ unknown: true, failed: true, generic: true });
    expect(log).toHaveBeenCalled();
  });

  it('leaves every other row alone, read marks included', async () => {
    const store = await storeWith([
      row('security', 'security_alert', {}, true, 'wallet'),
      row('done', 'vault_invite', { ref: 'r' }, false),
    ]);
    const invite = vi.fn(async () => false);
    expect(await settleVaultInbox(store, { invite, proposal: async () => false })).toBe(0);
    expect(invite).not.toHaveBeenCalled();
    expect(await needsYouOf(store)).toEqual({ security: true, done: false });
  });
});
