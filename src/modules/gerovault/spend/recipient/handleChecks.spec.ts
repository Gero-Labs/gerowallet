// A proposal's handles, looked up again on the reviewing device (GV-102): a hint labels only an
// outside payment, a handle that points elsewhere now blocks Sign until the owner acknowledges it.
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { ReviewOutput, SpendReviewReady } from '@/modules/gerovault/spend/review';
import SpendApprovalSheet from '@/modules/gerovault/spend/components/SpendApprovalSheet.vue';
import { RecipientRefused } from './recipientModel';
import { hintsForOutputs } from './useHandleChecks';

enableAutoUnmount(afterEach);

const PAYEE = `addr1qz${'p'.repeat(90)}payee1`;
const ELSEWHERE = `addr1qz${'e'.repeat(90)}k3d0zx`;
const output = (index: number, kind: ReviewOutput['kind'], address = PAYEE): ReviewOutput =>
  ({ index, kind, address, value: { lovelace: 5_000_000n, tokens: [] }, hasDatum: false, hasReferenceScript: false }) as ReviewOutput;

describe('hintsForOutputs', () => {
  it('keeps a hint only for an outside payment that exists', () => {
    const outputs = [output(0, 'external'), output(1, 'change'), output(2, 'other_vault')];
    const hints = [{ output: 0, handle: '$a' }, { output: 1, handle: '$b' }, { output: 2, handle: '$c' }, { output: 7, handle: '$d' }];
    expect([...hintsForOutputs(hints, outputs)]).toEqual([[0, '$a']]);
  });
});

describe('the sheet with a handle hint', () => {
  const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
  const review: SpendReviewReady = {
    status: 'ready', txId: 'ab'.repeat(32), inputCount: 1, outputs: [output(0, 'external')],
    leaves: { lovelace: 5_200_000n, tokens: [] }, change: { lovelace: 0n, tokens: [] }, fee: 200_000n,
    invalidHereafter: 140_000_000, invalidBefore: null, warnings: [],
    stake: { certificates: [], withdrawnLovelace: 0n, depositPaidLovelace: 0n, depositRefundedLovelace: 0n },
    votes: [], summary: {} as SpendReviewReady['summary'],
  };
  const mountSheet = (resolver: (h: string, m: boolean) => Promise<{ address: string }>, network = 'mainnet') => mount(SpendApprovalSheet, {
    props: { review, network, paymentScriptHash: 'cd'.repeat(28), hints: [{ output: 0, handle: '$carol' }], resolver } as never,
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
  const lastBlocked = (wrapper: ReturnType<typeof mountSheet>) => wrapper.emitted('handles-blocked')?.at(-1)?.[0];

  it('says the handle still points at the address when this device finds the same', async () => {
    const wrapper = mountSheet(async () => ({ address: PAYEE }));
    await flushPromises();
    expect(wrapper.get('[data-test="sheet-handle-check"]').text()).toBe('gerovault.spend.sheet.handleMatches');
    expect(wrapper.text()).toContain('gerovault.spend.sheet.toContact {"name":"$carol"}');
    expect(lastBlocked(wrapper)).toBe(false);
  });

  it('warns when the handle points elsewhere now, and blocks Sign until the owner checked the address', async () => {
    const wrapper = mountSheet(async () => ({ address: ELSEWHERE }));
    await flushPromises();
    expect(wrapper.get('[data-test="sheet-handle-check"]').text()).toBe('gerovault.spend.sheet.handleElsewhere');
    expect(wrapper.get('[data-test="sheet-handle-changed"]').text()).toContain('"tail":"k3d0zx"');
    expect(lastBlocked(wrapper)).toBe(true);
    await wrapper.get('[data-test="sheet-handle-ack"]').setValue(true);
    expect(lastBlocked(wrapper)).toBe(false);
    // The address paid stays the one in the transaction.
    expect(wrapper.get('[data-test="chunked-address"]').attributes('aria-label')).toBe(PAYEE);
  });

  it('says the handle was not checked when this device gets no answer, and does not block', async () => {
    const wrapper = mountSheet(async () => { throw new RecipientRefused('handle_unreachable'); });
    await flushPromises();
    expect(wrapper.find('[data-test="sheet-handle-unchecked"]').exists()).toBe(true);
    expect(lastBlocked(wrapper)).toBe(false);
  });
});
