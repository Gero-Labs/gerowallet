/**
 * Page side of GeroVault invitations: typed calls to the background (`GEROVAULT_INVITE_*`,
 * `src/chrome/vaultInviteHandlers.ts`). Pages hold views only: no invite secret, revoke secret,
 * capability or root key is ever answered to a page.
 *
 * A PassKey wallet's root key is decrypted where WebAuthn runs, in `create/ownAccountKey.ts` (the
 * one documented PRF exception), handed to the background for the one request and wiped.
 */
import { Messaging } from '@/chrome/messaging';
import type { VaultInviteMessage } from '@/chrome/vaultInviteMessages';
import type { Wallet } from '@/models/types';
import type { InviteErrorCode, ReceivedView, SetupViewModel } from '@/services/vaultInvites/inviteService';
import type { ReplacementClaim, StageAnswer } from '@/services/vaultInvites/stageReservations';
import type { BlockedInviter } from '@/services/vaultInvites/inviteRecords';
import type { ResolveProblem, ResolvedCosigner } from '@/services/vaultInvites/resolveCosigner';
import type { HeldIndex, ReleasedIndex } from '@/shared/gerovault';
import { passKeyRootKeyBytes } from '@/modules/gerovault/create/ownAccountKey';
import { OwnAccountKeyError } from '@/modules/gerovault/create/ownAccountKeyFlow';

export type { BlockedInviter } from '@/services/vaultInvites/inviteRecords';
export type { ReceivedView, SetupViewModel, SlotView, SlotStatus, AnsweringWallet, JoinLink, RelayView, KeylessJoinerView } from '@/services/vaultInvites/inviteService';

/** A background code, or `UNAVAILABLE` (no handler answered: an older background) or `CANCELLED` (the PassKey prompt). */
export type InviteClientCode = InviteErrorCode | 'UNAVAILABLE' | 'CANCELLED';

export class InviteClientError extends Error {
  constructor(readonly code: InviteClientCode, readonly details?: Record<string, unknown>) {
    super(`vault invitation: ${code}`);
    this.name = 'InviteClientError';
  }
}

interface Answer<T> {
  data?: { success?: boolean; result?: T; error?: unknown; details?: unknown };
}

async function call<T>(method: VaultInviteMessage, data: Record<string, unknown> = {}): Promise<T> {
  const response = await Messaging.sendToBackgroundFromOptions({ method, data }) as Answer<T> | undefined;
  const answer = response?.data;
  if (!answer || typeof answer.success !== 'boolean') throw new InviteClientError('UNAVAILABLE');
  if (answer.success) return answer.result as T;
  const details = answer.details && typeof answer.details === 'object' ? answer.details as Record<string, unknown> : undefined;
  throw new InviteClientError(typeof answer.error === 'string' ? answer.error as InviteErrorCode : 'SERVER', details);
}

/** A device wallet's public account keys and this page's attester id. */
type DeviceKeyAuth = { readonly cardanoAccountKey: string; readonly multisigAccountKey: string; readonly attesterId: string };

/**
 * The credential of one request: a password, PassKey root key bytes, a Ledger's (GV-105), a
 * Keystone's (GV-108) or a Trezor's (GV-107) public account keys with this page's attester, or
 * nothing (a Google session).
 */
export type InviteAuth = {
  readonly password?: string;
  readonly privateKeyBytes?: number[];
  readonly ledger?: DeviceKeyAuth;
  readonly keystone?: DeviceKeyAuth;
  /** A Trezor wallet's (GV-107), the same shape as a Ledger's. */
  readonly trezor?: DeviceKeyAuth;
};

/** A Ledger wallet's credential: its account keys from the device, checked as this wallet's. */
export async function ledgerAuth(wallet: Pick<Wallet, 'publicKey'>): Promise<InviteAuth> {
  // The device code loads only when a Ledger is used.
  const [{ ledgerKeyAuth }, { ledgerVaultFailure }] = await Promise.all([
    import('@/modules/gerovault/ledger/ledgerAttester'),
    import('@/modules/gerovault/ledger/ledgerVaultDevice'),
  ]);
  try {
    return { ledger: await ledgerKeyAuth(wallet) };
  } catch (error) {
    const failure = ledgerVaultFailure(error);
    throw new InviteClientError(failure.code, failure.details);
  }
}

