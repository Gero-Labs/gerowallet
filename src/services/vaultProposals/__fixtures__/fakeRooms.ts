/**
 * An in-memory gero-sync for the vault-room routes (`gerovault/proposals/PROTOCOL.md` section 5),
 * for specs only. It behaves as the contract says (membership by room token, one log per room,
 * per-proposal limits, a push to every other member) and can be told to misbehave, so the client's
 * fail-closed paths are exercised: items reordered, repeated or dropped, a frame injected.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import { fromBase64Url } from '@/shared/gerovault/invite/codec';
import type { RoomTransport } from '../proposalApi';

export class FakeRoomsError extends Error {
  override readonly name = 'NotifyError';
  constructor(readonly status: number, readonly code: string, readonly details?: Record<string, unknown>, readonly retryAfterMs?: number) {
    super(code);
  }
}

export interface FakeItem {
  seq: number;
  proposalId: string;
  kind: string;
  frame: string;
  createdAt: number;
  /** The posting device: never served (the frame names its own). */
  from: string;
}

interface FakeRoom {
  tokenHash: string;
  members: Set<string>;
  items: FakeItem[];
  lastSeq: number;
  createdAt: number;
}

const LIMITS: Readonly<Record<string, number>> = { freeze: 1, chunk: 96, sign: 64, reject: 64, submitted: 8, cancel: 8, announce: 1 };
const utf8 = new TextEncoder();

function roomIdOf(tokenHex: string): string | undefined {
  const token = hexToBytes(tokenHex);
  if (token?.length !== 32) return undefined;
  const tag = utf8.encode('gero-vault/v1|room-id|');
  const preimage = new Uint8Array(tag.length + token.length);
  preimage.set(tag, 0);
  preimage.set(token, tag.length);
  return bytesToHex(sha256(preimage).subarray(0, 16));
}

export class FakeRooms {
  /** `NOTIFY_VAULT_ROOMS_ENABLED`: off, every route answers 404 `not_found`. */
  enabled = true;
  readonly rooms = new Map<string, FakeRoom>();
  readonly pushes: { to: string; roomId: string; seq: number }[] = [];
  readonly calls: { device: string; method: string; path: string; body?: unknown }[] = [];
  failNext?: { path: RegExp; error: FakeRoomsError };
  /** Refuses a request before it is routed, for as long as it answers an error. */
  fault?: (device: string, method: string, path: string, body: unknown) => FakeRoomsError | undefined;
  /** Rewrites what one device is served for one pull: reorder, repeat, drop. */
  serveHook?: (device: string, items: FakeItem[]) => FakeItem[];
  /** How many items one page holds (the contract's 100). */
  pageSize = 100;

  constructor(readonly now: () => number) {}

  transport(device: string): RoomTransport {
    return {
      send: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
        this.calls.push({ device, method, path, body });
        if (this.failNext && this.failNext.path.test(path)) {
          const { error } = this.failNext;
          this.failNext = undefined;
          throw error;
        }
        const refused = this.fault?.(device, method, path, body);
        if (refused) throw refused;
        return this.route(device, method, path, body) as T;
      },
    };
  }

  /** Appends an item as it is, whatever the limits say: a relay that misbehaves, or another client. */
  inject(roomId: string, item: { proposalId: string; kind: string; frame: string }, from = 'injected'): number {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error('no such room');
    room.lastSeq += 1;
    room.items.push({ ...item, seq: room.lastSeq, createdAt: this.now(), from });
    return room.lastSeq;
  }

  private memberRoom(device: string, roomId: string): FakeRoom {
    const room = this.rooms.get(roomId);
    if (!room || !room.members.has(device)) throw new FakeRoomsError(404, 'not_found');
    return room;
  }

  private route(device: string, method: string, path: string, body: unknown): unknown {
    if (!this.enabled) throw new FakeRoomsError(404, 'not_found');
    const b = (body ?? {}) as Record<string, unknown>;
    const now = this.now();
    let m: RegExpMatchArray | null;

    if ((m = path.match(/^\/vault-rooms\/([0-9a-f]{32})\/member$/))) {
      const roomId = m[1];
      if (method === 'PUT') {
        const token = String(b['roomToken']);
        if (roomIdOf(token) !== roomId) throw new FakeRoomsError(400, 'invalid_field', { field: 'roomToken' });
        const tokenHash = bytesToHex(sha256(hexToBytes(token) as Uint8Array));
        let room = this.rooms.get(roomId);
        if (!room) {
          room = { tokenHash, members: new Set(), items: [], lastSeq: 0, createdAt: now };
          this.rooms.set(roomId, room);
        }
        if (room.tokenHash !== tokenHash) throw new FakeRoomsError(400, 'invalid_field', { field: 'roomToken' });
        if (!room.members.has(device) && room.members.size >= 64) throw new FakeRoomsError(422, 'limit_exceeded', { limit: 'membersPerRoom' });
        room.members.add(device);
        return { roomId, lastSeq: room.lastSeq, createdAt: room.createdAt, serverTime: now };
      }
      if (method === 'DELETE') {
        const room = this.rooms.get(roomId);
        room?.members.delete(device);
        if (room && room.members.size === 0) this.rooms.delete(roomId);
        return undefined;
      }
    }

    if (method === 'GET' && path === '/vault-rooms') {
      const rooms = [...this.rooms.entries()].filter(([, r]) => r.members.has(device)).map(([roomId, r]) => ({ roomId, lastSeq: r.lastSeq, createdAt: r.createdAt }));
      return { rooms, serverTime: now };
    }

    if (method === 'POST' && (m = path.match(/^\/vault-rooms\/([0-9a-f]{32})\/items$/))) {
      const room = this.memberRoom(device, m[1]);
      const proposalId = String(b['proposalId']);
      const kind = String(b['kind']);
      const frame = String(b['frame']);
      if (!/^[0-9a-f]{32}$/.test(proposalId)) throw new FakeRoomsError(400, 'invalid_field', { field: 'proposalId' });
      if (!(kind in LIMITS)) throw new FakeRoomsError(400, 'invalid_field', { field: 'kind' });
      const bytes = fromBase64Url(frame);
      if (!bytes || bytes.length < 1 || bytes.length > 65_536) throw new FakeRoomsError(400, 'invalid_field', { field: 'frame' });
      const same = room.items.filter(i => i.proposalId === proposalId && i.kind === kind).length;
      if (kind === 'freeze' && same >= 1) throw new FakeRoomsError(409, 'freeze_exists');
      if (same >= LIMITS[kind]) throw new FakeRoomsError(422, 'limit_exceeded', { limit: `${kind}PerProposal` });
      room.lastSeq += 1;
      room.items.push({ seq: room.lastSeq, proposalId, kind, frame, createdAt: now, from: device });
      for (const member of room.members) if (member !== device) this.pushes.push({ to: member, roomId: m[1], seq: room.lastSeq });
      return { seq: room.lastSeq, serverTime: now };
    }

    if (method === 'GET' && (m = path.match(/^\/vault-rooms\/([0-9a-f]{32})\/items\/after\/(\d+)$/))) {
      const room = this.memberRoom(device, m[1]);
      const after = Number(m[2]);
      const pending = room.items.filter(i => i.seq > after);
      const page = pending.slice(0, this.pageSize);
      const served = this.serveHook ? this.serveHook(device, page.map(i => ({ ...i }))) : page;
      return {
        items: served.map(({ seq, proposalId, kind, frame, createdAt }) => ({ seq, proposalId, kind, frame, createdAt })),
        more: pending.length > page.length,
        serverTime: now,
      };
    }

    throw new FakeRoomsError(404, 'not_found');
  }
}
