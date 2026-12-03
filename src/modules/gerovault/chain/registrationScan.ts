/**
 * The key hashes of every CIP-0146 registration on a network: what a new vault's index is checked
 * against, so it never takes keys another wallet of the same recovery phrase already put into a
 * vault (`onChainIndexes.ts`).
 *
 * How it reads:
 * 1. Nexus's `GET /api/metadata/txs/labels/1854/cbor`, oldest first, one page of 100 at a time,
 *    gives the id of every transaction with label 1854 metadata.
 * 2. Each new transaction's CBOR comes from Nexus's `POST /api/transactions/cbor`, and from
 *    gero-backend's copy for any Nexus does not return. A CBOR counts only when its body hashes to
 *    the id asked for (`transactionKeyHashes`), whoever served it.
 * 3. The key hashes of the native scripts it carries are kept.
 *
 * Nothing of this wallet goes to the server: the scan reads every registration of the network and
 * the wallet's own keys are matched on the device.
 *
 * Every read is whole or it fails (`RegistrationScanError`): a page that cannot be read, or a listed
 * transaction no source proves, ends the scan without an answer, and the caller refuses to choose
 * an index. A server that leaves rows out cannot be caught here, so this protects against a key
 * reused by mistake, not against a server that hides registrations.
 *
 * Progress is kept per network in the private store (public chain data only): the next scan starts
 * again at the last page it read, so after the first scan it is a couple of requests when nothing
 * is new. Losing that record costs one full scan, nothing else.
 *
 * Failures say whether trying again can help (`RegistrationScanErrorCode`): a read that failed or
 * ran out of time can, more registrations than Nexus pages through or a transaction this wallet
 * cannot decode cannot.
 */
import { Network } from '@/models/types';
import { RegistrationScanError, transactionKeyHashes, type VaultNetwork } from '@/shared/gerovault';
import { backendSource, type TxCborSource } from '@/shared/utils/provenInputs';
import { getPrivate, setPrivate } from '@/utils/privateStore';
import { createNexusReadClient } from './nexusReadClient';

/** CIP-0146's metadata label. */
export const REGISTRATION_LABEL = 1854;
/** Nexus's largest page of a label's rows, and of transaction CBOR per request. */
export const SCAN_PAGE_SIZE = 100;
/** Nexus's deepest page of a label (`@Max(1000)`). A network with more registrations fails closed. */
export const MAX_SCAN_PAGE = 1000;
/** Progress is written after this many pages, and when the scan ends either way. */
export const SAVE_EVERY_PAGES = 10;
/** How long the wallet's scan may take in all; what it read by then is kept for the next one. */
export const SCAN_BUDGET_MS = 90_000;

const TX_HASH = /^[0-9a-f]{64}$/;
const KEY_HASH = /^[0-9a-f]{56}$/;
const CACHE_PREFIX = 'gerovault.registrationScan.';

const WALLET_NETWORK: Readonly<Record<VaultNetwork, string>> = {
  mainnet: Network.MAINNET,
  preprod: Network.PREPROD,
  preview: Network.PREVIEW,
};

/** Nexus's network names (`toNexusNetwork`), kept here so the worker does not load the tx API. */
const NEXUS_NETWORK: Readonly<Record<VaultNetwork, string>> = {
  mainnet: 'cardano-mainnet',
  preprod: 'cardano-preprod',
  preview: 'cardano-preview',
};

export { RegistrationScanError, type RegistrationScanErrorCode } from '@/shared/gerovault';

/** What a scan has read so far on one network. */
export interface RegistrationScanProgress {
  readonly v: 1;
  /** Rows of the label as of the last page read, in Nexus's order. */
  readonly rows: number;
  /** Ids of the transactions already read. */
  readonly processed: readonly string[];
  /** The key hashes they name. */
  readonly keyHashes: readonly string[];
}

export interface RegistrationScanCache {
  get(network: VaultNetwork): Promise<unknown>;
  set(network: VaultNetwork, progress: RegistrationScanProgress): Promise<void>;
}

/** What the scan needs of an HTTP client: axios's `get` and `post`, answering `{ data }`. */
export interface RegistrationScanHttp {
  get(path: string, config: { readonly params: Readonly<Record<string, string | number>> }): Promise<{ readonly data: unknown }>;
  post(path: string, body: unknown, config: { readonly params: Readonly<Record<string, string | number>> }): Promise<{ readonly data: unknown }>;
}

