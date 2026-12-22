// The Tax view's small parts: how figures and windows are written (the locale's separators aside),
// which address a vault is to Nexus, which other vaults may be read with it, and the Ledger / Tax
// switch.
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { adaLovelace, endsEarly, formatAmount, formatFiat, formatQuantity, shortHash } from '@/modules/tax/taxDisplay';
import { otherTaxVaults, vaultStakeAddress } from './taxVaults';
import HistoryViewSwitch from '@/modules/tax/HistoryViewSwitch.vue';

const digits = (text: string): string => text.replace(/[^0-9+−-]/g, '');

describe('taxDisplay', () => {
  it('writes values signed by glyph, negative always with −', () => {
    expect(digits(formatFiat('1712.10', 'GBP', true))).toBe('+171210');
    expect(formatFiat('-25.6', 'GBP')).toMatch(/^−/);
    expect(formatFiat('0', 'GBP', true)).not.toMatch(/^[+−]/);
    expect(digits(formatFiat('12', 'NOPE'))).toBe('1200');
  });

  it('rounds values half to even, as the CSV does, to the currency’s own decimals', () => {
    expect(digits(formatFiat('0.125', 'GBP'))).toBe('012');
    expect(digits(formatFiat('0.135', 'GBP'))).toBe('014');
    expect(digits(formatFiat('2752.425', 'GBP'))).toBe('275242');
    expect(formatFiat('-0.125', 'GBP')).toMatch(/^−/);
    expect(digits(formatFiat('-0.125', 'GBP'))).toBe('−012');
    // Rounded to nothing: no sign.
    expect(formatFiat('-0.004', 'GBP', true)).not.toMatch(/^[+−]/);
    expect(digits(formatFiat('12.5', 'JPY'))).toBe('12');
    expect(digits(formatFiat('13.5', 'JPY'))).toBe('14');
  });

  it('turns an ADA value into lovelace, half to even past 6 places', () => {
    expect(adaLovelace('6.410221')).toBe(6_410_221n);
    expect(adaLovelace('2')).toBe(2_000_000n);
    expect(adaLovelace('0.0000005')).toBe(0n);
    expect(adaLovelace('0.0000015')).toBe(2n);
    expect(adaLovelace('1.2345678')).toBe(1_234_568n);
    expect(adaLovelace('-1.5')).toBe(-1_500_000n);
  });

  it('writes quantities exactly from their raw amounts', () => {
    expect(digits(formatQuantity(1_250_172_211n, 6, 2))).toBe('1250172211');
    expect(digits(formatQuantity(2_000_000n, 6, 2))).toBe('200');
    expect(digits(formatQuantity(9_007_199_254_740_993n, 0))).toBe('9007199254740993');
    expect(formatAmount({ unit: 'lovelace', ticker: 'ADA', decimals: 6, inRaw: 0n, outRaw: 500_000n }, 'ADA')).toMatch(/^−0.50 ADA$/);
  });

  it('knows a window that ended early', () => {
    expect(endsEarly({ from: '2025-04-05T23:00:00Z', toExclusive: '2026-04-05T23:00:00Z', timezone: 'Europe/London' })).toBe(false);
    expect(endsEarly({ from: '2026-04-05T23:00:00Z', toExclusive: '2026-12-03T11:45:00Z', timezone: 'Europe/London' })).toBe(true);
  });

  it('shortens a hash', () => {
    expect(shortHash('a'.repeat(64))).toBe(`${'a'.repeat(8)}…${'a'.repeat(6)}`);
    expect(shortHash('short')).toBe('short');
  });
});

describe('taxVaults', () => {
  const record = (vaultId: string, network: VaultRecord['network'], status: VaultRecord['status'] = 'accepted') =>
    ({ vaultId, network, status, stakeScriptHash: vaultId.slice(0, 56) }) as unknown as VaultRecord;

  it('is the stake script’s mainnet reward address, and nothing off mainnet', () => {
    expect(vaultStakeAddress(record('7f'.repeat(32), 'mainnet'))).toMatch(/^stake17[0-9a-z]{52}$/);
    expect(vaultStakeAddress(record('7f'.repeat(32), 'preprod'))).toBeUndefined();
  });

  it('offers only other accepted mainnet vaults, at most 19', () => {
    const many = Array.from({ length: 25 }, (_, i) => record(i.toString(16).padStart(64, '1'), 'mainnet'));
    const list = [record('aa'.repeat(32), 'mainnet'), record('bb'.repeat(32), 'preprod'), record('cc'.repeat(32), 'mainnet', 'candidate'), ...many];
    const others = otherTaxVaults(list, 'aa'.repeat(32), r => r.vaultId.slice(0, 4));
    expect(others).toHaveLength(19);
    expect(others.every(o => o.stakeAddress.startsWith('stake17'))).toBe(true);
    expect(others.some(o => o.vaultId === 'aa'.repeat(32) || o.vaultId === 'bb'.repeat(32) || o.vaultId === 'cc'.repeat(32))).toBe(false);
  });
});

describe('HistoryViewSwitch', () => {
  it('marks the view shown and asks for the other', async () => {
    const wrapper = mount(HistoryViewSwitch, { props: { modelValue: 'ledger' }, global: { config: { globalProperties: mockGlobalProperties({ $t: (k: string) => k }) } } });
    // A radio group (GSegmented): the shown view is the checked radio.
    const group = wrapper.get('[data-test="history-view-switch"]');
    expect(group.attributes('role')).toBe('radiogroup');
    expect(group.attributes('aria-label')).toBe('tax.view.label');
    expect(wrapper.get('[data-test="history-view-ledger"]').attributes('aria-checked')).toBe('true');
    expect(wrapper.get('[data-test="history-view-tax"]').attributes('aria-checked')).toBe('false');
    expect(wrapper.get('[data-test="history-view-tax"]').text()).toBe('tax.view.tax');
    await wrapper.get('[data-test="history-view-tax"]').trigger('click');
    expect(wrapper.emitted('update:modelValue')).toEqual([['tax']]);
  });
});
