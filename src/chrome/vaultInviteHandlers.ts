/**
 * The GeroVault invitation requests (`vaultInviteMessages.ts`), answered by the background with
 * `inviteService.ts`. Built from an injected service so they are tested as behaviour;
 * `background.ts` registers each with `app.addToOptions` (extension pages only).
 *
 * Every answer is `{ success: true, result }` or `{ success: false, error, details? }`, and
 * `sendResponse` runs exactly once on every path. `request.data` is never logged: it may hold the
 * spending password or a PassKey wallet's root key bytes, which are read here and passed on, never
 * kept.
 */
import { SENDER, TARGET } from '@/chrome/config';
import type { InviteService } from '@/services/vaultInvites/inviteService';
import type { LedgerKeyAuth, VaultKeyAuth } from '@/services/vaultInvites/inviteKeys';
import type { VaultInviteMessage } from './vaultInviteMessages';

interface Request {
  readonly id?: unknown;
  readonly data?: unknown;
}

type SendResponse = (response: { id: unknown; data: Record<string, unknown>; target: string; sender: string }) => void;
type Data = Record<string, unknown>;

/** A Ledger wallet's public account keys and attester id (GV-105); the service checks each. */
function ledgerAuthOf(value: unknown): LedgerKeyAuth | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Data;
  const [cardanoAccountKey, multisigAccountKey, attesterId] = [v['cardanoAccountKey'], v['multisigAccountKey'], v['attesterId']];
  if (typeof cardanoAccountKey !== 'string' || typeof multisigAccountKey !== 'string' || typeof attesterId !== 'string') return undefined;
  return { cardanoAccountKey, multisigAccountKey, attesterId };
}

/**
 * The credential in a request: a password string, a PassKey wallet's root key as a byte array, or
 * a Ledger, Keystone or Trezor wallet's public account keys with the id of the page that reaches the device.
 */
export function authOf(data: Data): VaultKeyAuth {
  const password = typeof data['password'] === 'string' ? data['password'] : undefined;
  const raw = data['privateKeyBytes'];
  const privateKeyBytes = Array.isArray(raw) && raw.length <= 128 && raw.every(b => Number.isInteger(b) && b >= 0 && b <= 255)
    ? Uint8Array.from(raw as number[])
    : undefined;
  const ledger = ledgerAuthOf(data['ledger']);
  // A Keystone's (GV-108) and a Trezor's (GV-107) credential have the Ledger's shape; the service
  // takes each only for its own wallet type.
  const keystone = ledgerAuthOf(data['keystone']);
  const trezor = ledgerAuthOf(data['trezor']);
  return {
    ...(password ? { password } : {}),
    ...(privateKeyBytes ? { privateKeyBytes } : {}),
    ...(ledger ? { ledger } : {}),
    ...(keystone ? { keystone } : {}),
    ...(trezor ? { trezor } : {}),
  };
}

