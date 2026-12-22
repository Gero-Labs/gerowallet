/**
 * Pairings: the assistants the person let in, and what each may read.
 *
 * Kept in the extension-origin private store (`agentPairing:<id>`), never in
 * `chrome.storage.local`, which every content script can read and rewrite. A record holds the
 * derived MAC key, never the secret the person copied. Only the worker reads or writes them; pages
 * get `PairingView`s, which carry no key.
 */
import { AGENT_MAX_PAIRINGS, AGENT_PAIRING_IDLE_TTL_MS, AGENT_PAIRING_TOUCH_MS, AGENT_PAIRING_UNUSED_TTL_MS } from './config';
import { AGENT_PORT_MAX, AGENT_PORT_MIN, deriveMacKey, isAgentPort, PAIRING_SECRET_BYTES, pairingCode, toHex } from './protocol';
import { isWalletBinding } from './walletBinding';

export const PAIRING_PREFIX = 'agentPairing:';

/**
 * What a pairing may do. Each is a separate tick on the pairing screen. `unlock` lets the assistant
 * open Gero's own login window for the person to answer; it never sees what is typed there.
 */
export interface AgentScopes {
  balance: boolean;
  tokens: boolean;
  history: boolean;
  address: boolean;
  staking: boolean;
  unlock: boolean;
  trading: boolean;
  x402: boolean;
}

export const AGENT_SCOPE_KEYS = ['balance', 'tokens', 'history', 'address', 'staking', 'unlock', 'trading', 'x402'] as const;
/** Scopes added after the first records were written: a record without one reads it as off. */
const LATER_SCOPE_KEYS: readonly string[] = ['unlock', 'trading', 'x402'];
export type AgentScope = (typeof AGENT_SCOPE_KEYS)[number];

export const DEFAULT_SCOPES: Readonly<AgentScopes> = Object.freeze({
  balance: true,
  tokens: true,
  history: false,
  address: true,
  staking: true,
  unlock: false,
  trading: false,
  x402: false,
});

export interface PairingRecord {
  id: string;
  /** The `127.0.0.1` port this pairing's bridge listens on; the worker dials it. */
  port: number;
  /** HKDF output, hex. Never sent to a page. */
  keyHex: string;
  createdAt: number;
  /** First time an assistant's frame verified; null until then. */
  usedAt: number | null;
  /** Last time a frame verified, to the hour (`AGENT_PAIRING_TOUCH_MS`); null until first use. */
  lastUsedAt: number | null;
  /** Wallet ids this pairing may read. */
  walletIds: number[];
  /**
   * The identity of the wallet it was made for (`walletBindingOf`). The id alone does not name a
   * wallet: a deleted wallet's id comes back for the next PassKey wallet. Never sent to a page.
   */
  walletKey: string;
  scopes: AgentScopes;
}

/** The wallet a gate is asked about: its id and its identity digest. */
export interface WalletRef {
  id: number;
  key: string;
}

/** Whether this pairing was made for this wallet: its id AND its identity, never the id alone. */
export function namesWallet(pairing: Pick<PairingRecord, 'walletIds' | 'walletKey'>, wallet: WalletRef): boolean {
  return pairing.walletIds.includes(wallet.id) && isWalletBinding(pairing.walletKey) && pairing.walletKey === wallet.key;
}

/** A pairing as a page sees it. */
export interface PairingView {
  id: string;
  port: number;
  createdAt: number;
  usedAt: number | null;
  lastUsedAt: number | null;
  walletIds: number[];
  scopes: AgentScopes;
}

export interface AgentKv {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  entries(prefix: string): Promise<[string, unknown][]>;
}

export type CreatePairingResult =
  | { ok: true; view: PairingView; code: string }
  | { ok: false; code: 'TOO_MANY' | 'NO_WALLET' };

function viewOf(record: PairingRecord): PairingView {
  return { id: record.id, port: record.port, createdAt: record.createdAt, usedAt: record.usedAt, lastUsedAt: record.lastUsedAt, walletIds: [...record.walletIds], scopes: { ...record.scopes } };
}

