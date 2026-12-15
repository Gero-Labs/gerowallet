/**
 * Page side of `GEROVAULT_ANNOUNCE_DREP_KEY` (`drepKeyFlow.ts`, GV-93): this wallet's DRep key
 * announcement for a vault, made in the background worker behind the spending password. Only the
 * announcement comes back (public keys and signatures), with its text form for copy and paste.
 * A Ledger wallet sends its device credential instead (`ledgerKeyAuth`): the worker has the device
 * sign through this page while the Ledger sheet shows what it asks (GV-109).
 *
 * Never log `password`.
 */
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { VaultSpendError, type VaultSpendErrorCode } from '@/modules/gerovault/spend/errors';
import { isLedgerVaultErrorCode } from '@/modules/gerovault/ledger/ledgerVaultRules';

export type SendToBackground = (request: { method: string; data: unknown }) => Promise<unknown>;

interface AnnounceReply {
  data?: { success?: unknown; announcement?: unknown; text?: unknown; error?: unknown };
}

const CODES: Readonly<Record<string, VaultSpendErrorCode>> = {
  'wrong-password': 'WRONG_PASSWORD',
  throttled: 'WRONG_PASSWORD',
  'not-found': 'UNSUPPORTED_WALLET',
  'not-supported': 'UNSUPPORTED_WALLET',
  'not-accepted': 'VAULT_NOT_ACCEPTED',
  'not-owner': 'NOT_AN_OWNER',
  'key-mismatch': 'KEY_MISMATCH',
  locked: 'UNSUPPORTED_WALLET',
};

const defaultSend: SendToBackground = request => Messaging.sendToBackgroundFromOptions(request);

/** A Ledger wallet's device credential for one announcement (`ledgerAttester.ts` `ledgerKeyAuth`). */
export interface DRepKeyLedgerAuth {
  readonly cardanoAccountKey: string;
  readonly multisigAccountKey: string;
  readonly attesterId: string;
}

/**
 * Throws `VaultSpendError`: `WRONG_PASSWORD` (detail `throttled` during a wait), `KEY_MISMATCH`,
 * `LEDGER` (detail the Ledger code) and the rest of `CODES`.
 */
export async function requestDRepKeyAnnouncement(
  input: { readonly walletId: number; readonly vaultId: string } & ({ readonly password: string } | { readonly ledger: DRepKeyLedgerAuth }),
  send: SendToBackground = defaultSend,
): Promise<{ readonly announcement: string; readonly text: string }> {
  const credential = 'ledger' in input ? { ledger: input.ledger } : { password: input.password };
  const reply = await send({
    method: MessageTypes.GEROVAULT_ANNOUNCE_DREP_KEY,
    data: { walletId: input.walletId, vaultId: input.vaultId, ...credential },
  }).catch(() => undefined) as AnnounceReply | null | undefined;
  const data = reply?.data;
  if (!data) throw new VaultSpendError('UNSUPPORTED_WALLET', 'The background did not answer', 'unavailable');
  if (data.success === true && typeof data.announcement === 'string' && typeof data.text === 'string') {
    return { announcement: data.announcement, text: data.text };
  }
  const error = typeof data.error === 'string' ? data.error : '';
  if (isLedgerVaultErrorCode(error)) throw new VaultSpendError('LEDGER', 'The DRep key was not announced on the Ledger', error);
  const code = Object.prototype.hasOwnProperty.call(CODES, error) ? CODES[error] : 'UNSUPPORTED_WALLET';
  throw new VaultSpendError(code, 'The DRep key was not announced', error === 'throttled' ? 'throttled' : undefined);
}
