// Only the opt-in, packaged Gero storage build imports this module. It has no
// external request handler and signs only a locally generated test message.
import { Buffer } from 'buffer';
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { Blockchain, WalletType, type Wallet } from '@/models/types';
import { getAllWallets, getNextWalletId } from '@/db/gero-db';
import { insertCardanoImports, type ProtectedImport } from '@/db/importCardanoWallet';
import {
  childAccounts,
  deriveSigningAccountKey,
  resolveAccountIndex,
  withGroupSecrets,
} from '@/shared/utils/walletAccount';
import type { PrfWalletRef } from '@/shared/utils/passkeyPrf';
import { verifyPassKeyUnlockProof } from '@/shared/utils/passKeyUnlockProof';
import { decryptPrivateKeyWithPrf } from '@/shared/utils/webauthn-prf';
import { CHROME_WEB_STORE_EXTENSION_ID } from '@/config/storeLinks';
import { checkOrigin, createImportPasskey } from './registration';
import { ImportFailure, evaluateImportPrf, matchAccounts, readPublicKey } from './backup';

const text = new TextEncoder();
const sessionFlag = 'eternlStorageEnrollment';
const checkpoint = 'eternlStorageReadback';
function ensure(ok: unknown): asserts ok {
  if (!ok) throw new Error('Storage check failed');
}

export async function storageProfile() {
  ensure(
    import.meta.env.MODE === 'eternl-storage' &&
      !import.meta.env.DEV &&
      window.top === window &&
      location.protocol === 'chrome-extension:' &&
      chrome.runtime.id === CHROME_WEB_STORE_EXTENSION_ID &&
      location.hostname === chrome.runtime.id &&
      location.pathname === '/index.html'
  );
  const config = await (await fetch(chrome.runtime.getURL('storage-test.json'), { cache: 'no-store' })).json();
  ensure(/^[a-f0-9]{64}$/.test(config.digest));
  await ready();
  if (config.publicRoundTrip === true) await checkPublicRestoration();
  const record = await readStored();
  if (!record) {
    ensure(!Object.keys(await getAllWallets()).length);
    return { count: 0, digest: config.digest as string, phase: 'provider' as const };
  }
  const fresh = (await chrome.storage.session.get(sessionFlag))[sessionFlag];
  return {
    publicRoundTrip: config.publicRoundTrip === true,
    ids: record.map(item => item.id),
    networks: [...new Set(record.map(item => item.network))],
    count: record.length,
    digest: '',
    phase: fresh ? ('restart' as const) : ('sign' as const),
  };
}

// The isolated regression runner restores a Gero JSON file into a different
// profile. Accept ONLY the two public Preview identities in batch-fixture.cjs.
async function checkPublicRestoration() {
  const wallets: Record<number, Wallet> = await getAllWallets();
  if (!Object.keys(wallets).length) return;
  const records = Object.values(wallets)
    .filter(w => w.recoverySource === 'eternl')
    .map(w => readGroup(w.id, wallets));
  ensure(records.length === 2 && records.every(r => r.network === 'Preview' && r.accounts.length === 1));
  const keys = records.map(r => r.accounts[0].publicKey).sort();
  const digest = Buffer.from(await crypto.subtle.digest('SHA-256', text.encode(JSON.stringify(keys)))).toString('hex');
  ensure(digest === '4d67cbbfd949f30d3260660b34311c6c97e2070139e07fbd37394cc929221b80');
  const marker = 'geroPublicRestoreCheckpoint';
  const hash = await fingerprint(records);
  const prev = await chrome.storage.local.get(marker);
  if (prev[marker]) {
    ensure(prev[marker] === hash);
    return;
  }
  await chrome.storage.session.set({ [sessionFlag]: true });
  await chrome.storage.local.set({ [checkpoint]: { ids: records.map(r => r.id), hash }, [marker]: hash });
}

export type Provider = 'any' | 'platform' | 'external';