function isRecord(value: unknown): value is PairingRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<Record<keyof PairingRecord, unknown>>;
  return typeof r.id === 'string'
    && isAgentPort(r.port)
    && typeof r.keyHex === 'string' && /^[0-9a-f]{64}$/.test(r.keyHex)
    && typeof r.createdAt === 'number'
    && (r.usedAt === null || typeof r.usedAt === 'number')
    && (r.lastUsedAt === null || r.lastUsedAt === undefined || typeof r.lastUsedAt === 'number')
    && Array.isArray(r.walletIds) && r.walletIds.every(id => Number.isSafeInteger(id))
    // A row written before pairings carried the wallet's identity names no wallet: it is dropped
    // like any malformed row, and the person pairs again.
    && isWalletBinding(r.walletKey)
    && !!r.scopes && typeof r.scopes === 'object'
    && AGENT_SCOPE_KEYS.every((key) => {
      const value = (r.scopes as Record<string, unknown>)[key];
      return typeof value === 'boolean' || (value === undefined && LATER_SCOPE_KEYS.includes(key));
    });
}

/** A stored record with every scope present (a later scope missing from it reads as off). */
function normalized(record: PairingRecord): PairingRecord {
  return { ...record, lastUsedAt: record.lastUsedAt ?? null, scopes: { ...DEFAULT_SCOPES, unlock: false, ...record.scopes } };
}

/** A pairing no assistant used within its window, or for `AGENT_PAIRING_IDLE_TTL_MS` since, is dropped. */
function expired(record: PairingRecord, now: number): boolean {
  if (record.usedAt === null) return now - record.createdAt > AGENT_PAIRING_UNUSED_TTL_MS;
  return now - (record.lastUsedAt ?? record.usedAt) > AGENT_PAIRING_IDLE_TTL_MS;
}

/** Whether a verified frame should rewrite the pairing's use times. */
export function needsTouch(record: PairingRecord, now: number): boolean {
  return record.usedAt === null || record.lastUsedAt === null || now - record.lastUsedAt >= AGENT_PAIRING_TOUCH_MS;
}

