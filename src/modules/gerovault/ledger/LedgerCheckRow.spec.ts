// The "Check on your Ledger" row: one line and the action; a match becomes a chip on the same row
// with "Check again", a failure says why underneath.
import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createVuetify } from 'vuetify';
import { LedgerVaultError } from './ledgerVaultRules';

const mocks = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock('./scriptCheckFlow', () => ({ checkVaultOnLedger: mocks.check }));
vi.mock('@/shared/utils/ledger', () => ({ default: {} }));

import LedgerScriptCheck from './LedgerScriptCheck.vue';

const vuetify = createVuetify();

function render() {
  return mount(LedgerScriptCheck, {
    props: { wallet: { publicKey: 'xpub' }, record: {} as never },
    global: { plugins: [vuetify], mocks: { $t: (key: string) => key }, stubs: { InfoTooltip: true } },
  });
}

const byTest = (w: ReturnType<typeof render>, id: string) => w.find(`[data-test="${id}"]`);

describe('the Ledger check row', () => {
  it('shows one short line and the action, the detail in the tooltip', () => {
    const w = render();
    expect(w.text()).toContain('gerovault.ledger.check.text');
    expect(w.text()).not.toContain('gerovault.ledger.check.info');
    expect(byTest(w, 'ledger-script-check-run').text()).toContain('gerovault.ledger.check.action');
  });

  it('turns a match into a chip on the same row, with Check again', async () => {
    mocks.check.mockResolvedValueOnce(undefined);
    const w = render();
    await byTest(w, 'ledger-script-check-run').trigger('click');
    await flushPromises();
    expect(byTest(w, 'ledger-script-check-ok').text()).toContain('gerovault.ledger.check.ok');
    expect(byTest(w, 'ledger-script-check-run').text()).toContain('gerovault.ledger.check.again');
    expect(byTest(w, 'ledger-script-check-problem').exists()).toBe(false);
  });

  it('says why underneath when the device disagrees', async () => {
    mocks.check.mockRejectedValueOnce(new LedgerVaultError('LEDGER_SCRIPT_MISMATCH', { role: 'stake' }));
    const w = render();
    await byTest(w, 'ledger-script-check-run').trigger('click');
    await flushPromises();
    expect(byTest(w, 'ledger-script-check-problem').text()).toContain('gerovault.ledger.error.scriptMismatch');
    expect(byTest(w, 'ledger-script-check-ok').exists()).toBe(false);
  });
});
