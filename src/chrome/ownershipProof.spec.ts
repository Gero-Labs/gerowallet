import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import { bech32 } from 'bech32';
import { Blockchain, Network, WalletType, type Wallet } from '@/models/types';
import { OWNERSHIP_PORT, type OwnershipReply } from '@/chains/cardano/ownership/protocol';
import { isOwnershipEnabled, onOwnershipEnabledChange, setOwnershipEnabled } from '@/chains/cardano/ownership/preference';
import { getDb, setWalletConfiguration } from '@/db/wallet-db';
import { decryptPrivateKey, SecretPurpose } from '@/shared/utils/crypto';
import { sealKeySecret, sealTextSecret } from '@/shared/utils/secretWriters';
import { generateTotpCode } from '@/shared/utils/security';
import * as passkey from '@/shared/utils/webauthn-prf';
import { createOwnershipProofPort, type OwnershipProofDeps } from './ownershipProof';
import { unlockThrottle, UNLOCK_FREE_ATTEMPTS, verifySecondFactor } from './unlockGuards';

const gates = vi.hoisted(() => ({ OWNERSHIP_ENABLED: true }));
vi.mock('@/chains/cardano/ownership/buildFlags', () => gates);

const own = { id: 'gero', root: 'chrome-extension://gero/' };
const dashboard = { id: own.id, frameId: 0, origin: 'chrome-extension://gero', url: own.root + 'index.html#/settings', tab: { id: 7 } };
const request = { type: 'prove', walletId: 2, password: 'test-only', code: '123456' };
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// Deterministic, synthetic test vectors. The expected payment hash uses private derivation.
const master = Bip32PrivateKey.fromBip39Entropy(Buffer.alloc(16, 7), '');
const account = (index: number) => master.derive([0x80000000 + 1852, 0x80000000 + 1815, 0x80000000 + index]);
const xpub = (index: number) => bech32.encode('xpub', bech32.toWords(account(index).toPublic().bytes()), 1023);
const hash = (index: number) => account(index).derive([0, 0]).toRawKey().toPublic().hash().hex();

beforeAll(async () => { await ready(); });
beforeEach(async () => {
  gates.OWNERSHIP_ENABLED = true;
  vi.stubGlobal('chrome', { storage: { session: {
    get: async () => ({}), set: async () => {}, remove: async () => {},
  } } });
  await unlockThrottle.recordSuccess(1);
});
afterEach(() => vi.unstubAllGlobals());

function setup(index = 3) {
  const group: Wallet = {
    id: 1, type: WalletType.Normal, name: 'Group', chain: Blockchain.CARDANO, network: Network.PREPROD,
    encryptedPrivateKey: 'encrypted', encryptionMethod: 'password', publicKey: xpub(0),
  };
  const selected: Wallet = index === 0 ? group : {
    id: 2, type: WalletType.Normal, name: 'Child', chain: Blockchain.CARDANO, network: Network.PREPROD,
    accountIndex: index, parentWalletId: 1, publicKey: xpub(index),
  };
  const store = reactive({ isLocked: false, loggedWallet: { ...selected, secretsWalletId: 1 } });
  const current = { ...store.loggedWallet };
  const decrypted: Uint8Array[] = [];
  let notify = (_enabled: boolean) => {};
  const stop = vi.fn();
  const deps: OwnershipProofDeps = {
    own, booted: async () => {}, store, current: () => current,
    wallets: async () => ({ 1: group, [selected.id]: selected }),
    enabled: vi.fn(async () => true),
    watchEnabled: vi.fn((_id, cb) => { notify = cb; return stop; }),
    secondFactor: vi.fn(async (_id, code) => code === request.code),
    decryptRootKey: vi.fn((blob, password) => {
      if (blob !== 'encrypted' || password !== request.password) throw new Error('private decryption error');
      const bytes = Uint8Array.from(master.bytes());
      decrypted.push(bytes);
      return bytes;
    }),
    prove: vi.fn(async () => {}),
  };
  const connect = createOwnershipProofPort(deps);
  function open(sender: object = dashboard, name = OWNERSHIP_PORT) {
    const replies: OwnershipReply[] = [];
    const messages = new Set<(message: unknown) => void>();
    const disconnects = new Set<() => void>();
    const disconnect = vi.fn(() => { for (const listener of disconnects) listener(); });
    const port = {
      name, sender, disconnect, postMessage: (reply: OwnershipReply) => replies.push(reply),
      onMessage: { addListener: (fn) => messages.add(fn), removeListener: (fn) => messages.delete(fn) },
      onDisconnect: { addListener: (fn) => disconnects.add(fn) },
    } as unknown as chrome.runtime.Port;
    connect(port);
    return {
      send: (input: unknown = { ...request, walletId: selected.id }) => { for (const listener of messages) listener(input); },
      replies, disconnect,
    };
  }
  return { deps, group, selected, store, current, decrypted, disable: () => notify(false), stop, open };
}

