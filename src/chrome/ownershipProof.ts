import { OWNERSHIP_ENABLED, NATIVE_OWNERSHIP_ENABLED } from '@/chains/cardano/ownership/buildFlags';
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import { watch } from 'vue';
import type { Wallet } from '@/models/types';
import { deriveSigningAccountKey, resolveAccountIndex, secretsWallet, secretsWalletId } from '@/shared/utils/walletAccount';
import { OWNERSHIP_PORT, type OwnershipError, type OwnershipReply, type OwnershipRequest, type OwnershipStage } from '@/chains/cardano/ownership/protocol';
import { isOwnExtensionPageSender, type OwnExtension } from './senderTrust';
import { UnlockThrottledError, withUnlockThrottle } from './unlockGuards';
import { isOwnershipWallet } from './ownershipProofEligibility';

type Account = Pick<Wallet, 'id' | 'type' | 'chain' | 'network' | 'accountIndex' | 'publicKey' | 'encryptionMethod'> & { secretsWalletId?: number };

export interface OwnershipProofDeps {
  own: OwnExtension;
  booted(): Promise<void>;
  store: { isLocked: boolean; loggedWallet?: Account | null };
  current(): Account | null;
  wallets(): Promise<Record<number, Wallet>>;
  enabled(walletId: number): Promise<boolean>;
  watchEnabled(walletId: number, callback: (enabled: boolean) => void): () => void;
  secondFactor(groupId: number, code: string | undefined, password?: string): Promise<boolean>;
  decryptRootKey(blob: string, password: string): Uint8Array;
  prove(input: {
    method?: OwnershipRequest['method'];
    pairing?: string;
    relayPort?: chrome.runtime.Port;
    root: Uint8Array;
    account: number;
    credential: string;
    signal: AbortSignal;
    onProgress(stage: OwnershipStage, fraction: number): void;
  }): Promise<void>;
}

class Refusal extends Error {
  constructor(readonly code: OwnershipError) { super(code); }
}

