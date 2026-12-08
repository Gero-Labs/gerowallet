/**
 * Page side of GeroVault proposals: typed calls to the background (`GEROVAULT_PROPOSAL_*`,
 * `src/chrome/vaultProposalHandlers.ts`). Pages hold views only: no room token, content key or
 * device key is ever answered to a page, and a page sends only what the user chose (a bundle to
 * propose, the spending password, a reason). The background checks every argument again.
 *
 * The client comes from provide/inject, so a test hands in its own. Never log `password`.
 */
import { inject, type InjectionKey } from 'vue';
import { Messaging } from '@/chrome/messaging';
import type { VaultProposalMessage } from '@/chrome/vaultProposalMessages';
import type { UnsignedTxBundle } from '@/modules/gerovault/contracts';
import type { ActivityEntryView, AddressBookView, NoteView, LeaveResult, ProposalDetail, ProposalErrorCode, ProposalListing } from '@/services/vaultProposals/proposalService';
import type { RejectReason } from '@/shared/gerovault/proposals/constants';
import type { RecipientHint } from '@/shared/gerovault/proposals/payloads';

export type { ActivityEntryView, AddressBookView, NoteView, LeaveResult, ProposalDetail, ProposalListing, ProposalView, RoomView, RoomUnavailable, SealedRequestView } from '@/services/vaultProposals/proposalService';

/**
 * A background code (`ProposalErrorCode`), a code of the wallet's signing flow (`wrong-password`,
 * `throttled`, `bundle-refused`, ...), `UNAVAILABLE` (no handler answered) or `SERVER`.
 */
export type ProposalClientCode = ProposalErrorCode | 'UNAVAILABLE' | 'SERVER' | (string & {});

export class ProposalClientError extends Error {
  constructor(
    readonly code: ProposalClientCode,
    readonly details?: Record<string, unknown>,
    /** The signing flow's own detail (the sheet's refusal codes, a witness reason). */
    readonly detail?: string,
  ) {
    super(`vault proposal: ${code}`);
    this.name = 'ProposalClientError';
  }
}

interface Answer<T> {
  data?: { success?: boolean; result?: T; error?: unknown; details?: unknown; detail?: unknown };
}

/**
 * How this wallet proves itself for one signature: its spending password, or (a PassKey wallet)
 * the root key bytes its PassKey just opened in this page, with the password too when the wallet
 * set one, or (a hardware wallet, which signs in the page) its own witness file, which the worker
 * checks as made by this owner and posts to the room. The caller wipes the bytes once the request
 * answered or failed.
 */
export interface ProposalSignAuth {
  readonly password?: string;
  readonly privateKeyBytes?: number[];
  readonly witnessFile?: string;
}

export type SendToBackground = (request: { method: string; data: unknown }) => Promise<unknown>;

export interface ProposalClient {
  /** What this device holds, without asking gero-sync. */
  list(walletId: number, vaultId: string): Promise<ProposalListing>;
  /** Pulls the vault's room first. A pull that failed is in `room.syncError`. */
  sync(walletId: number, vaultId: string): Promise<ProposalListing>;
  get(walletId: number, vaultId: string, proposalId: string): Promise<ProposalDetail>;
  propose(walletId: number, vaultId: string, input: { bundle: UnsignedTxBundle; memo: string; reference?: string; hints?: readonly RecipientHint[]; witnessFile?: string; rebuiltFrom?: string }): Promise<ProposalDetail>;
  /** `txId` is the transaction the approval sheet showed: the worker signs only its own copy of that one. */
  sign(walletId: number, vaultId: string, proposalId: string, txId: string, auth: ProposalSignAuth): Promise<ProposalDetail>;
  addWitness(walletId: number, vaultId: string, proposalId: string, witnessFile: string): Promise<ProposalDetail>;
  reject(walletId: number, vaultId: string, proposalId: string, reason: RejectReason): Promise<ProposalDetail>;
  cancel(walletId: number, vaultId: string, proposalId: string): Promise<ProposalDetail>;
  markSubmitted(walletId: number, vaultId: string, proposalId: string): Promise<ProposalDetail>;
  /** Posts this owner's stored DRep key announcement to the vault's room, for the co-owners' devices. */
  announceDRepKey(walletId: number, vaultId: string): Promise<{ readonly posted: true }>;
  /**
   * Removes the vault from this wallet (GV-90): this owner's proposals cancelled, the room left, a
   * tombstone kept. Its request records go too unless `keepRecords` (GV-112).
   */
  leave(walletId: number, vaultId: string, keepRecords?: boolean): Promise<LeaveResult>;
  /** The vault's activity log (GV-113). */
  activity(walletId: number, vaultId: string): Promise<{ readonly entries: readonly ActivityEntryView[] }>;
  /** The activity log as a file to save (`gero-vault-activity/v1`); memos only when asked. */
  exportActivity(walletId: number, vaultId: string, memos: boolean): Promise<{ readonly text: string }>;
  /** The notes on the vault's transactions (GV-114). */
  notes(walletId: number, vaultId: string): Promise<{ readonly notes: readonly NoteView[] }>;
  /** Puts this owner's note on a vault transaction; `UNSENT` when the room did not take it. */
  addNote(walletId: number, vaultId: string, input: { txId: string; text: string; reference?: string }): Promise<NoteView>;
  /** The vault's shared address book (GV-33); `sync` reads the vault's room first. */
  addressBook(walletId: number, vaultId: string, sync?: boolean): Promise<AddressBookView>;
  /** Adds or renames an entry for every owner of the vault. */
  setAddressBookEntry(walletId: number, vaultId: string, address: string, label: string): Promise<AddressBookView>;
  removeAddressBookEntry(walletId: number, vaultId: string, address: string): Promise<AddressBookView>;
}

