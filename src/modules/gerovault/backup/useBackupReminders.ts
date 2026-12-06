/**
 * The dated backup path reminders (GV-70) for the notifications bell: the logged wallet's accepted
 * vaults whose date is 90 days away or less, or passed, and whose owners have not moved them yet.
 * Worked out from the stored vaults whenever asked (the bell opening, a wallet switch): no push and
 * no server is needed, so a reminder shows with push turned off.
 *
 * ONE shared state per page, as `useClosedVaultDeposits`. Only with the GeroVault flag on. A failed
 * read keeps what it had; a wallet switch empties the list at once.
 */
import { computed, ref } from 'vue';
import { vaultStore } from '@/db/vaultStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { walletStore } from '@/stores/walletStore';
import type { VaultStore } from '@/modules/gerovault/contracts';
import { needsBackupReminder, vaultBackupStatus, type VaultBackupStatus } from './backupCountdown';

const reminders = ref<readonly VaultBackupStatus[]>([]);
const count = computed(() => reminders.value.length);
let forWallet: number | null = null;
let running: Promise<void> | null = null;

export interface BackupReminderDeps {
  readonly now?: () => number;
  readonly store?: Pick<VaultStore, 'list'>;
  readonly walletId?: () => number | null;
  readonly enabled?: () => boolean;
}

/** The vaults of the wallet that need a backup reminder, the nearest date first. */
export async function readBackupReminders(walletId: number, deps: BackupReminderDeps = {}): Promise<VaultBackupStatus[]> {
  const store = deps.store ?? vaultStore;
  const now = (deps.now ?? Date.now)();
  const found: VaultBackupStatus[] = [];
  for (const record of await store.list(walletId, { status: 'accepted' })) {
    const status = vaultBackupStatus(record, now);
    if (status && needsBackupReminder(record, status)) found.push(status);
  }
  return found.sort((a, b) => a.countdown.opensAtMs - b.countdown.opensAtMs);
}

export function useBackupReminders(deps: BackupReminderDeps = {}) {
  const walletIdOf = deps.walletId ?? (() => {
    const id = (walletStore.loggedWallet as { id?: unknown } | null | undefined)?.id;
    return typeof id === 'number' ? id : null;
  });
  const enabled = deps.enabled ?? (() => featureFlagsStore.isVaultsEnabled());

  async function refresh(): Promise<void> {
    const id = walletIdOf();
    if (id !== forWallet) {
      reminders.value = [];
      forWallet = id;
    }
    if (id === null || !enabled()) {
      reminders.value = [];
      return;
    }
    running ??= readBackupReminders(id, deps)
      .then(found => { if (forWallet === id) reminders.value = found; })
      .catch(() => undefined)
      .finally(() => { running = null; });
    await running;
  }

  return { reminders, count, refresh };
}
