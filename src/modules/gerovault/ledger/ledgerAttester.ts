/**
 * Page side of a vault key held on a Ledger (GV-105): this page's port to the worker, which the
 * worker asks to have the device sign an attestation (`services/vaultInvites/ledgerAttesters.ts`),
 * and the Ledger credential of an invitation request.
 *
 * The page signs only what the worker asks, with the vault payment key of the index the worker
 * names (or its DRep key, for a DRep key announcement only), and relays the device's answer
 * unchanged: the worker computed the digest and verifies the signature. While the device waits for
 * the owner, `ledgerPrompt` holds what it shows (the path and the digest in hex), so the screen can
 * show the same (`LedgerPromptSheet.vue`).
 */
import type { Wallet } from '@/models/types';
import { Blockchain } from '@/models/types';
import { isSameWalletKey } from '@/db/walletIdentity';
import { accountXpub, cardanoAccountPath } from '@/shared/utils/walletAccount';
import { ROLE, multisigAccountPublicKey, type MultisigAccountPublicKey } from '@/shared/gerovault';
import { formatVaultKeyPath } from '@/shared/gerovault/paths';
import { LEDGER_ATTEST_KIND_KEYS } from './messages';
import { ledgerPrompt } from './ledgerPrompt';
import { exportVaultAccountKeys, ledgerVaultFailure, signVaultDigest, withLedgerVaultDevice, type LedgerVaultAccountKeys } from './ledgerVaultDevice';
import {
  ATTESTER_ID,
  LEDGER_ATTEST_PORT,
  LedgerVaultError,
  ledgerDRepPossessionPath,
  type LedgerAttesterReply,
  type LedgerAttesterRequest,
  type LedgerDigestSigner,
  type LedgerSignedDigest,
} from './ledgerVaultRules';

export { ledgerPrompt, type LedgerPrompt } from './ledgerPrompt';

/** How often the page tells the worker it is still waiting on the device. */
const BUSY_MS = 10_000;
/** How long the worker has to name a new port. */
const HELLO_TIMEOUT_MS = 5_000;

/** The part of `chrome.runtime.Port` the attester uses. */
export interface PagePort {
  postMessage(message: LedgerAttesterReply): void;
  readonly onMessage: { addListener(listener: (message: unknown) => void): void };
  readonly onDisconnect: { addListener(listener: () => void): void };
}

/** One attestation the worker asks for. */
export type AttestRequest = Extract<LedgerAttesterRequest, { type: 'attest' }>;

export interface LedgerAttesterDeps {
  connect(): PagePort;
  /**
   * Has the device sign `request.digest` with the vault payment key at `request.index` (or a
   * Ledger's DRep key there, `request.signer === 'drep'`), showing the owner what it shows
   * meanwhile, and answers in the device's own form (`ledgerVaultRules.ts`). Throws; the page
   * relays the failure's code.
   */
  sign(request: AttestRequest): Promise<LedgerAttesterSigned>;
  /** A failure's code for the worker. */
  failure?(error: unknown): Extract<LedgerAttesterReply, { ok: false }>['code'];
}

type LedgerAttesterSigned = Extract<LedgerAttesterReply, { ok: true }>['signed'];

const HARDENED = 0x80000000;
/** `m/1854'/1815'/0'/3/i` from BIP32 numbers. */
const formatPath = (path: readonly number[]): string => ['m', ...path.map(n => (n >= HARDENED ? `${n - HARDENED}'` : String(n)))].join('/');

/** The Ledger's attestation: the sheet shows the path and the digest while the device waits. */
export async function signOnLedger(
  request: AttestRequest,
  sign: (index: number, digest: string, signer: LedgerDigestSigner) => Promise<LedgerSignedDigest> = (index, digest, signer) => withLedgerVaultDevice(device => signVaultDigest(device, index, digest, signer)),
): Promise<LedgerSignedDigest> {
  const signer: LedgerDigestSigner = request.signer === 'drep' ? 'drep' : 'payment';
  ledgerPrompt.current = {
    step: 'attest',
    kind: request.kind,
    signer,
    index: request.index,
    path: signer === 'drep' ? formatPath(ledgerDRepPossessionPath(request.index)) : formatVaultKeyPath(ROLE.PAYMENT, request.index),
    digest: request.digest,
  };
  try {
    return await sign(request.index, request.digest, signer);
  } finally {
    ledgerPrompt.current = null;
  }
}

const defaultDeps: LedgerAttesterDeps = {
  connect: () => chrome.runtime.connect({ name: LEDGER_ATTEST_PORT }) as unknown as PagePort,
  sign: request => signOnLedger(request),
};

const NETWORKS: readonly string[] = ['mainnet', 'preprod', 'preview'];

function isAttestRequest(value: unknown): value is AttestRequest {
  const v = value as Record<string, unknown> | null;
  return !!v && v['type'] === 'attest' && typeof v['reqId'] === 'number'
    && typeof v['index'] === 'number' && Number.isInteger(v['index']) && (v['index'] as number) >= 0
    && typeof v['digest'] === 'string' && /^[0-9a-f]{64}$/.test(v['digest'] as string)
    && typeof v['network'] === 'string' && NETWORKS.includes(v['network'] as string)
    && typeof v['kind'] === 'string' && Object.prototype.hasOwnProperty.call(LEDGER_ATTEST_KIND_KEYS, v['kind'] as string);
}

/** The DRep key signs nothing but a DRep key announcement's digest; any other signer is refused. */
const signerAllowed = (request: AttestRequest): boolean =>
  request.signer === undefined || (request.signer === 'drep' && request.kind === 'drepKey');

