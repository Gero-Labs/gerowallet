// GV-153 screens, part 3a: the create step's viewers and proposers card, the invitee's dialog for a
// role invitation (review, join with no key, the number), and the cosigner's choice of proposers to
// admit. Every proposer stays unadmitted until the owner ticks it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import KeylessInvitesCard from './KeylessInvitesCard.vue';
import KeylessInviteDialog from './KeylessInviteDialog.vue';
import KeylessQrDialog from './KeylessQrDialog.vue';
import JoinedVerifyDialog from './JoinedVerifyDialog.vue';
import type { ReceivedView, SetupViewModel } from './inviteClient';

enableAutoUnmount(afterEach);

const $t = (k: string, p?: Record<string, unknown>) => (p ? `${k} ${JSON.stringify(p)}` : k);
const global = () => ({ plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } });
const q = (sel: string) => document.querySelector(sel) as HTMLElement | null;

function setup(extra: Partial<SetupViewModel> = {}): SetupViewModel {
  return {
    setupId: 'a1'.repeat(16), walletId: 7, network: 'preprod', name: 'Ops treasury', owners: 3, threshold: 2, ownIndex: 1, ownLabel: 'Adam',
    ownPayment: 'aa', ownStake: 'bb', createdAt: 1, expiresAt: Date.now() + 86_400_000, state: 'open', signerReady: true, slots: [], links: [], refused: 0,
    keyless: [
      { role: 'viewer', label: 'Accountant', deviceId: 'd1'.repeat(16), status: 'joined', admittedBy: 0, joinedAt: 1 },
      { role: 'proposer', label: 'Bookkeeper', deviceId: 'd2'.repeat(16), status: 'joined', admittedBy: 0, joinedAt: 2 },
    ],
    ...extra,
  } as SetupViewModel;
}

