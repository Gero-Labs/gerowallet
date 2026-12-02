/**
 * Page side of `GEROVAULT_ANNOUNCE_DREP_KEY` (`drepKeyFlow.ts`, GV-93): this wallet's DRep key
 * announcement for a vault, made in the background worker behind the spending password. Only the
 * announcement comes back (public keys and signatures), with its text form for copy and paste.
 *
 * Never log `password`.
 */
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { VaultSpendError, type VaultSpendErrorCode } from '@/modules/gerovault/spend/errors';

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

/** Throws `VaultSpendError`: `WRONG_PASSWORD` (detail `throttled` during a wait), `KEY_MISMATCH`, and the rest of `CODES`. */
export async function requestDRepKeyAnnouncement(
  input: { readonly walletId: number; readonly vaultId: string; readonly password: string },
  send: SendToBackground = defaultSend,
): Promise<{ readonly announcement: string; readonly text: string }> {
  const reply = await send({
    method: MessageTypes.GEROVAULT_ANNOUNCE_DREP_KEY,
    data: { walletId: input.walletId, vaultId: input.vaultId, password: input.password },
  }).catch(() => undefined) as AnnounceReply | null | undefined;
  const data = reply?.data;
  if (!data) throw new VaultSpendError('UNSUPPORTED_WALLET', 'The background did not answer', 'unavailable');
  if (data.success === true && typeof data.announcement === 'string' && typeof data.text === 'string') {
    return { announcement: data.announcement, text: data.text };
  }
  const error = typeof data.error === 'string' ? data.error : '';
  const code = Object.prototype.hasOwnProperty.call(CODES, error) ? CODES[error] : 'UNSUPPORTED_WALLET';
  throw new VaultSpendError(code, 'The DRep key was not announced', error === 'throttled' ? 'throttled' : undefined);
}
