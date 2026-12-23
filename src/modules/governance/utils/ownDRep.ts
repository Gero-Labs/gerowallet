/**
 * Whether this wallet's own DRep (the key at `drep129[0]`) is registered, from what the wallet
 * itself holds, with the DRep directory as the fallback.
 *
 * The directory (`GET /api/dreps/{id}`) is a table gero-backend refreshes every few hours. Read
 * alone it says "not registered" for hours after a registration confirms, and "registered" for
 * hours after a retirement, and the screens built on it then offered a registered DRep the
 * registration form again. The wallet has better evidence of its own acts:
 *
 *  1. its own history: a confirmed transaction carrying a DRep certificate for this credential;
 *  2. a note of each DRep transaction it submitted (`OwnDRepSubmission`), because a transaction is
 *     stored WITHOUT its body for up to ten minutes after it confirms (the backend writes the CBOR
 *     later, `healMissingTxCbor`), and such a row shows no certificate at all. The note says what
 *     that transaction did; it counts only once the wallet's history holds the transaction as
 *     confirmed, so a transaction that never lands proves nothing.
 *
 * The newest of those decides, and the directory decides only when the wallet holds neither. What
 * this cannot see is a certificate signed with the same key from another wallet that never touched
 * this wallet's addresses; the chain refuses an act that contradicts it, so the cost is a failed
 * submit, never a wrong signature.
 *
 * Pure and total: nothing fetches, nothing throws.
 */
import { isRegisteredDRep } from '@/modules/governance/views/becomeDRep.state';

export type OwnDRepAct = 'register' | 'update' | 'retire';

/** A DRep transaction this wallet submitted. Public facts only: an id, what it did, when. */
export interface OwnDRepSubmission {
  txId: string;
  act: OwnDRepAct;
  /** `Date.now()` at the submit. */
  at: number;
  /** blake2b-256 of the document the certificate anchors, lower case, when it anchors one. */
  anchorHash?: string;
}

export interface OwnDRepHistory {
  state: 'registered' | 'retired';
  /** The transaction that decided it. */
  txId: string;
  /** Hash of the anchor now published, lower case. Null: none, or not known from what is stored. */
  anchorHash: string | null;
}

/** The SDK's certificate type names and its key-hash credential type, as stored JSON carries them. */
const ACT_BY_TYPE: Record<string, OwnDRepAct> = {
  RegisterDelegateRepresentativeCertificate: 'register',
  UpdateDelegateRepresentativeCertificate: 'update',
  UnregisterDelegateRepresentativeCertificate: 'retire',
};
const KEY_HASH_CREDENTIAL = 0;

interface StoredRow {
  id?: unknown;
  tx_hash?: unknown;
  pending?: unknown;
  isValid?: unknown;
  block_height?: unknown;
  tx_timestamp?: unknown;
  body?: { certificates?: unknown } | null;
}

interface Event {
  height: number;
  time: number;
  order: number;
  act: OwnDRepAct;
  txId: string;
  anchorHash: string | null;
}

const lower = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase() : '');
const numberOf = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** The acts a stored transaction performs on this credential, in certificate order. Empty for a row without a body. */
function ownActs(row: StoredRow, credential: string): { act: OwnDRepAct; anchorHash: string | null }[] {
  const certificates = row.body && Array.isArray(row.body.certificates) ? row.body.certificates : [];
  const acts: { act: OwnDRepAct; anchorHash: string | null }[] = [];
  for (const entry of certificates) {
    if (!entry || typeof entry !== 'object') continue;
    const certificate = entry as { __typename?: unknown; dRepCredential?: { type?: unknown; hash?: unknown } | null; anchor?: { dataHash?: unknown } | null };
    const act = ACT_BY_TYPE[String(certificate.__typename)];
    if (!act) continue;
    if (Number(certificate.dRepCredential?.type) !== KEY_HASH_CREDENTIAL || lower(certificate.dRepCredential?.hash) !== credential) continue;
    acts.push({ act, anchorHash: act === 'retire' ? null : lower(certificate.anchor?.dataHash) || null });
  }
  return acts;
}

/**
 * What the wallet's own confirmed transactions say about its DRep, or null when they say nothing.
 *
 * `transactions` is `walletStore.transactions`; a pending row is never evidence. A row whose body
 * is stored speaks for itself. A row without one speaks through `submissions`, by transaction id.
 */