export interface RegistrationScanDeps {
  /** The Nexus client (`createNexusReadClient`). */
  readonly http: RegistrationScanHttp;
  /** A second source for transactions Nexus does not return (gero-backend's). */
  readonly fallback?: TxCborSource;
  /** Where progress is kept between scans; none: every scan starts from the first page. */
  readonly cache?: RegistrationScanCache;
  /** How long the whole scan may take; none: no limit beyond each request's own. */
  readonly budgetMs?: number;
  readonly now?: () => number;
}

const EMPTY: RegistrationScanProgress = Object.freeze({ v: 1, rows: 0, processed: [], keyHashes: [] });

/** Stored progress as it was written, or a fresh start for anything else. */
function readProgress(value: unknown): RegistrationScanProgress {
  const p = value as Partial<RegistrationScanProgress> | undefined;
  if (!p || p.v !== 1 || !Number.isSafeInteger(p.rows) || (p.rows as number) < 0
    || !Array.isArray(p.processed) || !p.processed.every(h => typeof h === 'string' && TX_HASH.test(h))
    || !Array.isArray(p.keyHashes) || !p.keyHashes.every(h => typeof h === 'string' && KEY_HASH.test(h))) {
    return EMPTY;
  }
  return { v: 1, rows: p.rows as number, processed: [...p.processed], keyHashes: [...p.keyHashes] };
}

/** The transaction ids of one page of label rows. */
function pageTxHashes(rows: unknown): string[] {
  if (!Array.isArray(rows)) throw new RegistrationScanError('UNREADABLE', 'Nexus answered a label page with something other than a list');
  if (rows.length > SCAN_PAGE_SIZE) throw new RegistrationScanError('UNREADABLE', 'Nexus answered a longer page than asked for');
  return rows.map(row => {
    const txHash = (row as { txHash?: unknown } | null)?.txHash;
    if (typeof txHash !== 'string' || !TX_HASH.test(txHash.toLowerCase())) {
      throw new RegistrationScanError('UNREADABLE', 'Nexus answered a label page with a row it cannot read');
    }
    return txHash.toLowerCase();
  });
}

/** Nexus's transaction CBOR for `txHashes` (at most a page), as a source would answer. */
function nexusSource(http: Pick<RegistrationScanHttp, 'post'>, nexusNetwork: string): TxCborSource {
  return async txHashes => {
    const found = new Map<string, string>();
    if (txHashes.length === 0) return found;
    const { data } = await http.post('/api/transactions/cbor', txHashes, { params: { network: nexusNetwork } });
    if (!Array.isArray(data)) throw new Error('Nexus answered transaction CBOR with something other than a list');
    for (const row of data) {
      const r = row as { txHash?: unknown; cbor?: unknown } | null;
      if (typeof r?.txHash === 'string' && typeof r.cbor === 'string') found.set(r.txHash.toLowerCase(), r.cbor);
    }
    return found;
  };
}

/** The key hashes of `txHashes`, each proven from its own CBOR; throws when one cannot be. */
async function keyHashesOf(txHashes: readonly string[], sources: readonly TxCborSource[]): Promise<string[]> {
  const out = new Set<string>();
  // Served by some source as bytes this SDK cannot read: no later try reads them either.
  const undecodable = new Set<string>();
  let missing = [...txHashes];
  for (const source of sources) {
    if (missing.length === 0) break;
    let found: Map<string, string>;
    try {
      found = await source(missing);
    } catch {
      // The next source may have it; a transaction no source proves still fails the scan below.
      continue;
    }
    missing = missing.filter(txHash => {
      const cbor = found.get(txHash);
      const read = typeof cbor === 'string' ? transactionKeyHashes(cbor, txHash) : undefined;
      if (read?.ok === false && read.reason === 'undecodable') undecodable.add(txHash);
      if (!read?.ok) return true;
      for (const hash of read.keyHashes) out.add(hash);
      return false;
    });
  }
  if (missing.some(txHash => undecodable.has(txHash))) {
    throw new RegistrationScanError('UNDECODABLE', 'A registration transaction is not one this wallet can decode');
  }
  if (missing.length > 0) throw new RegistrationScanError('UNREADABLE', `${missing.length} registration transactions could not be read`);
  return [...out];
}

