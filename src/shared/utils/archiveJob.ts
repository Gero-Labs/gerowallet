import type { Wallet } from '@/models/types';
import { encodeWalletRecords, parseWalletBackup, type Entry } from './walletArchive';
import type { verifyRestoreAccounts } from '@/modules/welcome/backup/verifyAccounts';

export type ArchiveWork =
  | { action: 'seal'; records: unknown[]; password: string }
  | { action: 'open'; text: string; password: string }
  | { action: 'verify'; rows: Wallet[]; password: string };
export type Result<T extends ArchiveWork> = T extends { action: 'seal' }
  ? string
  : T extends { action: 'open' }
    ? Entry[]
    : Awaited<ReturnType<typeof verifyRestoreAccounts>>;

// The worker handles password operations only. WebAuthn requires a user
// gesture in the extension document and stays on its own verification path.
export async function execute(job: ArchiveWork) {
  switch (job.action) {
    case 'seal':
      return encodeWalletRecords(job.records, job.password);
    case 'open':
      if (job.text.startsWith('ETERNL_V2:')) {
        const { openHardwareInventory } = await import('@/modules/welcome/eternl/hardwareInventory');
        return openHardwareInventory(job.text, job.password);
      }
      return parseWalletBackup(job.text, job.password);
    case 'verify': {
      if (job.rows[0]?.encryptionMethod !== 'password') throw new Error('Expected a password wallet');
      const { verifyRestoreAccounts: verify } = await import('@/modules/welcome/backup/verifyAccounts');
      return verify(job.rows, job.password, new AbortController().signal);
    }
  }
}
