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
vi.mock('@/modules/market/composables/useMarketData', () => ({
  useMarketData: () => ({
    getTokenByUnit: (unit: string) => [
      { unit: 'lovelace', price: 0.5 },
      { unit: TOKEN, verified: true, price: 1 },
    ].find(token => token.unit === unit),
  }),
}));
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
    const [token, nft] = dana.findAll('[data-test="vault-asset-line"]');
    expect(token.find('[data-test="vault-asset-line-unverified"]').exists()).toBe(false);
    // A single unit of a collection nobody vouches for: one unit says nothing about who issued it.
    expect(nft.find('[data-test="vault-asset-line-unverified"]').exists()).toBe(true);
  });

  it('marks an unknown single unit Unverified, and checks the name decoded from its bytes for a lookalike', async () => {
    const UNKNOWN_POLICY = 'cc'.repeat(28);
    // No metadata: the line's name is the asset name's bytes, "Harbor Keys".
    const harbor = Buffer.from('Harbor Keys').toString('hex');
    const unknownReview: SpendReviewReady = {
      ...review,
      outputs: [{ index: 0, kind: 'external', address: DANA, value: { lovelace: 1_500_000n, tokens: [{ policyId: UNKNOWN_POLICY, assetNameHex: harbor, quantity: 1n }] }, hasDatum: false, hasReferenceScript: false }] as SpendReviewReady['outputs'],
      leaves: { lovelace: 1_810_000n, tokens: [{ policyId: UNKNOWN_POLICY, assetNameHex: harbor, quantity: 1n }] },
    };
    const wrapper = mount(SpendApprovalSheet, { props: { review: unknownReview, network: 'preprod', paymentScriptHash: 'cd'.repeat(28) }, global });
    await flushPromises();
    const line = wrapper.get('[data-test="sheet-output"] [data-test="vault-asset-line"]');
    expect(line.find('[data-test="vault-asset-line-unverified"]').exists()).toBe(true);
    expect(line.get('[data-test="vault-asset-line-lookalike"]').text()).toContain('"name":"Harbor Keys"');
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

  it('says it in short first: one line per payment, the fee once, and the total leaving', () => {
    const wrapper = mountSheet();
    const summary = wrapper.get('[data-test="sheet-summary"]');
    const payments = summary.findAll('[data-test="sheet-summary-payment"]');
    expect(payments).toHaveLength(2);
    expect(payments[0].text()).toContain('USDM');
    expect(payments[0].text()).toContain('Harbor Keys #0142');
    expect(wrapper.findAll('[data-test="sheet-fee"]')).toHaveLength(1);
    // Names are bidi-isolated (displayLabel): compared without the marks.
    const total = wrapper.get('[data-test="sheet-total"]').text().replace(/[⁦-⁩]/g, '');
    expect(total).toContain('−500 USDM');
    expect(total).toContain('−5,000 OPSB');
    // The detail below names each payment by its number, and lists each asset once per payment.
    expect(wrapper.findAll('[data-test="sheet-output"]')[0].text()).toContain('gerovault.sheet.paymentOf');
  });

  it('folds what comes back to the vault under an explanation, open with Details', () => {
    const closed = mountSheet().get('[data-test="sheet-change"] details');
    expect(closed.attributes('open')).toBeUndefined();
    expect(closed.text()).toContain('gerovault.sheet.coins.explain');
    expect(mountSheet(true).get('[data-test="sheet-change"] details').attributes('open')).toBeDefined();
  });
});

describe('the approval sheet with the vault\'s shared address book (GV-33)', () => {
  beforeEach(() => {
    walletStore.contacts = { [DANA]: { name: 'Dana Reyes', address: DANA } } as never;
  });
  const withBook = (addressBook: unknown) => mount(SpendApprovalSheet, { props: { review, network: 'preprod', paymentScriptHash: 'cd'.repeat(28), addressBook: addressBook as never }, global });
  const entry = (over: Record<string, unknown> = {}) => ({ address: DANA, label: 'Dana (payroll)', by: 'Adam', byYou: false, at: 1_700_000_000_000, caution: false, ...over });
  const plain = (text: string) => text.replace(/[⁦-⁩]/g, '');

  it('names a destination from the book with who added it, keeps this device\'s own contact beside it, and warns on one nobody added', () => {
    const [dana, stranger] = withBook([entry()]).findAll('[data-test="sheet-output"]');
    expect(plain(dana.text())).toContain('gerovault.spend.sheet.toContact {"name":"Dana (payroll)"}');
    expect(plain(dana.get('[data-test="sheet-book-source"]').text())).toBe('gerovault.spend.sheet.bookSource {"name":"Adam"}');
    // The co-owner's name never hides this device's own contact name.
    expect(plain(dana.get('[data-test="sheet-also-contact"]').text())).toBe('gerovault.spend.sheet.alsoContact {"name":"Dana Reyes"}');
    expect(dana.find('[data-test="sheet-book-new"]').exists()).toBe(false);
    expect(dana.find('[data-test="sheet-book-caution"]').exists()).toBe(false);
    expect(stranger.get('[data-test="sheet-book-new"]').text()).toBe('gerovault.spend.sheet.bookNew');
    expect(stranger.get('[data-test="sheet-contact-source"]').text()).toBe('gerovault.spend.sheet.notContact');
  });

  it('asks to check a name that is recent or from the proposer, and one another address shares', () => {
    const [dana] = withBook([entry({ caution: true }), entry({ address: STRANGER, label: ' dana (PAYROLL)' })]).findAll('[data-test="sheet-output"]');
    expect(dana.get('[data-test="sheet-book-caution"]').text()).toContain('gerovault.spend.sheet.bookCaution');
    expect(dana.find('[data-test="sheet-book-twice"]').exists()).toBe(true);
  });

  it('says "added by you" for this owner\'s entry, and nothing about a book the vault has not got here', () => {
    const [dana] = withBook([entry({ label: 'Dana Reyes', by: '', byYou: true })]).findAll('[data-test="sheet-output"]');
    expect(dana.get('[data-test="sheet-book-source"]').text()).toBe('gerovault.spend.sheet.bookSourceYou');
    // The same name as the contact: said once.
    expect(dana.find('[data-test="sheet-also-contact"]').exists()).toBe(false);
    const outputs = withBook(null).findAll('[data-test="sheet-output"]');
    expect(outputs.some(o => o.find('[data-test="sheet-book-new"]').exists() || o.find('[data-test="sheet-book-source"]').exists())).toBe(false);
  });
});
