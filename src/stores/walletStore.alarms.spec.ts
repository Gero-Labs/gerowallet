import { describe, expect, it } from 'vitest';
import { AGENT_LINK_ALARM } from '@/chrome/agentBridge/config';
import { VAULT_REMINDER_ALARM } from '@/services/vaultProposals/proposalReminders';
import { SYSTEM_ALARMS } from './walletStore';

// A logout or a wallet switch clears the wallet's alarms. The vault reminders (GV-30) are the
// device's: cleared there, none would fire until the worker restarted.
describe('alarms a logout keeps', () => {
  it('keeps the vault reminder alarm', () => {
    expect(SYSTEM_ALARMS).toContain(VAULT_REMINDER_ALARM);
  });

  it('keeps the alarm that re-dials an AI assistant bridge', () => {
    // A pairing outlives a logout, so its alarm must too.
    expect(SYSTEM_ALARMS).toContain(AGENT_LINK_ALARM);
  });
});
