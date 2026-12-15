/**
 * The worker's side of a vault key held on a Ledger (GV-105), a Keystone (GV-108) or a Trezor
 * (GV-107): the pages that can reach the device.
 *
 * A Ledger is reached over WebUSB (the vault key steps use USB only), a Keystone through QR codes
 * and the camera, and a Trezor through Trezor Suite, which the page's Connect reaches: only a page
 * has them. A Trezor answers in the Ledger's own CIP-8 form; only its failure codes are its own. A
 * vault page that unlocks a
 * Ledger wallet's vault key opens a port (`LEDGER_ATTEST_PORT`); the worker names it with an id of
 * its own choosing and the page sends that id with its request. When the invitation service then
 * needs an attestation, the key material asks that port to have the device sign the digest, and
 * the answer is checked in the worker (`inviteKeys.ts`) before anything is sent.
 *
 * A port is taken only from this extension's own pages (`isOwnExtensionPageSender`): a content
 * script shares the extension id, never the URL. Even so, a port can only supply a signature, and
 * a signature that does not verify against the participant's credential is discarded.
 *
 * Background only.
 */
import { isOwnExtensionPageSender, type OwnExtension } from '@/chrome/senderTrust';
import {
  ATTESTER_ID,
  LEDGER_ATTEST_PORT,
  LedgerVaultError,
  isLedgerVaultErrorCode,
  readSignedDigest,
  type LedgerAttesterReply,
  type LedgerAttesterRequest,
  type LedgerDigestSigner,
  type LedgerSignedDigest,
} from '@/modules/gerovault/ledger/ledgerVaultRules';
import {
  KeystoneVaultError,
  isKeystoneVaultErrorCode,
  readKeystoneSignedTx,
  type KeystoneSignedTx,
} from '@/modules/gerovault/keystone/keystoneVaultRules';
import { TrezorVaultError, isTrezorVaultErrorCode } from '@/modules/gerovault/trezor/trezorVaultRules';
import type { AttestedDigest } from '@/shared/gerovault';

/**
 * How long one device signature may take. The owner compares 64 hex characters on the device; the
 * page's `busy` messages keep the worker awake meanwhile.
 */
export const LEDGER_ATTEST_TIMEOUT_MS = 5 * 60_000;

/** The part of `chrome.runtime.Port` this file uses. */
export interface AttesterPort {
  readonly name: string;
  readonly sender?: chrome.runtime.MessageSender;
  postMessage(message: LedgerAttesterRequest): void;
  disconnect(): void;
  readonly onMessage: { addListener(listener: (message: unknown) => void): void };
  readonly onDisconnect: { addListener(listener: () => void): void };
}

/** One page that can reach the wallet's device (a Ledger, or a Keystone through its QR codes). */
export interface LedgerAttester {
  /** Whether the page is still connected. */
  live(): boolean;
  /**
   * Has the device sign `subject.digest` with the vault payment key at `index`: a Ledger's CIP-8
   * signature or a Keystone's expired-transaction witness, as the page relayed it, shape-checked
   * only. With `signer: 'drep'` a Ledger signs with the DRep key there instead (a DRep key
   * announcement's possession proof). Throws `LedgerVaultError` or `KeystoneVaultError`.
   */
  attest(index: number, subject: AttestedDigest, signer?: LedgerDigestSigner): Promise<LedgerSignedDigest | KeystoneSignedTx>;
}

export interface LedgerAttesterRegistry {
  /** The `runtime.onConnect` hook: whether the port was this registry's to take (taken or refused). */
  accept(port: AttesterPort): boolean;
  /** The attester with this id, or null when there is none (never connected, or gone). */
  get(attesterId: unknown): LedgerAttester | null;
}

interface Pending {
  resolve(signed: LedgerSignedDigest | KeystoneSignedTx): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export function createLedgerAttesterRegistry(deps: {
  readonly own: () => OwnExtension;
  readonly random: (n: number) => Uint8Array;
  readonly timeoutMs?: number;
}): LedgerAttesterRegistry {
  const attesters = new Map<string, LedgerAttester>();
  const timeoutMs = deps.timeoutMs ?? LEDGER_ATTEST_TIMEOUT_MS;

  function connect(port: AttesterPort): void {
    const attesterId = Array.from(deps.random(16), b => b.toString(16).padStart(2, '0')).join('');
    const pending = new Map<number, Pending>();
    let connected = true;
    let nextId = 1;

    const settle = (reqId: number): Pending | undefined => {
      const entry = pending.get(reqId);
      if (!entry) return undefined;
      pending.delete(reqId);
      clearTimeout(entry.timer);
      return entry;
    };

    port.onMessage.addListener((message: unknown) => {
      const reply = message as LedgerAttesterReply | null;
      if (!reply || typeof reply !== 'object' || reply.type !== 'result' || typeof reply.reqId !== 'number') return;
      const entry = settle(reply.reqId);
      if (!entry) return;
      if (reply.ok === true) {
        const signed = readSignedDigest(reply.signed) ?? readKeystoneSignedTx(reply.signed);
        if (signed) entry.resolve(signed);
        else if ((reply.signed as { method?: unknown } | null)?.method === 'expiredTx') entry.reject(new KeystoneVaultError('KEYSTONE_BAD_SIGNATURE'));
        else entry.reject(new LedgerVaultError('LEDGER_BAD_SIGNATURE'));
      } else {
        const code = (reply as { code?: unknown }).code;
        entry.reject(isKeystoneVaultErrorCode(code) ? new KeystoneVaultError(code)
          : isTrezorVaultErrorCode(code) ? new TrezorVaultError(code)
            : new LedgerVaultError(isLedgerVaultErrorCode(code) ? code : 'LEDGER_UNREACHABLE'));
      }
    });
    port.onDisconnect.addListener(() => {
      connected = false;
      attesters.delete(attesterId);
      for (const reqId of [...pending.keys()]) settle(reqId)?.reject(new LedgerVaultError('LEDGER_UNREACHABLE'));
    });

    attesters.set(attesterId, {
      live: () => connected,
      attest(index, subject, signer = 'payment') {
        if (!connected) return Promise.reject(new LedgerVaultError('LEDGER_UNREACHABLE'));
        const reqId = nextId++;
        return new Promise<LedgerSignedDigest | KeystoneSignedTx>((resolve, reject) => {
          const timer = setTimeout(() => settle(reqId)?.reject(new LedgerVaultError('LEDGER_UNREACHABLE')), timeoutMs);
          pending.set(reqId, { resolve, reject, timer });
          try {
            port.postMessage({ type: 'attest', reqId, index, kind: subject.kind, digest: subject.digest, network: subject.network, ...(signer === 'drep' ? { signer } : {}) });
          } catch {
            settle(reqId)?.reject(new LedgerVaultError('LEDGER_UNREACHABLE'));
          }
        });
      },
    });
    port.postMessage({ type: 'hello', attesterId });
  }

  return {
    accept(port) {
      if (port.name !== LEDGER_ATTEST_PORT) return false;
      if (!isOwnExtensionPageSender(port.sender, deps.own())) {
        try { port.disconnect(); } catch { /* already gone */ }
        return true;
      }
      connect(port);
      return true;
    },
    get(attesterId) {
      if (typeof attesterId !== 'string' || !ATTESTER_ID.test(attesterId)) return null;
      const attester = attesters.get(attesterId);
      return attester?.live() ? attester : null;
    },
  };
}