export async function createDevice(provider: Provider, signal: AbortSignal, label: string): Promise<PrfWalletRef> {
  const id = await getNextWalletId();
  signal.throwIfAborted();
  const attachment = provider === 'any' ? null : provider === 'external';
  const { device, authData, resident } = await createImportPasskey(String(id), attachment, true, signal, label).catch(
    e => {
      signal.throwIfAborted();
      throw new ImportFailure(e instanceof Error && e.name === 'NotSupportedError' ? 'unsupported' : 'cancelled');
    }
  );
  await checkOrigin(authData);
  if (provider !== 'external') ensure(resident !== false);
  // The registration extension hint can be false on Windows. Only actual
  // successful assertions on this exact credential can authorize the write.
  // This device uses the same browser defaults as Gero JSON restore.
  // Passing the platform transport and explicit extension RP here can
  // return “No passkeys available” before Windows Hello is even invoked.
  // The credential ID, origin check and required user verification remain.
  return { id, ...device, webAuthnTransports: provider === 'platform' ? null : device.webAuthnTransports };
}

async function fingerprint(records: readonly ProtectedImport[]) {
  const identity = JSON.stringify(
    records.map(record => [
      record.id,
      record.network,
      record.webAuthnCredentialId,
      record.accounts.map(a => [a.index, a.publicKey]),
    ])
  );
  return Buffer.from(await crypto.subtle.digest('SHA-256', text.encode(identity))).toString('hex');
}

// Persist only an integrity checkpoint for this offline run. The sole source
// for the protected wallet after restart is GeroWalletDatabase.
async function readStored(): Promise<ProtectedImport[] | null> {
  const saved = (await chrome.storage.local.get(checkpoint))[checkpoint] as { ids: number[]; hash: string } | undefined;
  if (!saved) return null;
  ensure(
    Array.isArray(saved.ids) &&
      saved.ids.length > 0 &&
      saved.ids.length <= 100 &&
      new Set(saved.ids).size === saved.ids.length
  );
  const wallets: Record<number, Wallet> = await getAllWallets();
  const records = saved.ids.map(id => readGroup(id, wallets));
  ensure((await fingerprint(records)) === saved.hash);
  return records;
}

function readGroup(id: number, wallets: Record<number, Wallet>): ProtectedImport {
  const group = wallets[id];
  ensure(
    group &&
      group.id === id &&
      group.recoverySource === 'eternl' &&
      !group.parentWalletId &&
      group.type === WalletType.Normal &&
      group.chain === Blockchain.CARDANO &&
      group.encryptionMethod === 'prf' &&
      resolveAccountIndex(group) === 0 &&
      group.webAuthnCredentialId &&
      group.prfEncryptedPrivateKey &&
      !group.prfEncryptedMnemonic &&
      !group.prfSpendingPassword &&
      !group.encryptedMnemonic &&
      !group.encryptedPrivateKey
  );
  const accounts = [group, ...childAccounts(group, wallets)].map(row => {
    const resolved = withGroupSecrets(row, wallets);
    ensure(
      resolved.secretsWalletId === group.id &&
        resolved.publicKey &&
        resolved.prfEncryptedPrivateKey === group.prfEncryptedPrivateKey
    );
    return { index: resolveAccountIndex(resolved), publicKey: resolved.publicKey };
  });
  const record: ProtectedImport = {
    id: group.id,
    name: group.name,
    icon: group.icon ?? '',
    network: group.network,
    accounts,
    webAuthnCredentialId: group.webAuthnCredentialId,
    webAuthnTransports: group.webAuthnTransports,
    prfEncryptedPrivateKey: group.prfEncryptedPrivateKey,
  };
  return record;
}

