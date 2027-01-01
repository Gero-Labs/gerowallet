/**
 * Pairings: the assistants the person let in, and what each may read.
 *
 * Kept in the extension-origin private store (`agentPairing:<id>`), never in
 * `chrome.storage.local`, which every content script can read and rewrite. A record holds the
 * derived MAC key, never the secret the person copied. The worker manages pairings and sends
 * only key-free views to pages. Wallet deletion also removes these rows directly.
 */
import { AGENT_MAX_PAIRINGS, AGENT_PAIRING_IDLE_TTL_MS, AGENT_PAIRING_NAME_MAX, AGENT_PAIRING_TOUCH_MS, AGENT_PAIRING_UNUSED_TTL_MS } from './config';
import { AGENT_PORT_MAX, AGENT_PORT_MIN, deriveMacKey, isAgentPort, PAIRING_SECRET_BYTES, pairingCode, toHex } from './protocol';
import { isWalletBinding } from './walletBinding';
import { PAIRING_PREFIX, pairingKeysForWallet, sharedScopesKey } from './walletRecords';

/**
 * What a pairing may do. Each is a separate tick on the pairing screen. `unlock` lets the assistant
 * open Gero's own login window for the person to answer; it never sees what is typed there.
 * `propose` lets it ask the wallet to prepare one payment, which the owner then approves or not
 * (`proposals.ts`); `phone` sends that approval request to the owner's paired phone at once,
 * instead of waiting for them to start it in Gero, and does nothing without `propose`.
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
  propose: boolean;
  phone: boolean;
}

export const AGENT_SCOPE_KEYS = ['balance', 'tokens', 'history', 'address', 'staking', 'unlock', 'trading', 'x402', 'propose', 'phone'] as const;
/** Scopes added after the first records were written: a record without one reads it as off. */
const LATER_SCOPE_KEYS: readonly string[] = ['unlock', 'trading', 'x402', 'propose', 'phone'];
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
  propose: false,
  phone: false,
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
  /**
   * The name the OWNER gave this app (`pairingName`), absent until they give one. An assistant
   * never sets it and is never told it. It is what a payment request shown on the owner's phone
   * says asked for it, so it is only ever written from a Gero page (`AGENT_SET_NAME`).
   */
  name?: string;
  /**
   * Its permissions are the wallet's permissions for all apps (`sharedScopesKey`): `scopes` holds
   * a copy of them, rewritten whenever the owner changes those, so every gate still reads
   * `scopes` alone. Absent: the app has its own, as every pairing made before apps followed
   * anything does. Set when a pairing is made; dropped the moment the owner changes one of its
   * permissions; set again when they put it back on the permissions for all apps.
   */
  shared?: true;
}

/**
 * A name as it is stored and sent: normalised (NFC), a line break or other control character as a
 * space, format characters (direction overrides, zero-width ones), private-use and unassigned
 * characters and lone surrogates removed, runs of white space as one space, trimmed. So the same
 * name is the same bytes on every device, and nothing in it can restyle the line it is shown in.
 * Null when it is no string or longer than `AGENT_PAIRING_NAME_MAX` characters; empty is no name.
 */
export function pairingName(raw: unknown): string | null {
  // The cap on what is looked at: a name is short, and this is typed by a person.
  if (typeof raw !== 'string' || raw.length > AGENT_PAIRING_NAME_MAX * 8) return null;
  const name = raw.normalize('NFC')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[\p{Cf}\p{Co}\p{Cs}\p{Cn}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  return [...name].length <= AGENT_PAIRING_NAME_MAX ? name : null;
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
  /** The name the owner gave it, or null. */
  name: string | null;
  /** Whether its permissions are the wallet's permissions for all apps, and follow them. */
  shared: boolean;
}

export interface AgentKv {
  transaction<T>(work: () => Promise<T>): Promise<T>;
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  entries(prefix: string): Promise<[string, unknown][]>;
}

export type CreatePairingResult =
  | { ok: true; view: PairingView; code: string }
  | { ok: false; code: 'TOO_MANY' | 'NO_WALLET' };

function viewOf(record: PairingRecord): PairingView {
  return {
    id: record.id, port: record.port, createdAt: record.createdAt, usedAt: record.usedAt, lastUsedAt: record.lastUsedAt,
    walletIds: [...record.walletIds], scopes: { ...record.scopes }, name: record.name ?? null, shared: record.shared === true,
  };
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
    // Absent on a row written before pairings had names.
    && (r.name === undefined || typeof r.name === 'string')
    // Absent on a row written before apps followed the permissions for all apps.
    && (r.shared === undefined || typeof r.shared === 'boolean')
    && !!r.scopes && typeof r.scopes === 'object'
    && AGENT_SCOPE_KEYS.every((key) => {
      const value = (r.scopes as Record<string, unknown>)[key];
      return typeof value === 'boolean' || (value === undefined && LATER_SCOPE_KEYS.includes(key));
    });
}

/**
 * A stored record with every scope present (a later scope missing from it reads as off), and with
 * its name only if that is a name as `pairingName` writes one: anything else reads as none.
 */
function normalized(record: PairingRecord): PairingRecord {
  const { name: stored, shared, ...rest } = record;
  const name = stored !== undefined && stored !== '' && pairingName(stored) === stored ? stored : undefined;
  return {
    ...rest, lastUsedAt: record.lastUsedAt ?? null, scopes: { ...DEFAULT_SCOPES, unlock: false, ...record.scopes },
    ...(name === undefined ? {} : { name }),
    // Anything but an exact yes reads as "its own".
    ...(shared === true ? { shared } : {}),
  };
}

/**
 * A whole set of permissions as a page sends it or as it is stored: every known permission, each
 * a boolean, and nothing else. Null for anything else. The phone permission is never part of the
 * permissions for all apps: it is retired where requests are routed by the owner's setting, and
 * elsewhere it has rules of its own that only one app's own permissions can meet.
 */
function wholeScopes(value: unknown): AgentScopes | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const given = value as Record<string, unknown>;
  if (Object.keys(given).length !== AGENT_SCOPE_KEYS.length) return null;
  const scopes = { ...DEFAULT_SCOPES };
  for (const key of AGENT_SCOPE_KEYS) {
    if (typeof given[key] !== 'boolean') return null;
    scopes[key] = given[key] as boolean;
  }
  scopes.phone = false;
  return scopes;
}

