import { describe, expect, it } from 'vitest';
import { VAULT_REMINDER_ALARM } from '@/services/vaultProposals/proposalReminders';
import { SYSTEM_ALARMS } from './walletStore';

// A logout or a wallet switch clears the wallet's alarms. The vault reminders (GV-30) are the
// device's: cleared there, none would fire until the worker restarted.
describe('alarms a logout keeps', () => {
  it('keeps the vault reminder alarm', () => {
    expect(SYSTEM_ALARMS).toContain(VAULT_REMINDER_ALARM);
  });
});
