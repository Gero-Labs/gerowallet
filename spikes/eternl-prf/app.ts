// This entry point has no exports, API bridge, or caller-supplied message.
// It is built only for an isolated profile and a single pinned test file.
import { Buffer } from 'buffer';
import { bech32 } from 'bech32';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { Bip32PrivateKey, Bip32PublicKey, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { deriveSigningAccountKey } from '@/shared/utils/walletAccount';
import {
  registerWebAuthnCredentialWithPrf,
  evaluatePrfForWallet,
  encryptPrivateKeyWithPrf,
  decryptPrivateKeyWithPrf,
  getPrfSupportMode,
} from '@/shared/utils/webauthn-prf';
import { inspectEnvelope, previewInventory, type PublicAccount } from './public-preview';

import { checkOrigin, makeTestPasskey, explicitPrf } from './device';
declare const __DEVICE_CHECK__: boolean;
declare const __GERO_DEV__: boolean;
declare const __FILE_DIGEST__: string;
declare const __EXPECTED_ID__: string;
declare const __SYNTHETIC__: boolean;
const text = new TextEncoder();
const utf8 = new TextDecoder('utf-8', { fatal: true });
const WALLET_ID = '1';
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const picker = byId<HTMLInputElement>('backup');
const source = byId<HTMLSelectElement>('wallet');
const failure = byId('error');
const screens = ['device', 'lookup', 'choose', 'confirm', 'close', 'authorize', 'done', 'empty', 'duplicate'];
const updateStage = (stage: string) => {
  if (__GERO_DEV__) document.title = 'GeroWallet | Windows Hello test | ' + stage;
};
const errorMessages = {
  create: 'Passkey creation did not finish. No wallet file was opened.',
  origin: 'The authenticator did not confirm the expected extension ID and user verification. Stop here.',
  disabled: 'This new passkey does not support PRF. Use a compatible authenticator.',
  residency: 'This credential was not saved as a discoverable passkey. No backup was opened.',
  lookup: 'The new passkey could not be used. Try Check passkey lookup again without creating another one.',
  result: 'The authenticator returned no usable PRF output for this passkey.',
  protect: 'Could not protect the test copy with this passkey. Nothing was saved.',
  recheck: 'The passkey could not reopen the test copy. Nothing was saved.',
  file: 'Select the exact encrypted test file for this build.',
  backup: 'Cannot open the backup. Check its backup password and the file.',
  schema: 'No supported v2.3.5 software wallet was found. Nothing was saved.',
  spending: 'Cannot verify this wallet. Check the Eternl spending password.',
  identity: 'The wallet and account keys do not match. Nothing was saved.',
  passkey: 'Passkey setup or verification failed. Use a PRF-capable authenticator and try again.',
  write: 'Could not save this test wallet. Close the test browser and check its status.',
  restore: 'The test record was not found in this profile.',
  verify: 'Passkey verification failed. Use the same passkey and try again.',
  sign: 'The offline signature check failed.',
  reset: 'Could not clear the local test record.',
  expired: 'This import expired. Select the backup again.',
  ready: 'The offline test could not start.',
  closeWindow: 'The test copy was saved. Close the test window with its X button to restart.',
  otherTab: 'Close this duplicate tab manually. Use the original tab to continue.',
  engine: 'The Cardano verification library could not start. Reload the test page.',
  recordRead: 'Could not read the test record. Reload this page in the same test profile.',
  sessionRead: 'Could not check the browser session. Reopen the test in the same profile.',
};
type Failure = keyof typeof errorMessages;
type Account = { index: number; publicKey: string };
type Selected = { network: string; accounts: Account[]; rootPublic: string; protectedRoot: string };
type Stored = {
  id: 1;
  network: string;
  accounts: Account[];
  encryptionMethod: 'prf';
  chain: 'Cardano';
  webAuthnCredentialId: string;
  webAuthnTransports?: AuthenticatorTransport[] | null;
  prfEncryptedPrivateKey: string;
};
let prepared: Awaited<ReturnType<typeof makeTestPasskey>>['device'] | undefined;
let options: Selected[] = [];
let busy = false;
let step: Failure = 'ready';
let active = true;
let expires = 0;
let timer: number | undefined;
let queuedClose = false;
let wrongAttempts = 0;
const guard = (ok: unknown) => {
  if (!ok) throw Error('Test failed');
};
const current = () => {
  guard(active && (!expires || Date.now() < expires));
};
const clearEntry = () => {
  for (const id of ['file-password', 'wallet-password']) byId<HTMLInputElement>(id).value = '';
  picker.value = '';
};
function clearAll() {
  clearEntry();
  options = [];
  source.replaceChildren();
  byId('addresses').replaceChildren();
  expires = 0;
  clearTimeout(timer);
}
function show(next: string) {
  updateStage(next);
  for (const id of screens) byId(id).hidden = id !== next;
  failure.hidden = true;
  byId('status').textContent = '';
  byId(next).querySelector('h2')?.focus();
}
function reportError(key: Failure) {
  updateStage('Stopped at ' + key);
  failure.textContent = errorMessages[key];
  failure.dataset['code'] = key;
  failure.hidden = false;
}
function processing(value: string) {
  byId('status').textContent = value;
}
function action(id: string, doIt: () => Promise<void>) {
  const button = byId<HTMLButtonElement>(id);
  button.onclick = async e => {
    if (!e.isTrusted || busy || !active || button.closest('[hidden]')) return;
    failure.hidden = true;
    busy = true;
    document.querySelectorAll('button,input,select').forEach(el => el.setAttribute('disabled', ''));
    const start = Date.now();
    try {
      await doIt();
    } catch {
      if (step === 'backup' || step === 'spending') {
        wrongAttempts++;
        await new Promise(r => setTimeout(r, Math.max(0, Math.min(6000, wrongAttempts * 900) - (Date.now() - start))));
      }
      if (!active) return;
      if (expires && Date.now() >= expires) {
        clearAll();
        show('choose');
        reportError('expired');
      } else reportError(step);
    } finally {
      byId<HTMLInputElement>('file-password').value = '';
      byId<HTMLInputElement>('wallet-password').value = '';
      if (step !== 'backup') picker.value = '';
      processing('');
      busy = false;
      document.querySelectorAll('button,input,select').forEach(el => el.removeAttribute('disabled'));
    }
  };
}

// One authenticated V2 envelope at a time. No plaintext output or password
// cache. The only consumers are the pinned-file review and account verifier.
async function withinV2<T>(hex: string, field: string, consume: (payload: Uint8Array) => T): Promise<T> {
  const input = byId<HTMLInputElement>(field);
  guard(input.value.length > 0 && input.value.length <= 1024);
  const password = text.encode(input.value);
  input.value = '';
  let plain: Uint8Array | undefined;
  let key: Uint8Array | undefined;
  try {
    guard(typeof hex === 'string' && hex.length > 120 && hex.length % 2 === 0 && !/[^0-9a-f]/i.test(hex));
    const bytes = Buffer.from(hex, 'hex');
    const material = await crypto.subtle.importKey('raw', password, 'PBKDF2', false, ['deriveBits']);
    password.fill(0);
    key = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-512', salt: Uint8Array.from(bytes.subarray(0, 32)), iterations: 210012 },
        material,
        256
      )
    );
    plain = chacha20poly1305(key, bytes.subarray(32, 44)).decrypt(
      Buffer.concat([bytes.subarray(60), bytes.subarray(44, 60)])
    );
    current();
    return consume(plain);
  } finally {
    password.fill(0);
    key?.fill(0);
    plain?.fill(0);
  }
}
function readPublicKey(value: string) {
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
  step = 'schema';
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
    eligible.push({ accounts, network: doc.network, rootPublic: w.rootKey.pub, protectedRoot: w.rootKey.prv });
  }
  guard(eligible.length > 0);
  return eligible;
}
function reviewEntry() {
  const chosen = options[source.selectedIndex];
  if (!chosen) return;
  const main = chosen.network === 'mainnet';
  const lines = byId('addresses');
  lines.replaceChildren();
  for (const a of chosen.accounts) {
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
    const p = document.createElement('p');
    p.textContent = 'Account ' + a.index + ' · ' + address.slice(0, 14) + '…' + address.slice(-10);
    p.title = address;
    lines.append(p);
  }
}
source.onchange = reviewEntry;
async function openFile() {
  step = 'file';
  const file = picker.files?.[0];
  guard(file && file.size <= 4 * 1024 * 1024);
  processing('Checking the file locally…');
  const bytes = await file!.arrayBuffer();
  guard(Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex') === __FILE_DIGEST__);
  const contents = utf8.decode(bytes);
  guard(inspectEnvelope(contents));
  step = 'backup';
  options = await withinV2(contents.slice(10), 'file-password', inventory);
  current();
  wrongAttempts = 0;
  for (const [i, w] of options.entries()) {
    const opt = document.createElement('option');
    opt.textContent = 'Software wallet ' + (i + 1) + ' · ' + w.network;
    source.append(opt);
  }
  reviewEntry();
  expires = Date.now() + 5 * 60 * 1000;
  timer = window.setTimeout(
    () => {
      if (!busy) {
        clearAll();
        show('choose');
        reportError('expired');
      }
    },
    5 * 60 * 1000
  );
  show('confirm');
}
function matchAccounts(bytes: Uint8Array, accounts: Account[], rootPublic?: string) {
  const key = Bip32PrivateKey.fromBytes(bytes);
  if (rootPublic) guard(key.toPublic().hex() === readPublicKey(rootPublic).hex());
  for (const a of accounts) {
    const acct = deriveSigningAccountKey(key, a.index, a.publicKey);
    acct.bytes().fill(0);
  }
}
async function readRecord() {
  const saved = await chrome.storage.local.get('proofWallet');
  return saved['proofWallet'] as Stored | undefined;
}
async function reopen(record: Stored, afterRestart: boolean) {
  const output = __DEVICE_CHECK__
    ? await explicitPrf(record, WALLET_ID)
    : await evaluatePrfForWallet(record.webAuthnCredentialId, WALLET_ID, record.webAuthnTransports);
  let opened: Uint8Array | undefined;
  try {
    current();
    opened = await decryptPrivateKeyWithPrf(
      record.prfEncryptedPrivateKey,
      record.webAuthnCredentialId,
      WALLET_ID,
      output
    );
    matchAccounts(opened, record.accounts);
    if (!afterRestart) return;
    step = 'sign';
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
        guard(await crypto.subtle.verify('Ed25519', pub, signature, message));
        const changed = message.slice();
        changed[changed.length - 1] ^= 1;
        guard(!(await crypto.subtle.verify('Ed25519', pub, signature, changed)));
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
async function enroll() {
  step = 'spending';
  const chosen = options[source.selectedIndex];
  guard(chosen);
  processing('Checking the selected accounts…');
  const raw = await withinV2(chosen.protectedRoot, 'wallet-password', plain => {
    step = 'identity';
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
  });
  let output: ArrayBuffer | null = null;
  let record: Stored;
  try {
    current();
    step = 'passkey';
    let credentialId: string;
    let transports: AuthenticatorTransport[] | null | undefined;
    if (__DEVICE_CHECK__) {
      guard(prepared);
      step = 'protect';
      processing('Approve the checked passkey to protect the test copy…');
      credentialId = prepared!.webAuthnCredentialId;
      transports = prepared!.webAuthnTransports;
      output = await explicitPrf(prepared!, WALLET_ID);
    } else {
      processing('Create a passkey for this disposable test…');
      const registration = await registerWebAuthnCredentialWithPrf(WALLET_ID, 'Gero offline test only');
      output = registration.prfOutput;
      guard(registration.prfEnabled);
      credentialId = registration.credentialId;
      transports = registration.transports;
      if (!output) output = await evaluatePrfForWallet(credentialId, WALLET_ID, transports);
    }
    current();
    record = {
      id: 1,
      chain: 'Cardano',
      network: chosen.network,
      accounts: chosen.accounts,
      encryptionMethod: 'prf',
      webAuthnCredentialId: credentialId,
      webAuthnTransports: transports,
      prfEncryptedPrivateKey: await encryptPrivateKeyWithPrf(raw, credentialId, WALLET_ID, output),
    };
  } finally {
    raw.fill(0);
    if (output) new Uint8Array(output).fill(0);
  }
  step = 'recheck';
  processing('Verify the new passkey before saving…');
  await reopen(record, false);
  current();
  step = 'write';
  guard(!(await readRecord()));
  await chrome.storage.session.set({ createdThisSession: true });
  current();
  await chrome.storage.local.set({ proofWallet: record });
  // CDP authenticators are confined to one browser process. Exercise the
  // signer on the synthetic fixture too, before that authenticator goes away.
  if (__SYNTHETIC__) await reopen((await readRecord())!, true);
  clearAll();
  show('close');
}

async function verify() {
  step = 'restore';
  const record = await readRecord();
  guard(record && !(await chrome.storage.session.get('createdThisSession'))['createdThisSession']);
  guard(
    record!.chain === 'Cardano' && record!.encryptionMethod === 'prf' && record!.id === 1 && record!.accounts.length
  );
  step = 'verify';
  processing('Confirm your passkey to check the test signature…');
  await reopen(record!, true);
  current();
  step = 'reset';
  await chrome.storage.local.remove('proofWallet');
  guard(!(await readRecord()));
  show('done');
  if (!__SYNTHETIC__) {
    // The only exported artifact is a fixed, non-identifying test receipt.
    const receipt = JSON.stringify({
      imported: true,
      passkeyReopened: true,
      signatureVerified: true,
      alteredMessageRejected: true,
      recordRemoved: true,
      transactionSubmitted: false,
    });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([receipt], { type: 'application/json' }));
    link.download = 'gero-test-' + __EXPECTED_ID__ + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
}
async function start() {
  guard(location.protocol === 'chrome-extension:' && chrome.runtime.id === __EXPECTED_ID__);
  step = 'engine';
  await ready();
  step = 'ready';
  if (__GERO_DEV__) {
    const manifest = chrome.runtime.getManifest();
    guard(
      location.pathname === '/eternl-qa/index.html' &&
        manifest.name === 'Gero Dashboard' &&
        chrome.runtime.id === 'bgpipimickeadkjlklgciifhnalhdjhe'
    );
    byId('label').textContent = 'Development build ' + manifest.version + ' · Windows Hello';
    byId('device-help').textContent =
      'Choose this Windows device and Windows Hello. Approve only “Gero offline test only”. Cancel if Windows asks to replace an existing passkey.';
    byId('device').querySelector('h2')!.textContent = 'Check a discoverable passkey';
    byId('create-device').textContent = 'Create test passkey with Windows Hello';
    byId('create-key').hidden = true;
    byId('switch-device').hidden = true;
  }
  if (__SYNTHETIC__) byId('label').textContent = 'Synthetic test run';
  step = 'recordRead';
  const record = await readRecord();
  if (record) {
    step = 'sessionRead';
    if ((await chrome.storage.session.get('createdThisSession'))['createdThisSession']) show('close');
    else show('authorize');
    return;
  }
  if (location.search === '?verify') {
    show('empty');
    return;
  }
  const mode = await getPrfSupportMode();
  if (
    mode === 'none' ||
    (__GERO_DEV__ &&
      (mode !== 'platform' || !(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())))
  ) {
    show('empty');
    reportError('passkey');
    return;
  }
  show(__DEVICE_CHECK__ ? 'device' : 'choose');
}
if (__DEVICE_CHECK__) {
  async function create(usb: boolean) {
    step = 'create';
    guard(!__GERO_DEV__ || !usb);
    processing('Confirm creation of the disposable test passkey…');
    const made = await makeTestPasskey(WALLET_ID, usb);
    step = 'origin';
    await checkOrigin(made.authData);
    if (__GERO_DEV__) {
      step = 'residency';
      guard(made.resident !== false);
      // Some Windows versions return enabled=false on create but supply PRF
      // on get. Require actual PRF output from the new verified credential
      // before displaying the file picker, regardless of the registration hint.
      if (!made.enabled)
        byId('lookup').querySelector('p')!.textContent =
          'Windows did not confirm PRF during setup. Check this same passkey once. The backup stays closed unless it returns a verified PRF result.';
    } else {
      step = 'disabled';
      guard(made.enabled);
    }
    current();
    prepared = made.device;
    show('lookup');
  }
  action('create-device', () => create(false));
  action('create-key', () => create(true));
  action('switch-device', async () => {
    prepared = undefined;
    show('device');
  });
  action('check-device', async () => {
    step = 'lookup';
    guard(prepared);
    processing('Confirm the test passkey…');
    try {
      const proof = await explicitPrf(prepared!, WALLET_ID);
      new Uint8Array(proof).fill(0);
    } catch (err) {
      if (err instanceof Error && err.message === 'no-prf') step = 'result';
      if (err instanceof Error && err.message === 'mismatch') step = 'origin';
      throw Error();
    }
    current();
    byId('matched').hidden = false;
    show('choose');
  });
}
action('open', openFile);
action('enroll', enroll);
action('prove', verify);
action('back', async () => {
  clearAll();
  show('choose');
});
action('finish', async () => {
  if (queuedClose) return;
  queuedClose = true;
  step = 'closeWindow';
  try {
    const currentWindow = await chrome.windows.getCurrent();
    guard(typeof currentWindow.id === 'number' && currentWindow.id >= 0);
    await chrome.windows.remove(currentWindow.id!);
  } finally {
    queuedClose = false;
  }
});
action('discard', async () => {
  step = 'reset';
  await chrome.storage.local.remove('proofWallet');
  clearAll();
  show('empty');
});
window.addEventListener('pagehide', () => {
  active = false;
  clearAll();
});
window.addEventListener('pageshow', e => {
  if (e.persisted) location.reload();
});
window.addEventListener('unhandledrejection', e => {
  e.preventDefault();
  reportError(step);
});
if (window.top === window && navigator.locks) {
  void navigator.locks.request('exclusive-lab', { ifAvailable: true }, async lock => {
    if (!lock) {
      show('duplicate');
      action('close-duplicate', async () => {
        step = 'otherTab';
        const tab = await chrome.tabs.getCurrent();
        guard(typeof tab?.id === 'number' && tab.id >= 0);
        await chrome.tabs.remove(tab!.id!);
      });
      return;
    }
    try {
      await start();
    } catch {
      reportError(step);
    }
    await new Promise<void>(resolve => window.addEventListener('pagehide', () => resolve(), { once: true }));
  });
}