export const VAULT_INVITE_ROUTES: Readonly<Record<VaultInviteMessage, (service: InviteService, data: Data) => Promise<unknown>>> = {
  GEROVAULT_INVITE_STATUS: s => s.status(),
  GEROVAULT_INVITE_RESOLVE: (s, d) => s.resolve({ walletId: d['walletId'], entry: d['entry'] }),
  GEROVAULT_INVITE_HOLDS: (s, d) => s.holds({ walletId: d['walletId'] }),
  GEROVAULT_STAGE_CHECK: (s, d) => s.stageCheck({ network: d['network'], adding: d['adding'], replacing: d['replacing'] }),
  GEROVAULT_STAGE_RESERVE: (s, d) => s.stageReserve({ network: d['network'], adding: d['adding'], replacing: d['replacing'] }),
  GEROVAULT_STAGE_RELEASE: (s, d) => s.stageRelease({ token: d['token'] }),
  GEROVAULT_SETUP_START: (s, d) => s.startSetup({ walletId: d['walletId'], auth: authOf(d), name: d['name'], owners: d['owners'], threshold: d['threshold'], replacing: d['replacing'] }),
  GEROVAULT_SETUP_UNLOCK: (s, d) => s.unlockSetup({ setupId: d['setupId'], auth: authOf(d) }),
  GEROVAULT_SETUP_TERMS: (s, d) => s.updateTerms({ setupId: d['setupId'], name: d['name'], owners: d['owners'], threshold: d['threshold'] }),
  GEROVAULT_SETUP_INVITE: (s, d) => s.invite({ setupId: d['setupId'], n: d['n'], stakeCredential: d['stakeCredential'], handle: d['handle'], label: d['label'] }),
  GEROVAULT_SETUP_LINK: (s, d) => s.link({ setupId: d['setupId'], kind: d['kind'], role: d['role'] }),
  GEROVAULT_SETUP_WITHDRAW_LINK: (s, d) => s.withdrawLink({ setupId: d['setupId'], joinTokenHash: d['joinTokenHash'] }),
  GEROVAULT_SETUP_REFRESH: (s, d) => s.refreshSetup({ setupId: d['setupId'] }),
  GEROVAULT_SETUP_REMIND: (s, d) => s.remind({ setupId: d['setupId'], n: d['n'] }),
  GEROVAULT_SETUP_REVOKE: (s, d) => s.revoke({ setupId: d['setupId'], n: d['n'] }),
  GEROVAULT_SETUP_VERIFIED: (s, d) => s.markVerified({ setupId: d['setupId'], n: d['n'] }),
  GEROVAULT_SETUP_CANCEL: (s, d) => s.cancelSetup({ setupId: d['setupId'] }),
  GEROVAULT_SETUP_COMPLETE: (s, d) => s.completeSetup({ setupId: d['setupId'], vaultId: d['vaultId'] }),
  GEROVAULT_SETUP_LIST: (s, d) => s.listSetups({ walletId: d['walletId'] }),
  GEROVAULT_SETUP_GET: (s, d) => s.getSetup({ setupId: d['setupId'] }),
  GEROVAULT_INVITES_LIST: s => s.refreshInvites(),
  GEROVAULT_INVITE_GET: (s, d) => s.getReceived({ ref: d['ref'] }),
  GEROVAULT_INVITE_OPEN_LINK: (s, d) => s.openLink({ text: d['text'], scanned: d['scanned'] }),
  GEROVAULT_INVITE_ACCEPT: (s, d) => s.accept({ ref: d['ref'], walletId: d['walletId'], auth: authOf(d), label: d['label'] }),
  GEROVAULT_INVITE_DECLINE: (s, d) => s.decline({ ref: d['ref'] }),
  GEROVAULT_INVITE_BLOCK: (s, d) => s.block({ ref: d['ref'] }),
  GEROVAULT_INVITE_JOINED: (s, d) => s.markJoined({ ref: d['ref'], vaultId: d['vaultId'] }),
  GEROVAULT_INVITE_LINK_DEVICE: (s, d) => s.linkDevice({ ref: d['ref'], auth: authOf(d), admit: d['admit'] }),
  // Viewers and proposers (GV-153): no vault key is opened for any of these.
  GEROVAULT_INVITE_JOIN_KEYLESS: (s, d) => s.joinKeyless({ ref: d['ref'], walletId: d['walletId'], label: d['label'] }),
  GEROVAULT_SETUP_FINISH_NOW: (s, d) => s.finishSetupNow({ setupId: d['setupId'] }),
  GEROVAULT_SETUP_REMOVE_KEYLESS: (s, d) => s.removeKeyless({ setupId: d['setupId'], deviceId: d['deviceId'] }),
  GEROVAULT_SETUP_ADMIT_KEYLESS: (s, d) => s.admitKeyless({ setupId: d['setupId'], deviceId: d['deviceId'], admit: d['admit'] }),
  GEROVAULT_KEYLESS_NUMBER: (s, d) => s.keylessNumber({ walletId: d['walletId'], vaultId: d['vaultId'] }),
  GEROVAULT_KEYLESS_CONFIRM: (s, d) => s.confirmKeylessNumber({ walletId: d['walletId'], vaultId: d['vaultId'] }),
  GEROVAULT_FUNDING_VERIFIED: (s, d) => s.fundingVerifiedFor({ walletId: d['walletId'], vaultId: d['vaultId'] }),
  GEROVAULT_VAULT_LINKING: (s, d) => s.vaultLinking({ walletId: d['walletId'], vaultId: d['vaultId'] }),
  GEROVAULT_BLOCKED_LIST: s => s.listBlocked(),
  GEROVAULT_BLOCK_ADDRESS: (s, d) => s.blockAddress({ walletId: d['walletId'], entry: d['entry'] }),
  GEROVAULT_UNBLOCK: (s, d) => s.unblock({ network: d['network'], stakeCredential: d['stakeCredential'] }),
  GEROVAULT_VAULT_LINK_UNLOCK: (s, d) => s.unlockVaultLink({ walletId: d['walletId'], vaultId: d['vaultId'], auth: authOf(d) }),
};

/** One message's handler. `service` is resolved per request (the worker builds it lazily). */
export function vaultInviteHandler(method: VaultInviteMessage, service: () => Promise<InviteService>) {
  return async (request: Request, sendResponse: SendResponse): Promise<true> => {
    const reply = (data: Record<string, unknown>) => sendResponse({ id: request.id, data, target: TARGET, sender: SENDER.extension });
    try {
      const data = (request.data && typeof request.data === 'object' ? request.data : {}) as Data;
      const result = await VAULT_INVITE_ROUTES[method](await service(), data);
      reply({ success: true, result });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      const details = (error as { details?: unknown } | null)?.details;
      reply({
        success: false,
        error: typeof code === 'string' ? code : 'SERVER',
        ...(details && typeof details === 'object' ? { details: JSON.parse(JSON.stringify(details)) as unknown } : {}),
      });
    }
    return true;
  };
}
