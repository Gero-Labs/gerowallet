// The DRep keys card (GV-93): sharing this owner's key also sends it to the vault's room, and the
// key can be sent there again. Without a room, or when it cannot be reached, the text to copy stays.
// Text set in the script renders in English, template text as keys.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { testOwner, testVaultRecord } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_PROPOSAL_CLIENT, ProposalClientError, type ProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import type { DRepKeyLedgerAuth } from './drepKeyClient';
import us from '@/plugins/i18n/us';

const WALLET_ID = 7;

const spend = vi.hoisted(() => ({ load: null as unknown, walletType: 'Normal' }));
vi.mock('@/modules/gerovault/spend/useVaultSpend', () => ({
  useVaultSpend: () => ({ load: spend.load, wallet: computed(() => ({ type: spend.walletType })), walletId: computed(() => WALLET_ID), reload: async () => undefined }),
}));

import VaultDRepKeysCard from './VaultDRepKeysCard.vue';

enableAutoUnmount(afterEach);

let context: VaultSpendContext;
let record: VaultRecord;

beforeAll(async () => {
  record = await testVaultRecord([await testOwner(1), await testOwner(2)], 2, 0);
  context = await spendContextOf(record);
});

const $t = (key: string): string => key;
const enText = (key: string): string => (us as Record<string, string>)[key];

function mountCard(options: { shared?: boolean; announce: ProposalClient['announceDRepKey']; ledgerAuth?: () => Promise<DRepKeyLedgerAuth>; reply?: Record<string, unknown> }) {
  const own = options.shared ? { ...record, drep: { keys: { [context.self.credential]: 'aa'.repeat(32) }, announcements: { [context.self.credential]: 'a0' } } } : record;
  spend.load = ref({ status: 'ready', record: own, context, knownVaults: [] });
  const announceDRepKey = vi.fn(options.announce);
  const send = vi.fn(async () => ({ data: options.reply ?? { success: true, announcement: 'a0', text: 'gerovault-drep-key:oA' } }));
  const wrapper = mount(VaultDRepKeysCard, {
    props: { vaultId: context.vaultId, send, ...(options.ledgerAuth ? { ledgerAuth: options.ledgerAuth } : {}) },
    global: {
      plugins: [createTestVuetify()],
      provide: { [GEROVAULT_PROPOSAL_CLIENT as symbol]: { announceDRepKey } as unknown as ProposalClient },
      config: { globalProperties: mockGlobalProperties({ $t }) },
    },
  });
  return { wrapper, announceDRepKey, send };
}

const message = (wrapper: ReturnType<typeof mountCard>['wrapper']) => wrapper.get('[data-test="drep-keys-message"]').text();

describe('the DRep keys card', () => {
  it('shares a Ledger owner\'s key from the device: no password field, the device credential sent instead', async () => {
    spend.walletType = 'Ledger';
    try {
      const ledger = { cardanoAccountKey: 'aa'.repeat(64), multisigAccountKey: 'bb'.repeat(64), attesterId: 'cc'.repeat(16) };
      const { wrapper, send, announceDRepKey } = mountCard({ announce: async () => ({ posted: true }), ledgerAuth: async () => ledger });
      await flushPromises();
      expect(wrapper.get('[data-test="drep-keys-ledger-hint"]').text()).toBe('gerovault.drepKeys.ledgerHint');
      expect(wrapper.find('[data-test="drep-keys-password"]').exists()).toBe(false);
      expect(wrapper.find('[data-test="drep-keys-share"]').exists()).toBe(false);
      await wrapper.get('[data-test="drep-keys-ledger-share"]').trigger('click');
      await flushPromises();
      expect(send).toHaveBeenCalledWith({ method: 'GEROVAULT_ANNOUNCE_DREP_KEY', data: { walletId: WALLET_ID, vaultId: context.vaultId, ledger } });
      expect(announceDRepKey).toHaveBeenCalledWith(WALLET_ID, context.vaultId);
      expect(message(wrapper)).toContain('sent to the other owners');
    } finally {
      spend.walletType = 'Normal';
    }
  });

  it('says what the Ledger answered when it refuses', async () => {
    spend.walletType = 'Ledger';
    try {
      const ledger = { cardanoAccountKey: 'aa'.repeat(64), multisigAccountKey: 'bb'.repeat(64), attesterId: 'cc'.repeat(16) };
      const { wrapper, send } = mountCard({ announce: async () => ({ posted: true }), ledgerAuth: async () => ledger, reply: { success: false, error: 'LEDGER_REJECTED' } });
      await flushPromises();
      await wrapper.get('[data-test="drep-keys-ledger-share"]').trigger('click');
      await flushPromises();
      expect(send).toHaveBeenCalledTimes(1);
      expect(message(wrapper)).toBe(enText('gerovault.ledger.error.rejected'));
      expect(wrapper.emitted('changed')).toBeUndefined();
    } finally {
      spend.walletType = 'Normal';
    }
  });

  it('shares this owner’s key and sends it to the other owners’ devices', async () => {
    const { wrapper, announceDRepKey, send } = mountCard({ announce: async () => ({ posted: true }) });
    await flushPromises();
    await wrapper.get('[data-test="drep-keys-password"] input').setValue('right');
    await wrapper.get('[data-test="drep-keys-share"]').trigger('click');
    await flushPromises();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ method: 'GEROVAULT_ANNOUNCE_DREP_KEY' }));
    expect(announceDRepKey).toHaveBeenCalledWith(WALLET_ID, context.vaultId);
    expect(message(wrapper)).toContain('sent to the other owners');
    expect(wrapper.emitted('changed')).toHaveLength(1);
  });

  it('keeps the key to copy when the room cannot take it', async () => {
    const { wrapper } = mountCard({ announce: async () => { throw new ProposalClientError('NO_ROOM'); } });
    await flushPromises();
    await wrapper.get('[data-test="drep-keys-password"] input').setValue('right');
    await wrapper.get('[data-test="drep-keys-share"]').trigger('click');
    await flushPromises();
    expect(message(wrapper)).toBe('Your DRep key is ready to send.');
  });

  it.each([
    ['sent', async () => ({ posted: true as const }), 'sent to the other owners'],
    ['no room', async () => { throw new ProposalClientError('NO_ROOM'); }, 'send your key to the other owners from this device'],
    ['unreachable', async () => { throw new ProposalClientError('rate_limited'); }, 'reach the other owners'],
  ] as const)('sends a shared key again: %s', async (_, announce, text) => {
    const { wrapper, announceDRepKey } = mountCard({ shared: true, announce });
    await flushPromises();
    await wrapper.get('[data-test="drep-keys-send-room"]').trigger('click');
    await flushPromises();
    expect(announceDRepKey).toHaveBeenCalledTimes(1);
    expect(message(wrapper)).toContain(text);
  });
});
