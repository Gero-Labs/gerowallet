/**
 * GeroVault cosigner invitations, the background side (`PROTOCOL.md` section 6): everything that
 * holds a secret or talks to gero-sync. Pages call it through `GEROVAULT_INVITE_*` messages
 * (`src/chrome/vaultInviteHandlers.ts`) and get views without secrets back.
 *
 * Initiator: start a setup (the vault index and keys of this wallet), invite a cosigner by stake
 * credential, show a one-time QR or copy a link, poll the answers and fill each cosigner slot
 * from an ACCEPT only after its seal, digest, invitation, MAC and signature checked out
 * (`openAcceptResponse`), remind, revoke, cancel.
 * Cosigner: list and open invitations (mailbox or link), accept (next free index, this vault's
 * public keys only, one approval), decline (nothing about the wallet), block.
 *
 * Fail closed: anything gero-sync hands over that does not open and check is dropped and counted,
 * never shown half. An accepted cosigner is Unverified until the GV-61 number is read; nothing here
 * verifies a vault.
 *
 * Dependencies are injected so the whole flow runs in a test with a fake transport.
 */
import {
  MAX_INVITE_LIFETIME_S,
  WIRE_NETWORK,
  acceptDigest,
  acceptMac,
  acceptSubject,
  deriveLinkSecrets,
  encodeBindingMessage,
  encodeDecline,
  encodeInviteLinkPayload,
  encodeInviteLinkUrl,
  encodeRevoke,
  encodeSetupCancel,
  encodeSetupState,
  encodeSignedAccept,
  encodeSignedInvite,
  fromBase64Url,
  inviteSubject,
  isUsableX25519Key,
  openAcceptResponse,
  openBindingResponse,
  openDeclineResponse,
  openForRecipient,
  openLinkInvite,
  openMailboxInvite,
  openRevoke,
  openSetupStateDelivery,
  openSignedInvite,
  openWithLinkKey,
  parseInviteLink,
  revokeHashOf,
  sealForRecipients,
  sealWithLinkKey,
  toBase64Url,
  vaultNetworkOf,
  type InviteBody,
  type InviteNetwork,
  type InviteParticipant,
  type ParticipantStatus,
  type SetupStateExpectation,
  type SignedInvite,
  type WireDelivery,
} from '@/shared/gerovault/invite';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import {
  chainScanProblem,
  decodeManifest,
  nextVaultIndex,
  ownIndexesOnChain,
  verificationDigest,
  writeLabel,
  type CosignerVerification,
  type HeldIndex,
  type ParticipantIndexHistory,
  type ReleasedIndex,
  type VaultNetwork,
} from '@/shared/gerovault';
import type { VaultStore } from '@/modules/gerovault/contracts';
import type { Wallet } from '@/models/types';
import { OwnAccountKeyError, canHoldVaultKeys } from '@/modules/gerovault/create/ownAccountKeyFlow';
import { LedgerVaultError, type LedgerVaultErrorCode } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { acknowledge, bindingHex, bindingOfHex, deviceOf, inviteQrVerification, makeOwnBinding, rawKeys, setupManifest, setupVaultId, vaultFundingVerified, type SetupOwner } from './bindingFlow';
import { ensureDeviceInviteKey, readDeviceInviteKey } from './deviceInviteKey';
import { ensureDeviceVaultKey, type DeviceVaultKey } from './deviceVaultKey';
import { InviteApiError, type InviteApi, type SetupResponse, type SetupStateRow } from './inviteApi';
import type { VaultIndexChooser, VaultKeyAuth, VaultKeyMaterial } from './inviteKeys';
import type { BlockedInviter, InviteRecords, ReceivedState, SetupSlot, StoredInvite, StoredLink, StoredReceived, StoredRelay, StoredSetup } from './inviteRecords';
import { resolveCosignerEntry, type ResolveProblem, type ResolvedCosigner } from './resolveCosigner';
import { successorOf, type SuccessorMatch } from './successorMatch';

// -------------------------------------------------------------------------------------------------
// Errors and views

export type InviteErrorCode =
  | 'NOT_FOUND'
  | 'INVALID_INPUT'
  | 'INVALID_NAME'
  | 'LOCKED'
  | 'WRONG_PASSWORD'
  | 'THROTTLED'
  | 'WALLET_LOCKED'
  | 'NOT_SUPPORTED'
  | 'WRONG_NETWORK'
  | 'NOT_ADDRESSED'
  | 'NOT_BACKED_UP'
  | 'TOO_MANY_PENDING'
  | 'INDEX_SPACE_EXHAUSTED'
  | 'INVALID_HISTORY'
  /** The chain could not be checked for vaults that already use this wallet's keys: try again. */
  | 'CHAIN_UNREADABLE'
  /** The chain cannot be checked on this network until Gero changes (`chainScanProblem`). */
  | 'CHAIN_UNSUPPORTED'
  | 'EXPIRED'
  | 'REVOKED'
  | 'ALREADY_ANSWERED'
  | 'ALREADY_JOINED'
  /** Another wallet on this device already joined this setup: one device holds one owner of a vault. */
  | 'DEVICE_ALREADY_JOINED'
  | 'LIMIT_EXCEEDED'
  | 'RATE_LIMITED'
  | 'SLOT_TAKEN'
  | 'TERMS_LOCKED'
  | 'BROKEN_SERVER'
  | 'REFUSED'
  | 'NETWORK'
  | 'SERVER'
  /** gero-sync does not hold this device's invite key, so no cosigner's answer could reach it. */
  | 'DEVICE_NOT_READY'
  /** gero-sync refused the answer: the inviter's device has no invite key there (yet). */
  | 'OWNER_UNREACHABLE'
  /** A Ledger wallet's device refused, could not be reached or answered something unusable (GV-105). */
  | LedgerVaultErrorCode;

export class InviteServiceError extends Error {
  constructor(
    readonly code: InviteErrorCode,
    readonly details?: Record<string, unknown>,
  ) {
    super(`vault invitation: ${code}`);
    this.name = 'InviteServiceError';
  }
}

const fail = (code: InviteErrorCode, details?: Record<string, unknown>): never => {
  throw new InviteServiceError(code, details);
};

export type SlotStatus = 'empty' | 'waiting' | 'accepted' | 'declined' | 'revoked' | 'expired';

export interface SlotView {
  readonly n: number;
  readonly label?: string;
  readonly status: SlotStatus;
  readonly verified: boolean;
  /** How: by the number, or by the in-person invite QR (a two-owner vault). */
  readonly verifiedBy?: 'number' | 'qr';
  /** This cosigner's device binding is in hand. Always set by the background. */
  readonly linked?: boolean;
  readonly invite?: { readonly inviteId: string; readonly stakeCredential: string; readonly handle?: string; readonly sentAt: number; readonly expiresAt: number; readonly remindedAt?: number };
  readonly accept?: { readonly label: string; readonly stakeCredential: string; readonly payment: string; readonly stake: string; readonly via: 'invite' | 'qr' | 'link'; readonly acceptedAt: number };
}

/**
 * Where the device bindings of a setup stand, once every cosigner joined (PROTOCOL 9):
 * - `locked`: this device has not made its own binding yet (its vault key is closed: unlock);
 * - `bindings`: the cosigners were sent the manifest and their bindings are collected;
 * - `final`: every owner has a binding; `manifest` is the final manifest (canonical CBOR hex).
 */
export interface RelayView {
  readonly status: 'locked' | 'bindings' | 'final';
  readonly vaultId?: string;
  readonly manifest?: string;
  /** The slots whose binding is still missing. */
  readonly waiting: readonly number[];
  /** The slots gero-sync has not taken the newest state for yet (it is sent again). */
  readonly unsent: readonly number[];
}

/** Where a joined cosigner's own device stands (PROTOCOL 9). */
export type JoinLink =
  /** Joined before devices were carried: nothing to link. */
  | 'none'
  /** Waiting for the inviter's setup state. */
  | 'waiting'
  /** The manifest arrived: this device needs one approval to link (three or more owners). */
  | 'needsApproval'
  /** This device's binding is made; waiting for the final manifest. */
  | 'sent'
  /** The final manifest is stored with the vault. */
  | 'done';

export interface SetupViewModel {
  readonly setupId: string;
  readonly walletId: number;
  readonly network: VaultNetwork;
  readonly name: string;
  readonly owners: number;
  readonly threshold: number;
  readonly ownIndex: number;
  readonly ownLabel: string;
  readonly ownPayment: string;
  readonly ownStake: string;
  /** Milliseconds. */
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly state: StoredSetup['state'];
  /** The vault payment key is open in the worker: invitations and QR codes need no password now. */
  readonly signerReady: boolean;
  readonly slots: readonly SlotView[];
  readonly links: readonly { readonly joinTokenHash: string; readonly kind: 'qr' | 'link'; readonly expiresAt: number; readonly state: string }[];
  /** Answers gero-sync handed over that did not open or check (never used). */
  readonly refused: number;
  /** Wallets that answered a second time: their first answer holds its slot, the second was not used. */
  readonly duplicates?: readonly { readonly label: string; readonly via: 'invite' | 'qr' | 'link' }[];
  readonly vaultId?: string;
  /** Present once every cosigner joined with a device. */
  readonly relay?: RelayView;
}

export interface AnsweringWallet {
  readonly walletId: number;
  readonly name: string;
  /** The invitation was addressed to this wallet's stake credential. */
  readonly addressed: boolean;
  readonly backedUp: boolean;
  /**
   * Why this wallet cannot join, known before anything is asked of the user: `wallet` when it already
   * joined this setup, `device` when another wallet on this device joined or started it (one device
   * holds one owner of a vault). The sheet says so instead of asking for a backup or a password.
   */
  readonly joined?: 'wallet' | 'device';
}

export interface ReceivedView {
  readonly ref: string;
  readonly source: 'mailbox' | 'link';
  readonly setupId: string;
  readonly network: VaultNetwork;
  readonly state: ReceivedState;
  readonly known: boolean;
  readonly receivedAt: number;
  /** Milliseconds. */
  readonly expiresAt: number;
  readonly endedAt?: number;
  /** A REVOKE opened against this invitation: "Revoked by <inviter>"; otherwise "no longer available". */
  readonly revokedByInviter: boolean;
  /** The inviter's address is blocked on this device now: the sheet offers Unblock, never Join. */
  readonly inviterBlocked?: boolean;
  /**
   * The vaults held here that this open invitation may succeed (GV-110): its reply key is a device
   * a co-owner uses in each (`successorMatch.ts`). Decided on this device; a hint, never proof.
   */
  readonly successorOf?: readonly SuccessorMatch[];
  readonly digest: string;
  readonly vault: { readonly name: string; readonly threshold: number; readonly owners: number };
  readonly inviter: { readonly label: string; readonly credential: string; readonly handle?: string; readonly payment: string; readonly stake: string };
  readonly participants: readonly { readonly label: string; readonly status: string }[];
  readonly wallets: readonly AnsweringWallet[];
  readonly join?: {
    readonly walletId: number;
    readonly ownIndex: number;
    readonly label: string;
    readonly payment: string;
    readonly stake: string;
    readonly acceptedAt: number;
    readonly verified: boolean;
    readonly verifiedBy?: 'number' | 'qr';
    readonly vaultId?: string;
    /** Always set by the background. */
    readonly link?: JoinLink;
  };
}

// -------------------------------------------------------------------------------------------------
// Dependencies

export interface InviteWallets {
  all(): Promise<Record<number, Wallet>>;
  /** The key-based stake credential of a Cardano wallet (hex), or null. */
  stakeCredential(wallet: Wallet): string | null;
  /** The wallet's recovery phrase is backed up, or it has none to back up (its `backup` config row). */
  backedUp(walletId: number): Promise<boolean>;
  /** The stake credentials of the contacts of every wallet on `network`, to sort invitations. */
  contactCredentials(network: VaultNetwork): Promise<ReadonlySet<string>>;
}

export interface InviteServiceDeps {
  readonly api: InviteApi;
  readonly records: InviteRecords;
  readonly keys: { open(walletId: number, auth: VaultKeyAuth, index: number | VaultIndexChooser): Promise<VaultKeyMaterial> };
  readonly wallets: InviteWallets;
  /**
   * Every key hash in a registered native script on `network` (`walletRegisteredKeyHashes`). A new
   * index is chosen only with this answer, so a vault never takes keys another wallet of the same
   * recovery phrase already put into a vault. A throw refuses the allocation (`CHAIN_UNREADABLE`,
   * or `CHAIN_UNSUPPORTED` when trying again cannot help: `chainScanProblem`). Read before an
   * operation joins the queue, so a slow first scan holds up no other invitation.
   */
  registeredKeyHashes(network: VaultNetwork): Promise<ReadonlySet<string>>;
  /**
   * The indexes the wallet's CIP-1854 keys hold in stored vaults, removed ones included: all are
   * taken. The background answers for every record of the same recovery phrase (GV-15,
   * `indexesOfKeyGroup`). Throws when any of them cannot be read.
   */
  vaultIndexes(walletId: number): Promise<readonly { readonly ownIndex: number; readonly status: string }[]>;
  /**
   * The ids of the OTHER wallet records that derive this wallet's CIP-1854 keys (the same recovery
   * phrase stored again, `sameVaultKeyWalletIds`): their invitations hold indexes of the same keys.
   * Throws when the group cannot be read; an allocation is then refused, never made from this
   * record alone.
   */
  keyGroup(walletId: number): Promise<readonly number[]>;
  /**
   * The wallets' vault records: the final manifest is stored with the vault, a joined cosigner's
   * vault is saved, and the funding gate reads the record. Absent: none of that happens (tests of
   * the invitation exchange alone).
   */
  readonly vaults?: Pick<VaultStore, 'get' | 'list' | 'addCandidate' | 'accept' | 'update'>;
  resolveHandle(handle: string): Promise<string | null>;
  random(n: number): Uint8Array;
  now(): number;
  /** The device invite key was created: publish it (`PUT /device`). */
  onDeviceKeyCreated?(): void;
  /**
   * gero-sync holds this device's current invite key (`ensureVaultDevice`), whether browser alerts
   * are on or off. Asked before a setup goes out: answers are sealed to that key, and gero-sync
   * refuses every one sealed to a key it does not hold. Absent: not checked (tests, older wiring).
   */
  ensureDevice?(): Promise<boolean>;
  log?(message: string): void;
}

const DAY_S = 86_400;
/** A QR lives ten minutes; a copied link as long as its invitation (PROTOCOL 5). */
export const QR_LIFETIME_S = 600;
/** How long the vault payment key stays open in the worker after its credential was given. */
export const SIGNER_TTL_MS = 30 * 60 * 1000;
const HEX16 = /^[0-9a-f]{32}$/;
const HEX28 = /^[0-9a-f]{56}$/;
const REF = /^(?:[0-9a-f]{32}|l[0-9a-f]{64})$/;
const DELETE_AFTER_MS = 30 * DAY_S * 1000;
/** How long a device found ready to receive answers is not asked about again. */
const DEVICE_READY_TTL_MS = 2 * 60 * 1000;

function bytes(hex: string): Uint8Array {
  const b = hexToBytes(hex);
  if (!b) throw new InviteServiceError('INVALID_INPUT');
  return b;
}

