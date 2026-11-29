// "Blocked addresses" in the vault invitations settings: the list, Unblock on each row, and the
// field that blocks an address by hand. The list itself lives in the background.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import BlockedAddresses from './BlockedAddresses.vue';
import { blockedRows, shortAddress, stakeAddressOf } from './blockedDisplay';
import type { BlockedInviter } from './inviteClient';

enableAutoUnmount(afterEach);

const CRED_A = '11'.repeat(28);
const CRED_B = '22'.repeat(28);
const adam: BlockedInviter = { network: 'preprod', stakeCredential: CRED_A, label: 'Adam', blockedAt: 1_800_000_000_000, blockIds: ['x'] };
const byHand: BlockedInviter = { network: 'preprod', stakeCredential: CRED_B, handle: '$mallory', blockedAt: 1_800_000_100_000, blockIds: [] };

function open(client: Record<string, unknown>, walletId: number | null = 7) {
  return mount(BlockedAddresses, {
    props: { walletId, client } as never,
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t: (k: string) => k }) } },
    attachTo: document.body,
  });
}

const q = (test: string) => document.querySelector(`[data-test="${test}"]`);

describe('blockedDisplay', () => {
  it('shows the stake address of the credential on its network, shortened', () => {
    expect(stakeAddressOf('preprod', CRED_A)).toMatch(/^stake_test1u/);
    expect(stakeAddressOf('mainnet', CRED_A)).toMatch(/^stake1u/);
    expect(stakeAddressOf('preprod', 'zz')).toBeUndefined();
    const [row] = blockedRows([byHand]);
    expect(row).toMatchObject({ name: '$mallory', key: `preprod:${CRED_B}` });
    expect(row.address).toBe(shortAddress(stakeAddressOf('preprod', CRED_B)!));
    expect(row.address.length).toBeLessThan(24);
  });
});

describe('BlockedAddresses', () => {
  it('says there are none, and lists each blocked address with its name, short address and Unblock', async () => {
    const empty = open({ listBlocked: async () => [] });
    await flushPromises();
    expect(q('blocked-empty')?.textContent).toContain('gerovault.invitations.blocked.empty');
    expect(q('blocked-list')).toBeNull();
    empty.unmount();

    open({ listBlocked: async () => [byHand, adam] });
    await flushPromises();
    const rows = Array.from(document.querySelectorAll('[data-test="blocked-list"] li'));
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('$mallory');
    expect(rows[1].textContent).toContain('Adam');
    expect(rows[1].textContent).toContain('stake_test1u');
    expect(q(`blocked-unblock-${CRED_A}`)).not.toBeNull();
    expect(q('blocked-empty')).toBeNull();
  });

  it('blocks what was typed, clears the field and shows the new list; a refusal is said in the line kept for it', async () => {
    const blockAddress = vi.fn()
      .mockResolvedValueOnce({ ok: false, problem: 'SELF' })
      .mockResolvedValueOnce({ ok: true, blocked: [byHand] });
    open({ listBlocked: async () => [], blockAddress });
    await flushPromises();
    const field = document.querySelector('[data-test="blocked-entry"] input') as HTMLInputElement;
    const button = q('blocked-block') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(q('blocked-note')).not.toBeNull();

    field.value = ' $mallory ';
    field.dispatchEvent(new Event('input'));
    await flushPromises();
    button.click();
    await flushPromises();
    expect(blockAddress).toHaveBeenCalledWith(7, '$mallory');
    expect(q('blocked-note')?.textContent).toContain('gerovault.invite.resolve.SELF');
    expect(field.value.trim()).toBe('$mallory');

    button.click();
    await flushPromises();
    expect(q('blocked-note')?.textContent).toContain('gerovault.invitations.blocked.done');
    expect(field.value).toBe('');
    expect(document.querySelectorAll('[data-test="blocked-list"] li')).toHaveLength(1);
  });

  it('Unblock removes the row; a block gero-sync could not lift keeps the row and says so', async () => {
    const unblock = vi.fn()
      .mockResolvedValueOnce({ blocked: [adam], pending: 1 })
      .mockResolvedValueOnce({ blocked: [], pending: 0 });
    open({ listBlocked: async () => [adam], unblock });
    await flushPromises();
    (q(`blocked-unblock-${CRED_A}`) as HTMLButtonElement).click();
    await flushPromises();
    expect(unblock).toHaveBeenCalledWith('preprod', CRED_A);
    expect(q('blocked-note')?.textContent).toContain('gerovault.invitations.blocked.unblockPending');
    expect(document.querySelectorAll('[data-test="blocked-list"] li')).toHaveLength(1);

    (q(`blocked-unblock-${CRED_A}`) as HTMLButtonElement).click();
    await flushPromises();
    expect(q('blocked-note')?.textContent).toContain('gerovault.invitations.blocked.unblocked');
    expect(q('blocked-empty')).not.toBeNull();
  });

  it('with no wallet open nothing can be added, and an older background reads as an empty list', async () => {
    open({ listBlocked: async () => { throw new Error('UNAVAILABLE'); } }, null);
    await flushPromises();
    expect(q('blocked-empty')?.textContent).toContain('gerovault.invitations.blocked.empty');
    expect((q('blocked-block') as HTMLButtonElement).disabled).toBe(true);
  });
});
