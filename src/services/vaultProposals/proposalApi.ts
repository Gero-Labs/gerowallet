/**
 * The vault-room routes of gero-sync (`src/shared/gerovault/proposals/PROTOCOL.md` section 5), over
 * the notify client's signed transport: every call is signed exactly like `PUT /device`
 * (`notifyClient.ts`), as the vault-invite routes are (`vaultInvites/inviteApi.ts`).
 *
 * gero-sync is untrusted (PROTOCOL 5.8): every answer is checked for shape here, a row that is not
 * well formed is dropped (lists) or the answer refused (`invalid_response`). Nothing here decodes a
 * frame or decides anything: `proposalService.ts` checks what this returns with the pure core.
 *
 * Runs in the background worker only.
 */
import { FRAME_TYPES, MAX_ENVELOPE_BYTES, type FrameType } from '@/shared/gerovault/proposals/constants';

export type RoomMethod = 'GET' | 'PUT' | 'POST' | 'DELETE';

/** The signed request of the notify client (`NotifyClient.send`). Throws a `NotifyError` shape. */
export interface RoomTransport {
  send<T>(method: RoomMethod, path: string, body?: unknown): Promise<T>;
}

/**
 * - gero-sync's codes (`not_found`, `freeze_exists`, `limit_exceeded`, `rate_limited`,
 *   `invalid_field`, `device_unknown`, ...), passed through. `not_found` on every route is also what
 *   a server with vault rooms switched off answers;
 * - `network`: no answer; `invalid_response`: an answer this client refuses to read;
 * - `deferred`: the notify client scheduled a retry for something other than a rate limit.
 */
export class ProposalApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    readonly details?: Record<string, unknown>,
    readonly retryAfterMs?: number,
  ) {
    super(`vault room api: ${status} ${code}`);
    this.name = 'ProposalApiError';
  }
}

export interface RoomSummary {
  readonly roomId: string;
  readonly lastSeq: number;
  /** When gero-sync created the room row (ms). A room that lost every member is deleted; joined again it is a new room, with another `createdAt` and `seq` from 1. Absent from an older server. */
  readonly createdAt?: number;
}

/** One item of a room as gero-sync lists it. The frame names its own sender, proposal and type. */
export interface RoomItem {
  readonly seq: number;
  readonly proposalId: string;
  readonly kind: FrameType;
  /** base64url without padding. */
  readonly frame: string;
  readonly createdAt: number;
}

export interface RoomPage {
  readonly items: readonly RoomItem[];
  readonly more: boolean;
}

export interface ProposalApi {
  /** `PUT /vault-rooms/{roomId}/member`: joins (and on first use creates) the room. Idempotent. */
  join(roomId: string, roomToken: string): Promise<RoomSummary>;
  /** `DELETE /vault-rooms/{roomId}/member`. */
  leave(roomId: string): Promise<void>;
  /** `GET /vault-rooms`: the caller's rooms and how far each has moved. */
  rooms(): Promise<readonly RoomSummary[]>;
  /** `POST /vault-rooms/{roomId}/items`. Answers the item's `seq`. */
  post(roomId: string, item: { proposalId: string; kind: FrameType; frame: string }): Promise<number>;
  /** `GET /vault-rooms/{roomId}/items/after/{seq}`: items with a larger `seq` (the server sends them in order; a client does not rely on it). */
  after(roomId: string, seq: number): Promise<RoomPage>;
}

const HEX16 = /^[0-9a-f]{32}$/;
const HEX32 = /^[0-9a-f]{64}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
/** A frame's 65,536 bytes as base64url characters. */
const MAX_FRAME_CHARS = Math.ceil((MAX_ENVELOPE_BYTES * 4) / 3);
/** A page holds at most 100 items; anything past that is not read. */
const MAX_PAGE_ITEMS = 100;
const MAX_ROOMS = 200;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isSeq = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function invalid(what: string): never {
  throw new ProposalApiError('invalid_response', 200, { what });
}

function readSummary(v: unknown): RoomSummary | undefined {
  if (!isObject(v)) return undefined;
  const { roomId, lastSeq, createdAt } = v;
  if (typeof roomId !== 'string' || !HEX16.test(roomId) || !isSeq(lastSeq)) return undefined;
  return { roomId, lastSeq, ...(isSeq(createdAt) ? { createdAt } : {}) };
}

function readItem(v: unknown): RoomItem | undefined {
  if (!isObject(v)) return undefined;
  const { seq, proposalId, kind, frame, createdAt } = v;
  if (!isSeq(seq) || seq < 1 || typeof proposalId !== 'string' || !HEX16.test(proposalId)) return undefined;
  if (typeof kind !== 'string' || !(FRAME_TYPES as readonly string[]).includes(kind)) return undefined;
  if (typeof frame !== 'string' || frame.length === 0 || frame.length > MAX_FRAME_CHARS || !B64URL.test(frame)) return undefined;
  return { seq, proposalId, kind: kind as FrameType, frame, createdAt: isSeq(createdAt) ? createdAt : 0 };
}

