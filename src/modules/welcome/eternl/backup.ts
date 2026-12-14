// This module is only reached in the packaged storage test. Neither the
// backup payload nor the signing material enters a Vue store or background message.
import { Buffer } from 'buffer';
import { bech32 } from 'bech32';
import { withinV2 } from './envelope';
import { Bip32PrivateKey, Bip32PublicKey, ready } from '@cardano-sdk/crypto';
import { deriveSigningAccountKey, assertAccountIndices } from '@/shared/utils/walletAccount';
import { preparePrivateKeyEncryption } from '@/shared/utils/webauthn-prf';
import { explicitPrf } from './registration';
import type { PrfWalletRef } from '@/shared/utils/passkeyPrf';
import { importWalletName } from '@/shared/utils/importWalletName';
import type { ProtectedImport } from '@/db/importCardanoWallet';
import { inspectEnvelope, previewInventory, type PublicAccount } from './inventory';

const utf8 = new TextDecoder('utf-8', { fatal: true });
type Account = { index: number; publicKey: string };
type Selected = { name: string; network: string; accounts: Account[]; rootPublic: string; protectedRoot: string };
function guard(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid backup');
}

export function readPublicKey(value: string) {
  const { prefix, words } = bech32.decode(value, 128);
  guard(prefix === 'xpub');
  const bytes = Uint8Array.from(bech32.fromWords(words));
  guard(bytes.length === 64);
  return Bip32PublicKey.fromBytes(bytes);
}
function accountFields(a: PublicAccount): PublicAccount {
  return {
    id: a.id,
    path: a.path,
    signType: a.signType,
    pub: a.pub,
    pubIsAddress: a.pubIsAddress,
    paymentScript: a.paymentScript,
    stakeScript: a.stakeScript,
    drepScript: a.drepScript,
    scriptMeta: a.scriptMeta,
  };
}
function inventory(data: Uint8Array) {
  const doc = JSON.parse(utf8.decode(data));
  guard(doc?.version === 'v2.3.5' && ['mainnet', 'preview', 'preprod'].includes(doc.network));
  guard(Array.isArray(doc.wallets) && doc.wallets.length > 0 && doc.wallets.length <= 100);
  const eligible: Selected[] = [];
  for (const item of doc.wallets) {
    const w = item?.wallet;
    if (w?.signType !== 'mnemonic' || item.settings?.temporaryWallet?.isTemporary) continue;
    guard(w.networkId === doc.network && item.settings?.networkId === doc.network);
    guard(w.rootKey?.v === '2' && typeof w.rootKey.prv === 'string' && w.rootKey.prv.length < 1024);
    guard(
      Array.isArray(w.accountList) &&
        w.accountList.length <= 101 &&
        Array.isArray(item.accountList) &&
        item.accountList.length <= 101
    );
    readPublicKey(w.rootKey.pub);
    const checked = previewInventory(
      {
        networkId: w.networkId,
        signType: w.signType,
        accounts: w.accountList.map(accountFields),
        details: item.accountList.map(
          (entry: { account: PublicAccount; settings: { id: string; networkId: string } }) => ({
            account: accountFields(entry.account),
            settings: { id: entry.settings.id, networkId: entry.settings.networkId },
          })
        ),
      },
      doc.network
    );
    guard(checked.route === 'restore-software' && !checked.needsAccountZero && checked.accounts.length > 0);
    guard(checked.skipped.every(s => s === 'multisig'));
    const accounts = checked.accounts
      .map(a => ({ index: a.index!, publicKey: a.publicKey }))
      .sort((a, b) => a.index - b.index);
    guard(accounts[0].index === 0);
    // Explicitly project the one wallet label, ignoring group and account settings.
    const name = importWalletName(item.settings.name) ?? 'Eternl ' + (eligible.length + 1);
    eligible.push({ name, accounts, network: doc.network, rootPublic: w.rootKey.pub, protectedRoot: w.rootKey.prv });
  }
  guard(eligible.length > 0);
  return { eligible, skipped: doc.wallets.length - eligible.length };
}

export function matchAccounts(bytes: Uint8Array, accounts: Account[], rootPublic?: string) {
  const key = Bip32PrivateKey.fromBytes(bytes);
  if (rootPublic) guard(key.toPublic().hex() === readPublicKey(rootPublic).hex());
  for (const a of accounts) {
    const acct = deriveSigningAccountKey(key, a.index, a.publicKey);
    acct.bytes().fill(0);
  }
}

function receiveAddress(a: Account, main: boolean) {
  const key = readPublicKey(a.publicKey);
  const address = bech32.encode(
    main ? 'addr' : 'addr_test',
    bech32.toWords(
      Buffer.concat([
        Buffer.of(main ? 1 : 0),
        key.derive([0, 0]).toRawKey().hash().bytes(),
        key.derive([2, 0]).toRawKey().hash().bytes(),
      ])
    ),
    180
  );
  return address;
}

