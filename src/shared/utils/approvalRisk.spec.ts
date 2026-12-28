import { describe, expect, it } from 'vitest';
import { approvalRisk, approvalRiskBadge, type ApprovalRiskEvidence } from './approvalRisk';
import { shieldRiskBadge } from './approvalCues';
import type { TxApprovalSummary } from './txApprovalSummary';

const hex = (text: string) => Buffer.from(text).toString('hex');
const REAL = 'aa'.repeat(28) + hex('USDM');
const COPY = 'bb'.repeat(28) + hex('USDM');
const registry = { [REAL]: { ticker: 'USDM', verified: true } };
const evidence = (over: Partial<ApprovalRiskEvidence> = {}): ApprovalRiskEvidence => ({ inputsMisreported: false, ownUtxos: [], registry, ...over });
const summary = (over: Partial<TxApprovalSummary> = {}) => ({ outputs: [], mints: [], ...over }) as TxApprovalSummary;
const output = (isOwn: boolean, unit: string) => ({ isOwn, assets: [{ unit, label: 'USDM' }] }) as never;
const holding = (unit: string) => [[{}, { value: { coins: 1n, assets: new Map([[unit, 1n]]) } }]] as never;

describe('approvalRisk', () => {
  it('finds nothing in an ordinary transaction', () => {
    expect(approvalRisk(summary({ outputs: [output(false, REAL), output(true, REAL)] }), evidence())).toBeNull();
    expect(approvalRisk(null, evidence())).toBeNull();
  });

  it.each(['bodyNetworkMismatch', 'outputNetworkMismatch', 'requiresForeignValueAck', 'requiresMarketAck'] as const)('reads %s as high', (field) => {
    expect(approvalRisk(summary({ [field]: true }), evidence())).toBe('high');
  });

  it('reads a misstated input as high', () => {
    expect(approvalRisk(summary(), evidence({ inputsMisreported: true }))).toBe('high');
  });

  it('reads receiving a copied token as high, and getting one back as change as nothing', () => {
    const tx = summary({ outputs: [output(true, COPY)] });
    expect(approvalRisk(tx, evidence())).toBe('high');
    expect(approvalRisk(tx, evidence({ ownUtxos: holding(COPY) }))).toBeNull();
  });

  it('reads a copied token paid out or minted as medium, a burned one as nothing', () => {
    expect(approvalRisk(summary({ outputs: [output(false, COPY)] }), evidence())).toBe('medium');
    const mint = { unit: COPY, label: 'USDM', formattedQuantity: '7' };
    expect(approvalRisk(summary({ mints: [{ ...mint, isBurn: false }] }), evidence())).toBe('medium');
    expect(approvalRisk(summary({ mints: [{ ...mint, isBurn: true }] }), evidence())).toBeNull();
  });

  it('reads a certificate for someone else\'s stake key as medium', () => {
    expect(approvalRisk(summary({ hasForeignStakeCertificate: true }), evidence())).toBe('medium');
  });
});

describe('approvalRiskBadge', () => {
  it.each(['unknown', 'low', 'medium'])('raises a Shield score of %s to the wallet\'s high, as the wallet\'s own finding', (score) => {
    expect(approvalRiskBadge(shieldRiskBadge(score), 'high')).toMatchObject({ label: 'high', source: 'gero' });
  });

  it('does not wait for Shield', () => {
    expect(approvalRiskBadge(null, 'high')).toMatchObject({ label: 'high', source: 'gero' });
  });

  it('never lowers Shield\'s verdict or replaces an equal one', () => {
    const high = shieldRiskBadge('high');
    expect(approvalRiskBadge(high, 'medium')).toBe(high);
    expect(approvalRiskBadge(high, 'high')).toBe(high);
    expect(approvalRiskBadge(high, null)).toBe(high);
    expect(approvalRiskBadge(null, null)).toBeNull();
  });
});