describe('the viewers and proposers card (create)', () => {
  it('says what each role may do, lists who joined, and offers a QR, a link and removal before the round', async () => {
    const makeLink = vi.fn(async () => ({ url: 'https://gerowallet.io/vault-invite#gvi1x', payload: 'gvi1x', expiresAt: Date.now() + 1000, joinTokenHash: 'ee'.repeat(32), setup: setup() }));
    const clipboard = { writeText: vi.fn(async () => undefined) };
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
    const w = mount(KeylessInvitesCard, { props: { setup: setup(), busy: false, makeLink, now: Date.now() }, global: global(), attachTo: document.body });
    // Lines built in the script come through the real translations.
    expect(w.text()).toContain('Never see what a request contains, and never sign');
    expect(w.text()).toContain('gerovault.keyless.enforced');
    expect(q('[data-test="keyless-joiner-' + 'd1'.repeat(16) + '"]')?.textContent).toContain('Accountant');
    (q('[data-test="keyless-qr-proposer"]') as HTMLButtonElement).click();
    expect(w.emitted('show-qr')?.[0]).toEqual(['proposer']);
    (q('[data-test="keyless-link-viewer"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(makeLink).toHaveBeenCalledWith('link', 'viewer');
    expect(clipboard.writeText).toHaveBeenCalledWith('https://gerowallet.io/vault-invite#gvi1x');
    (document.querySelectorAll('[data-test="keyless-remove"]')[1] as HTMLButtonElement).click();
    expect(w.emitted('remove')?.[0]).toEqual(['d2'.repeat(16)]);
  });

  it('once the round started: no invite or remove, and finish-now while it waits', async () => {
    const started = setup({ relay: { status: 'bindings', waiting: [], unsent: [], keylessWaiting: 1, keylessUntil: Date.now() + 3_600_000 } });
    const w = mount(KeylessInvitesCard, { props: { setup: started, busy: false, makeLink: async () => null, now: Date.now() }, global: global(), attachTo: document.body });
    expect(q('[data-test="keyless-qr-viewer"]')).toBeNull();
    expect(q('[data-test="keyless-remove"]')).toBeNull();
    // Leaving them out is for good: it is asked once more.
    (q('[data-test="keyless-finish-now"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(w.emitted('finish-now')).toBeUndefined();
    (q('[data-test="keyless-finish-confirm"]') as HTMLButtonElement).click();
    expect(w.emitted('finish-now')).toHaveLength(1);
  });

  it('lets the initiator admit each joiner, and says when a link could not be copied', async () => {
    const makeLink = vi.fn(async () => ({ url: 'https://gerowallet.io/vault-invite#gvi1y', payload: 'gvi1y', expiresAt: Date.now() + 1000, joinTokenHash: 'ee'.repeat(32), setup: setup() }));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => { throw new Error('not focused'); }) }, configurable: true });
    const w = mount(KeylessInvitesCard, { props: { setup: setup(), busy: false, makeLink, now: Date.now() }, global: global(), attachTo: document.body });
    (document.querySelector(`[data-test="keyless-admit-${'d2'.repeat(16)}"] input`) as HTMLInputElement).click();
    await flushPromises();
    expect(w.emitted('admit')?.[0]).toEqual(['d2'.repeat(16), true]);
    (q('[data-test="keyless-link-proposer"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(q('[data-test="keyless-link-failed-proposer"]')).not.toBeNull();
    expect(q('[data-test="keyless-link-copied-proposer"]')).toBeNull();
  });
});

function roleInvite(extra: Partial<ReceivedView> = {}): ReceivedView {
  return {
    ref: 'l' + 'b2'.repeat(32), source: 'link', setupId: 'a1'.repeat(16), network: 'preprod', state: 'open', known: true, receivedAt: 1,
    expiresAt: Date.now() + 86_400_000, revokedByInviter: false, digest: 'cd'.repeat(32), vault: { name: 'Ops treasury', threshold: 2, owners: 3 },
    inviter: { label: 'Adam', credential: '11'.repeat(28), payment: '22'.repeat(32), stake: '33'.repeat(32) }, participants: [], wallets: [],
    role: 'proposer',
    ...extra,
  } as ReceivedView;
}

describe('the invitee’s dialog for a viewer or proposer invitation', () => {
  it('says what the device will and will not do, and joins with no key', async () => {
    const joined = roleInvite({ state: 'accepted', keylessJoin: { walletId: 7, role: 'proposer', label: 'Me', acceptedAt: 1, status: 'waiting' } });
    const client = { joinKeyless: vi.fn(async () => joined), decline: vi.fn(), keylessNumber: vi.fn(), confirmKeylessNumber: vi.fn() };
    const w = mount(KeylessInviteDialog, { props: { isOpen: true, invite: roleInvite(), walletId: 7, client }, global: global(), attachTo: document.body });
    await flushPromises();
    expect(document.body.textContent).toContain('See the owners’ own requests or their notes'.replace('’', "'"));
    expect(document.body.textContent).toContain('gerovault.keyless.review.noKey');
    (q('[data-test="keyless-join"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(client.joinKeyless).toHaveBeenCalledWith({ ref: roleInvite().ref, walletId: 7 });
    expect(w.emitted('changed')?.[0]).toEqual([joined]);
  });

  it('reads the number once the vault is here, and records that it matches', async () => {
    const done = roleInvite({ state: 'completed', keylessJoin: { walletId: 7, role: 'viewer', label: 'Me', acceptedAt: 1, status: 'done', vaultId: 'ef'.repeat(32) } });
    const client = {
      joinKeyless: vi.fn(),
      decline: vi.fn(),
      keylessNumber: vi.fn(async () => ({ groups: ['12345', '67890'], digest: 'aa', verified: false })),
      confirmKeylessNumber: vi.fn(async () => ({ verified: true })),
    };
    mount(KeylessInviteDialog, { props: { isOpen: true, invite: done, walletId: 7, client }, global: global(), attachTo: document.body });
    await flushPromises();
    expect(client.keylessNumber).toHaveBeenCalledWith(7, 'ef'.repeat(32));
    expect(q('[data-test="keyless-number"]')?.textContent).toContain('12345 67890');
    (q('[data-test="keyless-number-matches"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(client.confirmKeylessNumber).toHaveBeenCalledWith(7, 'ef'.repeat(32));
    expect(q('[data-test="keyless-verified"]')).not.toBeNull();
  });
});

describe('the one-time QR for a viewer or proposer', () => {
  it('asks again only on Retry after a failure, and withdraws an open code on close', async () => {
    vi.useFakeTimers();
    const makeLink = vi.fn(async () => null);
    const withdraw = vi.fn(async () => undefined);
    const w = mount(KeylessQrDialog, { props: { isOpen: true, role: 'viewer', makeLink, problemOf: () => 'NETWORK', setup: setup(), withdraw }, global: global(), attachTo: document.body });
    await flushPromises();
    expect(makeLink).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(makeLink).toHaveBeenCalledTimes(1);
    const answer = { url: 'u', payload: 'gvi1z', expiresAt: Date.now() + 600_000, joinTokenHash: 'f0'.repeat(32), setup: setup() };
    makeLink.mockResolvedValueOnce(answer as never);
    (q('[data-test="keyless-qr-retry"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(makeLink).toHaveBeenCalledTimes(2);
    await w.setProps({ setup: setup({ links: [{ joinTokenHash: 'f0'.repeat(32), kind: 'qr', expiresAt: answer.expiresAt, state: 'open' }] }) });
    (q('[data-test="keyless-qr-done"]') as HTMLButtonElement).click();
    expect(withdraw).toHaveBeenCalledWith('f0'.repeat(32));
    vi.useRealTimers();
  });
});

describe('the invitee’s dialog, every state', () => {
  const client = () => ({ joinKeyless: vi.fn(), decline: vi.fn(async () => roleInvite({ state: 'declined' })), keylessNumber: vi.fn(), confirmKeylessNumber: vi.fn() });
  it('cannot join without a wallet of the network, and declines', async () => {
    const c = client();
    const w = mount(KeylessInviteDialog, { props: { isOpen: true, invite: roleInvite(), walletId: null, client: c }, global: global(), attachTo: document.body });
    await flushPromises();
    expect(q('[data-test="keyless-no-wallet"]')).not.toBeNull();
    expect((q('[data-test="keyless-join"]') as HTMLButtonElement).disabled).toBe(true);
    (q('[data-test="keyless-decline"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(c.decline).toHaveBeenCalledWith(roleInvite().ref);
    expect(w.emitted('close')).toHaveLength(1);
  });

  it('says it was left out, and that a cancelled setup is over', async () => {
    const left = roleInvite({ state: 'completed', keylessJoin: { walletId: 7, role: 'proposer', label: 'Me', acceptedAt: 1, status: 'leftOut' } });
    const w = mount(KeylessInviteDialog, { props: { isOpen: true, invite: left, walletId: 7, client: client() }, global: global(), attachTo: document.body });
    await flushPromises();
    expect(q('[data-test="keyless-status"]')?.textContent).toContain('gerovault.keyless.join.leftOut');
    w.unmount();
    const cancelled = roleInvite({ state: 'cancelled', revokedByInviter: true, keylessJoin: { walletId: 7, role: 'proposer', label: 'Me', acceptedAt: 1, status: 'waiting' } });
    mount(KeylessInviteDialog, { props: { isOpen: true, invite: cancelled, walletId: 7, client: client() }, global: global(), attachTo: document.body });
    await flushPromises();
    expect(q('[data-test="keyless-ended"]')?.textContent).toContain('gerovault.keyless.review.cancelled');
    expect(q('[data-test="keyless-status"]')).toBeNull();
  });
});

describe('the cosigner’s approval of a round with proposers', () => {
  it('two owners: asks only who to admit, with no credential', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/vaults', name: 'gerovault', component: { render: () => null } }] });
    const view = {
      ...roleInvite({ state: 'accepted', role: undefined, vault: { name: 'Ops treasury', threshold: 2, owners: 2 } }),
      join: { walletId: 7, ownIndex: 4, label: 'Me', payment: 'aa', stake: 'bb', acceptedAt: 1, verified: false, link: 'needsApproval', proposersToAdmit: [{ deviceId: 'd2'.repeat(16), label: 'Bookkeeper' }] },
    } as ReceivedView;
    const admitProposers = vi.fn(async () => view);
    const linkDevice = vi.fn();
    mount(JoinedVerifyDialog, {
      props: { isOpen: true, invite: view, keySource: 'password', unlockAccountKey: async () => { throw new Error('unused'); }, store: {} as never, client: { markJoined: async () => null, linkDevice, admitProposers } } as never,
      global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } },
      attachTo: document.body,
    });
    await flushPromises();
    expect(q('[data-test="joined-link-password"]')).toBeNull();
    (document.querySelector(`[data-test="joined-admit-${'d2'.repeat(16)}"] input`) as HTMLInputElement).click();
    await flushPromises();
    (q('[data-test="joined-admit-send"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(admitProposers).toHaveBeenCalledWith(view.ref, ['d2'.repeat(16)]);
    expect(linkDevice).not.toHaveBeenCalled();
  });

  it('admits nobody unless the owner ticks them', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/vaults', name: 'gerovault', component: { render: () => null } }] });
    const view = {
      ...roleInvite({ state: 'accepted', role: undefined }),
      join: { walletId: 7, ownIndex: 4, label: 'Me', payment: 'aa', stake: 'bb', acceptedAt: 1, verified: false, link: 'needsApproval', proposersToAdmit: [{ deviceId: 'd2'.repeat(16), label: 'Bookkeeper' }] },
    } as ReceivedView;
    const linkDevice = vi.fn(async () => view);
    const mountIt = () => mount(JoinedVerifyDialog, {
      props: { isOpen: true, invite: view, keySource: 'password', unlockAccountKey: async () => { throw new Error('unused'); }, store: {} as never, client: { markJoined: async () => null, linkDevice }, auth: async () => ({ password: 'pw' }) } as never,
      global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } },
      attachTo: document.body,
    });
    const w = mountIt();
    await flushPromises();
    expect(q('[data-test="joined-admit"]')?.textContent).toContain('Bookkeeper');
    const field = document.querySelector('[data-test="joined-link-password"] input') as HTMLInputElement;
    field.value = 'pw';
    field.dispatchEvent(new Event('input'));
    await flushPromises();
    (q('[data-test="joined-link"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(linkDevice).toHaveBeenLastCalledWith(view.ref, { password: 'pw' }, []);
    w.unmount();

    mountIt();
    await flushPromises();
    (document.querySelector(`[data-test="joined-admit-${'d2'.repeat(16)}"] input`) as HTMLInputElement).click();
    const again = document.querySelector('[data-test="joined-link-password"] input') as HTMLInputElement;
    again.value = 'pw';
    again.dispatchEvent(new Event('input'));
    await flushPromises();
    (q('[data-test="joined-link"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(linkDevice).toHaveBeenLastCalledWith(view.ref, { password: 'pw' }, ['d2'.repeat(16)]);
  });
});
