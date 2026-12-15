/**
 * "Check this vault on your Ledger" (GV-105): the device computes the vault's payment and stake
 * script hashes from the scripts, showing every part and each of its own keys as a path, and both
 * must equal the vault record's. The device first proves it holds this wallet (its CIP-1852 account
 * #0 key), so a mismatch means the scripts, not the Ledger.
 */
import type { Wallet } from '@/models/types';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { assertOwnLedger } from './ledgerAttester';
import { ledgerPrompt } from './ledgerPrompt';
import { checkVaultScripts, exportVaultAccountKeys, withLedgerVaultDevice, type LedgerVaultDevice } from './ledgerVaultDevice';
import { LedgerVaultError } from './ledgerVaultRules';

type CheckedRecord = Pick<VaultRecord, 'paymentScriptCbor' | 'stakeScriptCbor' | 'paymentScriptHash' | 'stakeScriptHash' | 'ownIndex' | 'participants'>;

/** Resolves when the device agrees with `record`; throws `LedgerVaultError` otherwise. */
export async function checkVaultOnLedger(
  wallet: Pick<Wallet, 'publicKey'>,
  record: CheckedRecord,
  run: <T>(use: (device: LedgerVaultDevice) => Promise<T>) => Promise<T> = withLedgerVaultDevice,
): Promise<void> {
  const self = record.participants.find(p => p.self);
  if (!self) throw new LedgerVaultError('LEDGER_WRONG_DEVICE');
  try {
    await run(async (device) => {
      // Three requests on the device, said as such: the keys, then each script.
      ledgerPrompt.current = { step: 'export', progress: { n: 1, total: 3 } };
      assertOwnLedger(wallet, await exportVaultAccountKeys(device));
      await checkVaultScripts(device, {
        paymentScriptCbor: record.paymentScriptCbor,
        stakeScriptCbor: record.stakeScriptCbor,
        paymentScriptHash: record.paymentScriptHash,
        stakeScriptHash: record.stakeScriptHash,
        ownIndex: record.ownIndex,
        ownKeyHashes: { payment: self.credential, stake: self.stakeKeyHash },
      }, (role, hash) => { ledgerPrompt.current = { step: 'script', role, hash, progress: { n: role === 'payment' ? 2 : 3, total: 3 } }; });
    });
  } finally {
    ledgerPrompt.current = null;
  }
}
