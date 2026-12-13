// "Open vault" after the cosigner's check (second preprod run): the dialog lives in the kept-alive
// Vaults overview, so a plain link changed the page behind it and left the dialog open on top.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import JoinedVerifyDialog from './JoinedVerifyDialog.vue';
import { encodeManifest } from '@/shared/gerovault';
import { vectorFixture } from '@/shared/gerovault/__fixtures__/manifest';
import type { ReceivedView } from './inviteClient';
import { KeystoneVaultError } from '@/modules/gerovault/keystone/keystoneVaultRules';

enableAutoUnmount(afterEach);

const VAULT_ID = 'ab'.repeat(16);
const blank = { render: () => null };

function invite(): ReceivedView {
  return {
    ref: 'b2'.repeat(16), source: 'mailbox', setupId: 'a1'.repeat(16), network: 'preprod', state: 'accepted', known: true, receivedAt: 1,
    expiresAt: Date.now() + 86_400_000, revokedByInviter: false, digest: 'cd'.repeat(32), vault: { name: 'smaw', threshold: 2, owners: 2 },
    inviter: { label: 'Preprod Test', credential: '11'.repeat(28), payment: '22'.repeat(32), stake: '33'.repeat(32) },
    participants: [], wallets: [{ walletId: 7, name: 'Main wallet', addressed: true, backedUp: true }],
    join: { walletId: 7, ownIndex: 4, label: 'Me', payment: 'aa', stake: 'bb', acceptedAt: 1, verified: false },
  } as ReceivedView;
}

describe('JoinedVerifyDialog', () => {
  it('"Open vault" closes the dialog, then opens the vault', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/vaults', name: 'gerovault', component: blank }, { path: '/vaults/:vaultId', name: 'gerovaultVault', component: blank }],
    });
    await router.push('/vaults');
    const w = mount(JoinedVerifyDialog, {
      props: { isOpen: true, invite: invite(), keySource: 'password', unlockAccountKey: async () => { throw new Error('unused'); }, store: {} as never, client: { markJoined: async () => null } },
      global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t: (k: string) => k }) } },
      attachTo: document.body,
    });
    (w.vm as unknown as { saved: string | null }).saved = VAULT_ID;
    await flushPromises();
    (document.querySelector('[data-test="joined-verify-open"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(w.emitted('close')).toHaveLength(1);
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe(`/vaults/${VAULT_ID}`));
  });

  // GV-22: once the vault is stored with its manifest, every other owner is listed and verified.
  function mountWith(view: ReturnType<typeof invite>, extra: Record<string, unknown> = {}) {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/vaults', name: 'gerovault', component: blank }] });
    return mount(JoinedVerifyDialog, {
      props: { isOpen: true, invite: view, keySource: 'password', unlockAccountKey: async () => { throw new Error('unused'); }, store: {} as never, client: { markJoined: async () => null }, ...extra } as never,
      global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t: (k: string) => k }) } },
      attachTo: document.body,
    });
  }
  const threeOwners = (join: Record<string, unknown>) => ({ ...invite(), vault: { name: 'smaw', threshold: 2, owners: 3 }, join: { ...invite().join, ...join } }) as ReturnType<typeof invite>;

  it('three owners: waits for the other owners’ devices until the vault is stored here', async () => {
    mountWith(threeOwners({ link: 'sent' }));
    await flushPromises();
    expect(document.querySelector('[data-test="joined-verify-waiting"]')?.textContent).toContain('gerovault.invite.link.waitingOwners');
    expect(document.querySelector('[data-test="joined-verify-unlock"]')).toBeNull();
  });

  it('three owners: asks for the one approval that links this device, and hands the password to the background only', async () => {
    const linkDevice = vi.fn(async () => threeOwners({ link: 'sent' }));
    const auth = vi.fn(async (password: string) => ({ password }));
    const w = mountWith(threeOwners({ link: 'needsApproval' }), { auth, client: { markJoined: async () => null, linkDevice } });
    await flushPromises();
    const field = document.querySelector('[data-test="joined-link-password"] input') as HTMLInputElement;
    field.value = 'secret';
    field.dispatchEvent(new Event('input'));
    await flushPromises();
    (document.querySelector('[data-test="joined-link"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(auth).toHaveBeenCalledWith('secret');
    // No proposer named in the round: the admit list is empty (GV-153, fail closed).
    expect(linkDevice).toHaveBeenCalledWith('b2'.repeat(16), { password: 'secret' }, []);
    expect(w.emitted('changed')).toHaveLength(1);
  });

  it('three owners: while vaults are not open to this hardware wallet, linking asks nothing of the device', async () => {
    const linkDevice = vi.fn(async () => threeOwners({ link: 'sent' }));
    const auth = vi.fn(async () => ({ ledger: {} }));
    const w = mountWith(threeOwners({ link: 'needsApproval' }), { keySource: 'ledger', deviceClosed: true, auth, client: { markJoined: async () => null, linkDevice } });
    await flushPromises();
    expect(document.querySelector('[data-test="joined-link-device-closed"]')?.textContent).toContain('gerovault.invite.link.deviceClosed');
    const button = document.querySelector('[data-test="joined-link"]') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await (w.vm as unknown as { link: () => Promise<void> }).link();
    expect(auth).not.toHaveBeenCalled();
    expect(linkDevice).not.toHaveBeenCalled();
  });

  it('lists every other owner of the stored vault and records the number for the one verified', async () => {
    const { people, manifest, id } = await vectorFixture();
    const record = {
      vaultId: id, network: 'preprod', status: 'accepted', manifest: { cbor: encodeManifest(manifest), hash: '', version: 1 }, verifications: [],
      participants: people.slice(0, 3).map((p, i) => ({ role: 'owner', credential: p.credential, self: i === 1, ...(i === 0 ? { label: 'Preprod Test' } : {}) })),
    };
    const update = vi.fn(async (_wallet: number, _vault: string, patch: { verifications: unknown[] }) => ({ ...record, verifications: patch.verifications }));
    const markJoined = vi.fn(async () => null);
    const w = mountWith(threeOwners({ link: 'done', vaultId: id }), { store: { get: async () => record, update }, client: { markJoined } });
    await flushPromises();
    const rows = Array.from(document.querySelectorAll('[data-test="joined-verify-owners"] li'));
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Preprod Test');
    expect(rows[1].textContent).toContain('gerovault.invite.verify.ownerN');
    // The second owner (no label here) is picked and confirmed: one number record for them, nobody else.
    (document.querySelector(`[data-test="joined-owner-verify-${people[2].credential}"]`) as HTMLButtonElement).click();
    await flushPromises();
    expect(document.querySelector('[data-test^="verify-together-"]')).not.toBeNull();
    await (w.vm as unknown as { confirmOwner: () => Promise<void> }).confirmOwner();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][2].verifications).toMatchObject([{ method: 'number', credential: people[2].credential }]);
    // One owner is still unverified: the invitation is not marked finished yet.
    expect(markJoined).not.toHaveBeenCalled();
  });

  // Review of #1903: a Keystone's own failure (closed QR sheet, another device) says what happened.
  it('says why a Keystone did not give the vault keys', async () => {
    mountWith(invite(), { keySource: 'keystone', unlockAccountKey: async () => { throw new KeystoneVaultError('KEYSTONE_CANCELLED'); } });
    await flushPromises();
    (document.querySelector('[data-test="joined-verify-unlock"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(document.querySelector('[data-test="joined-verify-problem"]')?.textContent).toContain('gerovault.keystone.error.cancelled');
  });
});
