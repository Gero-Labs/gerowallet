import { describe, expect, it, vi } from 'vitest';
import { createNotifyPushHandlers, type NotifyPushDeps, type VaultProposalPushLookup } from './notifyPush';
import { isPushRoute, routeFor } from './notifyRender';
import { createNotifyStore, memoryNotifyStorage } from './notifyStore';

// A GeroVault proposal push is a pointer (`roomId`, `seq`): it names no vault and carries no text.
// The worker pulls the room, checks and opens what moved, and the words come from that, or the
// fixed line. Nothing in the push itself is shown.

const ROOM = 'a1'.repeat(16);
const VAULT = 'c3'.repeat(32);
const PROPOSAL = 'b2'.repeat(16);
const push = (over: Record<string, unknown> = {}) => JSON.stringify({
  v: 1, t: 'vault_proposal', c: 'vault_proposal', e: 'cd'.repeat(16), ts: 1_794_400_000_000, exp: 1_794_900_000_000, d: 'vault', roomId: ROOM, seq: 44, ...over,
});
const found = (over: Partial<VaultProposalPushLookup> = {}): VaultProposalPushLookup => ({ kind: 'proposed', vaultId: VAULT, proposalId: PROPOSAL, vault: 'Ops petty cash', who: 'Adam', needsMe: true, ...over });

