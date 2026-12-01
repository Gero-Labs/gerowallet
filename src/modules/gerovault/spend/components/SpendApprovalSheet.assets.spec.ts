// The approval sheet with tokens and NFTs (GV-101, GV-103): every asset leaving, one line each with
// its decimals, the Unverified mark, a lookalike collection named; a contact name only from this
// device's own contacts; and a payment to a stranger's script warned about.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { walletStore } from '@/stores/walletStore';
import type { SpendReviewReady } from '../review';

const TOKEN_POLICY = 'aa'.repeat(28);
const NFT_POLICY = 'bb'.repeat(28);
const SCAM_POLICY = 'ee'.repeat(28);
const TOKEN = `${TOKEN_POLICY}55534444`;
const NFT = `${NFT_POLICY}4b6579`;

vi.mock('@/modules/gerovault/assets/vaultAssetMeta', async () => {
  const { ref } = await import('vue');
  return {
    useVaultAssetMeta: () => ({
      meta: ref(new Map([
        [TOKEN, { name: 'USDM', ticker: 'USDM', decimals: 6, registry: true, isScam: false }],
        [NFT, { name: 'Harbor Keys #0142', collection: 'Harbor Keys', registry: false, isScam: false }],
        [`${SCAM_POLICY}4f505342`, { name: 'OPSB', registry: true, decimals: 0, isScam: false }],
      ])),
      resolving: ref(false),
    }),
  };
});
vi.mock('@/modules/market/composables/useMarketData', async () => {
  const { ref } = await import('vue');
  return { useMarketData: () => ({ allTokens: ref([{ unit: 'lovelace', price: 0.5 }, { unit: TOKEN, verified: true, price: 1 }]) }) };
});
vi.mock('@/modules/market/composables/useTopNftCollections', () => ({
  loadTopNftCollections: async () => [{ policyId: 'ff'.repeat(28), name: 'Harbor Keys' }],
}));

import SpendApprovalSheet from './SpendApprovalSheet.vue';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const global = { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } };

const DANA = `addr_test1qz${'d'.repeat(90)}dana01`;
const STRANGER = `addr_test1qz${'s'.repeat(90)}stra01`;

const review: SpendReviewReady = {
  status: 'ready',
  txId: 'ab'.repeat(32),
  inputCount: 2,
  outputs: [
    { index: 0, kind: 'external', address: DANA, value: { lovelace: 1_500_000_000n, tokens: [{ policyId: TOKEN_POLICY, assetNameHex: '55534444', quantity: 500_000_000n }, { policyId: NFT_POLICY, assetNameHex: '4b6579', quantity: 1n }] }, hasDatum: false, hasReferenceScript: false },
    { index: 1, kind: 'external', address: STRANGER, value: { lovelace: 1_240_000n, tokens: [{ policyId: SCAM_POLICY, assetNameHex: '4f505342', quantity: 5_000n }] }, hasDatum: false, hasReferenceScript: false },
  ] as SpendReviewReady['outputs'],
  leaves: { lovelace: 1_501_550_000n, tokens: [{ policyId: TOKEN_POLICY, assetNameHex: '55534444', quantity: 500_000_000n }, { policyId: NFT_POLICY, assetNameHex: '4b6579', quantity: 1n }, { policyId: SCAM_POLICY, assetNameHex: '4f505342', quantity: 5_000n }] },
  change: { lovelace: 3_318_550_000n, tokens: [] },
  fee: 310_000n,
  invalidHereafter: 140_000_000,
  invalidBefore: null,
  warnings: [{ code: 'external_script', output: 1 }],
  stake: { certificates: [], withdrawnLovelace: 0n, depositPaidLovelace: 0n, depositRefundedLovelace: 0n },
  votes: [],
  summary: {} as SpendReviewReady['summary'],
};

const mountSheet = (details = false) => mount(SpendApprovalSheet, { props: { review, network: 'preprod', paymentScriptHash: 'cd'.repeat(28), details }, global });

describe('the approval sheet with tokens and NFTs', () => {
  beforeEach(() => {
    walletStore.contacts = { [DANA]: { name: 'Dana Reyes', address: DANA } } as never;
  });

  it('names a payment by this device\'s own contact, marked as a label, and says when there is none', () => {
    const [dana, stranger] = mountSheet().findAll('[data-test="sheet-output"]');
    expect(dana.text().replace(/[⁦-⁩]/g, '')).toContain('gerovault.spend.sheet.toContact {"name":"Dana Reyes"}');
    expect(dana.get('[data-test="sheet-contact-source"]').text()).toBe('gerovault.spend.sheet.contactSource');
    expect(stranger.get('[data-test="sheet-contact-source"]').text()).toBe('gerovault.spend.sheet.notContact');
    // The address stays whole either way.
    expect(dana.get('[data-test="chunked-address"]').attributes('aria-label')).toBe(DANA);
  });

  it('shows every asset of a payment in display units, an NFT, and the Unverified mark', () => {
    const [dana, stranger] = mountSheet().findAll('[data-test="sheet-output"]');
    const lines = dana.findAll('[data-test="vault-asset-line"]').map(line => line.text());
    expect(lines[0]).toContain('USDM');
    expect(lines[0]).toContain('500');
    expect(lines[0]).not.toContain('500000000');
    expect(lines[1]).toContain('gerovault.assets.nft');
    expect(stranger.find('[data-test="vault-asset-line-unverified"]').exists()).toBe(true);
    expect(dana.find('[data-test="vault-asset-line-unverified"]').exists()).toBe(false);
  });

  it('shows the policy and the base units of a token in the Details layer', () => {
    const dana = mountSheet(true).findAll('[data-test="sheet-output"]')[0];
    expect(dana.text()).toContain(TOKEN_POLICY);
    expect(dana.text()).toContain('gerovault.assets.baseUnits {"quantity":"500000000"}');
  });

  it('names a collection that copies a well-known one under another policy', async () => {
    const wrapper = mountSheet();
    await flushPromises();
    expect(wrapper.get('[data-test="vault-asset-line-lookalike"]').text()).toContain('"name":"Harbor Keys"');
  });

  it('warns about the payment to a stranger\'s script, beside that payment', () => {
    const stranger = mountSheet().findAll('[data-test="sheet-output"]')[1];
    expect(stranger.text()).toContain('gerovault.spend.warning.externalScript');
  });

  it('lists every token and NFT leaving under the lead figure', () => {
    const lead = mountSheet().get('[data-test="sheet-leaves-assets"]');
    expect(lead.findAll('[data-test="vault-asset-line"]')).toHaveLength(3);
  });
});
