// The Ledger sheet while a vault transaction waits on the device: every token, certificate,
// withdrawal and vote the device shows, and a line for the rest.
import { afterEach, describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { createVuetify } from 'vuetify';
import LedgerPromptSheet from './LedgerPromptSheet.vue';
import { ledgerPrompt } from './ledgerPrompt';
import type { DevicePreview } from './devicePreview';

const vuetify = createVuetify();

const SIGN: DevicePreview = {
  outputs: [
    { address: 'addr_test1payee', ada: '2', tokens: [{ fingerprint: 'asset1abc', id: `${'cd'.repeat(28)}#4142`, quantity: '42' }], change: false },
    { address: 'addr_test1vault', ada: '7.5', tokens: [], change: true },
  ],
  fee: '0.2',
  certificates: [
    { kind: 'stakeVoteDelegate', pool: 'pool1xyz', drep: { id: 'drep1abc' } },
    { kind: 'voteDelegate', drep: { fixed: 'noConfidence' } },
    { kind: 'drepRegister', deposit: '500' },
  ],
  withdrawals: [{ account: 'stake_test1vault', ada: '3' }],
  votes: [{ action: 'ab#1', vote: 'no' }],
  more: true,
  paths: [[0x80000000 + 1854, 0x80000000 + 1815, 0x80000000, 0, 3]],
  validFrom: false,
};

function render() {
  return mount(LedgerPromptSheet, {
    global: {
      plugins: [vuetify],
      mocks: { $t: (key: string, args?: Record<string, unknown>) => (args ? `${key}:${Object.values(args).join(',')}` : key) },
      stubs: { BaseDialog: { template: '<div><slot /></div>' } },
    },
  });
}

const byTest = (w: ReturnType<typeof render>, id: string) => w.find(`[data-test="${id}"]`);

afterEach(() => {
  ledgerPrompt.current = null;
});

describe('the Ledger sheet for a vault transaction', () => {
  it('lists tokens, certificates, withdrawals, votes and the rest', () => {
    ledgerPrompt.current = { step: 'sign', sign: SIGN };
    const w = render();
    const token = byTest(w, 'ledger-prompt-token');
    expect(token.text()).toContain('asset1abc');
    expect(token.text()).not.toContain('#4142');
    expect(token.text()).toContain('42');
    expect(byTest(w, 'ledger-prompt-change').exists()).toBe(true);
    const certs = byTest(w, 'ledger-prompt-certificates').text();
    expect(certs).toContain('gerovault.ledger.sign.cert.stakeVoteDelegate');
    expect(certs).toContain('pool1xyz');
    expect(certs).toContain('drep1abc');
    expect(certs).toContain('gerovault.staking.voteNoConfidence');
    expect(certs).toContain('gerovault.ledger.sign.deposit:500');
    expect(byTest(w, 'ledger-prompt-withdrawals').text()).toContain('stake_test1vault');
    expect(byTest(w, 'ledger-prompt-votes').text()).toContain('ab#1');
    expect(byTest(w, 'ledger-prompt-votes').text()).toContain('governance.voteChoice.no');
    expect(byTest(w, 'ledger-prompt-more').exists()).toBe(true);
  });

  it('names the two signatures of a DRep key announcement, and explains the unusual path above index 0', () => {
    const digest = 'ab'.repeat(32);
    ledgerPrompt.current = { step: 'attest', kind: 'drepKey', signer: 'payment', index: 2, path: "m/1854'/1815'/0'/0/2", digest };
    let w = render();
    expect(w.text()).toContain('gerovault.ledger.confirm.kind.drepKey');
    expect(byTest(w, 'ledger-prompt-drep-path').exists()).toBe(false);
    ledgerPrompt.current = { step: 'attest', kind: 'drepKey', signer: 'drep', index: 2, path: "m/1854'/1815'/0'/3/2", digest };
    w = render();
    expect(w.text()).toContain('gerovault.ledger.confirm.kind.drepPossession');
    expect(byTest(w, 'ledger-prompt-path').text()).toBe("m/1854'/1815'/0'/3/2");
    expect(byTest(w, 'ledger-prompt-drep-path').text()).toBe('gerovault.ledger.sign.drepPath');
    // At index 0 the device shows no warning, so neither does the sheet.
    ledgerPrompt.current = { step: 'attest', kind: 'drepKey', signer: 'drep', index: 0, path: "m/1854'/1815'/0'/3/0", digest };
    expect(byTest(render(), 'ledger-prompt-drep-path').exists()).toBe(false);
  });

  it('shows no empty sections for a plain payment', () => {
    ledgerPrompt.current = { step: 'sign', sign: { ...SIGN, certificates: [], withdrawals: [], votes: [], more: false } };
    const w = render();
    expect(byTest(w, 'ledger-prompt-certificates').exists()).toBe(false);
    expect(byTest(w, 'ledger-prompt-withdrawals').exists()).toBe(false);
    expect(byTest(w, 'ledger-prompt-votes').exists()).toBe(false);
    expect(byTest(w, 'ledger-prompt-more').exists()).toBe(false);
    expect(byTest(w, 'ledger-prompt-fee').text()).toContain('0.2');
  });
});