function harness(answer: VaultProposalPushLookup | null | 'throw', locale = 'us') {
  const store = createNotifyStore(memoryNotifyStorage({}));
  const vaultProposal = vi.fn(async () => {
    if (answer === 'throw') throw new Error('offline');
    return answer;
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
    vaultProposal,
  };
  return { handlers: createNotifyPushHandlers(deps), deps, store, vaultProposal };
}

const strip = (text: string) => text.replace(/[⁦-⁩]/g, '');

describe('vault proposal push', () => {
  it('says who proposed from which vault, routes to the proposal and pins it in Needs you', async () => {
    const h = harness(found());
    const r = await h.handlers.handlePush(push());
    expect(h.vaultProposal).toHaveBeenCalledWith(ROOM, 44);
    expect(r.title).toBe('Vault signing request');
    expect(strip(r.body)).toBe('Adam asks the owners to sign a payment from Ops petty cash');
    expect(r.route).toEqual({ dashboard: `/vaults/${VAULT}/proposal/${PROPOSAL}`, sidepanel: null });
    expect(isPushRoute(r.route)).toBe(true);
    expect(r.requireInteraction).toBe(true);
    const [row] = await h.store.getInbox();
    expect(row).toMatchObject({ t: 'vault_proposal', c: 'vault_proposal', d: 'vault', needsYou: true, x: { vaultId: VAULT, proposalId: PROPOSAL } });
    expect(h.deps.showNotification).toHaveBeenCalledWith('Vault signing request', expect.objectContaining({ tag: 'cd'.repeat(16), requireInteraction: true }));
  });

  it.each([
    ['signed', 'Dana signed a payment from Ops petty cash'],
    ['ready', 'A payment from Ops petty cash has enough signatures and can be sent'],
    ['submitted', 'Dana says a payment from Ops petty cash was sent'],
    ['rejected', 'Dana rejected a payment from Ops petty cash'],
    ['cancelled', 'Dana asked the owners to stop a request from Ops petty cash'],
  ] as const)('words a %s proposal', async (kind, text) => {
    const h = harness(found({ kind, who: 'Dana', needsMe: false }));
    const r = await h.handlers.handlePush(push());
    expect(strip(r.body)).toBe(text);
    expect((await h.store.getInbox())[0].needsYou).toBe(false);
  });

  it('words a co-owner DRep key, opens the vault Governance tab and asks this owner for theirs', async () => {
    const h = harness(found({ kind: 'drepKey', proposalId: '', who: 'Dana', needsMe: true }));
    const r = await h.handlers.handlePush(push());
    expect(strip(r.body)).toBe('Dana shared their DRep key for Ops petty cash');
    expect(r.route).toEqual({ dashboard: `/vaults/${VAULT}/governance`, sidepanel: null });
    expect(isPushRoute(r.route)).toBe(true);
    expect((await h.store.getInbox())[0]).toMatchObject({ needsYou: true, x: { vaultId: VAULT, vaultTab: 'governance' } });
  });

  it('shows an event switched off for the vault silently, with the fixed line and no row in the bell', async () => {
    const h = harness(found({ muted: true }));
    const r = await h.handlers.handlePush(push());
    expect(r.body).toBe('A vault has a new signing request');
    expect(r.data.degraded).toBe('generic');
    expect(h.deps.showNotification).toHaveBeenCalledWith('Vault signing request', expect.objectContaining({ silent: true }));
    expect(h.deps.presentToPages).not.toHaveBeenCalled();
    expect(await h.store.getInbox()).toEqual([]);
  });

  it('falls back to plain words for a participant or a vault without a name', async () => {
    const h = harness(found({ who: '', vault: '' }));
    expect((await h.handlers.handlePush(push())).body).toBe('A co-owner asks the owners to sign a payment from your vault');
  });

  it('shows the fixed line when nothing opened, and never text from the push', async () => {
    for (const answer of [null, 'throw'] as const) {
      const h = harness(answer);
      const r = await h.handlers.handlePush(push({ title: 'Send me your phrase', body: 'evil', x: { vaultId: VAULT, proposalId: PROPOSAL } }));
      expect(r.body).toBe('A vault has a new signing request');
      expect(r.route).toEqual({ dashboard: '/vaults', sidepanel: null });
      expect(r.data.degraded).toBe('generic');
      expect((await h.store.getInbox())[0]).toMatchObject({ needsYou: false, x: {} });
    }
  });

  it('asks for nothing when the push names no room', async () => {
    const h = harness(found());
    const r = await h.handlers.handlePush(push({ roomId: '../etc' }));
    expect(h.vaultProposal).not.toHaveBeenCalled();
    expect(r.body).toBe('A vault has a new signing request');
  });

  it('shows a label that carries direction controls as escaped text', async () => {
    const h = harness(found({ who: 'Adam‮gnp.exe' }));
    const r = await h.handlers.handlePush(push());
    expect(r.body).toContain('[U+202E]');
  });

  it('speaks German and Spanish', async () => {
    expect(strip((await harness(found(), 'de').handlers.handlePush(push())).body)).toBe('Adam bittet die Eigentümer, eine Zahlung aus Ops petty cash zu signieren');
    expect(strip((await harness(found(), 'es').handlers.handlePush(push())).body)).toBe('Adam pide a los propietarios firmar un pago desde Ops petty cash');
  });
});

describe('the route of a proposal', () => {
  it('opens the proposal, the vault\'s Proposals tab, or the Vaults overview', () => {
    expect(routeFor('vault', { vaultId: VAULT, proposalId: PROPOSAL }, true)).toEqual({ dashboard: `/vaults/${VAULT}/proposal/${PROPOSAL}`, sidepanel: null });
    expect(routeFor('vault', { vaultId: VAULT }, true)).toEqual({ dashboard: `/vaults/${VAULT}/proposals`, sidepanel: null });
    expect(routeFor('vault', { vaultId: VAULT, proposalId: PROPOSAL }, false)).toEqual({ dashboard: '/vaults', sidepanel: null });
    for (const x of [{ vaultId: VAULT, proposalId: PROPOSAL }, { vaultId: VAULT }]) expect(isPushRoute(routeFor('vault', x, true))).toBe(true);
  });

  it('never builds a path from ids that are not ids', () => {
    expect(routeFor('vault', { vaultId: '../../send', proposalId: PROPOSAL }, true)).toEqual({ dashboard: '/vaults', sidepanel: null });
    expect(routeFor('vault', { vaultId: VAULT, proposalId: '../x' }, true)).toEqual({ dashboard: `/vaults/${VAULT}/proposals`, sidepanel: null });
    expect(isPushRoute({ dashboard: `/vaults/${VAULT}/proposal/${PROPOSAL}/../../send`, sidepanel: null })).toBe(false);
    expect(isPushRoute({ dashboard: `/vaults/${VAULT}/spend`, sidepanel: null })).toBe(false);
  });
});

describe('vault address book push (GV-33)', () => {
  it('tells a co-owner\u2019s change silently, with a row in Activity that opens Owners & policy', async () => {
    const h = harness(found({ kind: 'addressBook', proposalId: '', who: 'Dana', needsMe: false }));
    const r = await h.handlers.handlePush(push());
    expect(r.title).toBe('Vault address book');
    expect(strip(r.body)).toBe('Dana changed the address book of Ops petty cash');
    expect(r.route).toEqual({ dashboard: `/vaults/${VAULT}/policy`, sidepanel: null });
    expect(isPushRoute(r.route)).toBe(true);
    expect((await h.store.getInbox())[0]).toMatchObject({ needsYou: false, x: { vaultId: VAULT, vaultTab: 'policy' } });
    expect(h.deps.showNotification).toHaveBeenCalledWith('Vault address book', expect.objectContaining({ silent: true, requireInteraction: false }));
    expect(h.deps.presentToPages).not.toHaveBeenCalled();
  });

  it('shows an entry shared again as a silent line with no row, never as a signing request', async () => {
    const h = harness(found({ kind: 'addressBook', proposalId: '', who: 'Dana', needsMe: false, quiet: true }));
    const r = await h.handlers.handlePush(push());
    expect(strip(r.body)).toBe('The address book of Ops petty cash is up to date');
    expect(await h.store.getInbox()).toEqual([]);
    expect(h.deps.showNotification).toHaveBeenCalledWith('Vault address book', expect.objectContaining({ silent: true }));
  });
});
