// Export ledger (GV-45), mounted as the design draws it: the summary rows before export, every page
// read before the file is written, memos left out unless asked, the chosen format's file, the
// daily-close and legacy switches off until they can be filled, and the header preview in Details.
// Text set in the script renders in English, template text as keys.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { LedgerEntry } from './ledger';
import VaultExportDialog from './VaultExportDialog.vue';

enableAutoUnmount(afterEach);

const hash = (n: number) => n.toString(16).padStart(64, '0');
const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const sent: LedgerEntry = {
  txHash: hash(1), kind: 'sent', amount: { lovelace: 5_000_000n, tokens: [] }, counterparty: { address: 'addr_test1vzs0', party: 'external' },
  more: 0, fee: 170_000n, feeFromVault: true, inputs: [], outputs: [], left: { lovelace: 0n, tokens: [] }, arrived: { lovelace: 0n, tokens: [] },
};

function mountDialog() {
  const save = vi.fn();
  const loadAll = vi.fn(async () => undefined);
  const wrapper = mount(VaultExportDialog, {
    props: {
      isOpen: true,
      vaultId: 'ab'.repeat(32),
      vaultName: 'Ops treasury',
      network: 'preprod',
      history: [{ txHash: hash(1), blockHeight: 100, blockTime: 1_796_000_000 }, { txHash: hash(2), blockHeight: 4_995, blockTime: 1_795_999_000 }],
      entries: new Map([[hash(1), sent]]),
      proposals: new Map([[hash(1), { proposalId: 'p', memo: 'Rent', signed: [] }]]),
      more: true,
      loadAll,
      ownerName: (c: string) => c,
      tipHeight: 5000,
      save,
      now: () => Date.UTC(2026, 11, 1),
    },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
    attachTo: document.body,
  });
  return { wrapper, save, loadAll };
}

const byTest = (test: string) => document.body.querySelector(`[data-test="${test}"]`) as HTMLElement | null;

describe('exporting the ledger', () => {
  it('says what the file holds before it is written, as the design’s rows', async () => {
    mountDialog();
    await flushPromises();
    expect(byTest('vault-export-reconciled')?.textContent).toBe('gerovault.export.stat.ofTotal {"n":1,"total":2}');
    expect(byTest('vault-export-provider-only')?.textContent).toBe('gerovault.export.stat.marked {"n":1}');
    expect(byTest('vault-export-not-settled')?.textContent).toBe('gerovault.export.stat.marked {"n":1}');
    expect(byTest('vault-export-unpriced')?.textContent).toBe('gerovault.export.stat.emptyFiat {"assets":"ADA"}');
    expect(byTest('vault-export-more')).not.toBeNull();
    expect(byTest('vault-export-daily-close')?.querySelector('input')?.disabled).toBe(true);
    expect(byTest('vault-export-legacy')?.querySelector('input')?.disabled).toBe(true);
  });

  it('reads every page first, then writes the chosen format without the memos', async () => {
    const { save, loadAll, wrapper } = mountDialog();
    await flushPromises();
    byTest('vault-export-format-koinly_csv')?.click();
    await flushPromises();
    byTest('vault-export-download')?.click();
    await flushPromises();
    expect(loadAll).toHaveBeenCalledTimes(1);
    const [bytes, name] = save.mock.calls[0] as [Uint8Array, string];
    expect(name).toBe('gerovault-abababab-koinly-2026-12-01.csv');
    const text = new TextDecoder().decode(bytes);
    expect(text.split('\r\n')[0]).toContain('Net Worth Amount');
    expect(text).toContain('5.000000,ADA');
    expect(text).not.toContain('Rent');
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('writes Gero JSON by default, as the design selects it', async () => {
    const { save } = mountDialog();
    await flushPromises();
    byTest('vault-export-download')?.click();
    await flushPromises();
    const [, name] = save.mock.calls[0] as [Uint8Array, string];
    expect(name).toBe('gerovault-abababab-ledger-2026-12-01.json');
  });
});
