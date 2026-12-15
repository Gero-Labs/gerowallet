// The Trezor sheet (GV-107): an attestation shows the path and the digest as the device does, a
// vault transaction lists what the device shows and each key path it signs with, and says that
// withdrawals appear on the device only with all details shown.
import { afterEach, describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { createVuetify } from 'vuetify';
import TrezorPromptSheet from './TrezorPromptSheet.vue';
import { trezorPrompt } from './trezorPrompt';
import type { DevicePreview } from '@/modules/gerovault/ledger/devicePreview';

const vuetify = createVuetify();
const H = 0x80000000;

const SIGN: DevicePreview = {
  outputs: [{ address: 'addr_test1payee', ada: '2', tokens: [], change: false }, { address: 'addr_test1vault', ada: '7.5', tokens: [], change: true }],
  fee: '0.2',
  certificates: [{ kind: 'stakeDeregister', deposit: '2' }],
  withdrawals: [{ account: 'stake_test1vault', ada: '3' }],
  votes: [],
  more: true,
  paths: [[H + 1854, H + 1815, H, 0, 3], [H + 1854, H + 1815, H, 2, 3]],
  validFrom: true,
};

function render() {
  return mount(TrezorPromptSheet, {
    global: {
      plugins: [vuetify],
      mocks: { $t: (key: string, args?: Record<string, unknown>) => (args ? `${key}:${Object.values(args).join(',')}` : key) },
      stubs: { BaseDialog: { template: '<div><slot /></div>' } },
    },
  });
}

const byTest = (w: ReturnType<typeof render>, id: string) => w.find(`[data-test="${id}"]`);

afterEach(() => {
  trezorPrompt.current = null;
});

describe('the Trezor sheet', () => {
  it('shows an attestation\'s path and digest, grouped as the eye compares them', () => {
    trezorPrompt.current = { step: 'attest', kind: 'invite', path: "m/1854'/1815'/0'/0/3", digest: 'ab'.repeat(32) };
    const w = render();
    expect(byTest(w, 'trezor-prompt-path').text()).toBe("m/1854'/1815'/0'/0/3");
    expect(byTest(w, 'trezor-prompt-digest').text()).toBe(Array(16).fill('abab').join(' '));
    expect(w.text()).toContain('gerovault.trezor.confirm.kind.invite');
    expect(w.text()).toContain('gerovault.trezor.minVersion');
  });

  it('lists a vault transaction as the device shows it, with each key path and the notes for what it lists apart', () => {
    trezorPrompt.current = { step: 'sign', sign: SIGN };
    const w = render();
    expect(byTest(w, 'ledger-prompt-change').exists()).toBe(true);
    expect(byTest(w, 'ledger-prompt-withdrawals').text()).toContain('stake_test1vault');
    expect(byTest(w, 'ledger-prompt-fee').text()).toContain('0.2');
    expect(byTest(w, 'trezor-prompt-paths').text()).toContain("m/1854'/1815'/0'/0/3");
    expect(byTest(w, 'trezor-prompt-paths').text()).toContain("m/1854'/1815'/0'/2/3");
    expect(byTest(w, 'trezor-prompt-details').text()).toBe('gerovault.trezor.sign.details');
    expect(byTest(w, 'trezor-prompt-valid-from').text()).toBe('gerovault.trezor.sign.validFrom');
    // A required signer or a metadata hash: the device shows it, the list above does not.
    expect(byTest(w, 'trezor-prompt-more').text()).toBe('gerovault.trezor.sign.more');
  });

  it('asks to share the public keys otherwise, and is closed with no request', () => {
    trezorPrompt.current = { step: 'export' };
    expect(render().text()).toContain('gerovault.trezor.export.body');
    trezorPrompt.current = null;
    expect(byTest(render(), 'trezor-prompt').exists()).toBe(true);
  });
});
