// Every funding reason, block and caution has copy in each language, under the keys vaultFunding.ts
// names, so the vault screen never shows a raw code; and the gate keeps its fixed orders.
import { describe, expect, it } from 'vitest';
import us from '@/plugins/i18n/gerovaultMidnight/vault.us';
import de from '@/plugins/i18n/gerovaultMidnight/vault.de';
import es from '@/plugins/i18n/gerovaultMidnight/vault.es';
import {
  MIDNIGHT_FUNDING_BLOCKS,
  MIDNIGHT_FUNDING_CAUTIONS,
  MIDNIGHT_FUNDING_REASONS,
  MIDNIGHT_FUNDING_REASON_BLOCK,
  fundingBlockCopyKey,
  fundingCautionCopyKey,
  fundingGate,
  fundingReasonCopyKey,
} from './vaultFunding';

const LOCALES = { us, de, es } as Record<string, Record<string, string>>;

describe('funding codes', () => {
  it('lists each code once, and every block of the contract is reachable', () => {
    expect(new Set(MIDNIGHT_FUNDING_REASONS).size).toBe(MIDNIGHT_FUNDING_REASONS.length);
    expect(new Set(MIDNIGHT_FUNDING_BLOCKS).size).toBe(7);
    expect(new Set(Object.values(MIDNIGHT_FUNDING_REASON_BLOCK))).toEqual(new Set(MIDNIGHT_FUNDING_BLOCKS));
  });

  it('names the copy keys', () => {
    expect(fundingReasonCopyKey('AUTHORITY_DRIFT')).toBe('gerovaultMidnight.vault.funding.reason.AUTHORITY_DRIFT');
    expect(fundingBlockCopyKey('NOT_READY')).toBe('gerovaultMidnight.vault.funding.block.NOT_READY');
    expect(fundingCautionCopyKey('RECOVERY_PENDING')).toBe('gerovaultMidnight.vault.funding.caution.RECOVERY_PENDING');
  });

  it.each(Object.keys(LOCALES))('has copy for every code in %s', lang => {
    const locale = LOCALES[lang];
    for (const reason of MIDNIGHT_FUNDING_REASONS) expect(locale[fundingReasonCopyKey(reason)], reason).toMatch(/\S/);
    for (const block of MIDNIGHT_FUNDING_BLOCKS) expect(locale[fundingBlockCopyKey(block)], block).toMatch(/\S/);
    for (const caution of MIDNIGHT_FUNDING_CAUTIONS) expect(locale[fundingCautionCopyKey(caution)], caution).toMatch(/\S/);
  });
});

describe('fundingGate', () => {
  it('is open with no reason', () => {
    expect(fundingGate([])).toEqual({ open: true, reasons: [], blocks: [], cautions: [] });
  });

  it('orders reasons and blocks the fixed way and lists each once', () => {
    const gate = fundingGate(['CONFIG_CHANGED', 'NOT_ACCEPTED', 'VERIFIER_KEYS_MISMATCHED', 'NOT_ACCEPTED', 'STATE_UNDECODED']);
    expect(gate.open).toBe(false);
    expect(gate.reasons).toEqual(['NOT_ACCEPTED', 'STATE_UNDECODED', 'VERIFIER_KEYS_MISMATCHED', 'CONFIG_CHANGED']);
    expect(gate.blocks).toEqual(['NOT_ACCEPTED', 'UNKNOWN_BUILD', 'NOT_VERIFIED_HERE']);
  });

  it('keeps cautions beside an open gate', () => {
    expect(fundingGate([], ['RECOVERY_PENDING'])).toEqual({ open: true, reasons: [], blocks: [], cautions: ['RECOVERY_PENDING'] });
  });
});