export function ownDRepFromHistory(
  transactions: readonly unknown[] | null | undefined,
  credentialHex: string | null | undefined,
  submissions: readonly OwnDRepSubmission[] = [],
): OwnDRepHistory | null {
  const credential = lower(credentialHex);
  if (!credential) return null;
  const noted = new Map(submissions.map((submission) => [lower(submission.txId), submission]));

  const events: Event[] = [];
  for (const entry of transactions ?? []) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as StoredRow;
    // Pending proves nothing yet, and a transaction marked invalid applied no certificate.
    if (row.pending || row.isValid === false) continue;
    const txId = lower(row.id) || lower(row.tx_hash);
    const position = { height: numberOf(row.block_height), time: numberOf(row.tx_timestamp), txId };
    const acts = ownActs(row, credential);
    if (acts.length > 0) {
      acts.forEach((act, order) => events.push({ ...position, order, ...act }));
      continue;
    }
    // No body stored (yet): the wallet's own note of what it submitted under this id.
    const submission = row.body ? undefined : noted.get(txId);
    if (submission) events.push({ ...position, order: 0, act: submission.act, anchorHash: submission.act === 'retire' ? null : lower(submission.anchorHash) || null });
  }
  if (events.length === 0) return null;

  events.sort((a, b) => a.height - b.height || a.time - b.time || a.order - b.order);
  const last = events[events.length - 1];
  return {
    state: last.act === 'retire' ? 'retired' : 'registered',
    txId: last.txId,
    anchorHash: last.anchorHash,
  };
}

/** Whether the wallet's history holds this transaction as confirmed, with or without its body. */
export function isConfirmedInHistory(transactions: readonly unknown[] | null | undefined, txId: string | null | undefined): boolean {
  const wanted = lower(txId);
  if (!wanted) return false;
  return (transactions ?? []).some((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const row = entry as StoredRow;
    return !row.pending && (lower(row.id) === wanted || lower(row.tx_hash) === wanted);
  });
}

export interface OwnDRepStanding {
  /** Null: nothing says either way yet (no evidence of the wallet's own, and no directory answer). */
  registered: boolean | null;
  source: 'history' | 'directory' | 'none';
  /**
   * The directory has not caught up with the wallet's own evidence: it still shows the state, or the
   * profile, from before the newest certificate. What it says about this DRep is then out of date.
   */
  directoryBehind: boolean;
}

/** The anchor hash a directory row carries, lower case, or '' when it carries none. */
function directoryAnchorHash(record: unknown): string {
  if (!record || typeof record !== 'object') return '';
  const row = record as { hash?: unknown; metadata?: { meta_hash?: unknown } | null };
  return lower(row.hash) || lower(row.metadata?.meta_hash);
}

/**
 * Registered or not, and who says so. `directory.loaded` is false until a lookup has answered (a
 * failed lookup is not an answer); `directory.record` is the row, or null for "no such DRep".
 */
export function ownDRepStanding(
  history: OwnDRepHistory | null,
  directory: { loaded: boolean; record: unknown },
): OwnDRepStanding {
  const listed = directory.loaded && isRegisteredDRep(directory.record as never);
  if (!history) {
    return { registered: directory.loaded ? listed : null, source: directory.loaded ? 'directory' : 'none', directoryBehind: false };
  }
  if (history.state === 'retired') {
    return { registered: false, source: 'history', directoryBehind: listed };
  }
  const staleProfile = listed && history.anchorHash !== null && directoryAnchorHash(directory.record) !== history.anchorHash;
  return { registered: true, source: 'history', directoryBehind: directory.loaded && (!listed || staleProfile) };
}

// ---------------------------------------------------------------------------
// The wallet's notes of its own DRep transactions
// ---------------------------------------------------------------------------

/** How long a note is kept. The stored row gains its body within minutes; this only bounds the list. */
export const SUBMISSION_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SUBMISSIONS = 8;

/** The notes still worth keeping, newest last, with `added` in place of any older note of the same transaction. */
export function withSubmission(
  existing: readonly OwnDRepSubmission[],
  added: OwnDRepSubmission | null,
  now: number,
): OwnDRepSubmission[] {
  const kept = existing.filter((note) => now - note.at < SUBMISSION_KEPT_MS && (!added || lower(note.txId) !== lower(added.txId)));
  return (added ? [...kept, added] : kept).slice(-MAX_SUBMISSIONS);
}

/** Notes as read back from storage: anything that is not one is dropped. */
export function readSubmissions(raw: unknown): OwnDRepSubmission[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const note = entry as Partial<OwnDRepSubmission>;
    const txId = lower(note.txId);
    if (!/^[0-9a-f]{64}$/.test(txId) || typeof note.at !== 'number' || !Number.isFinite(note.at)) return [];
    if (note.act !== 'register' && note.act !== 'update' && note.act !== 'retire') return [];
    const anchorHash = lower(note.anchorHash);
    return [{ txId, act: note.act, at: note.at, ...(/^[0-9a-f]{64}$/.test(anchorHash) ? { anchorHash } : {}) }];
  }).slice(-MAX_SUBMISSIONS);
}

// ---------------------------------------------------------------------------
// Looking at the directory again, without a fixed interval
// ---------------------------------------------------------------------------

/**
 * When to look again while something is unresolved: sooner at first, then rarely, then not at all.
 * About two hours in total, which is most of the directory's refresh; after that the next look is
 * the next time the page is shown.
 */
export const RECHECK_DELAYS_MS: readonly number[] = [30_000, 60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000, 3_600_000];