/**
 * One page's attester: a port opened on first use and kept while the page lives. The Ledger's by
 * default; a Keystone page makes its own with its device step (`keystone/keystoneAttester.ts`).
 */
export function createLedgerAttester(deps: LedgerAttesterDeps = defaultDeps) {
  let connection: { port: PagePort; id: Promise<string> } | null = null;
  let queue: Promise<void> = Promise.resolve();

  async function answer(port: PagePort, request: AttestRequest): Promise<void> {
    const reply = (message: LedgerAttesterReply) => {
      try { port.postMessage(message); } catch { /* the worker went away */ }
    };
    // Answered at once, nothing asked of the device, so the worker never waits out its timeout.
    if (!signerAllowed(request)) {
      reply({ type: 'result', reqId: request.reqId, ok: false, code: 'LEDGER_UNSIGNABLE' });
      return;
    }
    let busy: ReturnType<typeof setInterval> | undefined;
    try {
      // The device step (`signOnLedger`, the Keystone's or the Trezor's own) shows the owner what it signs.
      busy = setInterval(() => reply({ type: 'busy', reqId: request.reqId }), BUSY_MS);
      const signed = await deps.sign(request);
      reply({ type: 'result', reqId: request.reqId, ok: true, signed });
    } catch (error) {
      reply({ type: 'result', reqId: request.reqId, ok: false, code: deps.failure ? deps.failure(error) : ledgerVaultFailure(error).code });
    } finally {
      clearInterval(busy);
    }
  }

  function open(): { port: PagePort; id: Promise<string> } {
    const port = deps.connect();
    let named: (id: string) => void = () => undefined;
    let failed: (error: Error) => void = () => undefined;
    const id = new Promise<string>((resolve, reject) => {
      named = resolve;
      failed = reject;
    });
    const timer = setTimeout(() => failed(new LedgerVaultError('LEDGER_UNREACHABLE')), HELLO_TIMEOUT_MS);
    port.onMessage.addListener((message: unknown) => {
      const m = message as { type?: unknown; attesterId?: unknown } | null;
      if (m?.type === 'hello' && typeof m.attesterId === 'string' && ATTESTER_ID.test(m.attesterId)) {
        clearTimeout(timer);
        named(m.attesterId);
      } else if (isAttestRequest(message)) {
        // One device, one request at a time; a request that fails never stops the ones after it.
        queue = queue.then(() => answer(port, message)).catch(() => undefined);
      }
    });
    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      failed(new LedgerVaultError('LEDGER_UNREACHABLE'));
      if (connection?.port === port) connection = null;
    });
    return { port, id };
  }

  return {
    /** This page's attester id, connecting on first use. Throws `LedgerVaultError`. */
    async id(): Promise<string> {
      connection ??= open();
      const current = connection;
      try {
        return await current.id;
      } catch (error) {
        if (connection === current) connection = null;
        throw error;
      }
    },
  };
}

/** The page's one attester. */
export const ledgerAttester = createLedgerAttester();

/**
 * The wallet's two account keys from its Ledger, after checking the device holds this wallet:
 * its CIP-1852 account #0 key must be the one stored. Throws `LedgerVaultError`.
 */
export async function exportOwnLedgerKeys(
  wallet: Pick<Wallet, 'publicKey'>,
  exportKeys: () => Promise<LedgerVaultAccountKeys> = () => withLedgerVaultDevice(exportVaultAccountKeys),
): Promise<LedgerVaultAccountKeys> {
  ledgerPrompt.current = { step: 'export' };
  let keys: LedgerVaultAccountKeys;
  try {
    keys = await exportKeys();
  } finally {
    ledgerPrompt.current = null;
  }
  assertOwnLedger(wallet, keys);
  return keys;
}

/** Refuses keys from a Ledger that does not hold `wallet`: its account #0 key must be the stored one. */
export function assertOwnLedger(wallet: Pick<Wallet, 'publicKey'>, keys: Pick<LedgerVaultAccountKeys, 'cardanoAccountKey'>): void {
  let own: string;
  try {
    own = accountXpub(keys.cardanoAccountKey.slice(0, 64), keys.cardanoAccountKey.slice(64), cardanoAccountPath(0)).publicKey;
  } catch {
    throw new LedgerVaultError('LEDGER_WRONG_DEVICE');
  }
  if (!isSameWalletKey(Blockchain.CARDANO, own, wallet.publicKey)) throw new LedgerVaultError('LEDGER_WRONG_DEVICE');
}

/** The Ledger wallet's CIP-1854 account key, from the device (Create vault's own keys, recovery). */
export async function ledgerMultisigAccountKey(wallet: Pick<Wallet, 'publicKey'>): Promise<MultisigAccountPublicKey> {
  return multisigAccountPublicKey((await exportOwnLedgerKeys(wallet)).multisigAccountKey);
}

/** The Ledger credential of one invitation request: the account keys and this page's attester. */
export async function ledgerKeyAuth(wallet: Pick<Wallet, 'publicKey'>): Promise<{ cardanoAccountKey: string; multisigAccountKey: string; attesterId: string }> {
  // The device first: Chrome shows its USB picker only shortly after the click that started this.
  const keys = await exportOwnLedgerKeys(wallet);
  const attesterId = await ledgerAttester.id();
  return { cardanoAccountKey: keys.cardanoAccountKey, multisigAccountKey: keys.multisigAccountKey, attesterId };
}
