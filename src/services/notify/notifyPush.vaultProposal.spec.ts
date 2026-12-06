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

function harness(answer: VaultProposalPushLookup | null | 'throw', locale = 'us', roomVault: string | null = null) {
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
    vaultOfRoom: vi.fn(async (roomId: string) => (roomId === ROOM ? roomVault : null)),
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

  it('words a co-owner’s comment on a transaction and opens the vault’s History, asking nothing (GV-114)', async () => {
    const h = harness(found({ kind: 'note', proposalId: '', who: 'Dana', needsMe: false }));
    const r = await h.handlers.handlePush(push());
    expect(strip(r.body)).toBe('Dana added a comment to a transaction of Ops petty cash');
    expect(r.route).toEqual({ dashboard: `/vaults/${VAULT}/history`, sidepanel: null });
    expect((await h.store.getInbox())[0]).toMatchObject({ needsYou: false, x: { vaultId: VAULT, vaultTab: 'history' } });
  });

  it('names a proposer device with its role, never as a co-owner (GV-111)', async () => {
    const h = harness(found({ who: 'Bookkeeper', byProposer: true }));
    expect(strip((await h.handlers.handlePush(push())).body)).toBe('Bookkeeper (proposer) asks the owners to sign a payment from Ops petty cash');
    const de = harness(found({ who: 'Bookkeeper', byProposer: true }), 'de');
    expect(strip((await de.handlers.handlePush(push())).body)).toContain('Bookkeeper (Antragsteller)');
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

  it('leads to the vault of a room this device holds when nothing new opened', async () => {
    const h = harness(null, 'us', VAULT);
    const r = await h.handlers.handlePush(push({ x: { vaultId: 'ff'.repeat(32), proposalId: PROPOSAL } }));
    expect(r.body).toBe('A vault has a new signing request');
    expect(r.route).toEqual({ dashboard: `/vaults/${VAULT}/proposals`, sidepanel: null });
    expect(isPushRoute(r.route)).toBe(true);
    expect((await h.store.getInbox())[0]).toMatchObject({ needsYou: false, x: { vaultId: VAULT } });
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

describe('vault request reminders and the last signature (GV-30)', () => {
  const reminder = { kind: 'waiting' as const, vaultId: VAULT, proposalId: PROPOSAL, vault: 'Ops petty cash', who: 'Adam' };

  it('says a co-owner\u2019s signature leaves this owner\u2019s as the last one, and offers Sign in the bell', async () => {
    const h = harness(found({ kind: 'signed', who: 'Dana', needsMe: true, need: 'sign', completes: true }));
    const r = await h.handlers.handlePush(push());
    expect(strip(r.body)).toBe('Dana signed a payment from Ops petty cash. Your signature completes it');
    expect((await h.store.getInbox())[0]).toMatchObject({ needsYou: true, x: { vaultId: VAULT, proposalId: PROPOSAL, need: 'sign' } });
  });

  it('leaves `need` off a row that asks nothing of this owner', async () => {
    const h = harness(found({ kind: 'signed', who: 'Dana', needsMe: false, need: 'sign' }));
    await h.handlers.handlePush(push());
    expect((await h.store.getInbox())[0].x).toEqual({ vaultId: VAULT, proposalId: PROPOSAL });
  });

  it('shows a reminder as a Needs you row that opens the request, the snackbar first', async () => {
    const h = harness(null);
    (h.deps.presentToPages as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    await h.handlers.showVaultReminder(reminder);
    const [row] = await h.store.getInbox();
    expect(row).toMatchObject({ e: `vault_reminder:${PROPOSAL}`, t: 'vault_reminder', c: 'vault_proposal', d: 'vault', needsYou: true, title: 'Your signature is still needed', x: { vaultId: VAULT, proposalId: PROPOSAL, need: 'sign' } });
    expect(strip(row.body)).toBe('Adam is still waiting for your signature on a payment from Ops petty cash');
    expect(h.deps.presentToPages).toHaveBeenCalledWith(expect.objectContaining({ route: { dashboard: `/vaults/${VAULT}/proposal/${PROPOSAL}`, sidepanel: null } }));
    expect(h.deps.showNotification).not.toHaveBeenCalled();
  });

  it('raises a system notification for a reminder only where this browser has notifications on', async () => {
    const off = harness(null);
    await off.handlers.showVaultReminder({ ...reminder, kind: 'expiring' });
    expect(off.deps.showNotification).not.toHaveBeenCalled();
    expect(strip((await off.store.getInbox())[0].body)).toBe('A payment from Ops petty cash expires in under 2 hours and still needs your signature');

    const on = harness(null, 'de');
    await on.store.updateDevice({ browserEnabled: true });
    await on.handlers.showVaultReminder({ ...reminder, vault: '', who: '' });
    expect(on.deps.showNotification).toHaveBeenCalledWith('Deine Signatur fehlt noch', expect.objectContaining({ tag: `vault_reminder:${PROPOSAL}`, data: expect.objectContaining({ d: 'vault', x: { vaultId: VAULT, proposalId: PROPOSAL, need: 'sign' } }) }));
    expect(strip((await on.store.getInbox())[0].body)).toBe('Ein Miteigentümer wartet noch auf deine Signatur für eine Zahlung aus deinem Tresor');
  });

  it('names a proposer device as a proposer in a reminder, never as a co-owner (GV-111)', async () => {
    const h = harness(null);
    await h.handlers.showVaultReminder({ ...reminder, who: 'Bookkeeper', byProposer: true });
    expect(strip((await h.store.getInbox())[0].body)).toBe('Bookkeeper (proposer) is still waiting for your signature on a payment from Ops petty cash');
  });

  it('carries no amount, address or memo in what it shows (only the two labels)', async () => {
    const h = harness(null);
    await h.store.updateDevice({ browserEnabled: true });
    await h.handlers.showVaultReminder(reminder);
    const [row] = await h.store.getInbox();
    expect(Object.keys(row.x ?? {}).sort()).toEqual(['need', 'proposalId', 'vaultId']);
    expect(row.title).toBe('Your signature is still needed');
    expect(strip(row.body)).toBe('Adam is still waiting for your signature on a payment from Ops petty cash');
    const [, options] = (h.deps.showNotification as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { body: string; data: Record<string, unknown> }];
    expect(strip(options.body)).toBe(strip(row.body));
    expect(options.data).toEqual({ v: 1, t: 'vault_reminder', c: 'vault_proposal', w: '', e: `vault_reminder:${PROPOSAL}`, d: 'vault', x: { vaultId: VAULT, proposalId: PROPOSAL, need: 'sign' }, walletId: null, degraded: 'none' });
  });

  it('settles the bell after a vault push added its row, so an older row of a closed request leaves Needs you', async () => {
    const h = harness(found({ kind: 'cancelled', who: 'Adam', needsMe: false }));
    const settled: number[] = [];
    h.deps.settleVaultRows = vi.fn(async () => { settled.push((await h.store.getInbox()).length); });
    const handlers = createNotifyPushHandlers(h.deps);
    await handlers.handlePush(push());
    // Called once, after the push's own row was added.
    expect(settled).toEqual([1]);
  });

  it('shows every reminder not switched off, one failing does not stop the next, and settles after', async () => {
    const h = harness(null);
    const settle = vi.fn(async () => undefined);
    h.deps.settleVaultRows = settle;
    let calls = 0;
    const present = h.deps.presentToPages as ReturnType<typeof vi.fn>;
    present.mockImplementation(async () => { calls++; if (calls === 1) throw new Error('page gone'); return true; });
    h.deps.store = { ...h.store, addInbox: vi.fn(async (item) => { if (item.e === `vault_reminder:${'01'.repeat(16)}`) throw new Error('disk'); await h.store.addInbox(item); }) };
    const handlers = createNotifyPushHandlers(h.deps);
    await handlers.showVaultReminders([
      { ...reminder, proposalId: '01'.repeat(16) },
      { ...reminder, proposalId: '02'.repeat(16), muted: true },
      { ...reminder, proposalId: '03'.repeat(16) },
    ]);
    expect((await h.store.getInbox()).map(i => i.e)).toEqual([`vault_reminder:${'03'.repeat(16)}`]);
    expect(settle).toHaveBeenCalledTimes(1);
  });
});