export function createProposalClient(send: SendToBackground = request => Messaging.sendToBackgroundFromOptions(request)): ProposalClient {
  async function call<T>(method: VaultProposalMessage, data: Record<string, unknown>): Promise<T> {
    const response = await send({ method, data }).catch(() => undefined) as Answer<T> | undefined;
    const answer = response?.data;
    if (!answer || typeof answer.success !== 'boolean') throw new ProposalClientError('UNAVAILABLE');
    if (answer.success) return answer.result as T;
    const details = answer.details && typeof answer.details === 'object' ? answer.details as Record<string, unknown> : undefined;
    throw new ProposalClientError(typeof answer.error === 'string' ? answer.error : 'SERVER', details, typeof answer.detail === 'string' ? answer.detail : undefined);
  }
  return {
    list: (walletId, vaultId) => call('GEROVAULT_PROPOSAL_LIST', { walletId, vaultId }),
    sync: (walletId, vaultId) => call('GEROVAULT_PROPOSAL_SYNC', { walletId, vaultId }),
    get: (walletId, vaultId, proposalId) => call('GEROVAULT_PROPOSAL_GET', { walletId, vaultId, proposalId }),
    propose: (walletId, vaultId, input) => call('GEROVAULT_PROPOSAL_PROPOSE', { walletId, vaultId, bundle: input.bundle, memo: input.memo, ...(input.reference ? { reference: input.reference } : {}), ...(input.hints?.length ? { hints: input.hints } : {}), ...(input.witnessFile ? { witnessFile: input.witnessFile } : {}), ...(input.rebuiltFrom ? { rebuiltFrom: input.rebuiltFrom } : {}) }),
    sign: (walletId, vaultId, proposalId, txId, auth) => call('GEROVAULT_PROPOSAL_SIGN', {
      walletId,
      vaultId,
      proposalId,
      txId,
      ...(auth.password ? { password: auth.password } : {}),
      ...(auth.privateKeyBytes ? { privateKeyBytes: auth.privateKeyBytes } : {}),
      ...(auth.witnessFile ? { witnessFile: auth.witnessFile } : {}),
    }),
    addWitness: (walletId, vaultId, proposalId, witnessFile) => call('GEROVAULT_PROPOSAL_ADD_WITNESS', { walletId, vaultId, proposalId, witnessFile }),
    reject: (walletId, vaultId, proposalId, reason) => call('GEROVAULT_PROPOSAL_REJECT', { walletId, vaultId, proposalId, reason }),
    cancel: (walletId, vaultId, proposalId) => call('GEROVAULT_PROPOSAL_CANCEL', { walletId, vaultId, proposalId }),
    markSubmitted: (walletId, vaultId, proposalId) => call('GEROVAULT_PROPOSAL_SUBMITTED', { walletId, vaultId, proposalId }),
    announceDRepKey: (walletId, vaultId) => call('GEROVAULT_PROPOSAL_ANNOUNCE_DREP_KEY', { walletId, vaultId }),
    leave: (walletId, vaultId, keepRecords) => call('GEROVAULT_PROPOSAL_LEAVE', { walletId, vaultId, ...(keepRecords ? { keepRecords: true } : {}) }),
    activity: (walletId, vaultId) => call('GEROVAULT_PROPOSAL_ACTIVITY', { walletId, vaultId }),
    exportActivity: (walletId, vaultId, memos) => call('GEROVAULT_PROPOSAL_EXPORT_ACTIVITY', { walletId, vaultId, memos }),
    notes: (walletId, vaultId) => call('GEROVAULT_PROPOSAL_NOTES', { walletId, vaultId }),
    addNote: (walletId, vaultId, input) => call('GEROVAULT_PROPOSAL_ADD_NOTE', { walletId, vaultId, txId: input.txId, text: input.text, ...(input.reference ? { reference: input.reference } : {}) }),
    addressBook: (walletId, vaultId, sync = false) => call('GEROVAULT_PROPOSAL_ADDRESS_BOOK_GET', { walletId, vaultId, sync }),
    setAddressBookEntry: (walletId, vaultId, address, label) => call('GEROVAULT_PROPOSAL_ADDRESS_BOOK_SET', { walletId, vaultId, address, label }),
    removeAddressBookEntry: (walletId, vaultId, address) => call('GEROVAULT_PROPOSAL_ADDRESS_BOOK_REMOVE', { walletId, vaultId, address }),
  };
}

export const proposalClient: ProposalClient = createProposalClient();

export const GEROVAULT_PROPOSAL_CLIENT: InjectionKey<ProposalClient> = Symbol('gerovault.proposalClient');

/** The client in effect for the calling component. Call it in `setup`. */
export function useProposalClient(): ProposalClient {
  return inject(GEROVAULT_PROPOSAL_CLIENT, null) ?? proposalClient;
}