async function checkRecord(
  record: ProtectedImport,
  afterRestart: boolean,
  signal: AbortSignal,
  browserLookup: boolean
) {
  const output = await evaluateImportPrf(browserLookup ? { ...record, webAuthnTransports: null } : record, signal);
  let opened: Uint8Array | undefined;
  try {
    signal.throwIfAborted();
    ensure(
      await verifyPassKeyUnlockProof(
        { ...record, encryptionMethod: 'prf' },
        {},
        record.id,
        new Uint8Array(output.slice(0))
      )
    );
    opened = await decryptPrivateKeyWithPrf(
      record.prfEncryptedPrivateKey,
      record.webAuthnCredentialId,
      String(record.id),
      output
    );
    matchAccounts(opened, record.accounts);
    signal.throwIfAborted();
    if (!afterRestart) return;
    // Only a fresh, domain-separated message is accepted. No transaction
    // hash, external challenge, arbitrary input, or signature leaves here.
    const message = text.encode(
      'GeroWallet offline migration check v1\nNo transaction or spending authority\n' + crypto.randomUUID()
    );
    const root = Bip32PrivateKey.fromBytes(opened);
    for (const account of record.accounts) {
      const expected = readPublicKey(account.publicKey).derive([0, 0]).toRawKey().bytes();
      const member = deriveSigningAccountKey(root, account.index, account.publicKey);
      const child = member.derive([0, 0]);
      const signer = child.toRawKey();
      try {
        const signature = Uint8Array.from(signer.sign(HexBlob(Buffer.from(message).toString('hex'))).bytes());
        const pub = await crypto.subtle.importKey('raw', Uint8Array.from(expected), 'Ed25519', false, ['verify']);
        ensure(await crypto.subtle.verify('Ed25519', pub, signature, message));
        const changed = message.slice();
        changed[changed.length - 1] ^= 1;
        ensure(!(await crypto.subtle.verify('Ed25519', pub, signature, changed)));
        signature.fill(0);
      } finally {
        signer.bytes().fill(0);
        child.bytes().fill(0);
        member.bytes().fill(0);
      }
    }
  } finally {
    new Uint8Array(output).fill(0);
    opened?.fill(0);
  }
}

type Progress = (current: number, total: number) => void;

async function checkAll(
  records: readonly ProtectedImport[],
  afterRestart: boolean,
  signal: AbortSignal,
  progress?: Progress,
  browserLookup = false
) {
  ensure(records.length > 0 && records.length <= 100);
  for (const [index, record] of records.entries()) {
    signal.throwIfAborted();
    progress?.(index + 1, records.length);
    await checkRecord(record, afterRestart, signal, browserLookup);
  }
  signal.throwIfAborted();
}

export async function confirmAndSave(records: readonly ProtectedImport[], signal: AbortSignal, progress?: Progress) {
  await checkAll(records, false, signal, progress);
  const hash = await fingerprint(records);
  const ids = records.map(record => record.id);
  signal.throwIfAborted();
  await chrome.storage.session.set({ [sessionFlag]: true });
  const inserted = await insertCardanoImports(records, signal);
  ensure(ids.every((id, i) => inserted[i] === id));
  await chrome.storage.local.set({ [checkpoint]: { ids, hash } });
  const stored = await readStored();
  ensure(
    stored &&
      stored.length === records.length &&
      stored.every(
        (record, i) =>
          record.name === records[i].name && record.prfEncryptedPrivateKey === records[i].prfEncryptedPrivateKey
      )
  );
  const GeroStore = (await import('@/stores/geroStore')).default;
  GeroStore.setWallets(await getAllWallets());
}

// Optional positive control for a browser-owned virtual authenticator.
// This does not issue a restart receipt. Only the pinned Preview sample is eligible.
export async function verifyPublicSample(signal: AbortSignal) {
  const profile = await storageProfile();
  ensure(profile.phase === 'restart' && profile.publicRoundTrip);
  const records = await readStored();
  ensure(records);
  await checkAll(records, true, signal, undefined, true);
}

export async function verifyAfterRestart(signal: AbortSignal, progress?: Progress, browserLookup = false) {
  ensure(!(await chrome.storage.session.get(sessionFlag))[sessionFlag]);
  const record = await readStored();
  ensure(record);
  await checkAll(record, true, signal, progress, browserLookup);
  signal.throwIfAborted();
  return {
    geroDatabaseRead: true,
    sessionChanged: true,
    passkeyUnlockVerified: true,
    signatureVerified: true,
    alteredMessageRejected: true,
    transactionSubmitted: false,
  };
}
