// Review finding (medium): a printable token name and a binary one can read the same on the sheet
// ("c0ff" as text, the bytes c0ff as hex). Details shows each name's exact bytes, so they differ there.
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import VaultValue from './VaultValue.vue';

const POLICY = 'c1'.repeat(28);
const TEXT_NAME = '63306666'; // "c0ff" as text
const BINARY_NAME = 'c0ff';
const value = { lovelace: 2_000_000n, tokens: [{ policyId: POLICY, assetNameHex: TEXT_NAME, quantity: 1n }, { policyId: POLICY, assetNameHex: BINARY_NAME, quantity: 1n }] };
const $t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

const mountWith = (details: boolean) => mount(VaultValue, {
  props: { value, details },
  global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
});

describe('VaultValue', () => {
  it('shows each token name\'s exact bytes in Details, so look-alike names differ there', () => {
    const lines = mountWith(true).findAll('[data-test="vault-value-name-hex"]').map(l => l.text());
    expect(lines).toEqual([`gerovault.spend.tokenNameHex {"hex":"${TEXT_NAME}"}`, `gerovault.spend.tokenNameHex {"hex":"${BINARY_NAME}"}`]);
  });

  it('keeps the bytes out of the plain view', () => {
    expect(mountWith(false).find('[data-test="vault-value-name-hex"]').exists()).toBe(false);
  });
});