export class ImportFailure extends Error {
  constructor(
    readonly reason:
      | 'format'
      | 'network'
      | 'open'
      | 'password'
      | 'mismatch'
      | 'lookup'
      | 'unsupported'
      | 'cancelled'
      | 'empty'
      | 'schema'
  ) {
    super(reason);
  }
}

export async function reviewBackup(
  file: File,
  input: HTMLInputElement,
  network: string,
  digest: string,
  signal: AbortSignal
) {
  try {
    await ready();
    if (!file.size || file.size > 4 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(digest)) throw new ImportFailure('format');
    const bytes = await file.arrayBuffer();
    if (Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex') !== digest)
      throw new ImportFailure('format');
    const contents = utf8.decode(bytes);
    if (!inspectEnvelope(contents)) throw new ImportFailure('format');
    signal.throwIfAborted();
    let authenticated = false;
    const choices = await withinV2(contents.slice(10), input, body => {
      authenticated = true;
      return inventory(body);
    }).catch(() => {
      throw new ImportFailure(authenticated ? 'schema' : 'open');
    });
    signal.throwIfAborted();
    const seen = new Set<string>();
    return choices.eligible.map(chosen => {
      if (chosen.network !== network.toLowerCase()) throw new ImportFailure('network');
      assertAccountIndices(chosen.accounts.map(a => a.index));
      const duplicate = chosen.accounts.some(a => seen.has(a.publicKey.toLowerCase()));
      if (!duplicate) chosen.accounts.forEach(a => seen.add(a.publicKey.toLowerCase()));
      return {
        name: chosen.name,
        duplicate,
        skipped: choices.skipped,
        accounts: chosen.accounts.map(a => ({ ...a, address: receiveAddress(a, chosen.network === 'mainnet') })),
        prepare: (indices: number[], icon: string, device: PrfWalletRef) =>
          prepare(chosen, network, indices, icon, device, signal),
      };
    });
  } finally {
    input.value = '';
  }
}

export async function evaluateImportPrf(device: PrfWalletRef, signal: AbortSignal) {
  signal.throwIfAborted();
  try {
    return await explicitPrf(device, String(device.id), signal);
  } catch (e) {
    signal.throwIfAborted();
    throw new ImportFailure(
      e instanceof Error && (e.message === 'no-prf' || e.name === 'NotSupportedError') ? 'unsupported' : 'lookup'
    );
  }
}

async function prepare(
  chosen: Selected,
  network: string,
  indices: number[],
  icon: string,
  device: PrfWalletRef,
  signal: AbortSignal
) {
  const accounts = chosen.accounts.filter(a => indices.includes(a.index));
  guard(accounts.length === indices.length && accounts[0]?.index === 0);
  const output = await evaluateImportPrf(device, signal);
  try {
    signal.throwIfAborted();
    const seal = await preparePrivateKeyEncryption(device.webAuthnCredentialId, String(device.id), output);
    signal.throwIfAborted();
    // No plaintext or PRF output survives the gap between the two user gestures.
    return (input: HTMLInputElement) => protect(chosen, network, accounts, icon, input, device, seal, signal);
  } finally {
    new Uint8Array(output).fill(0);
  }
}

async function protect(
  chosen: Selected,
  network: string,
  accounts: Account[],
  icon: string,
  input: HTMLInputElement,
  device: PrfWalletRef,
  seal: (bytes: Uint8Array) => Promise<string>,
  signal: AbortSignal
): Promise<ProtectedImport> {
  signal.throwIfAborted();
  let identity = false;
  const raw = await withinV2(chosen.protectedRoot, input, plain => {
    identity = true;
    const decoded = bech32.decode(utf8.decode(plain), 240);
    guard(decoded.prefix === 'xprv');
    const material = Uint8Array.from(bech32.fromWords(decoded.words));
    decoded.words.fill(0);
    try {
      guard(material.length === 96);
      matchAccounts(material, chosen.accounts, chosen.rootPublic);
      return material;
    } catch {
      material.fill(0);
      throw Error('Mismatch');
    }
  }).catch(() => {
    throw new ImportFailure(identity ? 'mismatch' : 'password');
  });
  try {
    signal.throwIfAborted();
    const prfEncryptedPrivateKey = await seal(raw);
    signal.throwIfAborted();
    return {
      id: device.id,
      name: chosen.name,
      network,
      icon,
      accounts,
      webAuthnCredentialId: device.webAuthnCredentialId,
      webAuthnTransports: device.webAuthnTransports,
      prfEncryptedPrivateKey,
    };
  } finally {
    raw.fill(0);
  }
}
