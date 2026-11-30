/**
 * What this device keeps about vault proposals, in the extension-origin private store
 * (`privateStore.ts`), never in `chrome.storage.local`: the records hold room tokens (what lets a
 * device join a room) and content keys (what opens a proposal).
 *
 * - `vaultProposalRoom:<vaultId>`: the vault's room, this device's cursor in it, and whether
 *   gero-sync has this device as a member.
 * - `vaultProposal:<vaultId>:<proposalId>`: one proposal: its freeze, what arrived for it, every
 *   frame nonce this device accepted (PROTOCOL 4.5, kept across restarts), what is held until its
 *   freeze or its bundle arrives, and the frames still to be posted.
 * - `vaultProposalChunk:<vaultId>:<proposalId>:<seq>`: one opened chunk, until the bundle is whole.
 * - `vaultProposalBundle:<vaultId>:<proposalId>`: the verified bundle file text.
 *
 * Pages never read these keys: they get views through the background (`proposalService.ts`).
 * Storage is injected (`InviteKv`), so the service runs in a test without IndexedDB.
 */
import type { VaultNetwork } from '@/shared/gerovault';
import type { FrameType, ProposalHead, ProposalRefusalCode, RejectReason } from '@/shared/gerovault/proposals';
import type { InviteKv } from '@/services/vaultInvites/inviteRecords';

export const ROOM_PREFIX = 'vaultProposalRoom:';
export const PROPOSAL_PREFIX = 'vaultProposal:';
export const CHUNK_PREFIX = 'vaultProposalChunk:';
export const BUNDLE_PREFIX = 'vaultProposalBundle:';

export interface StoredRoom {
  readonly vaultId: string;
  readonly network: VaultNetwork;
  readonly roomId: string;
  /** 32 bytes, hex. Never leaves the worker except to gero-sync's member route. */
  readonly roomToken: string;
  /** 32 bytes, hex: the key every frame of the room is sealed under. Never leaves the worker. */
  readonly envelopeKey?: string;
  /** The last `seq` this device processed. */
  readonly cursor: number;
  /** gero-sync's `createdAt` of the room the cursor counts in (ms). Another value is another room: the cursor starts again. */
  readonly createdAt?: number;
  /** When gero-sync took this device as a member (ms); absent until it did. */
  readonly joinedAt?: number;
  /** When the room was last read to its end (ms). */
  readonly syncedAt?: number;
  /**
   * What other devices did that no notification has told the user yet, whoever pulled it (a worker
   * start, an open tab's timer, a push). A `vault_proposal` push takes these. The newest few only.
   */
  readonly pending?: readonly PendingEvent[];
}

export interface PendingEvent {
  readonly proposalId: string;
  readonly type: FrameType;
  /** The acting owner. */
  readonly credential: string;
  readonly at: number;
}

export interface StoredFreeze {
  /** The sender device id, hex. */
  readonly from: string;
  /** The owner that device is bound under: the proposer's owner. */
  readonly proposerCredential: string;
  /** The content key, hex. Never leaves the worker. */
  readonly contentKey: string;
  readonly head: ProposalHead;
  readonly chunks: number;
  readonly size: number;
  readonly plainHash: string;
}

export interface StoredWitness {
  /** The signing owner's payment key hash. */
  readonly credential: string;
  /** The witness file text, as the spend-by-file path writes it. */
  readonly file: string;
  /** How it came: this wallet signed here, a `sign` frame, or a file the user imported. */
  readonly via: 'own' | 'room' | 'file';
  readonly at: number;
}

export interface StoredReject {
  readonly credential: string;
  readonly reason: RejectReason;
  readonly at: number;
}

/** A frame kept until what it needs arrived: its freeze, or (a `sign`) the whole bundle. */
export interface HeldFrame {
  readonly type: FrameType;
  /** base64url. */
  readonly frame: string;
  readonly nonce: string;
  readonly at: number;
}

export interface OutboxItem {
  readonly kind: FrameType;
  /** base64url. */
  readonly frame: string;
}