function wireNetwork(network: VaultNetwork): InviteNetwork {
  return WIRE_NETWORK[network] as InviteNetwork;
}

function walletNetwork(wallet: Wallet): VaultNetwork | null {
  const n = String(wallet.network ?? '').toLowerCase();
  return n === 'mainnet' || n === 'preprod' || n === 'preview' ? n : null;
}

/** The device refused, timed out or went away while the vault key signed (a Ledger). */
function isDeviceFailure(error: unknown): error is LedgerVaultError | OwnAccountKeyError {
  return error instanceof LedgerVaultError || error instanceof OwnAccountKeyError;
}

function apiFailure(error: unknown, setups?: readonly StoredSetup[]): never {
  if (error instanceof InviteServiceError || error instanceof LedgerVaultError) throw error;
  if (error instanceof OwnAccountKeyError) {
    if (error.code === 'wrong-password' || error.code === 'cancelled') return fail('WRONG_PASSWORD');
    if (error.code === 'throttled') return fail('THROTTLED', error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : undefined);
    if (error.code === 'locked') return fail('WALLET_LOCKED');
    if (error.code === 'not-found') return fail('NOT_FOUND');
    return fail('NOT_SUPPORTED');
  }
  if (!(error instanceof InviteApiError)) return fail('NETWORK');
  switch (error.code) {
    case 'not_found':
    case 'forbidden':
      return fail('NOT_FOUND');
    case 'already_answered':
      return fail('ALREADY_ANSWERED');
    case 'already_joined':
      // gero-sync holds an accept from this device in this setup already.
      return fail('DEVICE_ALREADY_JOINED');
    case 'expired':
      return fail('EXPIRED');
    case 'revoked':
      return fail('REVOKED');
    case 'too_many_pending': {
      const open = Array.isArray(error.details?.['open']) ? error.details['open'] as unknown[] : [];
      const ids = open.flatMap(o => (o && typeof o === 'object' && typeof (o as { setupId?: unknown }).setupId === 'string' ? [(o as { setupId: string }).setupId] : []));
      return fail('TOO_MANY_PENDING', { open: pendingList(setups ?? [], ids) });
    }
    case 'limit_exceeded':
      return fail('LIMIT_EXCEEDED', { limit: error.details?.['limit'] });
    case 'invite_key_missing':
      // gero-sync holds no invite key for this device: no answer could reach it (gero-sync #143).
      return fail('DEVICE_NOT_READY');
    case 'rate_limited':
      return fail('RATE_LIMITED', error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : undefined);
    case 'invalid_response':
      return fail('BROKEN_SERVER');
    case 'network':
    case 'deferred':
      return fail('NETWORK');
    default:
      return fail(error.status >= 500 ? 'NETWORK' : 'SERVER');
  }
}

/** The setups to offer for cancelling (UX: TOO_MANY_PENDING lists them). Unknown ids show without a name. */
function pendingList(setups: readonly StoredSetup[], serverIds: readonly string[] = []): { setupId: string; name?: string; expiresAt?: number }[] {
  const open = setups.filter(s => s.state === 'open');
  const ids = new Set([...open.map(s => s.setupId), ...serverIds]);
  return [...ids].map(id => {
    const local = open.find(s => s.setupId === id);
    return local ? { setupId: id, name: local.name, expiresAt: local.expiresAt } : { setupId: id };
  });
}

function slotStatus(slot: SetupSlot, nowS: number): SlotStatus {
  if (slot.accept) return 'accepted';
  if (slot.declinedAt !== undefined) return 'declined';
  const invite = slot.invite;
  if (!invite) return 'empty';
  if (invite.state === 'revoked' || invite.state === 'replaced') return 'revoked';
  if (invite.state === 'expired' || (invite.state === 'open' && nowS >= invite.expiresAt)) return 'expired';
  if (invite.state === 'declined') return 'declined';
  return 'waiting';
}

function participantStatus(slot: SetupSlot, nowS: number): ParticipantStatus | null {
  if (slot.accept) return slot.verifiedAt !== undefined ? 'verified' : 'accepted';
  return slotStatus(slot, nowS) === 'waiting' ? 'waiting' : null;
}

// -------------------------------------------------------------------------------------------------

