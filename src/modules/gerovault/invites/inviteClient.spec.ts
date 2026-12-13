// "Link this device" on a vault's screen (GV-105 review): the call fails unless this device's own
// binding was made, so the dialog that asked stays open instead of closing as if it had worked.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const messaging = vi.hoisted(() => ({ answer: null as unknown }));
vi.mock('@/chrome/messaging', () => ({
  Messaging: { sendToBackgroundFromOptions: vi.fn(async () => messaging.answer) },
}));

import { InviteClientError, inviteClient } from './inviteClient';

const VAULT = 'ab'.repeat(32);

describe('unlockVaultLink', () => {
  beforeEach(() => {
    messaging.answer = null;
  });

  it.each(['waiting', 'done'] as const)('answers %s once the binding was made', async linking => {
    messaging.answer = { data: { success: true, result: linking } };
    await expect(inviteClient.unlockVaultLink(7, VAULT, { password: 'p' })).resolves.toBe(linking);
  });

  it('fails while the vault is still locked', async () => {
    messaging.answer = { data: { success: true, result: 'locked' } };
    await expect(inviteClient.unlockVaultLink(7, VAULT, { password: 'p' })).rejects.toBeInstanceOf(InviteClientError);
  });

  it('passes a refusal on the Ledger on with its code', async () => {
    messaging.answer = { data: { success: false, error: 'LEDGER_REJECTED' } };
    await expect(inviteClient.unlockVaultLink(7, VAULT, { password: 'p' })).rejects.toMatchObject({ code: 'LEDGER_REJECTED' });
  });
});
