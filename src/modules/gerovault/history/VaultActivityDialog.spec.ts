// The activity log (GV-113), mounted: each request's acts with who, which device and how it is
// backed; a signature imported by file is never shown as signed by a device; the export writes the
// worker's file and asks for memos only when switched on. Text set in the script renders in English,
// template text as keys.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { GEROVAULT_PROPOSAL_CLIENT, type ActivityEntryView, type ProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import VaultActivityDialog from './VaultActivityDialog.vue';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const VAULT = 'ab'.repeat(32);
const P1 = '11'.repeat(16);
const P2 = '22'.repeat(16);
const entries: ActivityEntryView[] = [
  { proposalId: P1, txId: 'cd'.repeat(32), memo: 'Q4 payroll', kind: 'proposed', credential: 'aa', device: { deviceId: 'd1', label: 'Adam laptop', removed: false }, at: 1_796_000_000_000, proof: 'signed' },
  { proposalId: P1, txId: 'cd'.repeat(32), memo: 'Q4 payroll', kind: 'signed', credential: 'bb', via: 'file', at: 1_796_000_100_000, proof: 'file' },
  { proposalId: P2, memo: '', kind: 'proposed', proposerLabel: 'Bookkeeper', device: { deviceId: 'd9', removed: true }, at: 1_795_000_000_000, proof: 'none' },
];

function mountDialog() {
  const save = vi.fn();
  const client = {
    activity: vi.fn(async () => ({ entries })),
    exportActivity: vi.fn(async () => ({ text: '{"format":"gero-vault-activity/v1"}\n' })),
  };
  const wrapper = mount(VaultActivityDialog, {
    props: { isOpen: true, walletId: 3, vaultId: VAULT, ownerName: (c: string) => ({ aa: 'Adam', bb: 'Dana' })[c] ?? c, save, now: () => Date.UTC(2026, 11, 3) },
    global: {
      plugins: [createTestVuetify()],
      provide: { [GEROVAULT_PROPOSAL_CLIENT as symbol]: client as unknown as ProposalClient },
      config: { globalProperties: mockGlobalProperties({ $t }) },
    },
    attachTo: document.body,
  });
  return { wrapper, save, client };
}

const all = (test: string) => Array.from(document.body.querySelectorAll(`[data-test="${test}"]`)) as HTMLElement[];
const one = (test: string) => document.body.querySelector(`[data-test="${test}"]`) as HTMLElement | null;

describe('the activity log', () => {
  it('lists each request’s acts with who, the device and how each is backed', async () => {
    const { client } = mountDialog();
    await flushPromises();
    expect(client.activity).toHaveBeenCalledWith(3, VAULT);
    const first = one(`vault-activity-request-${P1}`) as HTMLElement;
    expect(first.textContent).toContain('Q4 payroll');
    const acts = Array.from(first.querySelectorAll('[data-test="vault-activity-act"]')).map(a => a.textContent ?? '');
    expect(acts[0]).toContain('gerovault.activity.kind.proposed {"name":"Adam"}');
    expect(acts[0]).toContain('Adam laptop');
    expect(acts[0]).toContain("Signed by the sender's device");
    // By file: its device is not known, and it is never shown as signed by a device.
    expect(acts[1]).toContain('By file, device unknown');
    expect(acts[1]).toContain('No device signature');
    expect(acts[1]).not.toContain("Signed by the sender's device");
    // A proposer device's act, from a device removed since, with no frame kept.
    const second = one(`vault-activity-request-${P2}`) as HTMLElement;
    expect(second.textContent).toContain('Request without a note');
    expect(second.textContent).toContain('(proposer)');
    expect(second.textContent).toContain('A removed device');
    expect(second.textContent).toContain('Proof not stored on this device');
    // Every time is this device's: said on every line.
    expect(all('vault-activity-meta').every(m => (m.textContent ?? '').includes('seen here'))).toBe(true);
  });

  it('exports the worker’s file, with memos only when switched on', async () => {
    const { save, client } = mountDialog();
    await flushPromises();
    one('vault-activity-export')?.click();
    await flushPromises();
    expect(client.exportActivity).toHaveBeenLastCalledWith(3, VAULT, false);
    expect(save).toHaveBeenCalledWith(`gerovault-${VAULT.slice(0, 8)}-activity-2026-12-03.json`, '{"format":"gero-vault-activity/v1"}\n');
    (one('vault-activity-memos')?.querySelector('input') as HTMLInputElement).click();
    await flushPromises();
    one('vault-activity-export')?.click();
    await flushPromises();
    expect(client.exportActivity).toHaveBeenLastCalledWith(3, VAULT, true);
  });
});
