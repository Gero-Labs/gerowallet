// The recipient of a vault payment (GV-99): every refusal, the handle states, contact and vault
// matching, and that a picked address never follows a contact edited later.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick, reactive } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { RecipientRefused, checkRecipient, matchRecipients, resolveHandle, type RecipientValue } from './recipientModel';
import VaultRecipientField from './VaultRecipientField.vue';

enableAutoUnmount(afterEach);

const VAULT_PAYMENT = 'a1'.repeat(28);
const OTHER_SCRIPT = 'c3'.repeat(28);
const KEY = 'd4'.repeat(28);

function address(network: 0 | 1, payment: { script: boolean; hash: string }, stake?: string): Cardano.Address {
  const cred = (c: { script: boolean; hash: string }): Cardano.Credential => ({ type: c.script ? Cardano.CredentialType.ScriptHash : Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(c.hash) });
  return stake
    ? Cardano.BaseAddress.fromCredentials(network, cred(payment), cred({ script: false, hash: stake })).toAddress()
    : Cardano.EnterpriseAddress.fromCredentials(network, cred(payment)).toAddress();
}

const vaultOther = address(0, { script: true, hash: OTHER_SCRIPT }, KEY);
const context = {
  networkId: 0 as const,
  paymentScriptHash: VAULT_PAYMENT,
  knownVaults: [{ vaultId: 'v2', name: 'Payroll', baseAddressHex: vaultOther.toBytes() }],
};
const PAYEE = address(0, { script: false, hash: KEY }, KEY).toBech32();

describe('checkRecipient', () => {
  it('takes a key address on the vault network as it is', () => {
    expect(checkRecipient(PAYEE, context, { kind: 'address' })).toEqual({ address: PAYEE, source: { kind: 'address' }, scriptWarning: false });
  });

  it("refuses the vault's own payment script with any stake part, and says so for a handle", () => {
    const self = address(0, { script: true, hash: VAULT_PAYMENT }, KEY).toBech32();
    expect(() => checkRecipient(self, context, { kind: 'address' })).toThrow(expect.objectContaining({ refusal: 'self' }));
    expect(() => checkRecipient(self, context, { kind: 'handle', handle: '$ops', resolvedAtMs: 1 })).toThrow(expect.objectContaining({ refusal: 'self_handle' }));
  });

  it('refuses an address of another network and text that is no address', () => {
    expect(() => checkRecipient(address(1, { script: false, hash: KEY }).toBech32(), context, { kind: 'address' })).toThrow(expect.objectContaining({ refusal: 'wrong_network' }));
    expect(() => checkRecipient('addr_test1nonsense', context, { kind: 'address' })).toThrow(expect.objectContaining({ refusal: 'unreadable' }));
  });

  it('warns about a script address unless it is one of the owner\'s vaults', () => {
    expect(checkRecipient(address(0, { script: true, hash: 'e5'.repeat(28) }).toBech32(), context, { kind: 'address' }).scriptWarning).toBe(true);
    expect(checkRecipient(vaultOther.toBech32(), context, { kind: 'vault', vaultId: 'v2', name: 'Payroll' }).scriptWarning).toBe(false);
  });
});

describe('resolveHandle', () => {
  it('refuses on a testnet and for a malformed handle, without asking', async () => {
    const read = vi.fn();
    await expect(resolveHandle('$carol', false, read)).rejects.toMatchObject({ refusal: 'handle_testnet' });
    await expect(resolveHandle('$not a handle', true, read)).rejects.toMatchObject({ refusal: 'handle_invalid' });
    expect(read).not.toHaveBeenCalled();
  });

  it('answers the address, or not found, or unreachable', async () => {
    await expect(resolveHandle('$Carol', true, async h => ({ status: 200, data: { resolved_addresses: { ada: `addr-for-${h}` } } }))).resolves.toEqual({ address: 'addr-for-carol' });
    await expect(resolveHandle('$carol', true, async () => { throw Object.assign(new Error('x'), { response: { status: 404 } }); })).rejects.toMatchObject({ refusal: 'handle_not_found' });
    await expect(resolveHandle('$carol', true, async () => ({ status: 200, data: {} }))).rejects.toMatchObject({ refusal: 'handle_not_found' });
    await expect(resolveHandle('$carol', true, async () => { throw new Error('network'); })).rejects.toMatchObject({ refusal: 'handle_unreachable' });
  });
});

