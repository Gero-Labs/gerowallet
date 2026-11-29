// "Open vault" after the cosigner's check (second preprod run): the dialog lives in the kept-alive
// Vaults overview, so a plain link changed the page behind it and left the dialog open on top.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import JoinedVerifyDialog from './JoinedVerifyDialog.vue';
import type { ReceivedView } from './inviteClient';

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
});