/** A Keystone wallet's credential: its account keys from the device by QR code, checked as this wallet's. */
export async function keystoneAuth(wallet: Pick<Wallet, 'publicKey'> & { readonly xfp?: string }): Promise<InviteAuth> {
  // The Keystone code loads only when a Keystone is used.
  const [{ keystoneKeyAuth }, { keystoneVaultFailure }] = await Promise.all([
    import('@/modules/gerovault/keystone/keystoneAttester'),
    import('@/modules/gerovault/keystone/keystoneVaultRules'),
  ]);
  try {
    return { keystone: await keystoneKeyAuth(wallet) };
  } catch (error) {
    const failure = keystoneVaultFailure(error);
    throw new InviteClientError(failure.code, failure.details);
  }
}

/** A Trezor wallet's credential: its account keys from the device through Trezor Suite, checked as this wallet's. */
export async function trezorAuth(wallet: Pick<Wallet, 'publicKey'>): Promise<InviteAuth> {
  // The Trezor code loads only when a Trezor is used.
  const [{ trezorKeyAuth }, { trezorVaultFailure }] = await Promise.all([
    import('@/modules/gerovault/trezor/trezorAttester'),
    import('@/modules/gerovault/trezor/trezorVaultRules'),
  ]);
  try {
    return { trezor: await trezorKeyAuth(wallet) };
  } catch (error) {
    const failure = trezorVaultFailure(error);
    throw new InviteClientError(failure.code, failure.details);
  }
}

/** A PassKey wallet's root key, for one request (`create/ownAccountKey.ts`). The request wipes the array. */
export async function passKeyAuth(
  wallet: Pick<Wallet, 'id' | 'webAuthnCredentialId' | 'webAuthnTransports' | 'prfEncryptedPrivateKey'> & { secretsWalletId?: number },
): Promise<InviteAuth> {
  try {
    return { privateKeyBytes: await passKeyRootKeyBytes(wallet) };
  } catch (error) {
    throw new InviteClientError(error instanceof OwnAccountKeyError && error.code === 'cancelled' ? 'CANCELLED' : 'NOT_SUPPORTED');
  }
}

/** Overwrites the root key bytes of an auth once the request returned. */
export function wipeAuth(auth: InviteAuth): void {
  auth.privateKeyBytes?.fill(0);
}

async function withAuth<T>(auth: InviteAuth, run: (auth: InviteAuth) => Promise<T>): Promise<T> {
  try {
    return await run(auth);
  } finally {
    wipeAuth(auth);
  }
}

export interface LinkAnswer {
  readonly setup: SetupViewModel;
  readonly joinTokenHash: string;
  /** The QR string (`gvi1…`). */
  readonly payload: string;
  /** The same as a link (`https://gerowallet.io/vault-invite#gvi1…`): the QR's text alternative. */
  readonly url: string;
  readonly expiresAt: number;
}