/** A change of some permissions: known names with boolean values, or null. Naming none changes nothing. */
function scopesPatch(value: unknown): Partial<AgentScopes> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const patch: Partial<AgentScopes> = {};
  for (const [key, on] of Object.entries(value)) {
    if (!(AGENT_SCOPE_KEYS as readonly string[]).includes(key) || typeof on !== 'boolean') return null;
    patch[key as AgentScope] = on;
  }
  return patch;
}

const sameScopes = (a: AgentScopes, b: AgentScopes): boolean => AGENT_SCOPE_KEYS.every(key => a[key] === b[key]);
/** Whether `next` gives anything `now` does not hold. */
const widens = (now: AgentScopes, next: AgentScopes): boolean => AGENT_SCOPE_KEYS.some(key => next[key] && !now[key]);

/**
 * Asked before a pairing is given more: `pairing` as it is now, `next` what it would hold. It
 * refuses by throwing, and nothing is written then.
 */
export type MayWiden = (pairing: PairingView & { walletKey: string }, next: AgentScopes) => Promise<void>;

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

  // Keep worker writes in request order. The transaction also covers deletion by another
  // extension page, so a scope or usage update cannot write a removed pairing back.
  let queue: Promise<unknown> = Promise.resolve();
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const write = () => kv.transaction(work);
    const run = queue.then(write, write);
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

  /** The wallet's permissions for all apps; the first-pairing ones while none are stored, or the entry is no such set. */
  async function readShared(walletId: number): Promise<AgentScopes> {
    return wholeScopes(await kv.get<unknown>(sharedScopesKey(walletId))) ?? { ...DEFAULT_SCOPES };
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

    /** The wallet's permissions for all apps: what a new app starts with, and what a following app holds. */
    sharedScopes(walletId: number): Promise<AgentScopes> {
      return readShared(walletId);
    },

    /**
     * Makes a pairing for the logged wallet. The code is returned once, to be shown once; only the
     * key derived from it is kept. It starts with the wallet's permissions for all apps and
     * follows them; `allow` names what may be given right now (a permission whose own switch is
     * off is left out, and the app still follows).
     */
    create(wallet: WalletRef | null, allow: (scope: AgentScope) => boolean = () => true): Promise<CreatePairingResult> {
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
          shared: true,
        };
        const shared = await readShared(wallet.id);
        for (const key of AGENT_SCOPE_KEYS) record.scopes[key] = shared[key] && allow(key);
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
     * Gives a pairing the name its owner typed, or takes it away (empty). `name` is what
     * `pairingName` answered. A row that is gone stays gone: null, and nothing is written.
     */
    setName(id: string, name: string): Promise<PairingView | null> {
      return exclusive(async () => {
        const record = await read(id);
        if (!record) return null;
        const { name: _old, ...rest } = record;
        const next: PairingRecord = name === '' ? rest : { ...rest, name };
        await kv.set(keyOf(id), next);
        return viewOf(next);
      });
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
      const toGo = async () => pairingKeysForWallet(await kv.entries(PAIRING_PREFIX), walletId, keepKey);
      // With no identity to keep, the wallet itself is going: its permissions for all apps go too.
      const whole = keepKey === undefined;
      if (!whole && (await toGo()).length === 0) return [];
      return exclusive(async () => {
        const keys = await toGo();
        for (const key of keys) await kv.remove(key);
        if (whole) await kv.remove(sharedScopesKey(walletId));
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
     *
     * A change here makes the permissions the app's own: it stops following the wallet's
     * permissions for all apps, whatever it was changed to.
     */
    async setScopes(id: string, patch: unknown, mayWiden: MayWiden): Promise<PairingView | null> {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
      const changes = Object.entries(patch);
      for (const [key, value] of changes) {
        if (!(AGENT_SCOPE_KEYS as readonly string[]).includes(key) || typeof value !== 'boolean') return null;
      }
      return exclusive(async () => {
        const record = await read(id);
        if (!record) return null;
        const scopes = { ...record.scopes };
        for (const [key, value] of changes) scopes[key as AgentScope] = value as boolean;
        if (widens(record.scopes, scopes)) await mayWiden({ ...viewOf(record), walletKey: record.walletKey }, scopes);
        const { shared: _followed, ...rest } = record;
        const next: PairingRecord = { ...rest, scopes };
        await kv.set(keyOf(id), next);
        return viewOf(next);
      });
    },

    /**
     * Puts a pairing (back) on its wallet's permissions for all apps: it takes them as they are
     * now and follows them from here on. `mayWiden` is asked, as for any change, when they hold
     * more than the pairing does. A row that is gone stays gone: null.
     */
    followShared(id: string, mayWiden: MayWiden): Promise<{ view: PairingView; lost: AgentScope[] } | null> {
      return exclusive(async () => {
        const record = await read(id);
        const walletId = record?.walletIds[0];
        if (!record || walletId === undefined) return null;
        const scopes = await readShared(walletId);
        if (widens(record.scopes, scopes)) await mayWiden({ ...viewOf(record), walletKey: record.walletKey }, scopes);
        const next: PairingRecord = { ...record, scopes, shared: true };
        await kv.set(keyOf(id), next);
        // What joining took away, judged against the row this step read: the caller ends what was asked under it.
        return { view: viewOf(next), lost: AGENT_SCOPE_KEYS.filter(key => record.scopes[key] && !scopes[key]) };
      });
    },

    /**
     * Changes the wallet's permissions for all apps, and rewrites every live pairing of that wallet
     * that follows them. `raw` names the permissions to change (all of them, or some): they are
     * laid over the set as it is stored when this change is written, so a page that read the set
     * a moment ago gives back nothing that was taken away since. Answers the stored set and the
     * ids of the pairings it changed; null for anything that is no such change, or no wallet.
     *
     * `mayWidenAll` is asked when the set itself would hold more than it does (it is what the next
     * app starts with, follower or none), and `mayWiden` about every follower that this change
     * would give something, all before anything is written: one refusal, and nothing changes, the
     * stored set included. `lostPropose` names the followers that lost the permission to propose.
     *
     * A follower may lack a permission the set already held (it could not be given when the app
     * was paired). It is brought level here when `mayWiden` allows that; a refusal holds back only
     * that, never the change itself, so taking a permission from all apps always works.
     */
    setSharedScopes(
      wallet: WalletRef, raw: unknown, mayWiden: MayWiden,
      mayWidenAll: (now: AgentScopes, next: AgentScopes) => Promise<void> = async () => undefined,
    ): Promise<{ scopes: AgentScopes; changed: string[]; lostPropose: string[] } | null> {
      const patch = scopesPatch(raw);
      if (!patch || !Number.isSafeInteger(wallet.id) || !isWalletBinding(wallet.key)) return Promise.resolve(null);
      return exclusive(async () => {
        const now = await readShared(wallet.id);
        // The phone request is never every app's: the set does not hold it.
        const scopes: AgentScopes = { ...now, ...patch, phone: false };
        if (widens(now, scopes)) await mayWidenAll(now, { ...scopes });
        const followers = (await scan()).live.filter(record => record.shared === true && namesWallet(record, wallet));
        const writes: { record: PairingRecord; next: AgentScopes }[] = [];
        for (const record of followers) {
          const asked = { ...viewOf(record), walletKey: record.walletKey };
          // What this change itself does to the follower: it loses what the set does not hold,
          // and gains what the set gains.
          const due = { ...record.scopes };
          for (const key of AGENT_SCOPE_KEYS) {
            if (!scopes[key] || scopes[key] !== now[key]) due[key] = scopes[key];
          }
          if (widens(record.scopes, due)) await mayWiden(asked, { ...due });
          let next = due;
          if (!sameScopes(due, scopes)) {
            try {
              await mayWiden(asked, { ...scopes });
              next = { ...scopes };
            } catch {
              // It stays without what it lacked: that cannot be given now.
            }
          }
          if (!sameScopes(record.scopes, next)) writes.push({ record, next });
        }
        await kv.set(sharedScopesKey(wallet.id), scopes);
        for (const { record, next } of writes) await kv.set(keyOf(record.id), { ...record, scopes: { ...next } });
        return {
          scopes, changed: writes.map(({ record }) => record.id),
          lostPropose: writes.filter(({ record, next }) => record.scopes.propose && !next.propose).map(({ record }) => record.id),
        };
      });
    },
  };
}

export type PairingStore = ReturnType<typeof createPairingStore>;