/** A tab displaying our dashboard, never an injected script, extension iframe, panel or worker. */
function isDashboard(sender: chrome.runtime.MessageSender | undefined, own: OwnExtension): boolean {
  return isOwnExtensionPageSender(sender, own) && sender.frameId === 0
    && Number.isInteger(sender.tab?.id) && sender.tab.id >= 0
    && (!sender.documentLifecycle || sender.documentLifecycle === 'active')
    && (sender.origin === undefined || sender.origin + '/' === own.root)
    && sender.url?.split(/[?#]/, 1)[0] === own.root + 'index.html';
}

function isRequest(input: unknown): input is OwnershipRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const request = input as Partial<OwnershipRequest>;
  const prf = request.passKeyPrf;
  if (prf !== undefined) {
    if (!Array.isArray(prf) || prf.length !== 32) return false;
    for (const byte of prf) if (!Number.isInteger(byte) || byte < 0 || byte > 255) return false;
  }
  const native = request.method === 'cpu' || request.method === 'cuda';
  return Object.keys(input).every((key) => ['type', 'walletId', 'password', 'code', 'passKeyPrf', 'method', 'pairing'].includes(key))
    && (request.method === undefined || ['browser', 'cpu', 'cuda'].includes(request.method))
    // A native proof names the one pairing the user consented to; no other request names one.
    && (native ? typeof request.pairing === 'string' && /^[0-9a-f]{32}$/.test(request.pairing) : request.pairing === undefined)
    && request.type === 'prove' && Number.isSafeInteger(request.walletId) && request.walletId > 0
    && ((prf !== undefined && request.password === undefined)
      || (typeof request.password === 'string' && request.password.length > 0 && request.password.length <= 4096))
    && (request.code === undefined || (typeof request.code === 'string' && /^\d{6}$/.test(request.code)));
}

function clearRequest(input: unknown): void {
  if (!input || typeof input !== 'object') return;
  const request = input as Partial<OwnershipRequest>;
  if (Array.isArray(request.passKeyPrf)) request.passKeyPrf.fill(0);
  if ('password' in request) request.password = '';
  delete request.code;
}

/** Derive the only permitted credential (the account's first external payment key).
 * Check both stored xpubs, so a child account can never use a different group's secret. */
function paymentCredential(root: Uint8Array, group: Wallet, account: Wallet): string {
  const master = Bip32PrivateKey.fromBytes(root);
  if (group.id !== account.id) deriveSigningAccountKey(master, 0, group.publicKey).bytes().fill(0);
  const key = deriveSigningAccountKey(master, resolveAccountIndex(account), account.publicKey);
  try {
    return key.toPublic().derive([0, 0]).toRawKey().hash().hex();
  } finally {
    key.bytes().fill(0);
  }
}

function sameAccount(active: Account | null | undefined, account: Wallet, group: Wallet): boolean {
  return isOwnershipWallet(active) && active.id === account.id && active.network === account.network
    && active.publicKey === account.publicKey && resolveAccountIndex(active) === resolveAccountIndex(account)
    && secretsWalletId(active) === group.id && (active.encryptionMethod ?? 'password') === (group.encryptionMethod ?? 'password');
}

async function proveForAccount(
  deps: OwnershipProofDeps, request: OwnershipRequest, controller: AbortController, send: (reply: OwnershipReply) => void,
  port: chrome.runtime.Port,
): Promise<void> {
  const { walletId } = request;
  const { signal } = controller;
  const { store } = deps;
  let root: Uint8Array | undefined;
  let prf: Uint8Array<ArrayBuffer> | undefined;
  const clearCredentials = () => {
    clearRequest(request);
    prf?.fill(0);
  };
  const wipe = () => {
    clearCredentials();
    root?.fill(0);
  };
  signal.addEventListener('abort', wipe, { once: true });
  let stopSession: () => void;
  let stopEnabled: () => void;
  const check = () => {
    if (signal.aborted) throw new Refusal('cancelled');
    const active = deps.current();
    if (store.isLocked !== false || !store.loggedWallet || !active) throw new Refusal('locked');
    if (store.loggedWallet.id !== walletId || active.id !== walletId) throw new Refusal('changed');
  };
  try {
    await deps.booted();
    check();
    // A lock and immediate unlock, or A -> B -> A, must cancel the original request.
    stopSession = watch([
      () => store.isLocked, () => store.loggedWallet?.id, () => store.loggedWallet?.chain,
      () => store.loggedWallet?.network, () => store.loggedWallet?.publicKey, () => store.loggedWallet?.accountIndex,
      () => store.loggedWallet?.type, () => store.loggedWallet?.encryptionMethod, () => store.loggedWallet?.secretsWalletId,
    ], () => controller.abort(), { flush: 'sync' });
    if (!(await deps.enabled(walletId))) throw new Refusal('disabled');
    check();
    stopEnabled = deps.watchEnabled(walletId, (enabled) => { if (!enabled) controller.abort(); });
    const wallets = await deps.wallets();
    const account = wallets[walletId];
    if (!isOwnershipWallet(account) || account.id !== walletId) throw new Refusal('unsupported');
    const group = secretsWallet(account, wallets);
    const usePassKey = group.encryptionMethod === 'prf';
    if (!isOwnershipWallet(group) || group.parentWalletId != null
      || (account.encryptionMethod !== undefined && account.encryptionMethod !== (group.encryptionMethod ?? 'password'))
      || usePassKey !== (request.passKeyPrf !== undefined)
      || (usePassKey ? !group.prfEncryptedPrivateKey || !group.webAuthnCredentialId : !group.encryptedPrivateKey)
      || resolveAccountIndex(group) !== 0 || (account.id !== group.id && resolveAccountIndex(account) === 0)) {
      throw new Refusal('unsupported');
    }
    const checkAccount = () => {
      check();
      if (!sameAccount(store.loggedWallet, account, group) || !sameAccount(deps.current(), account, group)) {
        throw new Refusal('changed');
      }
    };
    await ready();
    checkAccount();
    // Count all factors together under the group's existing back-off.
    // No authentication exception, prover message or secret is ever forwarded to a page.
    await withUnlockThrottle(group.id, async () => {
      checkAccount();
      const authorized = await deps.secondFactor(group.id, request.code, request.password).catch(() => false);
      if (!authorized) throw new Refusal('unauthorized');
      checkAccount();
      try {
        if (usePassKey) {
          // WebAuthn runs in the dashboard. Only opening this group's own sealed
          // root authenticates its result. Never accept an unlocked root from it.
          const { decryptPrivateKeyWithPrf, verifySpendingPassword } = await import('@/shared/utils/webauthn-prf');
          checkAccount();
          if (group.prfSpendingPassword && (!request.password ||
            !await verifySpendingPassword(request.password, group.prfSpendingPassword))) throw new Refusal('unauthorized');
          checkAccount();
          prf = Uint8Array.from(request.passKeyPrf!);
          request.passKeyPrf!.fill(0);
          root = await decryptPrivateKeyWithPrf(group.prfEncryptedPrivateKey!, group.webAuthnCredentialId!, String(group.id), prf.buffer);
          checkAccount();
        } else {
          root = deps.decryptRootKey(group.encryptedPrivateKey, request.password);
        }
      } catch (error) {
        root?.fill(0);
        if (error instanceof Refusal) throw error;
        throw new Refusal('unauthorized');
      } finally {
        clearCredentials();
      }
    }, { rejected: () => false, rejection: (e) => e instanceof Refusal && e.code === 'unauthorized' });
    checkAccount();
    const credential = paymentCredential(root, group, account);
    if (!/^[0-9a-f]{56}$/.test(credential)) throw new Refusal('failed');
    if (!(await deps.enabled(walletId))) throw new Refusal('disabled');
    checkAccount();
    try {
      await deps.prove({
        ...(request.method && { method: request.method }),
        ...((request.method === 'cpu' || request.method === 'cuda') && { relayPort: port, pairing: request.pairing }),
        root, account: resolveAccountIndex(account), credential, signal,
        onProgress(stage, fraction) {
          if (signal.aborted || !['init', 'preflight', 'prove', 'verified', 'native', 'verify'].includes(stage)
            || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) return;
          send({ type: 'progress', stage, fraction });
        },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : error;
      if (reason === 'busy' || reason === 'timeout' || reason === 'unavailable') throw new Refusal(reason);
      if (request.method === 'cpu' || request.method === 'cuda') {
        const code = error instanceof Error ? error.message : '';
        throw new Refusal(code === 'nativeUnavailable' || code === 'nativeChanged' || code === 'nativeUncertain' ? code : 'nativeFailed');
      }
      throw new Refusal('failed');
    } finally {
      wipe();
    }
    if (!(await deps.enabled(walletId))) throw new Refusal('disabled');
    checkAccount();
    // The runner verifies locally. Only the credential derived here can leave this port.
    send({ type: 'result', ok: true, credential });
  } finally {
    wipe();
    signal.removeEventListener('abort', wipe);
    stopSession?.();
    stopEnabled?.();
  }
}

/** One request per dashboard port, one job per worker. Never register a dApp/options method. */
export function createOwnershipProofPort(deps: OwnershipProofDeps) {
  let busy = false;
  return (port: chrome.runtime.Port): void => {
    if (port.name !== OWNERSHIP_PORT) return;
    if (!isDashboard(port.sender, deps.own)) {
      port.disconnect();
      return;
    }
    const controller = new AbortController();
    let connected = true;
    const disconnect = () => {
      connected = false;
      controller.abort();
    };
    const send = (reply: OwnershipReply) => {
      if (!connected) return;
      try { port.postMessage(reply); } catch { disconnect(); }
    };
    port.onDisconnect.addListener(disconnect);
    const receive = (input: unknown) => {
      port.onMessage.removeListener(receive);
      if (!connected) return clearRequest(input);
      const valid = isRequest(input);
      if (!valid || busy) {
        clearRequest(input);
        return send({ type: 'result', ok: false, error: valid ? 'busy' : 'invalid' });
      }
      if (!OWNERSHIP_ENABLED || (!NATIVE_OWNERSHIP_ENABLED && (input.method === 'cpu' || input.method === 'cuda'))) {
        clearRequest(input);
        return send({ type: 'result', ok: false, error: 'disabled' });
      }
      busy = true;
      void proveForAccount(deps, input, controller, send, port).catch((error: unknown) => {
        if (controller.signal.aborted) return send({ type: 'result', ok: false, error: 'cancelled' });
        if (error instanceof UnlockThrottledError) {
          return send({ type: 'result', ok: false, error: 'throttled', retryAfterMs: error.retryAfterMs });
        }
        send({ type: 'result', ok: false, error: error instanceof Refusal ? error.code : 'failed' });
      }).finally(() => { busy = false; });
    };
    port.onMessage.addListener(receive);
  };
}