describe('matchRecipients', () => {
  const contacts = {
    a: { name: 'Dana Reyes', address: 'addr_test1aaaa9x7k2q' },
    b: { name: 'Payments desk', address: 'addr_test1bbbbz0m3e2', handle: '$paydesk' },
  };
  const vaults = [{ vaultId: 'v2', name: 'Payroll vault', address: 'addr_test1cccc4kq7tn' }];

  it('matches on name, handle and the last characters of the address, vaults first', () => {
    expect(matchRecipients('pay', contacts, vaults).map(m => m.name)).toEqual(['Payroll vault', 'Payments desk']);
    expect(matchRecipients('$paydesk', contacts, vaults).map(m => m.name)).toEqual(['Payments desk']);
    expect(matchRecipients('x7k2q', contacts, vaults).map(m => m.name)).toEqual(['Dana Reyes']);
  });

  it('lists everything for an empty query', () => {
    expect(matchRecipients('', contacts, vaults)).toHaveLength(3);
  });
});

describe('the recipient field', () => {
  const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
  const global = { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } };

  function mountField(contacts: Record<string, { name: string; address: string }>, resolver?: (h: string, m: boolean) => Promise<{ address: string }>) {
    const value = reactive<{ v: RecipientValue }>({ v: { entry: '', choice: null } });
    const wrapper = mount(VaultRecipientField, {
      props: {
        modelValue: value.v,
        context,
        mainnet: true,
        contacts,
        vaults: [],
        ...(resolver ? { resolver } : {}),
        'onUpdate:modelValue': (next: RecipientValue) => { value.v = next; void wrapper.setProps({ modelValue: next }); },
      },
      global,
    });
    return { wrapper, value };
  }

  it('fixes the contact\'s address when it is picked: editing the contact afterwards changes nothing', async () => {
    const contacts = reactive({ [PAYEE]: { name: 'Dana Reyes', address: PAYEE } });
    const { wrapper, value } = mountField(contacts);
    await wrapper.get('[data-test="recipient-address"] input').setValue('dana');
    await wrapper.get('[data-test="recipient-match"]').trigger('click');
    await nextTick();
    expect(value.v.choice).toMatchObject({ address: PAYEE, source: { kind: 'contact', name: 'Dana Reyes' } });
    contacts[PAYEE].address = address(0, { script: false, hash: 'f6'.repeat(28) }).toBech32();
    contacts[PAYEE].name = 'Someone else';
    await nextTick();
    expect(value.v.choice?.address).toBe(PAYEE);
  });

  it('resolves a handle and shows the address in full, labelled as a handle', async () => {
    vi.useFakeTimers();
    const { wrapper, value } = mountField({}, async () => ({ address: PAYEE }));
    await wrapper.get('[data-test="recipient-address"] input').setValue('$carol-design');
    await vi.advanceTimersByTimeAsync(800);
    vi.useRealTimers();
    await nextTick();
    expect(value.v.choice).toMatchObject({ address: PAYEE, source: { kind: 'handle', handle: '$carol-design' } });
    expect(wrapper.get('[data-test="chunked-address"]').attributes('aria-label')).toBe(PAYEE);
  });

  it('shows the refusal under the field when the handle does not exist', async () => {
    const { wrapper, value } = mountField({}, async () => { throw new RecipientRefused('handle_not_found'); });
    await wrapper.get('[data-test="recipient-address"] input').setValue('$nobody');
    await wrapper.get('[data-test="recipient-address"] input').trigger('keydown', { key: 'Enter' });
    await new Promise(resolve => setTimeout(resolve, 0));
    await nextTick();
    expect(value.v.choice).toBeNull();
    expect(wrapper.text()).toContain('This handle doesn\'t exist');
  });
});
