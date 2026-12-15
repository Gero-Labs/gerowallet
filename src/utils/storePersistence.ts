/**
 * Persistence for the background-owned stores (walletStore, networkStore, midnightStore).
 *
 * Each store is persisted in two parts:
 *  - a compact record under `chrome.storage.local[storeName]`: the small fields a
 *    freshly opened context needs before its first paint (logged wallet, lock
 *    state, account, config, tip, …);
 *  - its bulk fields in IndexedDB (storeCache.ts), one entry per field.
 *
 * Only the fields a setter touched are serialized, and a value identical to the
 * last one written is skipped, so a one-flag update costs one small write rather
 * than re-serializing and rewriting the whole store. storeCache.ts explains why
 * the bulk fields must stay out of chrome.storage.
 *
 * Every content script can read and rewrite chrome.storage.local (privateStore.ts).
 * So secrets are taken out of the compact record (`redact`), and a field the worker
 * relies on for a security decision (who is logged in, whether the wallet is locked)
 * also keeps its authoritative copy in the extension's private IndexedDB
 * (`trustedFields`). Every context reads that copy in preference to the record.
 */
import { readStoreCache, writeStoreCache, type StoreCacheEntry } from '@/utils/storeCache';
import { getPrivateMany, setPrivateMany } from '@/utils/privateStore';

type Replacer = (key: string, value: unknown) => unknown;
type State = Record<string, unknown>;

export interface CompactStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

export interface BulkStorage {
  read(keys: string[]): Promise<Map<string, StoreCacheEntry>>;
  write(entries: StoreCacheEntry[]): Promise<void>;
}

/** Extension-only storage for `trustedFields`: each value is the field's JSON. */
export interface TrustedStorage {
  read(keys: string[]): Promise<Map<string, string>>;
  write(entries: Array<{ key: string; json: string }>): Promise<void>;
}

export interface StorePersisterOptions {
  storeName: string;
  /** Fields persisted to IndexedDB instead of chrome.storage. */
  bulkFields: readonly string[];
  /** JSON replacer. Must match what the store broadcasts (BigInt, Map, Set, …). */
  replacer?: Replacer;
  /** A change to one of these is written at once instead of after the debounce. */
  immediateFields?: readonly string[];
  /** Session the bulk fields belong to. Hydration drops bulk entries from any other session. */
  scope?: (state: State) => string | null;
  debounceMs?: number;
  /**
   * Applied to each compact field before it is written to chrome.storage.local, to
   * take out what no content script may read. Return undefined to leave the field out.
   */
  redact?: (field: string, value: unknown) => unknown;
  /**
   * The value to write for a field (compact or bulk) in place of the store's own, for
   * a store that keeps the previous session's data aside until it holds its own: an
   * emptied field must not be written over the stored one. Applied before `redact`.
   */
  standIn?: (field: string, value: unknown) => unknown;
  /**
   * Compact fields whose authoritative copy is kept in the extension's private
   * IndexedDB as well. Hydration takes them from there; the chrome.storage copy
   * (redacted) only serves a value that was never written there yet (an upgrade).
   */
  trustedFields?: readonly string[];
  compact?: CompactStorage;
  bulk?: BulkStorage;
  trusted?: TrustedStorage;
}

/** The longest a bulk read at hydration may hold writes back (hydrateWith's `bulk`). */
export const BULK_HYDRATE_TIMEOUT_MS = 3_000;

/**
 * The longest a page waits for its own hydration and store-cache read before it asks the worker for
 * the fields a snapshot named (adoptBulkRefs). A stalled IndexedDB must not leave a page without them.
 */
export const BULK_REFS_WAIT_MS = 10_000;

/** `promise`'s value, or null when it takes longer than `ms` (or fails). */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(null); },
    );
  });
}

export interface HydrateOptions {
  /** Fields not to overwrite, typically ones the port has already delivered fresher. */
  skip?: ReadonlySet<string>;
  /** Rewrite a record in the old single-value format (bulk fields inline) into the split layout. */
  migrate?: boolean;
}

const chromeCompactStorage: CompactStorage = {
  async get(key) {
    const result = await chrome.storage.local.get(key);
    return result?.[key];
  },
  async set(key, value) {
    await chrome.storage.local.set({ [key]: value });
  },
};

const indexedDbBulkStorage: BulkStorage = { read: readStoreCache, write: writeStoreCache };

const privateTrustedStorage: TrustedStorage = {
  async read(keys) {
    const found = new Map<string, string>();
    (await getPrivateMany(keys)).forEach((value, key) => {
      if (typeof value === 'string') found.set(key, value);
    });
    return found;
  },
  async write(entries) {
    await setPrivateMany(entries.map(({ key, json }) => ({ key, value: json })));
  },
};

