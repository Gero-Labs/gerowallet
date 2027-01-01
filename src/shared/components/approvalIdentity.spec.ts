import { Buffer } from 'buffer';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';

vi.mock('@/shared/composables/useTranslation', async () => {
  const { useMockTranslation } = await import('@test/helpers/translations');
  return { useTranslation: useMockTranslation };
});
vi.mock('@/modules/market/composables/useNativeCurrency', () => ({ useNativeCurrency: () => ({ currencyTicker: 'ADA' }) }));

import { Cardano } from '@cardano-sdk/core';
import TransactionDetailsCard from './TransactionDetailsCard.vue';
import TxApprovalIntents from './TxApprovalIntents.vue';
import SignDataReview from './SignDataReview.vue';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';
import { assetFingerprint } from '@/shared/utils/assetIdentity';
import type { TxApprovalSummary } from '@/shared/utils/txApprovalSummary';

enableAutoUnmount(afterEach);
const hex = (text: string) => Buffer.from(text, 'utf8').toString('hex');
const FAKE = 'b'.repeat(56) + hex('USDM');
const global = {
  stubs: { 'v-icon': true, 'v-tooltip': true, 'v-divider': true, 'v-checkbox': true, 'v-progress-circular': true },
  config: { globalProperties: mockGlobalProperties({ $t: (key: string, params?: unknown) => `${key} ${JSON.stringify(params ?? {})}` }) },
};
const assets = (count: number) => Array.from({ length: count }, (_, i) => ({ unit: 'd'.repeat(56) + hex(`T${i}`), label: `T${i}`, formattedQuantity: '1' }));
const totals = { totalSendingAda: '1', feeAda: '1', youPayAda: '2', isInternal: false };

beforeEach(() => { tokenMetadataStore.tokens = { ['a'.repeat(56)]: { ticker: 'USDM', verified: true } }; });

describe('assets in the transaction details', () => {
  it('lists every asset sent to someone else, with its fingerprint, without a click', () => {
    const sent = assets(12);
    const card = mount(TransactionDetailsCard, { props: { totals, outputs: [{ kind: 'external', truncatedAddress: 'a…b', ada: '1', assets: sent }] }, global });
    expect(card.findAll('[data-testid="asset-fingerprint"]').map((el) => el.text())).toEqual(sent.map((a) => assetFingerprint(a.unit)));
  });

  it('folds change, and opens it on request', async () => {
    const card = mount(TransactionDetailsCard, { props: { totals, outputs: [{ kind: 'change', truncatedAddress: 'a…b', ada: '1', assets: assets(9) }] }, global });
    expect(card.find('[data-testid="tx-asset-list"]').exists()).toBe(false);
    await card.get('[data-testid="tx-asset-toggle"]').trigger('click');
    expect(card.findAll('li')).toHaveLength(9);
  });

  it('warns of a token that borrows a verified name', () => {
    const card = mount(TransactionDetailsCard, { props: { totals, outputs: [{ kind: 'external', truncatedAddress: 'a…b', ada: '1', assets: [{ unit: FAKE, label: 'USDM', formattedQuantity: '5' }] }] }, global });
    expect(card.get('[data-testid="asset-lookalike"]').text()).toContain('"name":"USDM"');
  });
});

describe('effects of the transaction', () => {
  it('shows mint identity, pool terms, retirement and treasury recipients', () => {
    const summary = {
      listedInputs: [], createdListings: [], withdrawals: [], votes: [], requiredSigners: [], outputs: [],
      collateralCount: 0, referenceInputCount: 0, unmatchedInputCount: 0, validityStartSlot: null, publicMessage: undefined,
      mints: [{ unit: FAKE, label: 'USDM', formattedQuantity: '5', isBurn: false }],
      certificates: [
        { type: Cardano.CertificateType.PoolRegistration, stakeCredentialIsOwn: null, pool: { marginPercent: '99', costAda: '340.00', pledgeAda: '1.00', owners: [{ account: 'stake1owner', isOwn: false }] } },
        { type: Cardano.CertificateType.PoolRetirement, stakeCredentialIsOwn: null, retirementEpoch: 700 },
      ],
      proposals: [{ actionType: 'treasury_withdrawals_action', depositAda: '1', rewardAccount: 'stake1x', isOwnRewardAccount: true, recipients: [{ account: 'stake1paid', ada: '9.00', isOwn: false }] }],
    } as unknown as TxApprovalSummary;
    const view = mount(TxApprovalIntents, { props: { summary, networkAck: false }, global });
    expect(view.get('[data-testid="asset-fingerprint"]').text()).toBe(assetFingerprint(FAKE));
    expect(view.find('[data-testid="asset-lookalike"]').exists()).toBe(true);
    expect(view.get('[data-testid="tx-intent-pool-terms"]').text()).toContain('"margin":"99"');
    expect(view.get('[data-testid="tx-intent-pool-owner"]').text()).toContain('stake1owner');
    expect(view.get('[data-testid="tx-intent-retirement"]').text()).toContain('700');
    expect(view.get('[data-testid="tx-intent-treasury-recipient"]').text()).toMatch(/9\.00.*stake1paid/);
  });
});

describe('SignDataReview', () => {
  it('shows binary as hex, with its length and the full address', () => {
    const view = mount(SignDataReview, { props: { payload: 'ff00', address: 'stake1full' }, global });
    expect(view.get('[data-testid="sign-data-message"]').text()).toBe('0xff00');
    expect(view.get('[data-testid="sign-data-hex-note"]').text()).toContain('"count":2');
    expect(view.get('[data-testid="sign-data-address"]').text()).toBe('stake1full');
  });
});
