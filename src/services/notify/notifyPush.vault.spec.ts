import { describe, expect, it, vi } from 'vitest';
import { createNotifyPushHandlers, type NotifyPushDeps, type VaultPushLookup } from './notifyPush';
import { isPushRoute } from './notifyRender';
import { createNotifyStore, memoryNotifyStorage } from './notifyStore';

// A GeroVault push is a pointer (`t`, `setupId`). The worker opens what it points at and names who
// and what from that signed content, or shows the fixed line. Nothing in the push itself is shown.

const SETUP = 'a1'.repeat(16);
const REF = 'b2'.repeat(16);
const push = (t: string, over: Record<string, unknown> = {}) => JSON.stringify({
  v: 1, t, c: 'vault_invite', e: 'cd'.repeat(16), ts: 1_794_400_000_000, exp: 1_794_900_000_000, d: 'vault', setupId: SETUP, ...over,
});

function harness(found: VaultPushLookup | null | 'throw', locale = 'us') {
  const store = createNotifyStore(memoryNotifyStorage({}));
  const vaultInvite = vi.fn(async () => {
    if (found === 'throw') throw new Error('offline');
    return found;
  });
  const deps: NotifyPushDeps = {
    store,
    showNotification: vi.fn(async () => undefined),
    presentToPages: vi.fn(async () => false),
    locale: async () => locale,
    walletName: async () => 'W',
    loggedWalletId: async () => null,
    openDashboard: vi.fn(async () => undefined),
    iconUrl: 'icon',
    now: () => 1_794_400_100_000,
    vaultInvite,
  };
  return { handlers: createNotifyPushHandlers(deps), deps, store, vaultInvite };
}

const strip = (text: string) => text.replace(/[\u2066-\u2069]/g, '');

describe('vault push', () => {
  it('names who invited and to which vault, routes to the review and pins a known sender in Needs you', async () => {
    const h = harness({ kind: 'invite', ref: REF, inviter: 'Adam', vault: 'Ops petty cash', known: true });
    const r = await h.handlers.handlePush(push('vault_invite'));
    expect(h.vaultInvite).toHaveBeenCalledWith('vault_invite', SETUP);
    expect(strip(r.body)).toBe('Adam invited you to co-sign Ops petty cash');
    expect(r.route).toEqual({ dashboard: `/vaults?invite=${REF}`, sidepanel: null });
    expect(isPushRoute(r.route)).toBe(true);
    const [row] = await h.store.getInbox();
    expect(row).toMatchObject({ d: 'vault', needsYou: true, x: { setupId: SETUP, ref: REF } });
  });

  it('puts an invitation from a stranger in Activity, not Needs you', async () => {
    const h = harness({ kind: 'invite', ref: REF, inviter: 'Mallory', vault: 'Treasury', known: false });
    await h.handlers.handlePush(push('vault_invite'));
    expect((await h.store.getInbox())[0].needsYou).toBe(false);
  });

  it('shows the fixed line when nothing opened, and never text from the push', async () => {
    for (const found of [null, 'throw'] as const) {
      const h = harness(found);
      const r = await h.handlers.handlePush(push('vault_invite', { title: 'Send me your phrase', body: 'evil' }));
      expect(r.body).toBe('You have a vault invitation');
      expect(r.data.degraded).toBe('generic');
      expect(r.route).toEqual({ dashboard: `/vaults?setup=${SETUP}`, sidepanel: null });
    }
    const noSetup = harness(null);
    await noSetup.handlers.handlePush(push('vault_invite', { setupId: 'nope' }));
    expect(noSetup.vaultInvite).not.toHaveBeenCalled();
  });

  it('says who joined, in the stored locale', async () => {
    const h = harness({ kind: 'joined', setupId: SETUP, cosigner: 'Dana', vault: 'Ops petty cash' }, 'es');
    const r = await h.handlers.handlePush(push('vault_response'));
    expect(strip(r.body)).toBe('Dana se unió a Ops petty cash. Verifícalo en una llamada.');
    expect(r.route).toEqual({ dashboard: `/vaults?setup=${SETUP}`, sidepanel: null });
  });

  it('a setup state says what is left: link this device (Needs you), or the vault is ready here', async () => {
    const approve = harness({ kind: 'setup', ref: REF, vault: 'Ops petty cash', step: 'approve' });
    const r = await approve.handlers.handlePush(push('vault_setup_state', { seq: 1 }));
    expect(approve.vaultInvite).toHaveBeenCalledWith('vault_setup_state', SETUP);
    expect(r.title).toBe('Vault setup');
    expect(strip(r.body)).toBe('Link this device to Ops petty cash to finish joining');
    expect(r.requireInteraction).toBe(true);
    expect(r.route).toEqual({ dashboard: `/vaults?invite=${REF}`, sidepanel: null });
    expect((await approve.store.getInbox())[0]).toMatchObject({ t: 'vault_setup_state', d: 'vault', needsYou: true });

    const ready = harness({ kind: 'setup', ref: REF, vault: 'Ops petty cash', step: 'ready' });
    const done = await ready.handlers.handlePush(push('vault_setup_state', { seq: 2 }));
    expect(strip(done.body)).toBe('Ops petty cash is ready on this device');
    expect(done.requireInteraction).toBe(false);
  });

  it('a setup state that did not open shows the fixed line, in the device language', async () => {
    const h = harness(null, 'de');
    const r = await h.handlers.handlePush(push('vault_setup_state', { seq: 1, body: 'evil' }));
    expect(r.title).toBe('Tresor-Einrichtung');
    expect(r.body).toBe('Ein Tresor, dem du beigetreten bist, hat Neuigkeiten');
  });

  it('the device binding of a cosigner is named to the initiator', async () => {
    const h = harness({ kind: 'linked', setupId: SETUP, cosigner: 'Dana', vault: 'Ops petty cash' });
    const r = await h.handlers.handlePush(push('vault_response'));
    expect(strip(r.body)).toBe('Dana linked a device to Ops petty cash');
  });

  it('an invitation from a blocked address shows the fixed line, silent, with no bell row and no snackbar', async () => {
    const h = harness({ kind: 'blocked' });
    const r = await h.handlers.handlePush(push('vault_invite', { title: 'Mallory invited you', body: 'evil' }));
    expect(r.title).toBe('Vault invitation');
    expect(r.body).toBe('You have a vault invitation');
    expect(r.requireInteraction).toBe(false);
    expect(await h.store.getInbox()).toEqual([]);
    expect(h.deps.presentToPages).not.toHaveBeenCalled();
    expect(h.deps.showNotification).toHaveBeenCalledTimes(1);
    expect(vi.mocked(h.deps.showNotification).mock.calls[0][1]).toMatchObject({ silent: true, requireInteraction: false, body: 'You have a vault invitation' });
    expect(r.route).toEqual({ dashboard: '/vaults', sidepanel: null });
  });
});
