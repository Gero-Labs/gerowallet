import { debugWarn } from '@/utils/debug';
import { removePrivate } from '@/utils/privateStore';

// Older Cardano builds paired with a Windows helper. Forget only that record.
// Midnight has its own setup and can still use the optional browser permission.
export async function clearRetiredOwnershipPairing(reason: string): Promise<void> {
  if (reason !== 'update') return;
  try {
    await removePrivate('io.gerowallet.ownership.pairing.v1');
  } catch {
    // The next extension update retries the idempotent deletion.
    debugWarn('Could not clear the retired Cardano ownership pairing.');
  }
}