/** The notify client's `NotifyError` or `NotifyDeferred`, as a `ProposalApiError`. */
function asApiError(error: unknown, now: number): ProposalApiError {
  if (error instanceof ProposalApiError) return error;
  const e = error as { name?: unknown; status?: unknown; code?: unknown; details?: unknown; retryAfterMs?: unknown; dueAt?: unknown } | null;
  if (e?.name === 'NotifyDeferred') {
    if (e.code === 'rate_limited') return new ProposalApiError('rate_limited', 429, undefined, typeof e.dueAt === 'number' ? Math.max(0, e.dueAt - now) : undefined);
    return new ProposalApiError('deferred', 0);
  }
  if (e && typeof e.code === 'string' && typeof e.status === 'number') {
    return new ProposalApiError(e.status === 0 ? 'network' : e.code, e.status, isObject(e.details) ? e.details : undefined, typeof e.retryAfterMs === 'number' ? e.retryAfterMs : undefined);
  }
  return new ProposalApiError('network', 0);
}

/** The wait after a 429 that named none. */
export const ROOM_RATE_LIMIT_BACKOFF_MS = 60_000;

export interface ProposalApiOptions {
  readonly now?: () => number;
}

export function createProposalApi(transport: RoomTransport, options: ProposalApiOptions = {}): ProposalApi {
  const now = options.now ?? (() => Date.now());
  // After a rate-limited POST nothing more is posted to THAT room until its wait is over: a retry
  // would only extend it. Reads, and other rooms, are not held back by it.
  const heldUntil = new Map<string, number>();

  async function call<T>(method: RoomMethod, path: string, body?: unknown, hold?: string): Promise<T> {
    const until = hold === undefined ? 0 : heldUntil.get(hold) ?? 0;
    if (now() < until) throw new ProposalApiError('rate_limited', 429, undefined, until - now());
    try {
      return await transport.send<T>(method, path, body);
    } catch (error) {
      const failure = asApiError(error, now());
      if (failure.code !== 'rate_limited') throw failure;
      const wait = failure.retryAfterMs ?? ROOM_RATE_LIMIT_BACKOFF_MS;
      if (hold !== undefined) heldUntil.set(hold, now() + wait);
      throw new ProposalApiError('rate_limited', failure.status || 429, failure.details, wait);
    }
  }

  const roomPath = (roomId: string): string => {
    if (!HEX16.test(roomId)) throw new ProposalApiError('invalid_field', 0, { field: 'roomId' });
    return `/vault-rooms/${roomId}`;
  };

  return {
    async join(roomId, roomToken) {
      if (!HEX32.test(roomToken)) throw new ProposalApiError('invalid_field', 0, { field: 'roomToken' });
      const answer = readSummary(await call<unknown>('PUT', `${roomPath(roomId)}/member`, { roomToken }));
      if (!answer || answer.roomId !== roomId) return invalid('member');
      return answer;
    },
    async leave(roomId) {
      await call<unknown>('DELETE', `${roomPath(roomId)}/member`);
    },
    async rooms() {
      const answer = await call<unknown>('GET', '/vault-rooms');
      if (!isObject(answer) || !Array.isArray(answer['rooms'])) return invalid('rooms');
      return answer['rooms'].slice(0, MAX_ROOMS).map(readSummary).filter((r): r is RoomSummary => r !== undefined);
    },
    async post(roomId, item) {
      const answer = await call<unknown>('POST', `${roomPath(roomId)}/items`, { proposalId: item.proposalId, kind: item.kind, frame: item.frame }, roomId);
      if (!isObject(answer) || !isSeq(answer['seq'])) return invalid('seq');
      return answer['seq'];
    },
    async after(roomId, seq) {
      if (!isSeq(seq)) throw new ProposalApiError('invalid_field', 0, { field: 'seq' });
      const answer = await call<unknown>('GET', `${roomPath(roomId)}/items/after/${seq}`);
      if (!isObject(answer) || !Array.isArray(answer['items'])) return invalid('items');
      const items: RoomItem[] = [];
      const seen = new Set<number>();
      for (const row of answer['items'].slice(0, MAX_PAGE_ITEMS)) {
        const item = readItem(row);
        // Only items past the cursor, each `seq` once. The relay may hand them in any order: the
        // caller moves its cursor to the largest, so a page never leads back.
        if (!item || item.seq <= seq || seen.has(item.seq)) continue;
        seen.add(item.seq);
        items.push(item);
      }
      return { items, more: answer['more'] === true && items.length > 0 };
    },
  };
}