export interface StoredProposal {
  readonly vaultId: string;
  readonly proposalId: string;
  readonly freeze?: StoredFreeze;
  /** The chunk indexes opened and stored so far. */
  readonly chunksHeld: readonly number[];
  /** The bundle is whole, verified and stored. */
  readonly complete: boolean;
  readonly txId?: string;
  /** Unix seconds, this device's own reading of the bundle. */
  readonly expiresAt?: number;
  /** The inputs the transaction spends, for the stale check. */
  readonly inputs?: readonly { readonly txId: string; readonly index: number }[];
  /** A second, different freeze arrived: both are refused. */
  readonly conflict: boolean;
  /** The freeze or the bundle did not check out: shown, never signed. */
  readonly invalid?: { readonly code: ProposalRefusalCode; readonly detail?: string };
  readonly witnesses: readonly StoredWitness[];
  readonly rejects: readonly StoredReject[];
  readonly cancelled?: { readonly credential: string; readonly at: number };
  readonly submitted?: { readonly here: boolean; readonly at: number };
  /** gero-sync will never take this proposal's freeze or one of its chunks: the upload was given up, and the proposal must be built again. */
  readonly uploadFailed?: boolean;
  /** The proposal built on this device to replace this one (its form was filled from it). Local only: never sent. */
  readonly rebuiltAs?: string;
  readonly held: readonly HeldFrame[];
  /** Hex nonces of every frame of this proposal this device accepted. */
  readonly nonces: readonly string[];
  readonly outbox: readonly OutboxItem[];
  /** Why the last frame gero-sync refused was dropped (its code). */
  readonly sendError?: string;
  readonly proposedHere: boolean;
  readonly firstSeenAt: number;
  readonly updatedAt: number;
}

export interface ProposalRecords {
  room(vaultId: string): Promise<StoredRoom | undefined>;
  rooms(): Promise<StoredRoom[]>;
  setRoom(room: StoredRoom): Promise<void>;
  removeRoom(vaultId: string): Promise<void>;
  proposal(vaultId: string, proposalId: string): Promise<StoredProposal | undefined>;
  proposals(vaultId: string): Promise<StoredProposal[]>;
  setProposal(proposal: StoredProposal): Promise<void>;
  removeProposal(vaultId: string, proposalId: string): Promise<void>;
  chunk(vaultId: string, proposalId: string, seq: number): Promise<string | undefined>;
  setChunk(vaultId: string, proposalId: string, seq: number, bytes: string): Promise<void>;
  removeChunks(vaultId: string, proposalId: string): Promise<void>;
  bundle(vaultId: string, proposalId: string): Promise<string | undefined>;
  setBundle(vaultId: string, proposalId: string, text: string): Promise<void>;
}

export function createProposalRecords(kv: InviteKv): ProposalRecords {
  const id = (vaultId: string, proposalId: string) => `${vaultId}:${proposalId}`;
  return {
    room: vaultId => kv.get<StoredRoom>(`${ROOM_PREFIX}${vaultId}`),
    rooms: async () => (await kv.entries(ROOM_PREFIX)).map(([, v]) => v as StoredRoom),
    setRoom: room => kv.set(`${ROOM_PREFIX}${room.vaultId}`, room),
    removeRoom: vaultId => kv.remove(`${ROOM_PREFIX}${vaultId}`),
    proposal: (vaultId, proposalId) => kv.get<StoredProposal>(`${PROPOSAL_PREFIX}${id(vaultId, proposalId)}`),
    proposals: async vaultId => (await kv.entries(`${PROPOSAL_PREFIX}${vaultId}:`)).map(([, v]) => v as StoredProposal),
    setProposal: proposal => kv.set(`${PROPOSAL_PREFIX}${id(proposal.vaultId, proposal.proposalId)}`, proposal),
    async removeProposal(vaultId, proposalId) {
      await kv.remove(`${PROPOSAL_PREFIX}${id(vaultId, proposalId)}`);
      await kv.remove(`${BUNDLE_PREFIX}${id(vaultId, proposalId)}`);
      for (const [key] of await kv.entries(`${CHUNK_PREFIX}${id(vaultId, proposalId)}:`)) await kv.remove(key);
    },
    chunk: (vaultId, proposalId, seq) => kv.get<string>(`${CHUNK_PREFIX}${id(vaultId, proposalId)}:${seq}`),
    setChunk: (vaultId, proposalId, seq, bytes) => kv.set(`${CHUNK_PREFIX}${id(vaultId, proposalId)}:${seq}`, bytes),
    async removeChunks(vaultId, proposalId) {
      for (const [key] of await kv.entries(`${CHUNK_PREFIX}${id(vaultId, proposalId)}:`)) await kv.remove(key);
    },
    bundle: (vaultId, proposalId) => kv.get<string>(`${BUNDLE_PREFIX}${id(vaultId, proposalId)}`),
    setBundle: (vaultId, proposalId, text) => kv.set(`${BUNDLE_PREFIX}${id(vaultId, proposalId)}`, text),
  };
}