export function createPairingStore(kv: AgentKv, deps: { now: () => number; random: (length: number) => Uint8Array }) {
  const keyOf = (id: string) => `${PAIRING_PREFIX}${id}`;

  // Every write of a pairing row goes through this one queue. A row is read and written back in
  // separate private-store calls, so two writers (a usage time, a scope change, a removal) would
  // otherwise interleave, and the later write would put back what the other took away: a removed
  // pairing, or a permission the person had just switched off.
  let queue: Promise<unknown> = Promise.resolve();
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work);
    queue = run.catch(() => undefined);
    return run;
  }

  /** The row as stored now, or null when it is absent, malformed or expired. Removes nothing. */
  async function read(id: string): Promise<PairingRecord | null> {
    const value = await kv.get<unknown>(keyOf(id));
    return isRecord(value) && value.id === id && !expired(value, deps.now()) ? normalized(value) : null;
  }

  /** Every live record, and the keys of rows that are malformed or expired. Removes nothing. */
  async function scan(): Promise<{ live: PairingRecord[]; stale: string[] }> {
    const now = deps.now();
    const live: PairingRecord[] = [];
    const stale: string[] = [];
    for (const [key, value] of await kv.entries(PAIRING_PREFIX)) {
      if (!isRecord(value) || keyOf(value.id) !== key || expired(value, now)) stale.push(key);
      else live.push(normalized(value));
    }
    return { live: live.sort((a, b) => a.createdAt - b.createdAt), stale };
  }

  /** Drops a row only if it is still malformed or expired once its turn in the queue comes. */
  async function dropIfStale(key: string): Promise<void> {
    const value = await kv.get<unknown>(key);
    if (value === undefined) return;
    if (!isRecord(value) || keyOf(value.id) !== key || expired(value, deps.now())) await kv.remove(key);
  }

  async function all(): Promise<PairingRecord[]> {
    const { live, stale } = await scan();
    if (stale.length > 0) {
      await exclusive(async () => {
        for (const key of stale) await dropIfStale(key);
      });
    }
    return live;
  }

  return {
    async list(): Promise<PairingView[]> {
      return (await all()).map(viewOf);
    },

    /** Every live record with its key, for the worker's link only. */
    records(): Promise<PairingRecord[]> {
      return all();
    },

    /** The record with its key, for the worker's frame check only. */
    async get(id: string): Promise<PairingRecord | null> {
      const record = await read(id);
      if (!record) await exclusive(() => dropIfStale(keyOf(id)));
      return record;
    },

    /**
     * Makes a pairing for the logged wallet. The code is returned once, to be shown once; only the
     * key derived from it is kept.
     */
    create(wallet: WalletRef | null): Promise<CreatePairingResult> {
      return exclusive<CreatePairingResult>(async () => {
        if (!wallet || !Number.isSafeInteger(wallet.id) || !isWalletBinding(wallet.key)) return { ok: false, code: 'NO_WALLET' };
        const { live: existing, stale } = await scan();
        for (const key of stale) await dropIfStale(key);
        if (existing.length >= AGENT_MAX_PAIRINGS) return { ok: false, code: 'TOO_MANY' };
        const id = toHex(deps.random(4));
        const taken = new Set(existing.map(record => record.port));
        let port = 0;
        do {
          const bytes = deps.random(2);
          port = AGENT_PORT_MIN + (((bytes[0] << 8) | bytes[1]) % (AGENT_PORT_MAX - AGENT_PORT_MIN + 1));
        } while (taken.has(port));
        const secret = deps.random(PAIRING_SECRET_BYTES);
        const record: PairingRecord = {
          id,
          port,
          keyHex: toHex(deriveMacKey(secret, id)),
          createdAt: deps.now(),
          usedAt: null,
          lastUsedAt: null,
          walletIds: [wallet.id],
          walletKey: wallet.key,
          scopes: { ...DEFAULT_SCOPES },
        };
        await kv.set(keyOf(id), record);
        const code = pairingCode(port, id, secret);
        secret.fill(0);
        return { ok: true, view: viewOf(record), code };
      });
    },

    /** Notes that the pairing was used. A row that is gone stays gone: this never writes one back. */
    markUsed(id: string): Promise<void> {
      return exclusive(async () => {
        const record = await read(id);
        const now = deps.now();
        if (!record || !needsTouch(record, now)) return;
        await kv.set(keyOf(id), { ...record, usedAt: record.usedAt ?? now, lastUsedAt: now });
      });
    },

    remove(id: string): Promise<void> {
      return exclusive(() => kv.remove(keyOf(id)));
    },

    /**
     * Removes every row that names this wallet id, and answers their ids: live, expired or
     * malformed alike, so nothing of a deleted wallet waits for a later scan. With `keepKey` (the
     * identity of the wallet that holds the id now) the pairings of that wallet stay: what goes is
     * the pairings of a wallet that had the id before it.
     *
     * Asked on every status poll, so it looks first without the write queue and enters it only
     * when a row is to go; the queued step reads again and decides for itself.
     */
    async removeForWallet(walletId: number, keepKey?: string): Promise<string[]> {
      const toGo = async (): Promise<string[]> => {
        const keys: string[] = [];
        for (const [key, value] of await kv.entries(PAIRING_PREFIX)) {
          const row = value as Partial<Record<keyof PairingRecord, unknown>> | null;
          if (!row || typeof row !== 'object' || !Array.isArray(row.walletIds) || !row.walletIds.includes(walletId)) continue;
          if (keepKey !== undefined && row.walletKey === keepKey) continue;
          keys.push(key);
        }
        return keys;
      };
      if ((await toGo()).length === 0) return [];
      return exclusive(async () => {
        const keys = await toGo();
        for (const key of keys) await kv.remove(key);
        // A row is stored under its own id: the key names the pairing even when the row is broken.
        return keys.map(key => key.slice(PAIRING_PREFIX.length));
      });
    },

    /**
     * Changes what a pairing may read. Only known scope names with boolean values are taken.
     *
     * `mayWiden` is asked when the change would turn on something that is off, and refuses by
     * throwing: nothing is written then. It is asked here, inside the write queue, about the row as
     * it is when this change is written. Asked before the queue, a request that overlaps one taking
     * the same permission away would see it still on, count as giving nothing, and then turn it
     * back on unasked.
     */
    async setScopes(id: string, patch: unknown, mayWiden: (pairing: PairingView & { walletKey: string }) => Promise<void>): Promise<PairingView | null> {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
      const changes = Object.entries(patch);
      for (const [key, value] of changes) {
        if (!(AGENT_SCOPE_KEYS as readonly string[]).includes(key) || typeof value !== 'boolean') return null;
      }
      return exclusive(async () => {
        const record = await read(id);
        if (!record) return null;
        if (changes.some(([key, value]) => value === true && !record.scopes[key as AgentScope])) await mayWiden({ ...viewOf(record), walletKey: record.walletKey });
        const scopes = { ...record.scopes };
        for (const [key, value] of changes) scopes[key as AgentScope] = value as boolean;
        const next = { ...record, scopes };
        await kv.set(keyOf(id), next);
        return viewOf(next);
      });
    },
  };
}

export type PairingStore = ReturnType<typeof createPairingStore>;