/**
 * Every key hash a label 1854 transaction on `network` names. Throws `RegistrationScanError`
 * rather than answer in part.
 */
export async function registeredKeyHashes(network: VaultNetwork, deps: RegistrationScanDeps): Promise<ReadonlySet<string>> {
  const nexusNetwork = Object.prototype.hasOwnProperty.call(NEXUS_NETWORK, network) ? NEXUS_NETWORK[network] : undefined;
  if (!nexusNetwork) throw new RegistrationScanError('UNREADABLE', 'A vault network is mainnet, preprod or preview');
  const now = deps.now ?? Date.now;
  const deadline = deps.budgetMs === undefined ? Infinity : now() + deps.budgetMs;
  const sources = [nexusSource(deps.http, nexusNetwork), ...(deps.fallback ? [deps.fallback] : [])];
  const progress = readProgress(await deps.cache?.get(network).catch(() => undefined));
  const processed = new Set(progress.processed);
  const keyHashes = new Set(progress.keyHashes);
  let rows = progress.rows;
  let unsaved = 0;

  const save = async () => {
    if (unsaved === 0) return;
    unsaved = 0;
    // A save that fails only costs reading again.
    await deps.cache?.set(network, { v: 1, rows, processed: [...processed], keyHashes: [...keyHashes] }).catch(() => undefined);
  };

  /** Reads one page and every transaction on it not read before; answers its rows and how many were new. */
  const readPage = async (page: number): Promise<{ count: number; fresh: number }> => {
    if (page > MAX_SCAN_PAGE) throw new RegistrationScanError('TOO_MANY', 'More registrations than Nexus pages through');
    if (now() > deadline) throw new RegistrationScanError('UNREADABLE', 'The registration scan took too long');
    let data: unknown;
    try {
      ({ data } = await deps.http.get(`/api/metadata/txs/labels/${REGISTRATION_LABEL}/cbor`, {
        params: { network: nexusNetwork, page, pageSize: SCAN_PAGE_SIZE },
      }));
    } catch (error) {
      throw new RegistrationScanError('UNREADABLE', 'A page of registrations could not be read', { cause: error });
    }
    const txHashes = pageTxHashes(data);
    const fresh = [...new Set(txHashes.filter(h => !processed.has(h)))];
    for (const hash of await keyHashesOf(fresh, sources)) keyHashes.add(hash);
    for (const h of fresh) processed.add(h);
    unsaved++;
    if (unsaved >= SAVE_EVERY_PAGES) await save();
    return { count: txHashes.length, fresh: fresh.length };
  };

  try {
    // Rows only ever join at the end, so after a rollback near the tip the rows nobody read sit
    // in one run up to the last page. The scan resumes at the page holding the last row it read,
    // and first walks back from there while the page before still holds a row it has not read: a
    // rollback may have moved the boundary to an earlier page.
    const resume = Math.max(1, Math.ceil(rows / SCAN_PAGE_SIZE));
    for (let page = resume - 1; page >= 1; page--) {
      if ((await readPage(page)).fresh === 0) break;
    }
    for (let page = resume; ; page++) {
      const { count } = await readPage(page);
      rows = (page - 1) * SCAN_PAGE_SIZE + count;
      if (count < SCAN_PAGE_SIZE) break;
    }
  } finally {
    await save();
  }
  return keyHashes;
}

/** Progress kept in the private store, one record per network. */
export const privateStoreScanCache: RegistrationScanCache = {
  get: network => getPrivate(`${CACHE_PREFIX}${network}`),
  set: (network, progress) => setPrivate(`${CACHE_PREFIX}${network}`, progress),
};

const inFlight = new Map<VaultNetwork, Promise<ReadonlySet<string>>>();

/**
 * The scan with the wallet's own sources (Nexus with the device token, gero-backend, the private
 * store) and `SCAN_BUDGET_MS`. Concurrent calls for one network share one scan.
 */
export function walletRegisteredKeyHashes(network: VaultNetwork): Promise<ReadonlySet<string>> {
  const running = inFlight.get(network);
  if (running) return running;
  const scan = registeredKeyHashes(network, {
    http: createNexusReadClient(),
    fallback: backendSource(WALLET_NETWORK[network]),
    cache: privateStoreScanCache,
    budgetMs: SCAN_BUDGET_MS,
  }).finally(() => inFlight.delete(network));
  inFlight.set(network, scan);
  return scan;
}