export function createInviteService(deps: InviteServiceDeps) {
  const { api, records } = deps;
  const log = deps.log ?? (() => undefined);
  const nowMs = () => deps.now();
  const nowS = () => Math.floor(deps.now() / 1000);
  const randomHex = (n: number) => bytesToHex(deps.random(n));
  const sessions = new Map<string, { material: VaultKeyMaterial; until: number }>();
  const refusedCounts = new Map<string, number>();

  // One operation at a time: an index is allocated and recorded before the next one reads.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  }

  // ---- device key --------------------------------------------------------------------------

  async function deviceKey(create: boolean): Promise<{ secret: Uint8Array; publicKey: Uint8Array } | null> {
    if (!create) return readDeviceInviteKey(records, log);
    const { key, created } = await ensureDeviceInviteKey(records, { random: deps.random, now: nowMs, log });
    if (!key) return fail('NOT_SUPPORTED');
    if (created) deps.onDeviceKeyCreated?.();
    return key;
  }

  async function requireDeviceKey() {
    return (await deviceKey(true)) ?? fail('NOT_SUPPORTED');
  }

  // ---- index allocation --------------------------------------------------------------------

  /** This wallet and every other record of the same vault keys. `INVALID_HISTORY` when the group cannot be read. */
  async function keyGroupOf(walletId: number): Promise<ReadonlySet<number>> {
    let others: readonly number[];
    try {
      others = await deps.keyGroup(walletId);
    } catch {
      return fail('INVALID_HISTORY');
    }
    if (!Array.isArray(others) || !others.every(id => Number.isSafeInteger(id))) return fail('INVALID_HISTORY');
    return new Set([walletId, ...others]);
  }

  /**
   * Indexes this wallet's vault keys hold through invitations: open setups and joined invitations
   * (held), ended ones (released). Every record of the same recovery phrase counts (GV-15): the
   * invitation records are this device's, whichever wallet answered, and an index one record's
   * invitation holds is never given to another record of the same keys.
   */
  async function inviteHolds(walletId: number): Promise<{ held: HeldIndex[]; released: ReleasedIndex[] }> {
    const group = await keyGroupOf(walletId);
    const held: HeldIndex[] = [];
    const released: ReleasedIndex[] = [];
    for (const s of await records.setups()) {
      if (!group.has(s.walletId)) continue;
      if (s.state === 'open') held.push({ index: s.ownIndex, kind: 'setup', setupId: s.setupId });
      else if (s.state !== 'completed') released.push({ index: s.ownIndex });
    }
    for (const r of await records.receivedAll()) {
      if (!r.join || !group.has(r.join.walletId) || r.join.vaultId) continue;
      if (r.state === 'accepted') held.push({ index: r.join.ownIndex, kind: 'setup' });
      else released.push({ index: r.join.ownIndex });
    }
    return { held, released };
  }

  /** What this device knows of the wallet's indexes: stored vaults and invitation holds. */
  async function localHistory(walletId: number): Promise<ParticipantIndexHistory> {
    let vaults: readonly { ownIndex: number; status: string }[];
    try {
      vaults = await deps.vaultIndexes(walletId);
    } catch {
      return fail('INVALID_HISTORY');
    }
    // Read after the vaults: a setup that became a vault meanwhile is then in one of the two reads.
    const holds = await inviteHolds(walletId);
    return {
      onChain: [],
      // A removed vault's index stays taken (GV-90).
      held: [...vaults.map(v => ({ index: v.ownIndex, kind: v.status === 'candidate' ? 'candidate' as const : 'vault' as const })), ...holds.held],
      released: holds.released,
    };
  }

  async function allocated(history: ParticipantIndexHistory): Promise<number> {
    const allocation = nextVaultIndex(history);
    if (allocation.ok === false) {
      if (allocation.code === 'TOO_MANY_PENDING') return fail('TOO_MANY_PENDING', { open: pendingList(await records.setups()) });
      return fail(allocation.code);
    }
    return allocation.index;
  }

  /**
   * The key hashes registered on `network`, read OUTSIDE the queue (`serial`): a first scan can take
   * a while, and it touches no record. What this device holds refuses first, so a refusal that
   * needs no chain is said without reading it; the queue checks the device again.
   */
  async function chainKeys(walletId: number, network: VaultNetwork): Promise<ReadonlySet<string>> {
    await allocated(await localHistory(walletId));
    try {
      return await deps.registeredKeyHashes(network);
    } catch (error) {
      return fail(chainScanProblem(error));
    }
  }

  /**
   * The index for a new vault of `walletId`, as a chooser for `openKey`, inside the queue: what this
   * device holds refuses first (before the credential is used), and the chooser itself only derives
   * this wallet's keys and compares them with `registered` (`ownIndexesOnChain`).
   */
  async function indexChooser(walletId: number, registered: ReadonlySet<string>): Promise<VaultIndexChooser> {
    const history = await localHistory(walletId);
    await allocated(history);
    return async account => allocated({ ...history, onChain: await ownIndexesOnChain(account, registered, history) });
  }

  // ---- wallets -----------------------------------------------------------------------------

  async function walletOf(walletId: unknown): Promise<Wallet> {
    if (typeof walletId !== 'number') return fail('INVALID_INPUT');
    const wallet = (await deps.wallets.all())[walletId];
    if (!wallet) return fail('NOT_FOUND');
    if (!canHoldVaultKeys(wallet)) return fail('NOT_SUPPORTED');
    return wallet;
  }

  async function openKey(walletId: number, auth: VaultKeyAuth, index: number | VaultIndexChooser): Promise<VaultKeyMaterial> {
    try {
      return await deps.keys.open(walletId, auth, index);
    } catch (error) {
      return apiFailure(error);
    }
  }

  function remember(setupId: string, material: VaultKeyMaterial): void {
    sessions.get(setupId)?.material.wipe();
    sessions.set(setupId, { material, until: nowMs() + SIGNER_TTL_MS });
  }

  function signer(setupId: string): VaultKeyMaterial | null {
    const s = sessions.get(setupId);
    if (!s) return null;
    // A Ledger's key is live only while the page that reaches the device is (GV-105).
    if (nowMs() >= s.until || s.material.live?.() === false) {
      s.material.wipe();
      sessions.delete(setupId);
      return null;
    }
    s.until = nowMs() + SIGNER_TTL_MS;
    return s.material;
  }

  function forget(setupId: string): void {
    sessions.get(setupId)?.material.wipe();
    sessions.delete(setupId);
  }

  // ---- views -------------------------------------------------------------------------------

  function setupView(s: StoredSetup): SetupViewModel {
    const t = nowS();
    const state = s.state === 'open' && nowMs() >= s.expiresAt ? 'expired' : s.state;
    return {
      setupId: s.setupId,
      walletId: s.walletId,
      network: s.network,
      name: s.name,
      owners: s.owners,
      threshold: s.threshold,
      ownIndex: s.ownIndex,
      ownLabel: s.ownLabel,
      ownPayment: s.ownPayment,
      ownStake: s.ownStake,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      state,
      signerReady: state === 'open' && signer(s.setupId) !== null,
      slots: s.slots.map(slot => ({
        n: slot.n,
        ...(slot.label !== undefined ? { label: slot.label } : {}),
        status: slotStatus(slot, t),
        verified: slot.verifiedAt !== undefined,
        ...(slot.verifiedAt !== undefined ? { verifiedBy: slot.verifiedBy ?? 'number' } : {}),
        linked: slot.accept?.binding !== undefined,
        ...(slot.invite ? {
          invite: {
            inviteId: slot.invite.inviteId,
            stakeCredential: slot.invite.stakeCredential,
            ...(slot.invite.handle ? { handle: slot.invite.handle } : {}),
            sentAt: slot.invite.issuedAt * 1000,
            expiresAt: slot.invite.expiresAt * 1000,
            ...(slot.invite.remindedAt !== undefined ? { remindedAt: slot.invite.remindedAt } : {}),
          },
        } : {}),
        ...(slot.accept ? {
          accept: {
            label: slot.accept.label,
            stakeCredential: slot.accept.stakeCredential,
            payment: slot.accept.payment,
            stake: slot.accept.stake,
            via: slot.accept.via,
            acceptedAt: slot.accept.acceptedAt * 1000,
          },
        } : {}),
      })),
      links: s.links.map(l => ({ joinTokenHash: l.joinTokenHash, kind: l.kind, expiresAt: l.expiresAt * 1000, state: l.state === 'open' && t >= l.expiresAt ? 'expired' : l.state })),
      refused: refusedCounts.get(s.setupId) ?? 0,
      ...(s.duplicates?.length ? { duplicates: s.duplicates.map(d => ({ label: d.label, via: d.via })) } : {}),
      ...(s.vaultId ? { vaultId: s.vaultId } : {}),
      ...(relayView(s) ? { relay: relayView(s) } : {}),
    };
  }

  async function answeringWallets(r: StoredReceived): Promise<AnsweringWallet[]> {
    const network = vaultNetworkOf(r.network);
    const out: AnsweringWallet[] = [];
    for (const wallet of Object.values(await deps.wallets.all())) {
      if (!canHoldVaultKeys(wallet) || walletNetwork(wallet) !== network) continue;
      const credential = deps.wallets.stakeCredential(wallet);
      const addressed = r.addressedTo !== undefined && credential === r.addressedTo;
      // A mailbox invitation is answered by the wallet it was sent to; a link by any wallet here.
      if (r.source === 'mailbox' && !addressed) continue;
      const others = (await records.receivedAll()).filter(o => o.ref !== r.ref && o.setupId === r.setupId && o.join !== undefined && (o.state === 'accepted' || o.state === 'completed'));
      const ownSetup = await records.setup(r.setupId);
      const joined = others.some(o => o.join?.walletId === wallet.id) || ownSetup?.walletId === wallet.id
        ? 'wallet' as const
        : others.length > 0 || ownSetup !== undefined ? 'device' as const : undefined;
      out.push({ walletId: wallet.id, name: wallet.name, addressed, backedUp: await deps.wallets.backedUp(wallet.id).catch(() => false), ...(joined ? { joined } : {}) });
    }
    return out;
  }

  /** The vault an open invitation may succeed, from the accepted vaults of the wallets that may answer it. Never throws. */
  async function successorFor(r: StoredReceived, wallets: readonly AnsweringWallet[]): Promise<readonly SuccessorMatch[] | undefined> {
    const vaults = deps.vaults;
    if (!vaults || wallets.length === 0) return undefined;
    const network = vaultNetworkOf(r.network);
    try {
      const held = await Promise.all(wallets.map(w => vaults.list(w.walletId, { status: 'accepted', network })));
      return successorOf(r.summary.replyKey, network, held);
    } catch {
      return undefined;
    }
  }

  async function receivedView(r: StoredReceived): Promise<ReceivedView> {
    const s = r.summary;
    const expired = r.state === 'open' && nowS() >= s.expiresAt;
    const wallets = r.state === 'open' ? await answeringWallets(r) : [];
    const successor = r.state === 'open' && !expired ? await successorFor(r, wallets) : undefined;
    return {
      ref: r.ref,
      source: r.source,
      setupId: r.setupId,
      network: vaultNetworkOf(r.network),
      state: expired ? 'expired' : r.state,
      // Also someone verified since it arrived: it moves out of Requests.
      known: r.known || await isKnown(vaultNetworkOf(r.network), s.inviterCredential),
      receivedAt: r.receivedAt,
      expiresAt: s.expiresAt * 1000,
      ...(r.endedAt !== undefined ? { endedAt: r.endedAt } : {}),
      revokedByInviter: r.revokeProven === true,
      ...(await isBlocked(vaultNetworkOf(r.network), s.inviterCredential) ? { inviterBlocked: true } : {}),
      digest: r.digest,
      vault: { name: s.vaultName, threshold: s.threshold, owners: s.owners },
      inviter: { label: s.inviterLabel, credential: s.inviterCredential, ...(s.inviterHandle ? { handle: s.inviterHandle } : {}), payment: s.inviterPayment, stake: s.inviterStake },
      participants: s.participants,
      wallets,
      ...(successor ? { successorOf: successor } : {}),
      ...(r.join ? {
        join: {
          walletId: r.join.walletId,
          ownIndex: r.join.ownIndex,
          label: r.join.label,
          payment: r.join.payment,
          stake: r.join.stake,
          acceptedAt: r.join.acceptedAt * 1000,
          verified: r.join.verifiedAt !== undefined,
          ...(r.join.verifiedAt !== undefined ? { verifiedBy: r.join.verifiedBy ?? 'number' } : {}),
          ...(r.join.vaultId ? { vaultId: r.join.vaultId } : {}),
          link: joinLink(r),
        },
      } : {}),
    };
  }

  // ---- setups (initiator) ------------------------------------------------------------------

  async function loadSetup(setupId: unknown): Promise<StoredSetup> {
    if (typeof setupId !== 'string' || !HEX16.test(setupId)) return fail('INVALID_INPUT');
    return (await records.setup(setupId)) ?? fail('NOT_FOUND');
  }

  function openSetup(s: StoredSetup): StoredSetup {
    if (s.state !== 'open') return fail(s.state === 'expired' ? 'EXPIRED' : 'NOT_FOUND');
    if (nowMs() >= s.expiresAt) return fail('EXPIRED');
    return s;
  }

  // A device found ready stays so for a while: one check, not one per invitation sent.
  let deviceReadyUntil = 0;
  async function requireDeviceReady(): Promise<void> {
    if (!deps.ensureDevice || nowMs() < deviceReadyUntil) return;
    if (!(await deps.ensureDevice())) return fail('DEVICE_NOT_READY');
    deviceReadyUntil = nowMs() + DEVICE_READY_TTL_MS;
  }

  async function register(s: StoredSetup): Promise<StoredSetup> {
    await requireDeviceReady();
    if (s.registered) return s;
    try {
      await api.createSetup({ setupId: s.setupId, network: wireNetwork(s.network), expiresAt: s.expiresAt });
    } catch (error) {
      return apiFailure(error, await records.setups());
    }
    const next = { ...s, registered: true };
    await records.putSetup(next);
    return next;
  }

  function validTerms(owners: unknown, threshold: unknown): { owners: number; threshold: number } {
    if (typeof owners !== 'number' || !Number.isInteger(owners) || owners < 2 || owners > 20) return fail('INVALID_INPUT');
    if (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold < 2 || threshold > owners) return fail('INVALID_INPUT');
    return { owners, threshold };
  }

  function labelOf(value: unknown, code: InviteErrorCode = 'INVALID_INPUT'): string {
    try {
      return writeLabel(value);
    } catch {
      return fail(code);
    }
  }

  function inviteBody(s: StoredSetup, target: number | null, expiresAt: number, revokeSecret: Uint8Array, replyKey: Uint8Array, invitee?: string): InviteBody {
    const t = nowS();
    const participants: InviteParticipant[] = s.slots.flatMap(slot => {
      if (slot.n === target) return [];
      const status = participantStatus(slot, t);
      const label = slot.accept?.label ?? slot.label;
      return status && label ? [{ label, status }] : [];
    });
    return {
      network: wireNetwork(s.network),
      setupId: bytes(s.setupId),
      vault: { name: s.name, template: 'standard', threshold: s.threshold, owners: s.owners },
      inviter: { label: s.ownLabel, stakeCredential: bytes(s.ownStakeCredential) },
      ...(invitee ? { invitee: bytes(invitee) } : {}),
      participants: participants.slice(0, Math.min(19, s.owners - 1)),
      replyKey,
      vaultKeys: { payment: bytes(s.ownPayment), stake: bytes(s.ownStake) },
      revokeHash: revokeHashOf(revokeSecret),
      issuedAt: t,
      expiresAt,
    };
  }

  /** The expiry of an invitation issued now: the setup's, at most seven days. */
  function inviteExpiry(s: StoredSetup): number {
    return Math.min(Math.floor(s.expiresAt / 1000), nowS() + MAX_INVITE_LIFETIME_S);
  }

  function sealRandomness(count: number) {
    return {
      contentKey: deps.random(32),
      nonce: deps.random(24),
      wraps: Array.from({ length: count }, () => ({ ephemeralSecret: deps.random(32), nonce: deps.random(24) })),
    };
  }

  async function startSetup(input: { walletId?: unknown; auth?: VaultKeyAuth; name?: unknown; owners?: unknown; threshold?: unknown }) {
    const registered = await (async () => {
      const wallet = await walletOf(input.walletId);
      return chainKeys(wallet.id, walletNetwork(wallet) ?? fail('WRONG_NETWORK'));
    })();
    return serial(async () => {
      const wallet = await walletOf(input.walletId);
      const network = walletNetwork(wallet) ?? fail('WRONG_NETWORK');
      const { owners, threshold } = validTerms(input.owners, input.threshold);
      const name = labelOf(input.name, 'INVALID_NAME');
      const ownLabel = (() => {
        try {
          return writeLabel(wallet.name);
        } catch {
          return 'Gero';
        }
      })();
      const ownStakeCredential = deps.wallets.stakeCredential(wallet) ?? fail('NOT_SUPPORTED');
      await requireDeviceKey();
      const material = await openKey(wallet.id, input.auth ?? {}, await indexChooser(wallet.id, registered));
      const index = material.index;
      const setupId = randomHex(16);
      const now = nowMs();
      const setup: StoredSetup = {
        v: 1,
        setupId,
        walletId: wallet.id,
        network,
        name,
        owners,
        threshold,
        ownIndex: index,
        ownLabel,
        ownStakeCredential,
        ownPayment: material.payment,
        ownStake: material.stake,
        createdAt: now,
        // gero-sync takes at most 7 days and 5 minutes from its own clock; a minute less leaves room for skew.
        expiresAt: now + MAX_INVITE_LIFETIME_S * 1000 - 60_000,
        registered: false,
        slots: Array.from({ length: owners - 1 }, (_, n) => ({ n })),
        links: [],
        seenResponses: [],
        state: 'open',
      };
      await records.putSetup(setup);
      remember(setupId, material);
      return { setup: setupView(setup), accountKey: material.accountKey };
    });
  }

  async function unlockSetup(input: { setupId?: unknown; auth?: VaultKeyAuth }) {
    const loaded = await loadSetup(input.setupId);
    // A saved vault whose bindings are not exchanged yet still takes the key: this device's own binding needs it.
    const s = loaded.state === 'completed' && relayPending(loaded) ? loaded : openSetup(loaded);
    const material = await openKey(s.walletId, input.auth ?? {}, s.ownIndex);
    if (material.payment !== s.ownPayment || material.stake !== s.ownStake) {
      material.wipe();
      return fail('NOT_SUPPORTED');
    }
    remember(s.setupId, material);
    let next: StoredSetup;
    try {
      next = await serial(async () => advanceRelay((await records.setup(s.setupId)) ?? s, 'throw'));
    } catch (error) {
      return apiFailure(error);
    }
    return { setup: setupView(next), accountKey: material.accountKey };
  }

  /** The name, owners or threshold changed before anyone was invited. */
  async function updateTerms(input: { setupId?: unknown; name?: unknown; owners?: unknown; threshold?: unknown }) {
    const s = openSetup(await loadSetup(input.setupId));
    if (s.slots.some(slot => slot.invite || slot.accept) || s.links.length > 0) return fail('TERMS_LOCKED');
    const { owners, threshold } = validTerms(input.owners, input.threshold);
    const next: StoredSetup = { ...s, name: labelOf(input.name, 'INVALID_NAME'), owners, threshold, slots: Array.from({ length: owners - 1 }, (_, n) => ({ n })) };
    await records.putSetup(next);
    return setupView(next);
  }

  async function resolve(input: { walletId?: unknown; entry?: unknown }): Promise<{ ok: true; value: ResolvedCosigner } | { ok: false; problem: ResolveProblem }> {
    const wallet = await walletOf(input.walletId);
    const network = walletNetwork(wallet) ?? fail('WRONG_NETWORK');
    return resolveCosignerEntry(input.entry, network, { resolveHandle: deps.resolveHandle, ownCredential: deps.wallets.stakeCredential(wallet) ?? undefined });
  }

  /** The directory of a stake credential: five usable keys, or a broken server (PROTOCOL 6, step 3). */
  async function directoryOf(s: StoredSetup, credential: string): Promise<{ slot: number; key: Uint8Array }[]> {
    let entries: readonly { slot: number; inviteKey: string }[];
    try {
      entries = await api.directory(wireNetwork(s.network), credential);
    } catch (error) {
      return apiFailure(error);
    }
    const recipients = entries.map(e => ({ slot: e.slot, key: hexToBytes(e.inviteKey) ?? new Uint8Array() }));
    if (recipients.some(r => !isUsableX25519Key(r.key))) return fail('BROKEN_SERVER');
    return recipients;
  }

  /** Signs and seals one INVITE for a slot to the given directory and files it with gero-sync. */
  async function sendInvite(
    s: StoredSetup,
    n: number,
    credential: string,
    material: VaultKeyMaterial,
    replyKey: Uint8Array,
    recipients: readonly { slot: number; key: Uint8Array }[],
    handle?: string,
  ): Promise<StoredInvite> {
    const revokeSecret = deps.random(32);
    try {
      const body = inviteBody(s, n, inviteExpiry(s), revokeSecret, replyKey, credential);
      const sig = await material.attest(inviteSubject(body));
      const sealed = sealForRecipients('INVITE', body.setupId, encodeSignedInvite(body, sig), recipients, sealRandomness(5));
      let posted: { inviteId: string; expiresAt: number };
      try {
        posted = await api.postInvite(s.setupId, { stakeCredential: credential, ...sealed });
      } catch (error) {
        return apiFailure(error);
      }
      return {
        inviteId: posted.inviteId,
        stakeCredential: credential,
        ...(handle ? { handle } : {}),
        digest: inviteSubject(body).digest,
        revokeSecret: bytesToHex(revokeSecret),
        issuedAt: body.issuedAt,
        expiresAt: body.expiresAt,
        state: 'open',
        recipientKeys: recipients.map(r => bytesToHex(r.key)),
      };
    } finally {
      revokeSecret.fill(0);
    }
  }

  async function invite(input: { setupId?: unknown; n?: unknown; stakeCredential?: unknown; handle?: unknown; label?: unknown }) {
    return serial(async () => {
      let s = openSetup(await loadSetup(input.setupId));
      const n = input.n;
      const slot = typeof n === 'number' ? s.slots.find(x => x.n === n) : undefined;
      if (!slot) return fail('INVALID_INPUT');
      if (slot.accept) return fail('SLOT_TAKEN');
      const credential = input.stakeCredential;
      if (typeof credential !== 'string' || !HEX28.test(credential)) return fail('INVALID_INPUT');
      if (credential === s.ownStakeCredential) return fail('INVALID_INPUT');
      if (s.slots.some(x => x.n !== n && x.invite?.stakeCredential === credential && slotStatus(x, nowS()) === 'waiting')) return fail('SLOT_TAKEN');
      const handle = typeof input.handle === 'string' && /^\$[a-z0-9_.-]{1,15}$/.test(input.handle) ? input.handle : undefined;
      const label = input.label === undefined || input.label === '' ? undefined : labelOf(input.label);
      const material = signer(s.setupId) ?? fail('LOCKED');
      const device = await requireDeviceKey();
      s = await register(s);

      const sent = await sendInvite(s, slot.n, credential, material, device.publicKey, await directoryOf(s, credential), handle);
      const fresh = (await records.setup(s.setupId)) ?? s;
      const next: StoredSetup = {
        ...fresh,
        slots: fresh.slots.map(x => (x.n !== slot.n ? x : {
          n: x.n,
          ...(label ?? x.label ? { label: label ?? x.label } : {}),
          invite: sent,
        })),
      };
      await records.putSetup(next);
      return setupView(next);
    });
  }

  /** A fresh one-time QR (10 minutes) or copyable link (as long as its invitation). */
  async function link(input: { setupId?: unknown; kind?: unknown }) {
    return serial(async () => {
      const kind = input.kind === 'link' ? 'link' : input.kind === 'qr' ? 'qr' : fail('INVALID_INPUT');
      let s = openSetup(await loadSetup(input.setupId));
      if (s.slots.every(slot => slot.accept)) return fail('SLOT_TAKEN');
      const material = signer(s.setupId) ?? fail('LOCKED');
      const device = await requireDeviceKey();
      s = await register(s);

      const cap = deps.random(32);
      const setupIdBytes = bytes(s.setupId);
      const secrets = deriveLinkSecrets(cap, setupIdBytes);
      const revokeSecret = deps.random(32);
      const expiresAt = inviteExpiry(s);
      const body = inviteBody(s, null, expiresAt, revokeSecret, device.publicKey);
      // Kept with the link (private store), as an invitation keeps its own: whoever joins through it can be told of a cancel.
      const linkRevokeSecret = bytesToHex(revokeSecret);
      revokeSecret.fill(0);
      const sig = await material.attest(inviteSubject(body));
      const sealed = sealWithLinkKey(setupIdBytes, encodeSignedInvite(body, sig), secrets.contentKey, deps.random(24));
      const exp = kind === 'qr' ? Math.min(nowS() + QR_LIFETIME_S, expiresAt) : expiresAt;
      const joinTokenHash = bytesToHex(secrets.joinTokenHash);
      try {
        await api.putLink(s.setupId, joinTokenHash, { nonce: sealed.nonce, ciphertext: sealed.ciphertext, expiresAt: exp * 1000 });
      } catch (error) {
        return apiFailure(error);
      }
      // The QR on screen is the only one: an older one is withdrawn (one QR per person, UX rule 9).
      const fresh = (await records.setup(s.setupId)) ?? s;
      const withdrawn = kind === 'qr' ? fresh.links.filter(l => l.kind === 'qr' && l.state === 'open') : [];
      for (const old of withdrawn) await api.deleteLink(s.setupId, old.joinTokenHash).catch(() => undefined);
      const stored: StoredLink = {
        joinTokenHash,
        cap: bytesToHex(cap),
        digest: inviteSubject(body).digest,
        kind,
        revokeSecret: linkRevokeSecret,
        expiresAt: exp,
        inviteExpiresAt: expiresAt,
        state: 'open',
        createdAt: nowMs(),
      };
      const next: StoredSetup = {
        ...fresh,
        links: [...fresh.links.map(l => (withdrawn.includes(l) ? { ...l, state: 'withdrawn' as const } : l)), stored],
      };
      await records.putSetup(next);
      const linkValue = { network: body.network, setupId: setupIdBytes, replyKey: device.publicKey, cap, exp };
      return {
        setup: setupView(next),
        joinTokenHash,
        payload: encodeInviteLinkPayload(linkValue),
        url: encodeInviteLinkUrl(linkValue),
        expiresAt: exp * 1000,
      };
    });
  }

  /** Opens one response with the reply secret and the context of the invitation or link it answers. */
  async function applyResponse(s: StoredSetup, r: SetupResponse, replySecret: Uint8Array): Promise<StoredSetup | 'refused'> {
    const setupIdBytes = bytes(s.setupId);
    const network = wireNetwork(s.network);
    // The slot's invitation, or one a reminder replaced after this answer was already sent.
    const slot = r.inviteId ? s.slots.find(x => x.invite?.inviteId === r.inviteId || x.superseded?.some(p => p.inviteId === r.inviteId)) : undefined;
    const answered = slot ? (slot.invite?.inviteId === r.inviteId ? slot.invite : slot.superseded?.find(p => p.inviteId === r.inviteId)) : undefined;
    const link = r.joinTokenHash ? s.links.find(l => l.joinTokenHash === r.joinTokenHash) : undefined;
    if (!answered && !link) return 'refused';
    const vault = { owners: s.owners, threshold: s.threshold, inviterKeys: rawKeys(s.ownPayment, s.ownStake) };
    const ctx = answered
      ? { setupId: setupIdBytes, network, inviteDigest: answered.digest, inviteExpiresAt: answered.expiresAt, vault }
      : { setupId: setupIdBytes, network, inviteDigest: link!.digest, inviteExpiresAt: link!.inviteExpiresAt, macKey: deriveLinkSecrets(bytes(link!.cap), setupIdBytes).macKey, vault };

    if (r.kind === 'decline') {
      const opened = openDeclineResponse(r.delivery, replySecret, ctx);
      if (opened.ok === false) return 'refused';
      if (slot) {
        if (slot.accept) return s;
        return { ...s, slots: s.slots.map(x => (x === slot ? { ...x, declinedAt: nowMs(), invite: { ...x.invite!, state: 'declined' } } : x)) };
      }
      return { ...s, links: s.links.map(l => (l === link ? { ...l, state: 'used' } : l)) };
    }

    const opened = await openAcceptResponse(r.delivery, replySecret, ctx, nowS());
    if (opened.ok === false) {
      log(`vault invite: an ACCEPT was refused (${opened.code})`);
      return 'refused';
    }
    const accepted = opened.value;
    if (s.seenResponses.includes(accepted.digest)) return s;
    const payment = bytesToHex(accepted.body.vaultKeys.payment);
    const stake = bytesToHex(accepted.body.vaultKeys.stake);
    // Keys already in the setup (this wallet's, or another cosigner's) are refused (PROTOCOL 4.2).
    const used = new Set([s.ownPayment, s.ownStake, ...s.slots.flatMap(x => (x.accept ? [x.accept.payment, x.accept.stake] : []))]);
    const via: 'invite' | 'qr' | 'link' = slot ? 'invite' : link!.kind;
    const credential = bytesToHex(accepted.body.stakeCredential);
    // One wallet, one slot: a wallet that already joined (by invitation, then by QR or link, or the
    // initiator's own) never takes a second one, whatever vault keys the second answer carries.
    // The first answer keeps its slot; this one is kept only to tell the initiator.
    if (credential === s.ownStakeCredential || s.slots.some(x => x.accept?.stakeCredential === credential)) {
      log('vault invite: a second ACCEPT from a wallet already in the setup was not used');
      return {
        ...s,
        seenResponses: [...s.seenResponses, accepted.digest],
        duplicates: [...(s.duplicates ?? []), { label: accepted.body.label, stakeCredential: credential, via, receivedAt: nowMs() }],
        links: s.links.map(l => (l === link ? { ...l, state: 'used' as const } : l)),
      };
    }
    if (used.has(payment) || used.has(stake)) return 'refused';
    // By link from someone who was also invited by name: their own slot fills, not another one.
    const target = slot
      ?? s.slots.find(x => !x.accept && x.invite?.stakeCredential === credential)
      ?? s.slots.find(x => !x.accept && !x.invite && x.declinedAt === undefined)
      ?? s.slots.find(x => !x.accept && slotStatus(x, nowS()) !== 'waiting');
    if (!target || target.accept) return 'refused';
    // GV-61 amendment 2: whoever answered through the QR this device showed in person, with a MAC
    // under that QR's capability (checked above), is verified. Two-owner vaults only; never a copied link.
    const byQr = via === 'qr' && s.owners === 2;
    if (byQr) await records.addKnownCosigner({ network: s.network, stakeCredential: credential, verifiedAt: nowMs() });
    const next: StoredSetup = {
      ...s,
      seenResponses: [...s.seenResponses, accepted.digest],
      slots: s.slots.map(x => (x !== target ? x : {
        n: x.n,
        label: accepted.body.label,
        ...(x.invite ? { invite: { ...x.invite, state: 'accepted' as const } } : {}),
        accept: {
          label: accepted.body.label,
          stakeCredential: bytesToHex(accepted.body.stakeCredential),
          payment,
          stake,
          digest: accepted.digest,
          acceptedAt: accepted.body.acceptedAt,
          via,
          receivedAt: nowMs(),
          responseId: r.responseId,
          ...(link ? { joinTokenHash: link.joinTokenHash } : {}),
          ...((answered?.revokeSecret ?? link?.revokeSecret) ? { revokeSecret: answered?.revokeSecret ?? link?.revokeSecret } : {}),
          device: { ed25519Pub: bytesToHex(accepted.body.device.ed25519Pub), x25519Pub: bytesToHex(accepted.body.device.x25519Pub) },
          ...(accepted.binding ? { binding: bindingHex(accepted.binding) } : {}),
        },
        ...(byQr ? { verifiedAt: nowMs(), verifiedBy: 'qr' as const } : {}),
      })),
      links: s.links.map(l => (l === link ? { ...l, state: 'used' as const } : l)),
    };
    return next;
  }

  /** Reads the answers gero-sync holds for a setup and fills the slots (fail closed). */
  async function refreshSetup(input: { setupId?: unknown }) {
    return serial(async () => {
      let s = await loadSetup(input.setupId);
      if (s.state === 'open' && nowMs() >= s.expiresAt) {
        s = { ...s, state: 'expired' };
        await records.putSetup(s);
        forget(s.setupId);
      }
      // A saved vault keeps reading while its bindings are exchanged (only BINDING answers count then).
      const open = s.state === 'open';
      if (!(open || (s.state === 'completed' && relayPending(s))) || !s.registered) return setupView(s);
      const device = await deviceKey(false);
      if (!device) return setupView(s);
      let answers;
      try {
        answers = await api.responses(s.setupId);
      } catch (error) {
        if (!open) {
          // The states still to send go out anyway; the answers are read next time.
          const sent = await advanceRelay(s);
          if (error instanceof InviteApiError && error.code === 'rate_limited') return apiFailure(error);
          return setupView(sent);
        }
        if (error instanceof InviteApiError && (error.code === 'expired' || error.code === 'not_found')) {
          const ended: StoredSetup = { ...s, state: 'expired' };
          await records.putSetup(ended);
          forget(s.setupId);
          return setupView(ended);
        }
        return apiFailure(error);
      }
      let next = s;
      let refused = 0;
      for (const r of answers.responses) {
        if (r.kind === 'binding') {
          const applied = await applyBinding(next, r, device.secret);
          if (applied === 'refused') refused++;
          else next = applied;
          continue;
        }
        if (!open || next.seenResponses.includes(r.responseId)) continue;
        const applied = await applyResponse(next, r, device.secret);
        if (applied === 'refused') refused++;
        else next = applied;
        next = { ...next, seenResponses: [...next.seenResponses, r.responseId] };
      }
      // Invitation and link states as the server tells them; an answer only from an opened response.
      if (open) next = {
        ...next,
        slots: next.slots.map(slot => {
          const row = slot.invite && answers.invites.find(i => i.inviteId === slot.invite!.inviteId);
          if (!row || slot.accept || slot.declinedAt !== undefined) return slot;
          if (row.state === 'expired' || row.state === 'revoked' || row.state === 'replaced') return { ...slot, invite: { ...slot.invite!, state: row.state } };
          return slot;
        }),
        links: next.links.map(l => {
          const row = answers.links.find(x => x.joinTokenHash === l.joinTokenHash);
          return row && l.state === 'open' && row.state !== 'open' ? { ...l, state: row.state } : l;
        }),
      };
      if (open && (answers.state === 'expired' || answers.state === 'closed')) {
        next = { ...next, state: answers.state === 'expired' ? 'expired' : 'closed' };
        forget(s.setupId);
      }
      if (refused) refusedCounts.set(s.setupId, (refusedCounts.get(s.setupId) ?? 0) + refused);
      await records.putSetup(next);
      // Every cosigner joined: this device's binding, the manifest, and the setup state for each of them.
      next = await advanceRelay(next);
      return setupView(next);
    });
  }

  /**
   * Remind (PROTOCOL 3.1, 7.5.3): a fresh directory lookup first. The same five keys as the
   * invitation was sealed to: gero-sync pushes it again. Other keys (the cosigner's device made or
   * lost its key since): the invitation is signed and sealed again to the new directory, and
   * replaces the open one (7.5.2). The caller is told the same either way, and gero-sync answers
   * 202 to both, so a reminder says nothing about who holds a device.
   */
  async function remind(input: { setupId?: unknown; n?: unknown }) {
    return serial(async () => {
      let s = openSetup(await loadSetup(input.setupId));
      const slot = s.slots.find(x => x.n === input.n);
      const old = slot?.invite;
      if (!slot || !old || slotStatus(slot, nowS()) !== 'waiting') return fail('INVALID_INPUT');
      const recipients = await directoryOf(s, old.stakeCredential);
      const keys = recipients.map(r => bytesToHex(r.key));
      const unchanged = old.recipientKeys !== undefined && old.recipientKeys.length === keys.length && old.recipientKeys.every((k, i) => k === keys[i]);
      let invite: StoredInvite;
      let superseded = slot.superseded ?? [];
      if (unchanged) {
        try {
          await api.remind(s.setupId, old.inviteId);
        } catch (error) {
          return apiFailure(error);
        }
        invite = { ...old, remindedAt: nowMs() };
      } else {
        const material = signer(s.setupId) ?? fail('LOCKED');
        const device = await requireDeviceKey();
        s = await register(s);
        invite = { ...(await sendInvite(s, slot.n, old.stakeCredential, material, device.publicKey, recipients, old.handle)), remindedAt: nowMs() };
        // An answer to the replaced invitation may already be with gero-sync: it still opens.
        superseded = [...superseded, { inviteId: old.inviteId, digest: old.digest, revokeSecret: old.revokeSecret, expiresAt: old.expiresAt }];
      }
      const fresh = (await records.setup(s.setupId)) ?? s;
      const next: StoredSetup = {
        ...fresh,
        slots: fresh.slots.map(x => (x.n !== slot.n ? x : { ...x, invite, ...(superseded.length ? { superseded } : {}) })),
      };
      await records.putSetup(next);
      return setupView(next);
    });
  }

  async function revoke(input: { setupId?: unknown; n?: unknown }) {
    return serial(async () => {
      const s = openSetup(await loadSetup(input.setupId));
      const slot = s.slots.find(x => x.n === input.n);
      if (!slot?.invite || slot.accept || slotStatus(slot, nowS()) !== 'waiting') return fail('INVALID_INPUT');
      const payload = toBase64Url(encodeRevoke({ setupId: bytes(s.setupId), secret: bytes(slot.invite.revokeSecret), revokedAt: nowS() }));
      try {
        await api.revoke(s.setupId, slot.invite.inviteId, payload);
      } catch (error) {
        return apiFailure(error);
      }
      const next: StoredSetup = { ...s, slots: s.slots.map(x => (x === slot ? { ...x, invite: { ...x.invite!, state: 'revoked' } } : x)) };
      await records.putSetup(next);
      return setupView(next);
    });
  }

  async function withdrawLink(input: { setupId?: unknown; joinTokenHash?: unknown }) {
    const s = await loadSetup(input.setupId);
    const l = s.links.find(x => x.joinTokenHash === input.joinTokenHash);
    if (!l || l.state !== 'open') return setupView(s);
    await api.deleteLink(s.setupId, l.joinTokenHash).catch(() => undefined);
    const next: StoredSetup = { ...s, links: s.links.map(x => (x === l ? { ...x, state: 'withdrawn' as const } : x)) };
    await records.putSetup(next);
    return setupView(next);
  }

  /** The user read the number with this cosigner (GV-61): shown on the overview. Funding still reads the vault's own records. */
  async function markVerified(input: { setupId?: unknown; n?: unknown }) {
    const s = await loadSetup(input.setupId);
    const slot = s.slots.find(x => x.n === input.n);
    if (!slot?.accept) return fail('INVALID_INPUT');
    const next: StoredSetup = { ...s, slots: s.slots.map(x => (x === slot ? { ...x, verifiedAt: nowMs(), verifiedBy: x.verifiedBy ?? 'number' as const } : x)) };
    await records.putSetup(next);
    // Kept apart from the setup, which is deleted a month after it closes: their later invitations are "for you".
    await records.addKnownCosigner({ network: s.network, stakeCredential: slot.accept.stakeCredential, verifiedAt: nowMs() });
    return setupView(next);
  }

  /** Cancel: gero-sync closes the setup (its invitations read as revoked), and the index is released. */
  async function cancelSetup(input: { setupId?: unknown }) {
    return serial(async () => {
      const s = await loadSetup(input.setupId);
      // Whoever already joined is told first, with a proof only this device can give: gero-sync revokes
      // open invitations only, so a joined cosigner would wait for a vault that never comes.
      if (s.registered && s.state === 'open') await advanceCancel(s);
      if (s.registered && s.state === 'open') {
        try {
          await api.deleteSetup(s.setupId);
        } catch (error) {
          if (!(error instanceof InviteApiError && error.code === 'not_found')) return apiFailure(error);
        }
      }
      forget(s.setupId);
      const next: StoredSetup = { ...((await records.setup(s.setupId)) ?? s), state: 'closed' };
      await records.putSetup(next);
      return setupView(next);
    });
  }

  /** The vault was saved: the setup closes on gero-sync, and the vault record holds the index now. */
  async function completeSetup(input: { setupId?: unknown; vaultId?: unknown }) {
    const vaultId = input.vaultId;
    if (typeof vaultId !== 'string' || !/^[0-9a-f]{64}$/.test(vaultId)) return fail('INVALID_INPUT');
    return serial(async () => {
      const s = await loadSetup(input.setupId);
      let next: StoredSetup = { ...s, state: 'completed', vaultId };
      await records.putSetup(next);
      if (allJoined(next)) {
        // The setup stays on gero-sync until it expires: the setup states and the cosigners'
        // bindings travel through it. Only its unused links are withdrawn. The vault key is still
        // open here, so this device's own binding is made now if it was not yet, and a final
        // manifest goes into the vault that was just saved.
        for (const l of next.links.filter(x => x.state === 'open')) await api.deleteLink(s.setupId, l.joinTokenHash).catch(() => undefined);
        next = { ...next, links: next.links.map(l => (l.state === 'open' ? { ...l, state: 'withdrawn' as const } : l)) };
        await records.putSetup(next);
        // Saving is a click: a Ledger is asked here. Declined, the vault screen offers it again.
        next = await advanceRelay(next, true);
      } else if (s.registered && s.state === 'open') {
        await api.deleteSetup(s.setupId).catch(() => undefined);
      }
      forget(s.setupId);
      return setupView(next);
    });
  }

  async function listSetups(input: { walletId?: unknown } = {}) {
    const all = await records.setups();
    const now = nowMs();
    for (const s of all) {
      // Old closed setups go; the vault record or the released index list keeps what matters.
      if (s.state !== 'open' && now - s.createdAt > DELETE_AFTER_MS) await records.removeSetup(s.setupId);
    }
    return all
      .filter(s => (typeof input.walletId !== 'number' || s.walletId === input.walletId) && (s.state === 'open' || (s.state === 'expired' && now - s.expiresAt < 7 * DAY_S * 1000)))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(setupView);
  }

  async function getSetup(input: { setupId?: unknown }) {
    return setupView(await loadSetup(input.setupId));
  }

  // ---- invitations (cosigner) --------------------------------------------------------------

  /**
   * "Known" sorts an invitation into "for you" instead of Requests (PROTOCOL 8.1): a contact, an
   * inviter this device joined a vault with, or a cosigner this device verified (GV-61) in one of
   * its own setups or vaults. Decided on the device, never by gero-sync.
   */
  async function isKnown(network: VaultNetwork, inviterCredential: string): Promise<boolean> {
    const contacts = await deps.wallets.contactCredentials(network).catch(() => new Set<string>());
    if (contacts.has(inviterCredential)) return true;
    // Someone this device already joined a vault with.
    if ((await records.receivedAll()).some(r => r.summary.inviterCredential === inviterCredential && r.join !== undefined)) return true;
    // A cosigner verified here: the list outlives the setup; the setups cover ones verified before it was kept.
    if ((await records.knownCosigners()).some(k => k.network === network && k.stakeCredential === inviterCredential)) return true;
    return (await records.setups()).some(s => s.network === network
      && s.slots.some(slot => slot.verifiedAt !== undefined && slot.accept?.stakeCredential === inviterCredential));
  }

  function summaryOf(signed: SignedInvite) {
    const b = signed.body;
    return {
      vaultName: b.vault.name,
      threshold: b.vault.threshold,
      owners: b.vault.owners,
      inviterLabel: b.inviter.label,
      inviterCredential: bytesToHex(b.inviter.stakeCredential),
      ...(b.inviter.handle ? { inviterHandle: b.inviter.handle } : {}),
      inviterPayment: bytesToHex(b.vaultKeys.payment),
      inviterStake: bytesToHex(b.vaultKeys.stake),
      participants: b.participants.map(p => ({ label: p.label, status: p.status })),
      replyKey: bytesToHex(b.replyKey),
      ...(b.invitee ? { invitee: bytesToHex(b.invitee) } : {}),
      issuedAt: b.issuedAt,
      expiresAt: b.expiresAt,
      revokeHash: bytesToHex(b.revokeHash),
    };
  }

  /** Rebuilds the stored INVITE body, to check a REVOKE against it. */
  async function storedInvite(r: StoredReceived): Promise<SignedInvite | null> {
    // A reopen at the time it was issued: only the structure and signature are re-read here.
    const opened = await openSignedInvite(bytes(r.signedInvite), r.summary.issuedAt, { setupId: bytes(r.setupId) });
    return opened.ok ? opened.value : null;
  }

  function endState(r: StoredReceived, state: ReceivedState): StoredReceived {
    // A joined invitation that ends before the vault exists becomes `cancelled`: its index is released.
    const final: ReceivedState = r.state === 'accepted' && (state === 'revoked' || state === 'expired') ? 'cancelled' : state;
    return { ...r, state: final, endedAt: nowMs() };
  }

  /** `GET /vault-invites`: opens every new invitation with this device's secret (fail closed). */
  async function refreshInvites(): Promise<{ invites: ReceivedView[]; refused: number; busy?: { retryAfterMs: number } }> {
    return serial(async () => {
      // A device that reads its mailbox has a key and publishes it: without one it is in no
      // directory, and an invitation sent to this wallet would reach only decoys.
      const device = await deviceKey(true).catch(() => null);
      let refused = 0;
      let busy: { retryAfterMs: number } | undefined;
      if (device) {
        let rows;
        try {
          rows = await api.listInvites();
        } catch (error) {
          // Offline or a server fault: what this device already holds still shows.
          if (!(error instanceof InviteApiError) || error.code === 'device_unknown') rows = [];
          else if (error.code === 'rate_limited') {
            // Rate limited: the stored invitations show, and the page says when it asks again.
            busy = { retryAfterMs: error.retryAfterMs ?? 60_000 };
            rows = [];
          } else if (['network', 'deferred', 'invalid_response'].includes(error.code) || error.status >= 500) rows = [];
          else return apiFailure(error);
        }
        // An accepted invitation whose setup ran out before the vault was saved here releases its
        // index. gero-sync cannot say a setup was cancelled after the answer (PROTOCOL 7.5.12 revokes
        // open invitations only), so the expiry is the end.
        for (const r of await records.receivedAll()) {
          if (r.state === 'accepted' && !r.join?.vaultId && nowS() >= r.summary.expiresAt) await records.putReceived(endState(r, 'expired'));
        }
        for (const row of rows) {
          const existing = await records.received(row.inviteId);
          if (existing) {
            if (existing.state !== 'open' && existing.state !== 'accepted') continue;
            let next: StoredReceived | null = null;
            if (row.state === 'revoked') {
              const body = await storedInvite(existing);
              const proven = row.revoke && body ? openRevoke(fromBase64Url(row.revoke) ?? new Uint8Array(), body.body).ok : false;
              // "Revoked by <inviter>" only when the REVOKE opens against the stored invitation (PROTOCOL 6).
              next = { ...endState(existing, 'revoked'), revokeProven: proven };
            } else if (row.state === 'expired' || row.state === 'replaced') {
              next = endState(existing, 'expired');
            } else if ((row.state === 'accepted' || row.state === 'declined') && existing.state === 'open' && row.answeredHere !== true) {
              next = { ...existing, state: 'answeredElsewhere', endedAt: nowMs() };
            }
            if (next) await records.putReceived(next);
            continue;
          }
          if (row.state !== 'open' || !row.delivery) continue;
          const opened = await openMailboxInvite(bytes(row.setupId), row.delivery, device.secret, nowS());
          // The invitation must name the credential and network gero-sync filed it under.
          if (opened.ok === false || !opened.value.body.invitee || bytesToHex(opened.value.body.invitee) !== row.stakeCredential || opened.value.body.network !== row.network) {
            refused++;
            continue;
          }
          const plaintext = await plaintextOf(row.setupId, row.delivery, device.secret);
          const summary = summaryOf(opened.value);
          await records.putReceived({
            v: 1,
            ref: row.inviteId,
            source: 'mailbox',
            inviteId: row.inviteId,
            setupId: row.setupId,
            network: row.network,
            signedInvite: plaintext,
            digest: opened.value.digest,
            summary,
            addressedTo: row.stakeCredential,
            known: await isKnown(vaultNetworkOf(row.network), summary.inviterCredential),
            receivedAt: nowMs(),
            // From an address this device blocked: kept as ended, shown nowhere, and never answered (no
            // decline goes out, so the inviter learns nothing).
            ...(await isBlocked(vaultNetworkOf(row.network), summary.inviterCredential) ? { state: 'blocked' as const, endedAt: nowMs() } : { state: 'open' as const }),
          });
        }
      }
      // The setup states of the vaults this device joined come through the same mailbox.
      if (device && !busy) refused += await syncStatesNow().catch(() => 0);
      const all = (await records.receivedAll()).filter(r => r.state !== 'completed' || nowMs() - (r.endedAt ?? r.receivedAt) < DELETE_AFTER_MS);
      all.sort((a, b) => b.receivedAt - a.receivedAt);
      return { invites: await Promise.all(all.map(receivedView)), refused, ...(busy ? { busy } : {}) };
    });
  }

  async function plaintextOf(setupId: string, delivery: WireDelivery, secret: Uint8Array): Promise<string> {
    const opened = openForRecipient('INVITE', bytes(setupId), delivery, secret);
    return opened.ok ? bytesToHex(opened.value) : fail('REFUSED');
  }

  /** A pasted or scanned QR / link: fetch the link copy and open it under the capability. */
  async function openLink(input: { text?: unknown; scanned?: unknown }) {
    return serial(async () => {
      const parsed = parseInviteLink(typeof input.text === 'string' ? input.text.trim() : input.text, nowS());
      if (parsed.ok === false) return fail(parsed.code === 'EXPIRED' ? 'EXPIRED' : 'INVALID_INPUT', { code: parsed.code });
      const link = parsed.value;
      const secrets = deriveLinkSecrets(link.cap, link.setupId);
      const ref = `l${bytesToHex(secrets.joinTokenHash)}`;
      const scanned = input.scanned === true;
      const stored = await records.received(ref);
      // A link from an address that was blocked and is not any more opens again: it was never answered.
      const existing = stored && stored.source === 'link' && stored.state === 'blocked' && nowS() < stored.summary.expiresAt
        && !(await isBlocked(vaultNetworkOf(stored.network), stored.summary.inviterCredential))
        ? await reopened(stored)
        : stored;
      if (existing) {
        // The same invitation, now scanned in person: that counts (PROTOCOL 5), a paste never undoes it.
        if (scanned && !existing.scanned && existing.state === 'open') {
          const marked: StoredReceived = { ...existing, scanned: true };
          await records.putReceived(marked);
          return receivedView(marked);
        }
        return receivedView(existing);
      }
      let copy;
      try {
        copy = await api.byLink(bytesToHex(secrets.joinToken));
      } catch (error) {
        return apiFailure(error);
      }
      if (copy.setupId !== bytesToHex(link.setupId) || copy.network !== link.network) return fail('REFUSED', { code: 'WRONG_SETUP' });
      const opened = await openLinkInvite(link, copy, nowS());
      if (opened.ok === false) return fail(opened.code === 'EXPIRED' ? 'EXPIRED' : 'REFUSED', { code: opened.code });
      const plain = openWithLinkKey(link.setupId, copy, secrets.contentKey);
      if (plain.ok === false) return fail('REFUSED');
      const summary = summaryOf(opened.value);
      const record: StoredReceived = {
        v: 1,
        ref,
        source: 'link',
        joinToken: bytesToHex(secrets.joinToken),
        macKey: bytesToHex(secrets.macKey),
        ...(scanned ? { scanned: true } : {}),
        setupId: copy.setupId,
        network: copy.network,
        signedInvite: bytesToHex(plain.value),
        digest: opened.value.digest,
        summary,
        known: await isKnown(vaultNetworkOf(copy.network), summary.inviterCredential),
        receivedAt: nowMs(),
        // From a blocked address: the sheet says so and offers Unblock, never Join.
        ...(await isBlocked(vaultNetworkOf(copy.network), summary.inviterCredential) ? { state: 'blocked' as const, endedAt: nowMs() } : { state: 'open' as const }),
      };
      await records.putReceived(record);
      return receivedView(record);
    });
  }

  async function loadReceived(ref: unknown): Promise<StoredReceived> {
    if (typeof ref !== 'string' || !REF.test(ref)) return fail('INVALID_INPUT');
    return (await records.received(ref)) ?? fail('NOT_FOUND');
  }

  function answerable(r: StoredReceived): StoredReceived {
    if (r.state === 'revoked' || r.state === 'cancelled') return fail('REVOKED');
    if (r.state === 'expired' || nowS() >= r.summary.expiresAt) return fail('EXPIRED');
    if (r.state !== 'open') return fail('ALREADY_ANSWERED', { state: r.state });
    return r;
  }

  function channel(r: StoredReceived): { inviteId: string } | { joinToken: string } {
    return r.source === 'mailbox' ? { inviteId: r.inviteId! } : { joinToken: r.joinToken! };
  }

  async function serverEnded(r: StoredReceived, error: unknown): Promise<never> {
    // 422 invalid_field "wraps": the answer is sealed to the key the invitation named, and gero-sync
    // holds another one (or none) for the inviter's device. Nothing was filed; the invitation stays open.
    if (error instanceof InviteApiError && error.code === 'invalid_field' && error.details?.['field'] === 'wraps') {
      return fail('OWNER_UNREACHABLE');
    }
    if (error instanceof InviteApiError && ['already_answered', 'expired', 'revoked'].includes(error.code)) {
      const state: ReceivedState = error.code === 'already_answered' ? 'answeredElsewhere' : error.code === 'expired' ? 'expired' : 'revoked';
      await records.putReceived({ ...r, state, endedAt: nowMs() });
    }
    return apiFailure(error);
  }

  async function accept(input: { ref?: unknown; walletId?: unknown; auth?: VaultKeyAuth; label?: unknown }) {
    const registered = await (async () => {
      const r = answerable(await loadReceived(input.ref));
      const wallet = await walletOf(input.walletId);
      if (walletNetwork(wallet) !== vaultNetworkOf(r.network)) return fail('WRONG_NETWORK');
      return chainKeys(wallet.id, vaultNetworkOf(r.network));
    })();
    return serial(async () => {
      const r = answerable(await loadReceived(input.ref));
      const wallet = await walletOf(input.walletId);
      if (walletNetwork(wallet) !== vaultNetworkOf(r.network)) return fail('WRONG_NETWORK');
      const credential = deps.wallets.stakeCredential(wallet) ?? fail('NOT_SUPPORTED');
      if (r.source === 'mailbox' && credential !== r.addressedTo) return fail('NOT_ADDRESSED');
      // One wallet, one slot: not the vault's own initiator, and not a wallet that already joined
      // this setup through another invitation, QR or link.
      if (credential === r.summary.inviterCredential) return fail('ALREADY_JOINED', { own: true });
      const joinedBefore = (await records.receivedAll()).some(other => other.ref !== r.ref && other.setupId === r.setupId
        && other.join?.walletId === wallet.id && (other.state === 'accepted' || other.state === 'completed'));
      if (joinedBefore) return fail('ALREADY_JOINED');
      // One device, one owner: its vault device key would sit in two owners' bindings. Refused here,
      // before anything is sent, when another wallet on this device joined this setup or started it
      // (gero-sync answers 409 already_joined for the first).
      const otherWalletJoined = (await records.receivedAll()).some(other => other.ref !== r.ref && other.setupId === r.setupId
        && other.join !== undefined && other.join.walletId !== wallet.id && (other.state === 'accepted' || other.state === 'completed'));
      const ownSetup = await records.setup(r.setupId);
      if (otherWalletJoined || (ownSetup !== undefined && ownSetup.walletId !== wallet.id)) return fail('DEVICE_ALREADY_JOINED');
      if (!(await deps.wallets.backedUp(wallet.id))) return fail('NOT_BACKED_UP');
      const label = labelOf(input.label === undefined || input.label === '' ? wallet.name : input.label);
      const replyKey = bytes(r.summary.replyKey);
      if (!isUsableX25519Key(replyKey)) return fail('REFUSED');
      const material = await openKey(wallet.id, input.auth ?? {}, await indexChooser(wallet.id, registered));
      const index = material.index;
      try {
        if (material.payment === r.summary.inviterPayment || material.stake === r.summary.inviterStake) return fail('REFUSED');
        // This device: its vault device key and its invite key, where the inviter seals the setup state.
        const { deviceKey: ownDeviceKey, invite: ownInvite } = await ownDevices();
        const device = deviceOf(ownDeviceKey, ownInvite.publicKey);
        const network = vaultNetworkOf(r.network);
        // Two owners: both key sets are known now, so the vault id is, and the binding rides in the ACCEPT.
        let binding;
        let vaultId: string | undefined;
        if (r.summary.owners === 2) {
          vaultId = await setupVaultId(network, r.summary.threshold, [
            { payment: r.summary.inviterPayment, stake: r.summary.inviterStake },
            { payment: material.payment, stake: material.stake },
          ]);
          binding = await makeOwnBinding({ vaultId, network, label, material, deviceKey: ownDeviceKey, inviteKey: ownInvite.publicKey });
        }
        const body = {
          network: r.network,
          setupId: bytes(r.setupId),
          invite: bytes(r.digest),
          label,
          stakeCredential: bytes(credential),
          vaultKeys: { payment: bytes(material.payment), stake: bytes(material.stake) },
          device: { ed25519Pub: ownDeviceKey.publicKey, x25519Pub: ownInvite.publicKey },
          acceptedAt: Math.min(nowS(), r.summary.expiresAt - 1),
        };
        const sig = await material.attest(acceptSubject(body));
        const mac = r.source === 'link' ? acceptMac(bytes(r.macKey!), acceptDigest(body)) : undefined;
        const plaintext = encodeSignedAccept(body, sig, mac, binding);
        const sealed = sealForRecipients('ACCEPT', body.setupId, plaintext, [{ slot: 0, key: replyKey }], sealRandomness(1));
        let responseId: string;
        try {
          responseId = (await api.respond(r.setupId, { kind: 'accept', ...channel(r), ...sealed })).responseId;
        } catch (error) {
          return await serverEnded(r, error);
        }
        // What this device needs to check the vault's manifest again later (public keys only).
        if (vaultId) await records.putAckContext({ walletId: wallet.id, vaultId, accountKey: material.accountKey, ownIndex: index, device });
        const next: StoredReceived = {
          ...r,
          state: 'accepted',
          join: {
            walletId: wallet.id,
            ownIndex: index,
            payment: material.payment,
            stake: material.stake,
            label,
            acceptDigest: acceptDigest(body),
            acceptedAt: body.acceptedAt,
            responseId,
            device,
            ...(binding ? { binding: bindingHex(binding) } : {}),
          },
        };
        await records.putReceived(next);
        return receivedView(next);
      } finally {
        material.wipe();
      }
    });
  }

  async function decline(input: { ref?: unknown }) {
    return serial(async () => {
      const r = answerable(await loadReceived(input.ref));
      const replyKey = bytes(r.summary.replyKey);
      if (!isUsableX25519Key(replyKey)) return fail('REFUSED');
      const setupId = bytes(r.setupId);
      const plaintext = encodeDecline({ setupId, invite: bytes(r.digest) });
      const sealed = sealForRecipients('DECLINE', setupId, plaintext, [{ slot: 0, key: replyKey }], sealRandomness(1));
      try {
        await api.respond(r.setupId, { kind: 'decline', ...channel(r), ...sealed });
      } catch (error) {
        return serverEnded(r, error);
      }
      const next: StoredReceived = { ...r, state: 'declined', endedAt: nowMs() };
      await records.putReceived(next);
      return receivedView(next);
    });
  }

  async function block(input: { ref?: unknown }) {
    const r = await loadReceived(input.ref);
    // gero-sync blocks the sender DEVICE of a mailbox invitation (a link has none to block there).
    let blockId: string | undefined;
    if (r.source === 'mailbox' && r.inviteId) {
      try {
        blockId = (await api.block(r.inviteId)).blockId;
      } catch (error) {
        if (!(error instanceof InviteApiError && error.code === 'not_found')) return apiFailure(error);
      }
    }
    // And this device blocks the ADDRESS: the inviter's stake credential, as the signed invitation names it.
    await addBlocked({
      network: vaultNetworkOf(r.network),
      stakeCredential: r.summary.inviterCredential,
      label: r.summary.inviterLabel,
      ...(r.summary.inviterHandle ? { handle: r.summary.inviterHandle } : {}),
    }, blockId);
    const next = (await records.received(r.ref)) ?? r;
    return receivedView(next);
  }

  // ---- blocked addresses ------------------------------------------------------------------

  async function isBlocked(network: VaultNetwork, credential: string): Promise<boolean> {
    return (await records.blocked()).some(b => b.network === network && b.stakeCredential === credential);
  }

  /** A blocked link invitation whose inviter was unblocked: open again (nothing was ever sent for it). */
  async function reopened(r: StoredReceived): Promise<StoredReceived> {
    const { endedAt: _ended, ...rest } = r;
    void _ended;
    const next: StoredReceived = { ...rest, state: 'open' };
    await records.putReceived(next);
    return next;
  }

  /** Every open invitation of that address ends as `blocked`: shown nowhere, never answered. */
  async function endInvitesOf(network: VaultNetwork, credential: string): Promise<void> {
    for (const r of await records.receivedAll()) {
      if (r.state === 'open' && vaultNetworkOf(r.network) === network && r.summary.inviterCredential === credential) {
        await records.putReceived({ ...r, state: 'blocked', endedAt: nowMs() });
      }
    }
  }

  /** One entry per (network, credential); a block of another sender device adds its id to the entry. */
  async function addBlocked(entry: Omit<BlockedInviter, 'blockedAt' | 'blockIds'>, blockId?: string): Promise<BlockedInviter[]> {
    const all = await records.blocked();
    const old = all.find(b => b.network === entry.network && b.stakeCredential === entry.stakeCredential);
    const ids = [...new Set([...(old?.blockIds ?? []), ...(blockId ? [blockId] : [])])];
    const next: BlockedInviter = {
      network: entry.network,
      stakeCredential: entry.stakeCredential,
      ...((entry.label ?? old?.label) ? { label: entry.label ?? old?.label } : {}),
      ...((entry.handle ?? old?.handle) ? { handle: entry.handle ?? old?.handle } : {}),
      blockedAt: old?.blockedAt ?? nowMs(),
      blockIds: ids,
    };
    const list = [next, ...all.filter(b => b !== old)];
    await records.putBlocked(list);
    await endInvitesOf(entry.network, entry.stakeCredential);
    return list;
  }

  /** The addresses this device blocked, newest first. No secret, but it never leaves the extension's own pages. */
  async function listBlocked(): Promise<BlockedInviter[]> {
    return [...(await records.blocked())].sort((a, b) => b.blockedAt - a.blockedAt);
  }

  /**
   * Blocks an address by hand: "Name, $handle or address", read by the resolver the invite field uses
   * (a stake credential on the wallet's network; never the wallet's own). A local entry only: gero-sync
   * has nothing to block until that address invites from a device.
   */
  async function blockAddress(input: { walletId?: unknown; entry?: unknown }): Promise<{ ok: true; blocked: BlockedInviter[] } | { ok: false; problem: ResolveProblem }> {
    const wallet = await walletOf(input.walletId);
    const network = walletNetwork(wallet) ?? fail('WRONG_NETWORK');
    const resolved = await resolve(input);
    if (resolved.ok === false) return resolved;
    await addBlocked({ network, stakeCredential: resolved.value.stakeCredential, ...(resolved.value.handle ? { handle: resolved.value.handle } : {}) });
    return { ok: true, blocked: await listBlocked() };
  }

  /**
   * Unblocks an address: gero-sync's delivery blocks of its sender devices are lifted, then the entry
   * goes. A block gero-sync no longer has (or an older gero-sync without the route) counts as lifted.
   * If one could not be lifted now, the entry stays with the ids still to lift (`pending`), so the
   * address is not half unblocked. Invitations already ended as blocked stay ended: they were never
   * answered, and the inviter can invite again.
   */
  async function unblock(input: { network?: unknown; stakeCredential?: unknown }): Promise<{ blocked: BlockedInviter[]; pending: number }> {
    const all = await records.blocked();
    const entry = all.find(b => b.network === input.network && b.stakeCredential === input.stakeCredential);
    if (!entry) return { blocked: await listBlocked(), pending: 0 };
    const left: string[] = [];
    for (const blockId of entry.blockIds) {
      try {
        await api.deleteBlock(blockId);
      } catch (error) {
        const gone = error instanceof InviteApiError && (error.code === 'not_found' || error.status === 404 || error.code === 'invalid_request');
        if (!gone) left.push(blockId);
      }
    }
    await records.putBlocked(left.length > 0 ? all.map(b => (b === entry ? { ...entry, blockIds: left } : b)) : all.filter(b => b !== entry));
    return { blocked: await listBlocked(), pending: left.length };
  }

  /** The cosigner read the number (and saved the vault when `vaultId` is given). */
  async function markJoined(input: { ref?: unknown; vaultId?: unknown }) {
    const r = await loadReceived(input.ref);
    // A cancelled join may still belong to a vault the initiator saved: verifying it is allowed.
    if (!r.join || (r.state !== 'accepted' && r.state !== 'cancelled')) return fail('INVALID_INPUT');
    const vaultId = typeof input.vaultId === 'string' && /^[0-9a-f]{64}$/.test(input.vaultId) ? input.vaultId : undefined;
    const next: StoredReceived = {
      ...r,
      ...(vaultId && r.state === 'accepted' ? { state: 'completed' as const, endedAt: nowMs() } : {}),
      join: { ...r.join, verifiedAt: r.join.verifiedAt ?? nowMs(), verifiedBy: r.join.verifiedBy ?? 'number', ...(vaultId ? { vaultId } : {}) },
    };
    await records.putReceived(next);
    return receivedView(next);
  }

  async function getReceived(input: { ref?: unknown }) {
    return receivedView(await loadReceived(input.ref));
  }

  /** The indexes the create flow must not take (a paste-path vault of the same wallet, or of another record of its recovery phrase). */
  async function holds(input: { walletId?: unknown }) {
    if (typeof input.walletId !== 'number') return fail('INVALID_INPUT');
    return inviteHolds(input.walletId);
  }

  async function status() {
    const key = await requireDeviceKey();
    return { inviteKey: bytesToHex(key.publicKey) };
  }

  /** The device's invite public key, or null when none was made yet. */
  async function devicePublicKey(): Promise<string | null> {
    const key = await deviceKey(false);
    return key ? bytesToHex(key.publicKey) : null;
  }

  // ---- device bindings and the setup state (PROTOCOL 9) ------------------------------------

  /** This device's two keys of a binding: the vault device key (made on first use) and the invite key. */
  async function ownDevices(): Promise<{ deviceKey: DeviceVaultKey; invite: { secret: Uint8Array; publicKey: Uint8Array } }> {
    const invite = await requireDeviceKey();
    const deviceKey = (await ensureDeviceVaultKey(records, { random: deps.random, now: nowMs, log })) ?? fail('NOT_SUPPORTED');
    return { deviceKey, invite };
  }

  /** Every cosigner joined, each with the device its ACCEPT named. */
  function allJoined(s: StoredSetup): boolean {
    return s.slots.length > 0 && s.slots.every(x => x.accept?.device !== undefined && x.accept.responseId !== undefined);
  }

  function relayDone(s: StoredSetup): boolean {
    const relay = s.relay;
    return relay?.status === 'final' && s.slots.every(x => relay.sent[x.accept?.responseId ?? ''] === relay.seq);
  }

  /** A setup whose bindings are still being exchanged: one to make, some to collect, or a state to send. */
  function relayPending(s: StoredSetup): boolean {
    return (s.state === 'open' || s.state === 'completed') && allJoined(s) && !relayDone(s) && !s.relay?.stopped;
  }

  function relayView(s: StoredSetup): RelayView | undefined {
    if ((s.state !== 'open' && s.state !== 'completed') || !allJoined(s)) return undefined;
    const relay = s.relay;
    if (!relay) return { status: 'locked', waiting: [], unsent: [] };
    return {
      status: relay.status,
      vaultId: relay.vaultId,
      ...(relay.status === 'final' ? { manifest: relay.manifest } : {}),
      waiting: s.slots.filter(x => !x.accept?.binding).map(x => x.n),
      unsent: s.slots.filter(x => relay.sent[x.accept?.responseId ?? ''] !== relay.seq).map(x => x.n),
    };
  }

  /** The setup's owners, this device first, each with the binding in hand. */
  function setupOwners(s: StoredSetup, ownBinding: string | undefined): SetupOwner[] {
    const own = bindingOfHex(ownBinding);
    return [
      { payment: s.ownPayment, stake: s.ownStake, ...(own ? { binding: own } : {}) },
      ...s.slots.flatMap(x => {
        if (!x.accept) return [];
        const binding = bindingOfHex(x.accept.binding);
        return [{ payment: x.accept.payment, stake: x.accept.stake, ...(binding ? { binding } : {}) }];
      }),
    ];
  }

  /** This device's own binding and the first manifest: needs the vault payment key open (one attestation). */
  async function startRelay(s: StoredSetup, material: VaultKeyMaterial): Promise<StoredRelay> {
    const { deviceKey, invite } = await ownDevices();
    const vaultId = await setupVaultId(s.network, s.threshold, setupOwners(s, undefined));
    const own = bindingHex(await makeOwnBinding({ vaultId, network: s.network, label: s.ownLabel, material, deviceKey, inviteKey: invite.publicKey }));
    const revisedAt = nowS();
    const built = await setupManifest({ network: s.network, threshold: s.threshold, owners: setupOwners(s, own), revisedAt });
    // What this device needs to check the manifest again after a restart (public keys only).
    await records.putAckContext({ walletId: s.walletId, vaultId, accountKey: material.accountKey, ownIndex: s.ownIndex, device: deviceOf(deviceKey, invite.publicKey) });
    // Two owners: the cosigner's binding came in their ACCEPT, so this manifest is already final.
    const final = s.slots.every(x => x.accept?.binding !== undefined);
    return { vaultId, revisedAt, ownBinding: own, seq: 1, status: final ? 'final' : 'bindings', manifest: built.cbor, sent: {}, ...(final ? { finalAt: nowMs() } : {}) };
  }

  /** Seals the newest state for each cosigner gero-sync has not taken it for. One failing never stops the others. */
  async function sendStates(s: StoredSetup): Promise<StoredSetup> {
    const relay = s.relay;
    if (!relay) return s;
    const decoded = decodeManifest(relay.manifest);
    if (decoded.ok !== true) return s;
    const setupId = bytes(s.setupId);
    let sent = relay.sent;
    let stopped: 'expired' | 'not_found' | undefined;
    if (relay.stopped) return s;
    for (const slot of s.slots) {
      const accept = slot.accept;
      if (!accept?.responseId || !accept.device || sent[accept.responseId] === relay.seq) continue;
      const key = hexToBytes(accept.device.x25519Pub);
      if (!key || !isUsableX25519Key(key)) continue;
      try {
        const plaintext = encodeSetupState({ setupId, seq: relay.seq, status: relay.status, manifest: decoded.manifest });
        const sealed = sealForRecipients('SETUP-STATE', setupId, plaintext, [{ slot: 0, key }], sealRandomness(1));
        await api.putState(s.setupId, accept.responseId, { seq: relay.seq, ...sealed });
        sent = { ...sent, [accept.responseId]: relay.seq };
      } catch (error) {
        // 409 stale_seq: gero-sync already holds this state for this cosigner (its 202 was lost).
        if (error instanceof InviteApiError && error.code === 'stale_seq') {
          sent = { ...sent, [accept.responseId]: relay.seq };
          continue;
        }
        log(`vault setup state: not sent to one cosigner (${error instanceof InviteApiError ? error.code : 'error'}); it is sent again later`);
        // Rate limited: the rest would be refused too. They go out with the next read.
        if (error instanceof InviteApiError && error.code === 'rate_limited') break;
        // The setup expired on gero-sync, or is gone: no state is taken any more.
        if (error instanceof InviteApiError && (error.code === 'expired' || error.code === 'not_found')) {
          stopped = error.code;
          break;
        }
      }
    }
    if (sent === relay.sent && !stopped) return s;
    const next: StoredSetup = { ...s, relay: { ...relay, sent, ...(stopped ? { stopped } : {}) } };
    await records.putSetup(next);
    return next;
  }

  /** The final manifest goes into this wallet's own vault record, once the page saved it. */
  async function applyFinal(s: StoredSetup): Promise<void> {
    const relay = s.relay;
    if (!relay || relay.status !== 'final' || !deps.vaults) return;
    const record = await deps.vaults.get(s.walletId, relay.vaultId);
    if (!record) return;
    const decoded = decodeManifest(relay.manifest);
    if (decoded.ok !== true) return;
    const context = await records.ackContext(s.walletId, relay.vaultId);
    if (!context) return;
    const ack = await acknowledge(decoded.manifest, context);
    if (ack.ok !== true) {
      log(`vault manifest: this device's own check refused it (${ack.code})`);
      return;
    }
    // A cosigner verified by the in-person invite QR: recorded over this manifest's verification digest.
    const digest = verificationDigest(decoded.manifest);
    let verifications: readonly CosignerVerification[] = record.verifications;
    for (const slot of s.slots) {
      if (slot.verifiedBy !== 'qr' || !slot.accept) continue;
      const entry = decoded.manifest.roles.owners.find(e => e.vaultKeys.payment === slot.accept?.payment);
      if (!entry || verifications.some(v => v.method === 'qr' && v.credential === entry.credential && v.verificationDigest === digest)) continue;
      verifications = [...verifications, inviteQrVerification(decoded.manifest, entry.credential, nowS())];
    }
    const patch = {
      ...(record.manifest?.cbor !== relay.manifest ? { manifest: relay.manifest } : {}),
      ...(verifications !== record.verifications ? { verifications } : {}),
    };
    if (Object.keys(patch).length > 0) await deps.vaults.update(s.walletId, relay.vaultId, patch);
    if (context.manifestHash !== ack.manifestHash) await records.putAckContext({ ...context, manifestHash: ack.manifestHash, ackedAt: nowMs() });
  }

  /**
   * Moves a setup's binding exchange forward as far as it goes now: this device's own binding and
   * the manifest (needs the vault key open), the final manifest once every cosigner's binding is
   * in, the setup state for each cosigner, and the final manifest into the stored vault. Each step
   * is stored before the next, so a worker restart or a lost reply resumes here.
   *
   * A key held on a device (a Ledger: `live` is set) makes the own binding only when `interactive`,
   * i.e. from a click (`unlockSetup`, `completeSetup`), never from a poll or a push: the device
   * would ask to sign with nobody having asked for it, and ask again after every refusal. Reached
   * from a poll, such a key is forgotten so the page offers the device again. A refusal
   * or a lost device forgets the key, so the page offers the device again, and is thrown when
   * `interactive === 'throw'`. Nothing else throws.
   */
  async function advanceRelay(setup: StoredSetup, interactive: boolean | 'throw' = false): Promise<StoredSetup> {
    let s = setup;
    if ((s.state !== 'open' && s.state !== 'completed') || !allJoined(s)) return s;
    try {
      if (!s.relay) {
        const material = signer(s.setupId);
        if (!material) return s;
        if (material.live !== undefined && !interactive) {
          // The key closes instead: the page asks for the device again ("Continue with Ledger",
          // the same way back as after a worker restart), and that click makes the binding.
          forget(s.setupId);
          return s;
        }
        try {
          s = { ...s, relay: await startRelay(s, material) };
        } catch (error) {
          if (!isDeviceFailure(error)) throw error;
          forget(s.setupId);
          if (interactive === 'throw') throw error;
          log(`vault setup binding: ${error.code}`);
          return s;
        }
        await records.putSetup(s);
      }
      const relay = s.relay;
      if (relay && relay.status === 'bindings' && s.slots.every(x => x.accept?.binding !== undefined)) {
        const built = await setupManifest({ network: s.network, threshold: s.threshold, owners: setupOwners(s, relay.ownBinding), revisedAt: relay.revisedAt });
        s = { ...s, relay: { ...relay, seq: relay.seq + 1, status: 'final', manifest: built.cbor, finalAt: nowMs() } };
        await records.putSetup(s);
      }
      s = await sendStates(s);
      await applyFinal(s);
    } catch (error) {
      if (interactive === 'throw' && isDeviceFailure(error)) throw error;
      log(`vault setup state: ${String((error as { code?: unknown } | null)?.code ?? (error as Error | null)?.name ?? 'error')}`);
    }
    return s;
  }

  /** A cosigner's BINDING (three or more owners): checked against their ACCEPT, then kept with their slot. */
  async function applyBinding(s: StoredSetup, r: SetupResponse, replySecret: Uint8Array): Promise<StoredSetup | 'refused'> {
    const relay = s.relay;
    // Before this device's own state went out nobody can have answered it; read again later.
    if (!relay || s.seenBindings?.[r.responseId] === r.receivedAt) return s;
    const seen = { ...(s.seenBindings ?? {}), [r.responseId]: r.receivedAt };
    if (relay.status === 'final') return { ...s, seenBindings: seen };
    const opened = await openBindingResponse(r.delivery, replySecret, {
      setupId: bytes(s.setupId),
      network: wireNetwork(s.network),
      vaultId: relay.vaultId,
      sentSeq: relay.seq,
      ownerOf: payment => {
        const accept = s.slots.find(x => x.accept?.payment === payment)?.accept;
        return accept?.device
          ? { vaultKeys: rawKeys(accept.payment, accept.stake), device: { ed25519Pub: bytes(accept.device.ed25519Pub), x25519Pub: bytes(accept.device.x25519Pub) } }
          : undefined;
      },
    });
    if (opened.ok === false) {
      log(`vault invite: a BINDING was refused (${opened.code})`);
      await records.putSetup({ ...s, seenBindings: seen });
      return 'refused';
    }
    const payment = opened.value.binding.vaultKeys?.payment;
    const binding = bindingHex(opened.value.binding);
    return { ...s, seenBindings: seen, slots: s.slots.map(x => (x.accept && x.accept.payment === payment ? { ...x, accept: { ...x.accept, binding } } : x)) };
  }

  // The cosigner's side ------------------------------------------------------------------------

  function joinLink(r: StoredReceived): JoinLink {
    const j = r.join;
    if (!j?.device) return 'none';
    const state = j.setupState;
    if (!state) return 'waiting';
    if (state.status === 'final') return j.vaultId ? 'done' : 'sent';
    return j.binding ? 'sent' : 'needsApproval';
  }

  function joinExpectation(r: StoredReceived): SetupStateExpectation | null {
    const j = r.join;
    if (!j?.device) return null;
    return {
      setupId: bytes(r.setupId),
      network: r.network,
      owners: r.summary.owners,
      threshold: r.summary.threshold,
      ownKeys: rawKeys(j.payment, j.stake),
      inviterKeys: rawKeys(r.summary.inviterPayment, r.summary.inviterStake),
      ownDevice: { ed25519Pub: bytes(j.device.ed25519Pub), x25519Pub: bytes(j.device.x25519Pub) },
      ...(j.setupState ? { appliedSeq: j.setupState.seq } : {}),
      revokeHash: bytes(r.summary.revokeHash),
    };
  }

  /**
   * The final manifest arrived and checked out: this device acknowledges it, and the vault is
   * stored with it (saved here when it was not yet, as for a vault with three or more owners).
   * A cosigner who scanned the inviter's QR in person (two owners) is verified by that scan.
   */
  async function storeJoinedVault(r: StoredReceived): Promise<StoredReceived> {
    const j = r.join;
    const state = j?.setupState;
    if (!j || !state || state.status !== 'final' || !deps.vaults) return r;
    const decoded = decodeManifest(state.manifest);
    const context = await records.ackContext(j.walletId, state.vaultId);
    if (decoded.ok !== true || !context) return r;
    const manifest = decoded.manifest;
    const ack = await acknowledge(manifest, context);
    if (ack.ok !== true) {
      log(`vault manifest: this device's own check refused it (${ack.code})`);
      const refused: StoredReceived = { ...r, join: { ...j, setupStateRefused: `ACK_${ack.code}` } };
      await records.putReceived(refused);
      return refused;
    }
    const network = vaultNetworkOf(r.network);
    const inviter = manifest.roles.owners.find(e => e.vaultKeys.payment === r.summary.inviterPayment);
    const byQr = r.scanned === true && r.source === 'link' && r.summary.owners === 2 && inviter !== undefined;
    const digest = verificationDigest(manifest);
    const withQr = (list: readonly CosignerVerification[]): readonly CosignerVerification[] =>
      (byQr && inviter && !list.some(v => v.method === 'qr' && v.credential === inviter.credential && v.verificationDigest === digest)
        ? [...list, inviteQrVerification(manifest, inviter.credential, nowS())]
        : list);
    let record = await deps.vaults.get(j.walletId, state.vaultId);
    if (!record) {
      // The index was held for this join; another vault at it would share this wallet's keys. Read
      // as an allocation reads it: removed vaults and every record of the same recovery phrase
      // count, and a read that fails saves nothing.
      let taken: boolean;
      try {
        taken = (await deps.vaultIndexes(j.walletId)).some(v => v.ownIndex === j.ownIndex);
      } catch {
        log('vault manifest: the wallet\'s vault indexes could not be read; the joined vault is not saved');
        return r;
      }
      if (taken) {
        log('vault manifest: another vault of this wallet holds the index; the joined vault is not saved');
        return r;
      }
      await deps.vaults.addCandidate(j.walletId, {
        vaultId: state.vaultId,
        network,
        origin: 'created',
        name: r.summary.vaultName,
        paymentScriptCbor: manifest.paymentScript,
        stakeScriptCbor: manifest.stakeScript,
        participants: manifest.roles.owners.map(e => ({
          role: 'owner' as const,
          vaultKeys: e.vaultKeys,
          ...(e.vaultKeys.payment === j.payment ? { self: true } : {}),
          ...(e === inviter ? { label: r.summary.inviterLabel } : {}),
        })),
        ownIndex: j.ownIndex,
        manifest: state.manifest,
      });
      record = await deps.vaults.accept(j.walletId, state.vaultId, { verifications: withQr([]) });
    } else {
      const verifications = withQr(record.verifications);
      const patch = {
        ...(record.manifest?.cbor !== state.manifest ? { manifest: state.manifest } : {}),
        ...(verifications !== record.verifications ? { verifications } : {}),
      };
      if (record.status === 'candidate' && record.origin === 'created') record = await deps.vaults.accept(j.walletId, state.vaultId, patch);
      else if (Object.keys(patch).length > 0) record = await deps.vaults.update(j.walletId, state.vaultId, patch);
    }
    if (context.manifestHash !== ack.manifestHash) await records.putAckContext({ ...context, manifestHash: ack.manifestHash, ackedAt: nowMs() });
    if (byQr) await records.addKnownCosigner({ network, stakeCredential: r.summary.inviterCredential, verifiedAt: nowMs() });
    const verified = byQr || (r.summary.owners === 2 && j.verifiedAt !== undefined);
    const { setupStateRefused: _dropped, ...kept } = j;
    void _dropped;
    const next: StoredReceived = {
      ...r,
      ...(verified && r.state === 'accepted' ? { state: 'completed' as const, endedAt: nowMs() } : {}),
      join: { ...kept, vaultId: state.vaultId, ...(byQr ? { verifiedAt: j.verifiedAt ?? nowMs(), verifiedBy: 'qr' as const } : {}) },
    };
    await records.putReceived(next);
    return next;
  }

  /**
   * What a joined cosigner does with the newest state it holds: answers `bindings` with its own
   * BINDING (once made: `linkDevice`), and stores the vault on `final`. Stored after each step, so
   * it resumes after a restart; a BINDING sent twice replaces itself on gero-sync. Never throws.
   */
  async function advanceJoin(r: StoredReceived): Promise<StoredReceived> {
    const j = r.join;
    const state = j?.setupState;
    if (!j || !state) return r;
    try {
      if (state.status === 'final') return j.vaultId === state.vaultId && !j.setupStateRefused ? r : await storeJoinedVault(r);
      const binding = bindingOfHex(j.binding);
      if (!binding || j.bindingSentSeq === state.seq) return r;
      const replyKey = bytes(r.summary.replyKey);
      if (!isUsableX25519Key(replyKey)) return r;
      const setupId = bytes(r.setupId);
      const sealed = sealForRecipients('BINDING', setupId, encodeBindingMessage({ setupId, seq: state.seq, binding }), [{ slot: 0, key: replyKey }], sealRandomness(1));
      await api.respond(r.setupId, { kind: 'binding', ...sealed });
      const next: StoredReceived = { ...r, join: { ...j, bindingSentSeq: state.seq } };
      await records.putReceived(next);
      return next;
    } catch (error) {
      log(`vault setup state: ${String((error as { code?: unknown } | null)?.code ?? (error as Error | null)?.name ?? 'error')}`);
      return r;
    }
  }

  /**
   * The inviter cancelled the setup and proved it (the revoke secret of the invitation this device
   * accepted). The join ends as `cancelled`: its index is released and what was made towards linking
   * this device is dropped. A vault already stored from a `final` state is kept: the setup was
   * completed, so a later cancel of it means nothing here.
   */
  function cancelledJoin(r: StoredReceived, seq: number): StoredReceived {
    const j = r.join;
    if (!j) return r;
    if (j.vaultId !== undefined || j.setupState?.status === 'final') return { ...r, join: { ...j, cancelledSeq: seq } };
    const { binding: _binding, bindingSentSeq: _sent, setupState: _state, setupStateRefused: _refused, ...kept } = j;
    void _binding; void _sent; void _state; void _refused;
    return { ...endState(r, 'revoked'), revokeProven: true, join: { ...kept, cancelledSeq: seq } };
  }

  // The inviter's side of a cancel ---------------------------------------------------------------

  /** The revoke secret of what a slot's ACCEPT answered: kept with the ACCEPT, else the slot's own invitation. */
  function cancelSecretOf(slot: SetupSlot): string | undefined {
    const accept = slot.accept;
    if (!accept) return undefined;
    return accept.revokeSecret ?? (accept.via === 'invite' && slot.invite?.state === 'accepted' ? slot.invite.revokeSecret : undefined);
  }

  /** The joined cosigners of a cancelled setup who can still be told and were not yet. */
  function cancelTargets(s: StoredSetup): SetupSlot[] {
    return s.slots.filter(slot => slot.accept?.responseId !== undefined && slot.accept.device !== undefined
      && cancelSecretOf(slot) !== undefined && s.cancel?.sent[slot.accept.responseId] !== true);
  }

  /** A cancelled setup (also one cancelled before this was sent) that still owes a joined cosigner the news. */
  function cancelPending(s: StoredSetup): boolean {
    // Never a setup whose vault was saved: that one was completed, not cancelled.
    return s.state === 'closed' && s.vaultId === undefined && s.registered && nowMs() < s.expiresAt && !s.cancel?.stopped && cancelTargets(s).length > 0;
  }

  /**
   * Tells every joined cosigner of a cancelled setup, one sealed `cancelled` state each (the seq
   * after every state sent before). Stored after each one; a failed PUT is sent again later (worker
   * start, the daily alarm), `409 stale_seq` reads as sent, and a setup gero-sync no longer knows
   * ends the trying. A slot whose secret this device no longer holds gets nothing. Never throws.
   */
  async function advanceCancel(setup: StoredSetup): Promise<StoredSetup> {
    let s = setup;
    if (cancelTargets(s).length === 0 || s.cancel?.stopped || nowMs() >= s.expiresAt) return s;
    const seq = s.cancel?.seq ?? (s.relay?.seq ?? 0) + 1;
    let sent: Record<string, true> = { ...(s.cancel?.sent ?? {}) };
    let stopped: 'expired' | 'not_found' | undefined;
    const setupId = bytes(s.setupId);
    for (const slot of cancelTargets(s)) {
      const accept = slot.accept;
      const secret = cancelSecretOf(slot);
      const key = accept?.device ? hexToBytes(accept.device.x25519Pub) : undefined;
      if (!accept?.responseId || !secret || !key || !isUsableX25519Key(key)) continue;
      try {
        const sealed = sealForRecipients('SETUP-STATE', setupId, encodeSetupCancel({ setupId, seq, secret: bytes(secret) }), [{ slot: 0, key }], sealRandomness(1));
        await api.putState(s.setupId, accept.responseId, { seq, ...sealed });
        sent = { ...sent, [accept.responseId]: true };
      } catch (error) {
        const code = error instanceof InviteApiError ? error.code : 'error';
        if (code === 'stale_seq') {
          sent = { ...sent, [accept.responseId]: true };
          continue;
        }
        log(`vault setup cancel: not sent to one cosigner (${code}); it is sent again later`);
        if (code === 'rate_limited') break;
        if (code === 'expired' || code === 'not_found') {
          stopped = code;
          break;
        }
      }
    }
    s = { ...s, cancel: { seq, sent, ...(stopped ? { stopped } : {}) } };
    await records.putSetup(s);
    return s;
  }

  /** The joins whose binding exchange is not finished on this device. */
  function pendingJoin(r: StoredReceived): boolean {
    const j = r.join;
    if (!j?.device || (r.state !== 'accepted' && r.state !== 'completed' && r.state !== 'cancelled')) return false;
    // The inviter proved it cancelled: nothing more comes for this join.
    if (j.cancelledSeq !== undefined) return false;
    return j.setupState?.status !== 'final' || j.vaultId !== j.setupState.vaultId;
  }

  /** `GET /vault-setup-states`: opens and checks each new state for a vault this device joined (fail closed). */
  async function syncStatesNow(): Promise<number> {
    const pending = (await records.receivedAll()).filter(pendingJoin);
    if (pending.length === 0) return 0;
    const device = await deviceKey(false);
    if (!device) return 0;
    let rows: readonly SetupStateRow[];
    try {
      rows = await api.listStates();
    } catch {
      // Offline, busy, or a gero-sync without the route yet: what is stored still moves forward.
      rows = [];
    }
    let refused = 0;
    for (const stored of pending) {
      let r = stored;
      const j = stored.join;
      const expect = joinExpectation(stored);
      if (!j || !expect) continue;
      const row = rows
        .filter(x => x.setupId === r.setupId && (j.responseId === undefined || x.responseId === j.responseId))
        .sort((a, b) => b.seq - a.seq)[0];
      if (row && row.seq > (j.setupState?.seq ?? 0)) {
        const opened = await openSetupStateDelivery(row.delivery, device.secret, expect);
        if (opened.ok === false) {
          refused++;
          log(`vault setup state: refused (${opened.code}${opened.field ? ` ${opened.field}` : ''})`);
          r = { ...r, join: { ...j, setupStateRefused: opened.code } };
        } else if (opened.value.status === 'cancelled') {
          await records.putReceived(cancelledJoin(r, opened.value.seq));
          continue;
        } else {
          const { setupStateRefused: _dropped, ...kept } = j;
          void _dropped;
          r = { ...r, join: { ...kept, setupState: { seq: opened.value.seq, status: opened.value.status, vaultId: opened.value.manifest.vaultId, manifest: opened.value.manifestCbor } } };
        }
        await records.putReceived(r);
      }
      await advanceJoin(r);
    }
    return refused;
  }

  function syncStates(): Promise<number> {
    return serial(syncStatesNow);
  }

  /**
   * The one approval a cosigner of a vault with three or more owners gives once the manifest
   * arrived: its vault payment key attests this device's binding, which then goes to the inviter.
   */
  async function linkDevice(input: { ref?: unknown; auth?: VaultKeyAuth }) {
    return serial(async () => {
      const r = await loadReceived(input.ref);
      const j = r.join;
      const state = j?.setupState;
      if (!j?.device || !state || (r.state !== 'accepted' && r.state !== 'completed' && r.state !== 'cancelled')) return fail('INVALID_INPUT');
      if (j.binding) return receivedView(await advanceJoin(r));
      const material = await openKey(j.walletId, input.auth ?? {}, j.ownIndex);
      try {
        if (material.payment !== j.payment || material.stake !== j.stake) return fail('NOT_SUPPORTED');
        const { deviceKey: ownDeviceKey, invite } = await ownDevices();
        const device = deviceOf(ownDeviceKey, invite.publicKey);
        // The inviter seals to the device the ACCEPT named: a device re-keyed since cannot answer for it.
        if (device.ed25519Pub !== j.device.ed25519Pub || device.x25519Pub !== j.device.x25519Pub) return fail('DEVICE_NOT_READY');
        const binding = await makeOwnBinding({ vaultId: state.vaultId, network: vaultNetworkOf(r.network), label: j.label, material, deviceKey: ownDeviceKey, inviteKey: invite.publicKey });
        await records.putAckContext({ walletId: j.walletId, vaultId: state.vaultId, accountKey: material.accountKey, ownIndex: j.ownIndex, device });
        const next: StoredReceived = { ...r, join: { ...j, binding: bindingHex(binding) } };
        await records.putReceived(next);
        return receivedView(await advanceJoin(next));
      } catch (error) {
        return apiFailure(error);
      } finally {
        material.wipe();
      }
    });
  }

  /**
   * Everything unfinished moves forward: setups whose bindings are being exchanged, and joins
   * waiting for a state. Run at worker start and from the daily alarm, so a send that failed
   * while no page was open is not lost. Never throws.
   */
  async function syncAll(): Promise<void> {
    try {
      for (const s of await records.setups()) {
        if (relayPending(s) && s.registered) await refreshSetup({ setupId: s.setupId }).catch(() => undefined);
        // A cancelled setup whose joined cosigners were not told yet (also one cancelled before this existed).
        if (cancelPending(s)) await serial(async () => advanceCancel((await records.setup(s.setupId)) ?? s)).catch(() => undefined);
      }
      await syncStates();
    } catch (error) {
      log(`vault setup sync: ${String((error as Error | null)?.name ?? 'error')}`);
    }
  }

  /**
   * The funding gate for one stored vault (`GEROVAULT_FUNDING_VERIFIED`): this device's own check of
   * the stored manifest, made again here, and its verification records. False on any doubt.
   */
  async function fundingVerifiedFor(input: { walletId?: unknown; vaultId?: unknown }): Promise<boolean> {
    const { walletId, vaultId } = input;
    if (typeof walletId !== 'number' || !Number.isSafeInteger(walletId) || typeof vaultId !== 'string' || !/^[0-9a-f]{64}$/.test(vaultId) || !deps.vaults) return false;
    try {
      return await vaultFundingVerified(await deps.vaults.get(walletId, vaultId), await records.ackContext(walletId, vaultId));
    } catch {
      return false;
    }
  }

  /** The saved vault's setup whose own binding was never made (the worker restarted with the key closed). */
  async function lockedSetupOf(walletId: number, vaultId: string): Promise<StoredSetup | undefined> {
    return (await records.setups()).find(s => s.walletId === walletId && s.vaultId === vaultId && s.state === 'completed' && allJoined(s) && !s.relay);
  }

  /**
   * The way back for such a vault, from its own screen: the credential opens the vault key again,
   * this device's binding is made and the setup states go out (`unlockSetup`).
   */
  async function unlockVaultLink(input: { walletId?: unknown; vaultId?: unknown; auth?: VaultKeyAuth }) {
    const { walletId, vaultId } = input;
    if (typeof walletId !== 'number' || !Number.isSafeInteger(walletId) || typeof vaultId !== 'string' || !/^[0-9a-f]{64}$/.test(vaultId)) return fail('INVALID_INPUT');
    const setup = (await lockedSetupOf(walletId, vaultId)) ?? fail('NOT_FOUND');
    await unlockSetup({ setupId: setup.setupId, ...(input.auth ? { auth: input.auth } : {}) });
    return vaultLinking({ walletId, vaultId });
  }

  /**
   * Where the owners' devices of a stored vault stand, for the vault screen's deposit banner:
   * `locked` when this device started the vault and still has to make its own binding, `none` when this device keeps nothing to check the manifest with (a vault not set up by
   * invitation), `waiting` while an owner of the stored manifest has no device binding, else `done`.
   */
  async function vaultLinking(input: { walletId?: unknown; vaultId?: unknown }): Promise<'none' | 'locked' | 'waiting' | 'done'> {
    const { walletId, vaultId } = input;
    if (typeof walletId !== 'number' || !Number.isSafeInteger(walletId) || typeof vaultId !== 'string' || !/^[0-9a-f]{64}$/.test(vaultId) || !deps.vaults) return 'none';
    try {
      // This wallet started the vault and its own binding is still to be made: the vault key is closed.
      if (await lockedSetupOf(walletId, vaultId)) return 'locked';
      if (!(await records.ackContext(walletId, vaultId))) return 'none';
      const cbor = (await deps.vaults.get(walletId, vaultId))?.manifest?.cbor;
      const decoded = cbor ? decodeManifest(cbor) : undefined;
      if (decoded?.ok !== true) return 'waiting';
      return decoded.manifest.roles.owners.every(e => e.devices.length > 0) ? 'done' : 'waiting';
    } catch {
      return 'none';
    }
  }

  // ---- push --------------------------------------------------------------------------------

  /**
   * Whether the invitation a bell row names still waits for this device: open and not expired, or
   * joined with this device's approval of the setup still to give. From this device's records only
   * (an answer here updates them at once); one it no longer holds waits for nothing.
   */
  async function inboxNeedsYou(ref: unknown): Promise<boolean> {
    if (typeof ref !== 'string' || ref.length === 0) return false;
    const r = await records.received(ref);
    if (!r) return false;
    if (r.state === 'open') return nowS() < r.summary.expiresAt;
    return joinLink(r) === 'needsApproval';
  }

  /**
   * A `vault_invite` / `vault_response` push: fetch and open what it points at, so the notification
   * says who and what. `null` when nothing opened (the generic line is shown then).
   */
  async function forPush(t: string, setupId: string): Promise<
    | { kind: 'invite'; ref: string; inviter: string; vault: string; known: boolean }
    | { kind: 'joined' | 'declined' | 'linked'; setupId: string; cosigner: string; vault: string }
    | { kind: 'setup'; ref: string; vault: string; step: 'approve' | 'ready' | 'update' }
    | { kind: 'blocked' }
    | null
  > {
    if (!HEX16.test(setupId)) return null;
    if (t === 'vault_invite') {
      await refreshInvites();
      const all = (await records.receivedAll()).filter(r => r.setupId === setupId);
      const found = all.find(r => r.state === 'open');
      if (found) return { kind: 'invite', ref: found.ref, inviter: found.summary.inviterLabel, vault: found.summary.vaultName, known: found.known };
      // From an address this device blocked: the notification says nothing, and nothing is listed.
      return all.some(r => r.state === 'blocked') ? { kind: 'blocked' } : null;
    }
    if (t === 'vault_response') {
      const before = await records.setup(setupId);
      if (!before) return null;
      const after = await refreshSetup({ setupId });
      for (const slot of after.slots) {
        const was = before.slots.find(x => x.n === slot.n);
        if (slot.status === 'accepted' && !was?.accept) return { kind: 'joined', setupId, cosigner: slot.accept?.label ?? '', vault: after.name };
        if (slot.status === 'declined' && was?.declinedAt === undefined) return { kind: 'declined', setupId, cosigner: slot.label ?? '', vault: after.name };
      }
      for (const slot of after.slots) {
        const was = before.slots.find(x => x.n === slot.n);
        if (slot.linked && was?.accept && !was.accept.binding) return { kind: 'linked', setupId, cosigner: slot.accept?.label ?? '', vault: after.name };
      }
      return null;
    }
    if (t === 'vault_setup_state') {
      await syncStates();
      const found = (await records.receivedAll()).find(r => r.setupId === setupId && r.join?.setupState);
      if (!found) return null;
      const link = joinLink(found);
      return { kind: 'setup', ref: found.ref, vault: found.summary.vaultName, step: link === 'needsApproval' ? 'approve' : link === 'done' ? 'ready' : 'update' };
    }
    return null;
  }

  return {
    status,
    devicePublicKey,
    resolve,
    startSetup,
    unlockSetup,
    updateTerms,
    invite,
    link,
    withdrawLink,
    refreshSetup,
    remind,
    revoke,
    markVerified,
    cancelSetup,
    completeSetup,
    listSetups,
    getSetup,
    refreshInvites,
    openLink,
    accept,
    decline,
    block,
    markJoined,
    getReceived,
    holds,
    forPush,
    inboxNeedsYou,
    linkDevice,
    syncStates,
    syncAll,
    fundingVerifiedFor,
    vaultLinking,
    unlockVaultLink,
    listBlocked,
    blockAddress,
    unblock,
  };
}

export type InviteService = ReturnType<typeof createInviteService>;