// A synthetic authenticator output. Exercise the real parent-id HKDF and AES-GCM
// envelope, including for a child whose stored record contains no credential.
const prfBytes = () => new Uint8Array(32).fill(19);

async function setupPassKey(index = 3) {
  const fixture = setup(index);
  const { group, selected, store, current, deps } = fixture;
  group.encryptionMethod = store.loggedWallet.encryptionMethod = current.encryptionMethod = 'prf';
  delete group.encryptedPrivateKey;
  group.webAuthnCredentialId = 'dGVzdC1jcmVkZW50aWFs';
  group.prfEncryptedPrivateKey = await passkey.encryptPrivateKeyWithPrf(
    master.bytes(), group.webAuthnCredentialId, String(group.id), prfBytes().buffer,
  );
  deps.secondFactor = vi.fn(async () => true);
  const input = () => ({ type: 'prove', walletId: selected.id, passKeyPrf: Array.from(prfBytes()) });
  return { ...fixture, input };
}

const PAIRING = '5a'.repeat(16);

describe('PassKey ownership authorization', () => {
  it.each(['browser', 'browser-cpu'] as const)('rejects a disabled %s build before opening the wallet', async method => {
    gates.OWNERSHIP_ENABLED = false;
    const { open, input, deps } = await setupPassKey();
    const message = { ...input(), method };
    deps.booted = vi.fn();
    const port = open();
    port.send(message);
    expect(port.replies).toEqual([{ type: 'result', ok: false, error: 'disabled' }]);
    expect(message.passKeyPrf.every(byte => !byte)).toBe(true);
    expect(deps.booted).not.toHaveBeenCalled();
    expect(deps.secondFactor).not.toHaveBeenCalled();
    expect(deps.prove).not.toHaveBeenCalled();
  });

  it.each([['browser', 'busy'], ['browser-cpu', 'busy'], ['browser', 'timeout'], ['browser-cpu', 'timeout']])(
    'reports %s %s without a fallback or a retry', async (method, reason) => {
      const { open, input, deps } = await setupPassKey();
      vi.mocked(deps.prove).mockRejectedValueOnce(new Error(reason));
      const port = open();
      port.send({ ...input(), method });
      await vi.waitFor(() => expect(port.replies).toEqual([{ type: 'result', ok: false, error: reason }]));
      expect(deps.prove).toHaveBeenCalledOnce();
      expect(vi.mocked(deps.prove).mock.calls[0][0].root.every(byte => !byte)).toBe(true);
    });

  it.each(['browser', 'browser-cpu'] as const)('uses the authenticated account in %s and reports only public progress', async method => {
    const { open, input, deps } = await setupPassKey(3);
    const message = input();
    const backend = method === 'browser' ? 'webgpu' : 'cpu';
    const gpuBatches = backend === 'webgpu' ? 7 : undefined;
    deps.prove = vi.fn(async job => {
      expect(message.passKeyPrf.every(byte => byte === 0)).toBe(true);
      expect(job).toMatchObject({ account: 3, credential: hash(3), method });
      expect(job).not.toHaveProperty('passKeyPrf');
      expect(job).not.toHaveProperty('relayPort');
      job.onProgress('prove', 0.5, backend, gpuBatches);
      job.onProgress('verified', 1, backend, gpuBatches);
    });
    const port = open();
    port.send({ ...message, method });
    const stats = backend === 'webgpu' ? { backend, gpuBatches } : { backend };
    await vi.waitFor(() => expect(port.replies).toEqual([
      { type: 'progress', stage: 'prove', fraction: 0.5, ...stats },
      { type: 'progress', stage: 'verified', fraction: 1, ...stats },
      { type: 'result', ok: true, credential: hash(3) },
    ]));
    expect(deps.prove).toHaveBeenCalledOnce();
    expect(vi.mocked(deps.prove).mock.calls[0][0].root.every(byte => byte === 0)).toBe(true);
  });

  it.each(['native', 'cpu', 'cuda', 'browser', 'browser-cpu'])('rejects stale %s pairing requests before opening a PassKey wallet', async method => {
    const { open, input, deps } = await setupPassKey();
    const message = { ...input(), method, pairing: PAIRING };
    const port = open();
    port.send(message);
    expect(port.replies).toEqual([{ type: 'result', ok: false, error: 'invalid' }]);
    expect(message.passKeyPrf.every(byte => byte === 0)).toBe(true);
    expect(deps.secondFactor).not.toHaveBeenCalled();
    expect(deps.prove).not.toHaveBeenCalled();
  });

  it.each([0, 3])('opens the group key for account %i with only its PassKey and clears both buffers', async (index) => {
    const { open, input, deps, group, selected } = await setupPassKey(index);
    if (index) expect(selected.encryptionMethod).toBeUndefined();
    let witness: Uint8Array;
    deps.prove = vi.fn(async job => {
      witness = job.root;
      expect(job.method).toBe('browser');
      expect(job.account).toBe(index);
      expect(Array.from(witness)).toEqual(Array.from(master.bytes()));
    });
    const port = open();
    const message = input();
    const output = message.passKeyPrf;
    port.send(message);
    await vi.waitFor(() => expect(port.replies).toEqual([{ type: 'result', ok: true, credential: hash(index) }]));
    expect(deps.secondFactor).toHaveBeenCalledWith(group.id, undefined, undefined);
    expect(deps.enabled).toHaveBeenCalledWith(selected.id);
    expect(deps.decryptRootKey).not.toHaveBeenCalled();
    expect(output).toEqual(Array(32).fill(0));
    expect(witness.every(byte => byte === 0)).toBe(true);
  });

  it.each([
    ['short', new Array(31).fill(1)], ['long', new Array(33).fill(1)], ['sparse', new Array(32)],
    ...[-1, 256, 1.25, null, '7'].map(bad => ['bad byte ' + String(bad), [...new Array(31).fill(1), bad]]),
  ] as [string, unknown[]][])('rejects and erases a malformed PRF (%s)', async (_, bytes) => {
    const { open, deps, input } = await setupPassKey();
    const port = open();
    port.send({ ...input(), passKeyPrf: bytes });
    expect(port.replies).toEqual([{ type: 'result', ok: false, error: 'invalid' }]);
    expect(bytes).toEqual(new Array(bytes.length).fill(0));
    expect(deps.secondFactor).not.toHaveBeenCalled();
    expect(deps.prove).not.toHaveBeenCalled();
  });

  it.each(['password-wallet', 'missing-prf', 'missing-ciphertext', 'missing-credential', 'child-mode', 'store-mode', 'manager-mode'])(
    'never substitutes another unlock route for a mismatched %s', async scenario => {
      const { open, deps, group, selected, store, current, input } = await setupPassKey();
      // Even a usable fallback blob and the correct password cannot change the selected mode.
      group.encryptedPrivateKey = 'encrypted';
      if (scenario === 'password-wallet') group.encryptionMethod = store.loggedWallet.encryptionMethod = current.encryptionMethod = 'password';
      if (scenario === 'missing-ciphertext') delete group.prfEncryptedPrivateKey;
      if (scenario === 'missing-credential') delete group.webAuthnCredentialId;
      if (scenario === 'child-mode') selected.encryptionMethod = 'password';
      if (scenario === 'store-mode') store.loggedWallet.encryptionMethod = 'password';
      if (scenario === 'manager-mode') current.encryptionMethod = 'password';
      const port = open();
      const message = input();
      const output = message.passKeyPrf;
      port.send(scenario === 'missing-prf' ? { ...request } : { ...message, password: request.password });
      const error = scenario === 'manager-mode' || scenario === 'store-mode' ? 'changed' : 'unsupported';
      await vi.waitFor(() => expect(port.replies).toEqual([{ type: 'result', ok: false, error }]));
      if (scenario !== 'missing-prf') expect(output).toEqual(Array(32).fill(0));
      expect(deps.secondFactor).not.toHaveBeenCalled();
      expect(deps.decryptRootKey).not.toHaveBeenCalled();
      expect(deps.prove).not.toHaveBeenCalled();
    },
  );

  it('rejects a wrong PRF under the group throttle and never returns the decryption error', async () => {
    const { open, input, deps, group } = await setupPassKey();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (let i = 0; i < UNLOCK_FREE_ATTEMPTS; i++) {
        const port = open();
        const message = input();
        const bytes = message.passKeyPrf;
        bytes[10] ^= 1;
        port.send(message);
        await vi.waitFor(() => expect(port.replies).toEqual([{ type: 'result', ok: false, error: 'unauthorized' }]));
        expect(bytes).toEqual(Array(32).fill(0));
      }
      await expect(unlockThrottle.assertAllowed(group.id)).rejects.toThrow();
      const port = open();
      const message = input();
      const bytes = message.passKeyPrf;
      port.send(message);
      await vi.waitFor(() => expect(port.replies).toEqual([{ type: 'result', ok: false, error: 'throttled', retryAfterMs: expect.any(Number) }]));
      expect(bytes).toEqual(Array(32).fill(0));
      expect(deps.prove).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('applies the parent’s real TOTP policy to a child even without an extra PRF spending password', async () => {
    const { open, input, group, deps } = await setupPassKey();
    const secret = 'JBSWY3DPEHPK3PXP';
    const db = await getDb(group.id);
    try {
      await setWalletConfiguration(group.id, 'twoFactorEnabled', true);
      await setWalletConfiguration(group.id, 'encryptedTotpSecret', await sealTextSecret(secret, request.password, SecretPurpose.SecurityData));
      deps.secondFactor = async (id, code, password) => verifySecondFactor((await getDb(id)).table('config'), code, password);
      for (const partial of [{ password: request.password }, { code: generateTotpCode(secret) }]) {
        const port = open();
        port.send({ ...input(), ...partial });
        await vi.waitFor(() => expect(port.replies).toEqual([{ type: 'result', ok: false, error: 'unauthorized' }]));
      }
      expect(deps.prove).not.toHaveBeenCalled();
      const valid = open();
      valid.send({ ...input(), password: request.password, code: generateTotpCode(secret) });
      await vi.waitFor(() => expect(valid.replies).toEqual([{ type: 'result', ok: true, credential: hash(3) }]), { timeout: 5000 });
      expect(deps.prove).toHaveBeenCalledOnce();
    } finally {
      await db.delete();
    }
  }, 15_000);

  it('requires the configured spending password and second factor in addition to a valid PRF', async () => {
    const { open, input, deps, group } = await setupPassKey();
    group.prfSpendingPassword = await passkey.hashSpendingPassword(request.password);
    deps.secondFactor = vi.fn(async (id, code) => id === group.id && code === request.code);
    for (const extra of [{ code: request.code }, { code: request.code, password: 'wrong' }, { password: request.password, code: '888888' }]) {
      const rejected = open();
      const message = { ...input(), ...extra };
      const bytes = message.passKeyPrf;
      rejected.send(message);
      await vi.waitFor(() => expect(rejected.replies).toEqual([{ type: 'result', ok: false, error: 'unauthorized' }]), { timeout: 10_000 });
      expect(bytes).toEqual(Array(32).fill(0));
      expect(deps.prove).not.toHaveBeenCalled();
    }
    const port = open();
    const message = { ...input(), password: request.password, code: request.code };
    const bytes = message.passKeyPrf;
    port.send(message);
    await vi.waitFor(() => expect(port.replies).toEqual([{ type: 'result', ok: true, credential: hash(3) }]), { timeout: 10_000 });
    expect(deps.secondFactor).toHaveBeenCalledWith(group.id, request.code, request.password);
    expect(bytes).toEqual(Array(32).fill(0));
    expect(message.password).toBe('');
    expect(message.code).toBeUndefined();
    expect(deps.decryptRootKey).not.toHaveBeenCalled();
    expect(deps.prove).toHaveBeenCalledOnce();
  }, 45_000);

  it('wipes a key that finishes opening after cancellation, and rejects a simultaneous request without retaining its PRF', async () => {
    const { open, input, deps, disable } = await setupPassKey();
    const decrypt = passkey.decryptPrivateKeyWithPrf;
    let release: () => void;
    let opened: Uint8Array;
    let prf: Uint8Array;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const spy = vi.spyOn(passkey, 'decryptPrivateKeyWithPrf').mockImplementationOnce(async (...args) => {
      prf = new Uint8Array(args[3]);
      opened = await decrypt(...args);
      await pending;
      return opened;
    });
    try {
      const first = open();
      const message = input();
      const bytes = message.passKeyPrf;
      first.send(message);
      await vi.waitFor(() => expect(opened).toBeDefined());
      const second = open();
      const other = input();
      const otherBytes = other.passKeyPrf;
      second.send(other);
      expect(second.replies).toEqual([{ type: 'result', ok: false, error: 'busy' }]);
      expect(otherBytes).toEqual(Array(32).fill(0));
      disable();
      expect(bytes).toEqual(Array(32).fill(0));
      release();
      await vi.waitFor(() => expect(first.replies).toEqual([{ type: 'result', ok: false, error: 'cancelled' }]));
      expect(prf.every(byte => byte === 0)).toBe(true);
      expect(opened.every(byte => byte === 0)).toBe(true);
      expect(deps.prove).not.toHaveBeenCalled();
    } finally {
      release();
      spy.mockRestore();
    }
  });
});

describe('dashboard-only ownership port', () => {
  it('uses the selected account’s opt-in, the parent’s actual encrypted key and its current TOTP policy', async () => {
    const { open, deps, group, selected } = setup();
    const secret = 'JBSWY3DPEHPK3PXP';
    const groupDb = await getDb(group.id);
    const childDb = await getDb(selected.id);
    try {
      group.encryptedPrivateKey = await sealKeySecret(master.bytes(), request.password, SecretPurpose.RootKey);
      await setWalletConfiguration(group.id, 'twoFactorEnabled', true);
      await setWalletConfiguration(group.id, 'encryptedTotpSecret', await sealTextSecret(secret, request.password, SecretPurpose.SecurityData));
      await setOwnershipEnabled(selected.id, true);
      expect(await isOwnershipEnabled(group.id)).toBe(false);
      deps.enabled = isOwnershipEnabled;
      deps.watchEnabled = onOwnershipEnabledChange;
      deps.secondFactor = async (id, code, password) => verifySecondFactor((await getDb(id)).table('config'), code, password);
      deps.decryptRootKey = decryptPrivateKey;
      const missing = open();
      missing.send({ type: 'prove', walletId: selected.id, password: request.password });
      await vi.waitFor(() => expect(missing.replies).toEqual([{ type: 'result', ok: false, error: 'unauthorized' }]));
      expect(deps.prove).not.toHaveBeenCalled();
      const authorized = open();
      authorized.send({ ...request, code: generateTotpCode(secret) });
      await vi.waitFor(() => expect(authorized.replies).toEqual([{ type: 'result', ok: true, credential: hash(3) }]), { timeout: 5000 });
      expect(deps.prove).toHaveBeenCalledOnce();
      deps.prove = ({ signal }) => new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
        void setOwnershipEnabled(selected.id, false);
      });
      const revoked = open();
      revoked.send({ ...request, code: generateTotpCode(secret) });
      await vi.waitFor(() => expect(revoked.replies).toEqual([{ type: 'result', ok: false, error: 'cancelled' }]), { timeout: 5000 });
    } finally {
      await groupDb.delete();
      await childDb.delete();
    }
  }, 15_000);

  it.each([
    { id: 'another-extension' }, { url: 'https://dapp.example/' }, { url: undefined },
    { url: own.root + 'sidepanel/index.html' }, { url: own.root + 'background/index.js' },
    { url: own.root + 'index.html.evil' }, { frameId: 1 }, { frameId: undefined },
    { tab: undefined }, { origin: 'null' }, { documentLifecycle: 'prerender' },
  ])('refuses a non-dashboard sender %o before parsing anything', async (extra) => {
    const { open, deps } = setup();
    const port = open({ ...dashboard, ...extra });
    port.send();
    expect(port.disconnect).toHaveBeenCalledOnce();
    expect(deps.enabled).not.toHaveBeenCalled();
    expect(port.replies).toEqual([]);
  });

  it('ignores unrelated ports', () => {
    const { open } = setup();
    const port = open(dashboard, 'unrelated');
    port.send();
    expect(port.disconnect).not.toHaveBeenCalled();
    expect(port.replies).toEqual([]);
  });

  it.each([{ password: '' }, { walletId: '2' }, { account: 4 }, { root: [0] }, { code: 'bad' }, { type: 'sign' },
    { method: 'unknown' }, { method: ['cpu'] }, { method: null }, { host: 'attacker' },
    { method: 'native' }, { method: 'cpu' }, { method: 'cuda' }, { method: 'browser-cpu', relayPort: {} },
    { pairing: PAIRING }, { method: 'browser', pairing: PAIRING }])(
    'does not accept an untrusted request field %o', (extra) => {
      const { open, deps } = setup();
      const port = open();
      port.send({ ...request, ...extra });
      expect(port.replies).toEqual([{ type: 'result', ok: false, error: 'invalid' }]);
      expect(deps.decryptRootKey).not.toHaveBeenCalled();
    },
  );

  it.each([0, 3])('binds the first external credential to verified account %i and wipes the key', async (index) => {
    const { open, deps, selected, decrypted, stop } = setup(index);
    const expected = hash(index);
    deps.prove = vi.fn(async ({ root, credential, account, onProgress }) => {
      expect(Array.from(root)).toEqual(Array.from(master.bytes()));
      expect(credential).toBe(expected);
      expect(account).toBe(index);
      onProgress('init', 0);
      onProgress('prove', Number.NaN);
      onProgress('unexpected secret' as 'prove', 0.1);
      onProgress('native' as 'prove', 0.2);
      onProgress('prove', 0.3, 'secret' as 'cpu', 42);
      onProgress('prove', 0.4, 'webgpu', 0);
      onProgress('verified', 1);
    });
    const port = open();
    const input = { ...request, walletId: selected.id };
    port.send(input);
    port.send();
    await tick();
    expect(deps.secondFactor).toHaveBeenCalledWith(1, request.code, request.password);
    expect(deps.enabled).toHaveBeenCalledWith(selected.id);
    expect(deps.prove).toHaveBeenCalledOnce();
    expect(input.password).toBe('');
    expect(input.code).toBeUndefined();
    expect(decrypted[0].every((byte) => byte === 0)).toBe(true);
    expect(stop).toHaveBeenCalledOnce();
    expect(port.replies).toEqual([
      { type: 'progress', stage: 'init', fraction: 0 },
      { type: 'progress', stage: 'prove', fraction: 0.3 },
      { type: 'progress', stage: 'prove', fraction: 0.4 },
      { type: 'progress', stage: 'verified', fraction: 1 },
      { type: 'result', ok: true, credential: expected },
    ]);
  });

  it.each(['locked', 'disabled', 'wrong-session', 'wrong-manager', 'device', 'non-cardano', 'prf', 'mpc', 'missing-parent', 'orphan'])(
    'refuses %s before authentication', async (mode) => {
      const { open, store, current, selected, group, deps } = setup();
      if (mode === 'locked') store.isLocked = true;
      if (mode === 'disabled') deps.enabled = async () => false;
      if (mode === 'wrong-session') store.loggedWallet.id = 42;
      if (mode === 'wrong-manager') current.publicKey = xpub(9);
      if (mode === 'device') selected.type = WalletType.Ledger;
      if (mode === 'non-cardano') selected.chain = Blockchain.BITCOIN;
      if (mode === 'mpc' || mode === 'prf') group.encryptionMethod = mode;
      if (mode === 'missing-parent') deps.wallets = async () => ({ 2: selected });
      if (mode === 'orphan') selected.parentWalletId = 42;
      const port = open();
      port.send();
      await tick();
      expect(port.replies).toEqual([{ type: 'result', ok: false, error: expect.any(String) }]);
      expect(deps.secondFactor).not.toHaveBeenCalled();
      expect(deps.decryptRootKey).not.toHaveBeenCalled();
      expect(deps.prove).not.toHaveBeenCalled();
    },
  );

  it('shares the group unlock back-off across wrong passwords and TOTP attempts', async () => {
    const { open, deps } = setup();
    for (let i = 0; i < UNLOCK_FREE_ATTEMPTS; i++) {
      const port = open();
      port.send({ ...request, ...(i % 2 === 0 ? { password: 'wrong' } : { code: '999999' }) });
      await tick();
      expect(port.replies).toEqual([{ type: 'result', ok: false, error: 'unauthorized' }]);
    }
    await expect(unlockThrottle.assertAllowed(1)).rejects.toThrow();
    const port = open();
    port.send();
    await tick();
    expect(port.replies).toEqual([{ type: 'result', ok: false, error: 'throttled', retryAfterMs: expect.any(Number) }]);
    expect(deps.secondFactor).toHaveBeenCalledTimes(UNLOCK_FREE_ATTEMPTS);
    expect(deps.prove).not.toHaveBeenCalled();
  });

  it('drops pending credentials on disconnect before the second factor can finish', async () => {
    const { open, deps } = setup();
    let release: (verified: boolean) => void;
    deps.secondFactor = () => new Promise((resolve) => { release = resolve; });
    const port = open();
    const input = { ...request };
    port.send(input);
    await tick();
    port.disconnect();
    expect(input.password).toBe('');
    expect(input.code).toBeUndefined();
    release(true);
    await tick();
    expect(deps.decryptRootKey).not.toHaveBeenCalled();
    expect(deps.prove).not.toHaveBeenCalled();
    expect(port.replies).toEqual([]);
  });

  it.each(['parent', 'child'])('rejects an unrelated %s xpub and wipes decrypted bytes', async (mode) => {
    const { open, deps, group, selected, current, store, decrypted } = setup();
    if (mode === 'parent') group.publicKey = xpub(9);
    else selected.publicKey = current.publicKey = store.loggedWallet.publicKey = xpub(9);
    const port = open();
    port.send();
    await tick();
    expect(port.replies).toEqual([{ type: 'result', ok: false, error: 'failed' }]);
    expect(deps.prove).not.toHaveBeenCalled();
    expect(decrypted[0].every((byte) => byte === 0)).toBe(true);
  });

  it.each(['lock', 'switch', 'disable', 'disconnect'])('aborts on %s and suppresses late success', async (event) => {
    const { open, deps, store, disable, decrypted, stop } = setup();
    let release: () => void;
    let signal: AbortSignal;
    deps.prove = vi.fn((input) => {
      signal = input.signal;
      return new Promise<void>((resolve) => { release = resolve; });
    });
    const port = open();
    port.send();
    await tick();
    const other = open();
    other.send();
    expect(other.replies).toEqual([{ type: 'result', ok: false, error: 'busy' }]);
    if (event === 'lock') { store.isLocked = true; store.isLocked = false; }
    if (event === 'switch') { store.loggedWallet.id = 10; store.loggedWallet.id = 2; }
    if (event === 'disable') disable();
    if (event === 'disconnect') port.disconnect();
    expect(signal.aborted).toBe(true);
    expect(decrypted[0].every((byte) => byte === 0)).toBe(true);
    release();
    await tick();
    expect(stop).toHaveBeenCalledOnce();
    expect(port.replies).toEqual(event === 'disconnect' ? [] : [{ type: 'result', ok: false, error: 'cancelled' }]);
  });

  it('drops runner errors and wipes the root after a failure', async () => {
    const { open, deps, decrypted } = setup();
    deps.prove = async () => { throw new Error('internal secret'); };
    const port = open();
    port.send();
    await tick();
    expect(port.replies).toEqual([{ type: 'result', ok: false, error: 'failed' }]);
    expect(decrypted[0].every((byte) => byte === 0)).toBe(true);
  });
});