/** cyrb53, a fast 53-bit string hash. Used only to skip rewriting an unchanged field. */
function hash53(str: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Fingerprint of a JSON string alone, for telling a repeated value from a changed one. */
export function jsonFingerprint(json: string): string {
  return `${json.length}|${hash53(json)}`;
}

function fingerprint(scope: string | null, json: string): string {
  return fingerprintOfContent(scope, jsonFingerprint(json));
}

function fingerprintOfContent(scope: string | null, content: string): string {
  return `${scope ?? ''}|${content}`;
}

/** The jsonFingerprint part of a cache fingerprint (bulkRefs): its content without its scope. */
export function contentFingerprint(cacheFingerprint: string): string {
  return cacheFingerprint.split('|').slice(-2).join('|');
}

/** An entry's fingerprint: as written with it, or worked out for an entry from before that. */
function entryFingerprint(entry: StoreCacheEntry): string {
  return typeof entry.fp === 'string' ? entry.fp : fingerprint(entry.scope, entry.json);
}

/** Stands for a value written in place of the store's own (stand-in, held legacy value). */
const NOT_THE_STORE_VALUE = Symbol('not the store value');

/** What the private store holds for a store's trusted fields. */
interface TrustedCopy {
  values: Map<string, unknown>;
  /**
   * The worker has taken this store's trusted fields over (adoptStoredRecord). From
   * then on the chrome.storage copy of a trusted field is never used, even for one
   * the private store has no value for.
   */
  adopted: boolean;
  /** The private store could not be read. Nothing is adopted from such a read. */
  failed?: boolean;
}

const NO_TRUSTED_COPY: TrustedCopy = { values: new Map(), adopted: false };

const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 30000;

export class StorePersister {
  private readonly bulkFields: ReadonlySet<string>;
  private readonly immediateFields: ReadonlySet<string>;
  private readonly trustedFields: ReadonlySet<string>;
  private readonly bulkDirty = new Set<string>();
  private readonly trustedDirty = new Set<string>();
  /** Write the adoption marker with the next trusted write (see TrustedCopy.adopted). */
  private adoptionPending = false;
  /**
   * An old record still holds what `redact` takes out, and the write that takes the
   * trusted fields over has not landed. The record is redacted by the write that lands
   * it, never before: from the store's state (hydrate) or as stored (hydrateWith).
   */
  private redactOnAdoption: 'state' | 'stored' | null = null;
  /**
   * A trusted field as the old record holds it, where `redact` would take part of it
   * out. Until the private store has the field, every compact write carries this copy
   * instead of the redacted one, while the store still holds the same value.
   */
  private readonly heldUntilAdopted = new Map<string, unknown>();
  /** JSON of each trusted field as last written to (or read from) the private store. */
  private readonly lastTrusted = new Map<string, string>();
  private compactDirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;
  private lastCompactJson: string | null = null;
  /** Fingerprint of each bulk field as last written (or hydrated) successfully. */
  private readonly lastBulk = new Map<string, string>();
  /**
   * The store's own value that `lastBulk` describes: the object written or hydrated. While the store
   * still holds that same object, its cached copy is exactly the store's value (bulkRefs). Setters
   * replace a bulk field's value, never change it in place, which is what makes identity enough.
   */
  private readonly lastBulkValue = new Map<string, unknown>();
  /** Per bulk field, how many values the port has delivered (a page's context; see adoptBulkRefs). */
  private readonly deliveries = new Map<string, number>();
  /** Bulk fields whose IndexedDB write has started and not ended. */
  private readonly bulkWriting = new Set<string>();
  /** Fields set while a hydration is awaiting storage; it must not overwrite them. */
  private readonly hydrationWatchers = new Set<Set<string>>();
  /**
   * Bulk fields whose only persisted copy is still inline in an old-format
   * chrome.storage record. Every compact write keeps them inline until IndexedDB
   * confirms them, so the compact fields (lock state, logged wallet) stay durable
   * even while the move keeps failing.
   */
  private readonly legacyInline = new Set<string>();
  /**
   * The old record's own bulk values, held from the moment hydration reads it until
   * IndexedDB confirms them. Writes use a held value instead of the store's copy:
   * the store holds empty defaults while the IndexedDB read is pending, and can be
   * emptied without a setter afterwards. A setter that writes the field supersedes
   * its held value (see markDirty).
   */
  private readonly legacyHeld = new Map<string, unknown>();
  /**
   * Session the legacy data belongs to. Once the store's session differs (a wallet
   * switch or logout), the legacy data is another session's: it is neither held nor
   * kept inline any longer (see write).
   */
  private legacyScope: string | null = null;
  /** A hydration's chrome.storage read. No write may replace the record before it lands. */
  private compactRead: Promise<State | null> | null = null;
  private retryMs = 0;

  constructor(private readonly state: State, private readonly options: StorePersisterOptions) {
    this.bulkFields = new Set(options.bulkFields);
    this.immediateFields = new Set(options.immediateFields ?? []);
    this.trustedFields = new Set(options.trustedFields ?? []);
    for (const field of this.trustedFields) {
      if (this.bulkFields.has(field)) throw new Error(`${options.storeName}.${field} cannot be both bulk and trusted`);
    }
  }

  private get compact(): CompactStorage {
    return this.options.compact ?? chromeCompactStorage;
  }

  private get bulk(): BulkStorage {
    return this.options.bulk ?? indexedDbBulkStorage;
  }

  private get trusted(): TrustedStorage {
    return this.options.trusted ?? privateTrustedStorage;
  }

  private trustedKey(field: string): string {
    return `store:${this.options.storeName}.${field}`;
  }

  private adoptionKey(): string {
    return `store:${this.options.storeName}@adopted`;
  }

  private scope(): string | null {
    return this.options.scope?.(this.state) ?? null;
  }

  private bulkKey(field: string): string {
    return `${this.options.storeName}.${field}`;
  }

  /** Record that `fields` changed. Persisted after the debounce, or at once for an immediate field. */
  markDirty(fields: readonly string[]): void {
    let immediate = false;
    for (const field of fields) {
      if (this.bulkFields.has(field)) {
        this.bulkDirty.add(field);
        // The store's value is newer than the old record's from here on.
        this.legacyHeld.delete(field);
      } else {
        this.compactDirty = true;
        if (this.trustedFields.has(field)) this.trustedDirty.add(field);
      }
      if (this.immediateFields.has(field)) immediate = true;
      this.hydrationWatchers.forEach((touched) => touched.add(field));
    }
    this.schedule(immediate ? 0 : this.options.debounceMs ?? 300);
  }

  /**
   * The bulk fields whose copy in the store cache is exactly the store's current value, each with that
   * copy's fingerprint. The owner (the worker) names these in its startup snapshot instead of sending
   * them: the page reads them from the cache (adoptBulkRefs). A field with a write pending, or whose
   * cached copy is a stand-in or a held legacy value, is left out and goes as a value.
   */
  bulkRefs(): Record<string, string> {
    const refs: Record<string, string> = {};
    for (const field of this.bulkFields) {
      const fp = this.lastBulk.get(field);
      if (fp === undefined || this.bulkDirty.has(field) || this.legacyHeld.has(field) || this.legacyInline.has(field)) continue;
      if (!this.lastBulkValue.has(field) || !Object.is(this.lastBulkValue.get(field), this.state[field])) continue;
      refs[field] = fp;
    }
    return refs;
  }

  /**
   * A page connected before the next flush. A pending value can refer to the
   * previous cache entry only if its content and wallet scope still match.
   * Never name an entry that an outstanding write could replace.
   */
  matchingBulkRef(field: string, content: string): string | undefined {
    if (!this.bulkFields.has(field) || this.bulkWriting.has(field)) return undefined;
    if (this.legacyHeld.has(field) || this.legacyInline.has(field)) return undefined;
    const fp = this.lastBulk.get(field);
    if (fp !== fingerprintOfContent(this.scope(), content)) return undefined;
    const own = this.state[field];
    return Object.is(this.standInFor(field, own), own) ? fp : undefined;
  }

  /**
   * `field` was just set to a value whose JSON has fingerprint `content` (jsonFingerprint). When that is
   * exactly the cached copy of this session, the new value is taken as that copy and nothing needs
   * writing: true, and the caller does not mark the field dirty. Login and every block set fields to
   * what they already were; marking them dirty kept them out of bulkRefs until a write found nothing to
   * do, and a page opening in that time was sent them whole. False for anything else, a field with a
   * write pending or under way included.
   */
  adoptIfCached(field: string, content: string): boolean {
    if (this.bulkDirty.has(field) || !this.matchingBulkRef(field, content)) return false;
    this.lastBulkValue.set(field, this.state[field]);
    return true;
  }

  /** A page's port delivered `field`: newer than any cached copy a snapshot named before it. */
  noteDelivered(field: string): void {
    if (!this.bulkFields.has(field)) return;
    this.deliveries.set(field, (this.deliveries.get(field) ?? 0) + 1);
    this.lastBulkValue.delete(field);
  }

  /**
   * On a page: take the bulk fields a snapshot named (`refs`, see bulkRefs) from the store cache. Waits
   * for `after` (the page's own hydration, which usually holds them already). A field the port
   * delivered after the snapshot is left alone; that value is newer. Returns the fields that could not
   * be read with the named fingerprint (the worker wrote a newer copy, or the cache failed): the
   * caller asks the worker for those. Hydration and the read together get BULK_REFS_WAIT_MS; past
   * that the fields still wanted count as missing, and a read that answers later is not applied.
   */
  async adoptBulkRefs(refs: Record<string, string>, after?: Promise<unknown>): Promise<string[]> {
    const named = Object.entries(refs).filter(([field, fp]) => this.bulkFields.has(field) && typeof fp === 'string');
    const seen = new Map(named.map(([field]) => [field, this.deliveries.get(field) ?? 0]));
    const unchanged = (field: string) => (this.deliveries.get(field) ?? 0) === seen.get(field);
    const deadline = Date.now() + BULK_REFS_WAIT_MS;
    // A hydration that fails or does not end: the cache read below decides.
    if (after) await withTimeout(after, BULK_REFS_WAIT_MS);
    const wanted = named.filter(([field, fp]) => unchanged(field) && this.heldFingerprint(field) !== fp);
    if (wanted.length === 0) return [];
    const left = deadline - Date.now();
    if (left <= 0) return wanted.map(([field]) => field);
    const read = this.bulk.read(wanted.map(([field]) => this.bulkKey(field))).catch((error: unknown) => {
      console.error(`Failed to read cached ${this.options.storeName}:`, error);
      return null;
    });
    const entries = (await withTimeout(read, left)) ?? new Map<string, StoreCacheEntry>();
    const missing: string[] = [];
    for (const [field, fp] of wanted) {
      if (!unchanged(field)) continue;
      const entry = entries.get(this.bulkKey(field));
      if (!entry || entryFingerprint(entry) !== fp) {
        missing.push(field);
        continue;
      }
      try {
        this.state[field] = JSON.parse(entry.json);
      } catch (error) {
        console.error(`Discarding unreadable cached ${this.options.storeName}.${field}:`, error);
        missing.push(field);
        continue;
      }
      this.lastBulk.set(field, fp);
      this.lastBulkValue.set(field, this.state[field]);
    }
    return missing;
  }

  /** The fingerprint of the cached copy the store holds for `field`, if it still holds one. */
  private heldFingerprint(field: string): string | undefined {
    if (!this.lastBulkValue.has(field) || !Object.is(this.lastBulkValue.get(field), this.state[field])) return undefined;
    return this.lastBulk.get(field);
  }

  private schedule(delayMs: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delayMs);
  }

  /** Write everything pending now. Never rejects: a failed write is retried with backoff. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    // Writing before a hydration has read the stored record would replace it with the
    // store's defaults: the session, and an old record's only copy of its bulk fields.
    if (this.compactRead) await this.compactRead;
    // One write at a time, so two flushes can never land the same key out of order.
    while (this.inFlight) await this.inFlight;
    if (!this.compactDirty && this.bulkDirty.size === 0 && this.trustedDirty.size === 0 && !this.adoptionPending) return;
    const bulkFields = [...this.bulkDirty];
    const trustedFields = [...this.trustedDirty];
    const compactDirty = this.compactDirty;
    this.bulkDirty.clear();
    this.trustedDirty.clear();
    this.compactDirty = false;
    this.inFlight = this.write(bulkFields, compactDirty, trustedFields).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async write(bulkFields: string[], compactDirty: boolean, trustedFields: string[] = []): Promise<void> {
    const { storeName, replacer } = this.options;
    let failedBulk: string[] = [];
    let failedTrusted: string[] = [];
    let compactFailed = false;
    let writeCompact = compactDirty;

    // After a wallet switch or logout the legacy data belongs to another session, so
    // it must not be written out under this one.
    if (this.legacyInline.size > 0 && this.scope() !== this.legacyScope) {
      this.legacyInline.clear();
      this.legacyHeld.clear();
    }

    // Bulk before compact, so the compact write in the same flush can drop an inline
    // legacy copy (see `legacyInline`) that has just reached IndexedDB.
    if (bulkFields.length > 0) {
      const scope = this.scope();
      const entries: StoreCacheEntry[] = [];
      const pending = new Map<string, string>();
      const written = new Map<string, unknown>();
      for (const field of bulkFields) {
        // A held legacy value is what the field still is on disk; the store's copy may
        // have been emptied without a setter (clearForWalletSwitch at login).
        const own = this.state[field];
        const value = this.legacyHeld.has(field) ? this.legacyHeld.get(field) : this.standInFor(field, own);
        const stored = this.legacyHeld.has(field) || !Object.is(value, own) ? NOT_THE_STORE_VALUE : own;
        let json: string;
        try {
          json = JSON.stringify(value ?? null, replacer);
        } catch (error) {
          console.error(`Failed to serialize ${storeName}.${field}:`, error);
          continue;
        }
        const fp = fingerprint(scope, json);
        if (this.lastBulk.get(field) === fp) {
          // Already in IndexedDB as-is, so an inline legacy copy is now redundant.
          this.legacyHeld.delete(field);
          if (this.legacyInline.delete(field)) writeCompact = true;
          this.lastBulkValue.set(field, stored);
          continue;
        }
        entries.push({ key: this.bulkKey(field), scope, json, savedAt: Date.now(), fp });
        pending.set(field, fp);
        written.set(field, stored);
      }
      if (entries.length > 0) {
        pending.forEach((_fp, field) => this.bulkWriting.add(field));
        try {
          await this.bulk.write(entries);
          pending.forEach((fp, field) => {
            this.lastBulk.set(field, fp);
            this.lastBulkValue.set(field, written.get(field));
            // IndexedDB now holds the field, so the old record's copy is no longer the only one.
            this.legacyHeld.delete(field);
            if (this.legacyInline.delete(field)) writeCompact = true;
          });
        } catch (error) {
          failedBulk = [...pending.keys()];
          // A field still carried inline takes its latest value there instead.
          if (failedBulk.some((field) => this.legacyInline.has(field))) writeCompact = true;
          console.error(`Failed to persist ${storeName} (${failedBulk.join(', ')}):`, error);
        } finally {
          pending.forEach((_fp, field) => this.bulkWriting.delete(field));
        }
      }
    }

    // The authoritative copies first: the compact record may name a wallet or a lock
    // state only once the private store knows it too.
    const adopting = this.adoptionPending;
    let redactFrom: 'state' | 'stored' | null = null;
    if (trustedFields.length > 0 || adopting) {
      const entries: Array<{ key: string; json: string }> = [];
      const pending = new Map<string, string>();
      for (const field of trustedFields) {
        let json: string;
        try {
          json = JSON.stringify(this.state[field] ?? null, replacer);
        } catch (error) {
          console.error(`Failed to serialize ${storeName}.${field}:`, error);
          continue;
        }
        if (this.lastTrusted.get(field) === json) continue;
        entries.push({ key: this.trustedKey(field), json });
        pending.set(field, json);
      }
      // In the same transaction as the values it vouches for.
      if (adopting) entries.push({ key: this.adoptionKey(), json: 'true' });
      if (entries.length > 0) {
        try {
          await this.trusted.write(entries);
          pending.forEach((json, field) => this.lastTrusted.set(field, json));
          if (adopting) {
            this.adoptionPending = false;
            // The private store holds the trusted fields now, so the old record may lose
            // what `redact` takes out: in this flush, and not in one before it.
            this.heldUntilAdopted.clear();
            redactFrom = this.redactOnAdoption;
            this.redactOnAdoption = null;
          }
        } catch (error) {
          failedTrusted = [...pending.keys()];
          console.error(`Failed to persist ${storeName} (${failedTrusted.join(', ')}):`, error);
        }
      }
    }
    if (redactFrom === 'state') writeCompact = true;
    // As stored, for a store that restores some fields only (see rewriteStoredRedacted).
    // A compact write in this flush is redacted already.
    else if (redactFrom === 'stored' && !writeCompact) await this.redactStoredRecord();

    // Never held back by a failed bulk write: a lock or logout must persist regardless.
    if (writeCompact) {
      try {
        const json = JSON.stringify(this.compactView(), replacer);
        if (json !== this.lastCompactJson) {
          await this.compact.set(storeName, JSON.parse(json));
          this.lastCompactJson = json;
        }
      } catch (error) {
        compactFailed = true;
        console.error(`Failed to persist ${storeName}:`, error);
      }
    }

    if (failedBulk.length > 0 || failedTrusted.length > 0 || this.adoptionPending || compactFailed) {
      failedBulk.forEach((field) => this.bulkDirty.add(field));
      failedTrusted.forEach((field) => this.trustedDirty.add(field));
      if (compactFailed) this.compactDirty = true;
      this.retryMs = Math.min(Math.max(this.retryMs * 2, RETRY_MIN_MS), RETRY_MAX_MS);
      this.schedule(this.retryMs);
    } else {
      this.retryMs = 0;
    }
  }

  private compactView(): State {
    const view: State = {};
    for (const key of Object.keys(this.state)) {
      if (!this.bulkFields.has(key)) {
        const value = this.redactCompact(key, this.standInFor(key, this.state[key]));
        // The old record's own copy, until the private store has the field: it holds what
        // `redact` takes out, and nothing else does yet. Only while the store still has
        // the same value, so a logout or another wallet reaches the record regardless.
        if (this.heldUntilAdopted.has(key) && this.sameCompact(value, this.redactCompact(key, this.heldUntilAdopted.get(key)))) {
          view[key] = this.heldUntilAdopted.get(key);
        } else if (value !== undefined) view[key] = value;
      } else if (this.legacyInline.has(key)) view[key] = this.legacyHeld.has(key) ? this.legacyHeld.get(key) : this.state[key];
    }
    return view;
  }

  /** Whether two values are the same once stored, however each object's keys are ordered. */
  private sameCompact(a: unknown, b: unknown): boolean {
    const ordered = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(ordered);
      if (!value || typeof value !== 'object') return value;
      const entries = Object.keys(value).sort().map((key) => [key, ordered((value as State)[key])] as const);
      return Object.fromEntries(entries);
    };
    const canonical = (value: unknown) => JSON.stringify(ordered(JSON.parse(JSON.stringify(value ?? null, this.options.replacer))));
    return canonical(a) === canonical(b);
  }

  private standInFor(field: string, value: unknown): unknown {
    return this.options.standIn ? this.options.standIn(field, value) : value;
  }

  private redactCompact(field: string, value: unknown): unknown {
    return this.options.redact ? this.options.redact(field, value) : value;
  }

  /** True when a stored record holds something `redact` takes out (written by an older release). */
  private holdsRedacted(stored: State): boolean {
    if (!this.options.redact) return false;
    return Object.entries(stored).some(([field, value]) =>
      !this.bulkFields.has(field) && JSON.stringify(this.redactCompact(field, value)) !== JSON.stringify(value));
  }

  /** The trusted fields the private store holds, parsed. Empty when it cannot be read. */
  private async readTrusted(): Promise<TrustedCopy> {
    if (this.trustedFields.size === 0) return NO_TRUSTED_COPY;
    const found = new Map<string, unknown>();
    let adopted = false;
    try {
      const rows = await this.trusted.read([...[...this.trustedFields].map((field) => this.trustedKey(field)), this.adoptionKey()]);
      adopted = rows.get(this.adoptionKey()) === 'true';
      for (const field of this.trustedFields) {
        const json = rows.get(this.trustedKey(field));
        if (json === undefined) continue;
        try {
          found.set(field, JSON.parse(json));
          this.lastTrusted.set(field, json);
        } catch (error) {
          console.error(`Discarding unreadable trusted ${this.options.storeName}.${field}:`, error);
        }
      }
    } catch (error) {
      console.error(`Failed to read trusted ${this.options.storeName}:`, error);
      return { values: found, adopted: false, failed: true };
    }
    return { values: found, adopted };
  }

  /** Whether the chrome.storage copy of `field` may be used at all. */
  private compactServes(field: string, trusted: TrustedCopy): boolean {
    return !this.trustedFields.has(field) || (!trusted.adopted && !trusted.values.has(field));
  }

  /**
   * After the owner (the worker) has read the stored record: copy a trusted field the
   * private store does not hold yet into it, and rewrite a record that still holds
   * what `redact` takes out. Both happen once, on the first start of a release, and
   * neither from a private store that could not be read (as in hydrateWith): what it
   * holds is unknown, so the hydration alone changes neither copy. The record is left
   * alone only until a setter writes it, and that write is redacted. An old-format
   * record (bulk fields inline) is rewritten whatever the private store said: its bulk
   * fields move out on that path (see hydrate).
   *
   * The two are ordered: where the same start does both, the record is rewritten by
   * the write that lands the trusted fields in the private store, and by none before
   * it. A first write that fails leaves the record's copy of them in place until the
   * retry lands (heldUntilAdopted), so no stop in between leaves the profile with neither.
   */
  private adoptStoredRecord(stored: State | null, trusted: TrustedCopy): void {
    const adopting = this.adoptTrusted(trusted);
    let dirty = adopting;
    if (stored && !trusted.failed && this.holdsRedacted(stored)) {
      if (adopting) {
        // The private store first: the write that lands the trusted fields redacts the
        // record (see write). Until then the record keeps its copy of them, also through
        // another field's write, or a worker that stops before the retry starts with
        // neither copy.
        this.redactOnAdoption = 'state';
        this.holdUntilAdopted(stored);
      } else {
        this.compactDirty = true;
        dirty = true;
      }
    }
    if (dirty) this.schedule(0);
  }

  /** Keep the old record's copy of each trusted field that `redact` would change (see heldUntilAdopted). */
  private holdUntilAdopted(stored: State): void {
    for (const field of this.trustedFields) {
      if (field in stored && !this.sameCompact(this.redactCompact(field, stored[field]), stored[field])) {
        this.heldUntilAdopted.set(field, stored[field]);
      }
    }
  }

  /**
   * Take what `redact` removes out of the record as it is stored now, every other field
   * as stored. For the retry that lands a hydrateWith() store's trusted fields after the
   * first write failed: the record read at hydration may have been written since.
   */
  private async redactStoredRecord(): Promise<void> {
    const current = await this.readCompactRecord();
    if (current && this.holdsRedacted(current)) await this.rewriteStoredRedacted(current);
  }

  /** Mark the trusted fields for their first write to the private store. True when there is one to make. */
  private adoptTrusted(trusted: TrustedCopy): boolean {
    if (this.trustedFields.size === 0 || trusted.adopted || trusted.failed) return false;
    // Every trusted field, as hydration left it: from the private store, the record
    // an older release wrote, or the default.
    this.trustedFields.forEach((field) => this.trustedDirty.add(field));
    this.adoptionPending = true;
    return true;
  }

  /**
   * Write the trusted fields marked by adoptTrusted() to the private store now. For
   * hydrateWith(), which holds every other write back while it runs. A failed write
   * leaves `adoptionPending` set and is retried like any other.
   */
  private async adoptNow(): Promise<void> {
    while (this.inFlight) await this.inFlight;
    const fields = [...this.trustedDirty];
    this.trustedDirty.clear();
    this.inFlight = this.write([], false, fields).finally(() => {
      this.inFlight = null;
    });
    await this.inFlight;
  }

  /**
   * Write `stored` back with what `redact` takes out removed, and every other field as
   * it was stored. For hydrateWith(): its store restores some fields only, so a write
   * from the store's state would save defaults over the rest of the record.
   */
  private async rewriteStoredRedacted(stored: State): Promise<void> {
    const record: State = {};
    for (const [field, value] of Object.entries(stored)) {
      // An inline bulk field (old format) is not redacted, and moves out on its own path.
      const kept = this.bulkFields.has(field) ? value : this.redactCompact(field, value);
      if (kept !== undefined) record[field] = kept;
    }
    try {
      await this.compact.set(this.options.storeName, JSON.parse(JSON.stringify(record, this.options.replacer)));
    } catch (error) {
      // Not retried from here: a write from the store's state would put its defaults
      // over the fields it did not restore. The record keeps what `redact` takes out
      // until a setter writes it (that write is redacted) or the next worker start
      // finds it again (holdsRedacted).
      console.error(`Failed to rewrite ${this.options.storeName}:`, error);
    }
  }

  /**
   * Load the persisted state into the store and return the stored compact record.
   *
   * A bulk entry is applied only when its scope matches the hydrated session, so a
   * wallet switch or logout the worker did not live to finish writing can never pair
   * one wallet's transactions with another wallet's session. A record in the old
   * format (bulk fields inline) is still read, and with `migrate` it is rewritten.
   */
  async hydrate({ skip, migrate = false }: HydrateOptions = {}): Promise<State | null> {
    const { storeName } = this.options;
    const touched = new Set<string>();
    this.hydrationWatchers.add(touched);
    const keep = (field: string) => !touched.has(field) && !skip?.has(field);
    try {
      // Set before the first await: a flush from here on waits for this read (see flush).
      // Both copies are read before the gate opens, so nothing awaits between it opening
      // and the values below being applied.
      let trusted = NO_TRUSTED_COPY;
      const reading = Promise.all([this.readCompactRecord(), this.readTrusted()]).then(([record, privateCopy]) => {
        trusted = privateCopy;
        return record;
      });
      this.compactRead = reading;
      let stored: State | null;
      try {
        stored = await reading;
      } finally {
        if (this.compactRead === reading) this.compactRead = null;
      }

      const legacy: State = {};
      if (stored) {
        for (const [field, value] of Object.entries(stored)) {
          if (this.bulkFields.has(field)) legacy[field] = value;
          // The private copy of a trusted field wins over whatever chrome.storage says.
          else if (this.compactServes(field, trusted) && keep(field)) this.state[field] = value;
        }
      }
      trusted.values.forEach((value, field) => {
        if (keep(field)) this.state[field] = value;
      });
      if (migrate) this.adoptStoredRecord(stored, trusted);
      const legacyFields = Object.keys(legacy);
      const storedScope = stored ? this.options.scope?.(stored) ?? null : null;
      if (migrate && legacyFields.length > 0 && storedScope === this.scope()) {
        // The old record holds the only persisted copy of these, and it is still this
        // session's. Keep them in every compact write while the IndexedDB read below is
        // pending: the old value itself, unless a setter already wrote a newer one.
        this.legacyScope = storedScope;
        for (const field of legacyFields) {
          this.legacyInline.add(field);
          if (!touched.has(field)) this.legacyHeld.set(field, legacy[field]);
        }
      }

      let entries = new Map<string, StoreCacheEntry>();
      try {
        entries = await this.bulk.read([...this.bulkFields].map((field) => this.bulkKey(field)));
      } catch (error) {
        console.error(`Failed to read cached ${storeName}:`, error);
      }

      const scope = this.scope();
      // An old-format record's bulk fields belong to the session that wrote it. Use them
      // only while that is still the current session: the port can deliver another
      // wallet's identity while the read above is in flight.
      const legacyUsable = stored !== null && storedScope === scope;
      const fromLegacy: string[] = [];
      for (const field of this.bulkFields) {
        const entry = entries.get(this.bulkKey(field));
        let value: unknown;
        if (legacyUsable && field in legacy) {
          // Only builds older than the split write bulk fields inline (this one does only
          // while IndexedDB keeps failing), so an inline copy is the later write and wins
          // over IndexedDB: a user who rolled back and upgraded again keeps the newer data.
          value = legacy[field];
          fromLegacy.push(field);
        } else if (entry && entry.scope === scope) {
          const fp = entryFingerprint(entry);
          // A field the port already delivered (or a setter wrote) is not read back: on a page
          // that is a multi-MB parse thrown away. lastBulk then names a copy the store does not
          // hold; lastBulkValue (left unset, or cleared by noteDelivered) is what says so, so read
          // the two together (heldFingerprint, bulkRefs), never lastBulk alone.
          if (!keep(field)) this.lastBulk.set(field, fp);
          else {
            try {
              value = JSON.parse(entry.json);
              this.lastBulk.set(field, fp);
              this.state[field] = value;
              this.lastBulkValue.set(field, this.state[field]);
              continue;
            } catch (error) {
              console.error(`Discarding unreadable cached ${storeName}.${field}:`, error);
            }
          }
        }
        if (value !== undefined && keep(field)) this.state[field] = value;
      }

      // Move an old-format record's bulk fields into IndexedDB. Each stays held, and
      // inline in the chrome.storage record, until IndexedDB confirms it: the store's own
      // copy can be emptied without a setter before that write lands (clearForWalletSwitch
      // at login). A field belonging to another session no longer needs either.
      if (migrate && legacyFields.length > 0) {
        for (const field of legacyFields) {
          if (fromLegacy.includes(field)) {
            this.legacyInline.add(field);
            // A setter's newer value supersedes the old one (see markDirty).
            if (!touched.has(field)) this.legacyHeld.set(field, legacy[field]);
            this.bulkDirty.add(field);
          } else {
            this.legacyHeld.delete(field);
            this.legacyInline.delete(field);
          }
        }
        if (fromLegacy.length > 0) this.legacyScope = scope;
        this.compactDirty = true;
        void this.flush();
      }
      return stored;
    } finally {
      this.hydrationWatchers.delete(touched);
    }
  }

  /**
   * Read the stored compact record and pass it to `apply` before any write can replace
   * it, as hydrate() does. For a store that restores only some fields, through its own
   * validators, rather than the whole record.
   */
  async hydrateWith(
    apply: (stored: State | null) => void,
    { migrate = false, bulk }: Pick<HydrateOptions, 'migrate'> & {
      /**
       * Also hand over the record with its bulk fields merged in, as read() does, read
       * before any write can replace them: for a store that keeps the previous
       * session's data aside. Runs after `apply`, so the small fields never wait on
       * IndexedDB, and only if the read ends within BULK_HYDRATE_TIMEOUT_MS: a hung
       * IndexedDB holds writes no longer than that.
       */
      bulk?: (stored: State) => void;
    } = {},
  ): Promise<void> {
    const trustedRead = this.readTrusted();
    const reading = this.readCompactRecord().then(async (stored) => {
      const trusted = await trustedRead;
      const record = this.withTrusted(stored, trusted);
      try {
        apply(record);
      } catch (error) {
        console.error(`Failed to hydrate ${this.options.storeName}:`, error);
      }
      if (migrate) {
        const adopting = this.adoptTrusted(trusted);
        // Not from a private store that could not be read: what it holds is unknown.
        if (stored && !trusted.failed && this.holdsRedacted(stored)) {
          // The private store first, as in write(): what `redact` takes out of a trusted
          // field must be held there before it leaves the record.
          if (adopting) {
            this.holdUntilAdopted(stored);
            await this.adoptNow();
          }
          // Still inside the read no write may overtake (see flush), so this is the
          // record as stored, changed only by what `redact` takes out.
          if (!this.adoptionPending) await this.rewriteStoredRedacted(stored);
          // The first write failed: the retry that lands it redacts the record (see write).
          else this.redactOnAdoption = 'stored';
        }
        if (this.adoptionPending || this.trustedDirty.size > 0) this.schedule(0);
      }
      if (bulk && record) {
        const full = await withTimeout(this.withBulk(record), BULK_HYDRATE_TIMEOUT_MS);
        if (full) {
          try {
            bulk(full);
          } catch (error) {
            console.error(`Failed to hydrate ${this.options.storeName}:`, error);
          }
        }
      }
      return stored;
    });
    // Set before the first await: a flush from here on waits for this read (see flush).
    this.compactRead = reading;
    try {
      await reading;
    } finally {
      if (this.compactRead === reading) this.compactRead = null;
    }
  }

  /**
   * The persisted record, with its bulk fields merged back in, without applying it.
   * For a store whose fields need custom revival (BigInts, validation) before they
   * reach its state. A bulk entry is merged only when it belongs to the record's own
   * session. An inline copy in an old-format record wins over IndexedDB, as in
   * hydrate(): it is always the later write.
   */
  async read(): Promise<State | null> {
    const [compact, trusted] = await Promise.all([this.readCompactRecord(), this.readTrusted()]);
    const stored = this.withTrusted(compact, trusted);
    return stored ? this.withBulk(stored) : null;
  }

  /** `stored` with the bulk fields of its own session merged in (an inline copy wins). */
  private async withBulk(stored: State): Promise<State> {
    const { storeName } = this.options;
    let entries = new Map<string, StoreCacheEntry>();
    try {
      entries = await this.bulk.read([...this.bulkFields].map((field) => this.bulkKey(field)));
    } catch (error) {
      console.error(`Failed to read cached ${storeName}:`, error);
    }
    const scope = this.options.scope?.(stored) ?? null;
    const record: State = { ...stored };
    for (const field of this.bulkFields) {
      const entry = entries.get(this.bulkKey(field));
      if (field in stored || !entry || entry.scope !== scope) continue;
      try {
        record[field] = JSON.parse(entry.json);
      } catch (error) {
        console.error(`Discarding unreadable cached ${storeName}.${field}:`, error);
      }
    }
    return record;
  }

  /** `stored` with the private store's trusted fields in place of the record's copies. */
  private withTrusted(stored: State | null, trusted: TrustedCopy): State | null {
    if (trusted.values.size === 0 && !trusted.adopted) return stored;
    const record: State = {};
    for (const [field, value] of Object.entries(stored ?? {})) {
      if (this.compactServes(field, trusted)) record[field] = value;
    }
    trusted.values.forEach((value, field) => {
      record[field] = value;
    });
    return stored || trusted.values.size > 0 ? record : null;
  }

  private async readCompactRecord(): Promise<State | null> {
    try {
      const value = await this.compact.get(this.options.storeName);
      return value && typeof value === 'object' ? (value as State) : null;
    } catch (error) {
      console.error(`Failed to read ${this.options.storeName}:`, error);
      return null;
    }
  }
}