export const inviteClient = {
  status: () => call<{ inviteKey: string }>('GEROVAULT_INVITE_STATUS'),
  resolve: (walletId: number, entry: string) =>
    call<{ ok: true; value: ResolvedCosigner } | { ok: false; problem: ResolveProblem }>('GEROVAULT_INVITE_RESOLVE', { walletId, entry }),
  holds: (walletId: number) => call<{ held: HeldIndex[]; released: ReleasedIndex[] }>('GEROVAULT_INVITE_HOLDS', { walletId }),
  /** The release stage's vault count (GV-37), counted in the worker: whether a new vault fits, taking no place. */
  stageCheck: (request: { network: string; adding?: readonly string[]; replacing?: ReplacementClaim }) => call<StageAnswer>('GEROVAULT_STAGE_CHECK', { ...request }),
  /** Takes a place for a vault this page is about to write; release it once written or given up. */
  stageReserve: (request: { network: string; adding?: readonly string[]; replacing?: ReplacementClaim }) => call<{ answer: StageAnswer; token: string | null }>('GEROVAULT_STAGE_RESERVE', { ...request }),
  stageRelease: (token: string) => call<{ released: true }>('GEROVAULT_STAGE_RELEASE', { token }),

  startSetup: (input: { walletId: number; name: string; owners: number; threshold: number; replacing?: ReplacementClaim }, auth: InviteAuth) =>
    withAuth(auth, a => call<{ setup: SetupViewModel; accountKey: string }>('GEROVAULT_SETUP_START', { ...input, ...a })),
  unlockSetup: (setupId: string, auth: InviteAuth) =>
    withAuth(auth, a => call<{ setup: SetupViewModel; accountKey: string }>('GEROVAULT_SETUP_UNLOCK', { setupId, ...a })),
  updateTerms: (setupId: string, terms: { name: string; owners: number; threshold: number }) => call<SetupViewModel>('GEROVAULT_SETUP_TERMS', { setupId, ...terms }),
  invite: (setupId: string, n: number, target: { stakeCredential: string; handle?: string; label?: string }) =>
    call<SetupViewModel>('GEROVAULT_SETUP_INVITE', { setupId, n, ...target }),
  /** `role`: a viewer's or proposer's QR or link (GV-153); absent for an owner's. */
  link: (setupId: string, kind: 'qr' | 'link', role?: 'viewer' | 'proposer') => call<LinkAnswer>('GEROVAULT_SETUP_LINK', { setupId, kind, ...(role ? { role } : {}) }),
  /** Finish the setup without the viewers and proposers still to sign or be admitted (GV-153). */
  finishSetupNow: (setupId: string) => call<SetupViewModel>('GEROVAULT_SETUP_FINISH_NOW', { setupId }),
  /** Removes a viewer or proposer before the bindings round (GV-153); its device is told. */
  removeKeyless: (setupId: string, deviceId: string) => call<SetupViewModel>('GEROVAULT_SETUP_REMOVE_KEYLESS', { setupId, deviceId }),
  /** The initiator admits a viewer or proposer, or takes it back, before the round (GV-153). */
  admitKeyless: (setupId: string, deviceId: string, admit: boolean) => call<SetupViewModel>('GEROVAULT_SETUP_ADMIT_KEYLESS', { setupId, deviceId, admit }),
  /**
   * A two-owner cosigner's answer to a round with proposers (GV-153): its binding is made already, so
   * no credential is asked; only the proposers named in `admit` are admitted.
   */
  admitProposers: (ref: string, admit: readonly string[]) => call<ReceivedView>('GEROVAULT_INVITE_LINK_DEVICE', { ref, admit }),
  withdrawLink: (setupId: string, joinTokenHash: string) => call<SetupViewModel>('GEROVAULT_SETUP_WITHDRAW_LINK', { setupId, joinTokenHash }),
  refreshSetup: (setupId: string) => call<SetupViewModel>('GEROVAULT_SETUP_REFRESH', { setupId }),
  remind: (setupId: string, n: number) => call<SetupViewModel>('GEROVAULT_SETUP_REMIND', { setupId, n }),
  revoke: (setupId: string, n: number) => call<SetupViewModel>('GEROVAULT_SETUP_REVOKE', { setupId, n }),
  markVerified: (setupId: string, n: number) => call<SetupViewModel>('GEROVAULT_SETUP_VERIFIED', { setupId, n }),
  cancelSetup: (setupId: string) => call<SetupViewModel>('GEROVAULT_SETUP_CANCEL', { setupId }),
  completeSetup: (setupId: string, vaultId: string) => call<SetupViewModel>('GEROVAULT_SETUP_COMPLETE', { setupId, vaultId }),
  listSetups: (walletId?: number) => call<SetupViewModel[]>('GEROVAULT_SETUP_LIST', walletId === undefined ? {} : { walletId }),
  getSetup: (setupId: string) => call<SetupViewModel>('GEROVAULT_SETUP_GET', { setupId }),

  listInvites: () => call<{ invites: ReceivedView[]; refused: number; busy?: { retryAfterMs: number } }>('GEROVAULT_INVITES_LIST'),
  getInvite: (ref: string) => call<ReceivedView>('GEROVAULT_INVITE_GET', { ref }),
  /** `scanned`: the text came from this device's camera reading the inviter's QR, never from a paste. */
  openLink: (text: string, scanned = false) => call<ReceivedView>('GEROVAULT_INVITE_OPEN_LINK', { text, ...(scanned ? { scanned: true } : {}) }),
  accept: (input: { ref: string; walletId: number; label?: string }, auth: InviteAuth) =>
    withAuth(auth, a => call<ReceivedView>('GEROVAULT_INVITE_ACCEPT', { ...input, ...a })),
  decline: (ref: string) => call<ReceivedView>('GEROVAULT_INVITE_DECLINE', { ref }),
  block: (ref: string) => call<ReceivedView>('GEROVAULT_INVITE_BLOCK', { ref }),
  markJoined: (ref: string, vaultId?: string) => call<ReceivedView>('GEROVAULT_INVITE_JOINED', { ref, ...(vaultId ? { vaultId } : {}) }),
  /**
   * The one approval that links this device to a vault with three or more owners (its binding).
   * `admit`: the proposers this owner admits in the round, by device id (GV-153); absent, every one named.
   */
  linkDevice: (ref: string, auth: InviteAuth, admit?: readonly string[]) => withAuth(auth, a => call<ReceivedView>('GEROVAULT_INVITE_LINK_DEVICE', { ref, ...a, ...(admit ? { admit } : {}) })),
  /** Joins as a viewer or a proposer (GV-153): no vault key, no approval of a key. */
  joinKeyless: (input: { ref: string; walletId: number; label?: string }) => call<ReceivedView>('GEROVAULT_INVITE_JOIN_KEYLESS', input),
  /** The verification number of a vault this device follows or prepares requests for (GV-153). */
  keylessNumber: (walletId: number, vaultId: string) => call<{ groups: readonly string[]; digest: string; verified: boolean }>('GEROVAULT_KEYLESS_NUMBER', { walletId, vaultId }),
  /** The number matched the inviter's: this device may join the vault's room. */
  confirmKeylessNumber: (walletId: number, vaultId: string) => call<{ verified: boolean }>('GEROVAULT_KEYLESS_CONFIRM', { walletId, vaultId }),
  /** The addresses this device blocked from inviting it, newest first. */
  listBlocked: () => call<BlockedInviter[]>('GEROVAULT_BLOCKED_LIST'),
  /** Blocks "Name, $handle or address" on the wallet's network (a local entry). */
  blockAddress: (walletId: number, entry: string) =>
    call<{ ok: true; blocked: BlockedInviter[] } | { ok: false; problem: ResolveProblem }>('GEROVAULT_BLOCK_ADDRESS', { walletId, entry }),
  /** Unblocks an address; `pending` counts gero-sync blocks that could not be lifted now (the entry stays). */
  unblock: (network: string, stakeCredential: string) => call<{ blocked: BlockedInviter[]; pending: number }>('GEROVAULT_UNBLOCK', { network, stakeCredential }),
  /** The funding gate of a stored vault, answered by the background (`fundingVerified`). */
  fundingVerified: (walletId: number, vaultId: string) => call<boolean>('GEROVAULT_FUNDING_VERIFIED', { walletId, vaultId }),
  /** Where the owners' devices of a stored vault stand (the deposit banner's wording). */
  vaultLinking: (walletId: number, vaultId: string) => call<'none' | 'locked' | 'waiting' | 'done'>('GEROVAULT_VAULT_LINKING', { walletId, vaultId }),
  /**
   * Opens the vault key again so this device's own binding is made (a vault saved with the key
   * closed). Still `locked` afterwards means the binding was not made: that is an error, so the
   * dialog that asked stays open with a problem line instead of closing as if it had worked.
   */
  unlockVaultLink: async (walletId: number, vaultId: string, auth: InviteAuth) => {
    const linking = await withAuth(auth, a => call<'none' | 'locked' | 'waiting' | 'done'>('GEROVAULT_VAULT_LINK_UNLOCK', { walletId, vaultId, ...a }));
    if (linking === 'locked') throw new InviteClientError('SERVER');
    return linking;
  },
};

export type InviteClient = typeof inviteClient;

/** The client's code for any thrown value. */
export function inviteErrorCode(error: unknown): InviteClientCode {
  return error instanceof InviteClientError ? error.code : 'SERVER';
}
