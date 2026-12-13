// The sheet shows a transaction's validity start next to its expiry, whenever it has one.
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { SpendReviewReady } from '../review';
import SpendApprovalSheet from './SpendApprovalSheet.vue';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);

const review = (invalidBefore: number | null): SpendReviewReady => ({
  status: 'ready',
  txId: 'ab'.repeat(32),
  inputCount: 1,
  outputs: [],
  leaves: { lovelace: 1_000_000n, tokens: [] },
  change: { lovelace: 0n, tokens: [] },
  fee: 180_000n,
  invalidHereafter: 140_000_000,
  invalidBefore,
  warnings: [],
  stake: { certificates: [], withdrawnLovelace: 0n, depositPaidLovelace: 0n, depositRefundedLovelace: 0n },
  votes: [],
  summary: {} as SpendReviewReady['summary'],
});

const mountSheet = (invalidBefore: number | null, details = false) => mount(SpendApprovalSheet, {
  props: { review: review(invalidBefore), network: 'preprod', paymentScriptHash: 'cd'.repeat(28), details },
  global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
});

describe('the approval sheet\'s validity start', () => {
  it('shows when the transaction becomes valid, with the slot in the Details layer', () => {
    const wrapper = mountSheet(139_990_000, true);
    const row = wrapper.get('[data-test="sheet-valid-from"]');
    expect(row.text()).toContain('gerovault.spend.sheet.validFrom');
    expect(row.text()).toContain('"slot":139990000');
  });

  it('shows no such row for a transaction valid from the start', () => {
    expect(mountSheet(null).find('[data-test="sheet-valid-from"]').exists()).toBe(false);
  });
});

describe('the approval sheet\u2019s destinations (GV-62)', () => {
  const LONG = `addr_test1qz${'x'.repeat(90)}abc123`;
  const VAULT = `addr_test1xr${'y'.repeat(90)}def456`;
  const withOutputs = (): SpendReviewReady => ({
    ...review(null),
    outputs: [
      { index: 0, kind: 'external', address: LONG, value: { lovelace: 5_000_000n, tokens: [] }, hasDatum: false, hasReferenceScript: false },
      { index: 1, kind: 'other_vault', address: VAULT, value: { lovelace: 7_000_000n, tokens: [] }, vault: { vaultId: 'ef'.repeat(32), name: 'Ops treasury' }, hasDatum: false, hasReferenceScript: false },
    ] as SpendReviewReady['outputs'],
  });
  const mountWith = (nested: boolean) => mount(SpendApprovalSheet, {
    props: { review: withOutputs(), network: 'preprod', paymentScriptHash: 'cd'.repeat(28), nested },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });

  it.each([false, true])('shows every destination address in full (nested: %s)', nested => {
    const shown = mountWith(nested).findAll('[data-test="chunked-address"]').map(a => a.text().replace(/\s+/g, ''));
    expect(shown).toEqual([LONG, VAULT]);
  });

  it('shows a vault\u2019s name beside its address, and where the name came from', () => {
    const rows = mountWith(false).findAll('[data-test="sheet-output"]');
    expect(rows[0].find('[data-test="sheet-label-source"]').exists()).toBe(false);
    // The name is a claim, isolated against bidi spoofing (displayLabel): compared without the marks.
    expect(rows[1].text().replace(/[⁦-⁩]/g, '')).toContain('gerovault.spend.sheet.toVault {"name":"Ops treasury"}');
    expect(rows[1].get('[data-test="sheet-label-source"]').text()).toBe('gerovault.spend.sheet.labelSource');
    expect(rows[1].get('[data-test="chunked-address"]').text().replace(/\s+/g, '')).toBe(VAULT);
  });
});

describe('a vault whose dated backup path is open (GV-70)', () => {
  it('says on the sheet that its backup holders can spend alone too, and nothing before', () => {
    const open = mount(SpendApprovalSheet, {
      props: { review: review(null), network: 'preprod', paymentScriptHash: 'cd'.repeat(28), backupOpenSinceMs: Date.UTC(2028, 11, 1, 10) },
      global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
    });
    expect(open.get('[data-test="sheet-backup-open"]').text()).toContain('gerovault.spend.sheet.backupOpen');
    expect(mountSheet(null).find('[data-test="sheet-backup-open"]').exists()).toBe(false);
  });
});

describe('the approval sheet’s governance anchors', () => {
  const URL = 'https://example.org/rationale.json';
  const withVote = (dataHash: string): SpendReviewReady => ({
    ...review(null),
    votes: [{ vote: 'yes', actionTxId: 'cd'.repeat(32), actionIndex: 0, voter: { kind: 'drep_script', hash: 'ef'.repeat(28) }, anchor: { url: URL, dataHash } }] as unknown as SpendReviewReady['votes'],
  });
  const mountVote = (dataHash: string) => mount(SpendApprovalSheet, {
    props: { review: withVote(dataHash), network: 'preprod', paymentScriptHash: 'cd'.repeat(28) },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });

  it('shows the hash a vote commits to, whole and outside the Details layer: one link with two documents reads differently', () => {
    const one = mountVote('11'.repeat(32)).get('[data-test="sheet-vote-anchor-hash"]').text();
    const two = mountVote('22'.repeat(32)).get('[data-test="sheet-vote-anchor-hash"]').text();
    expect(one).toContain('11'.repeat(32));
    expect(two).toContain('22'.repeat(32));
    expect(one).not.toBe(two);
  });
});
