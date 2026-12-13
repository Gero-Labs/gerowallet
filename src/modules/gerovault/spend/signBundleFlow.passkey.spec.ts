// GEROVAULT_SIGN_VAULT_BUNDLE for a PassKey (PRF) wallet: its root key was opened by its PassKey
// in a page and comes with the request, as for an ordinary send. The background takes it only as
// 96 bytes, checks the spending password too when the wallet set one, lets the vault's own key
// decide whether it is this wallet's, and overwrites the bytes on every path. Keys are generated here.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { UnsignedTxBundle, VaultRecord } from '@/modules/gerovault/contracts';
import { WalletType } from '@/models/types';
import { buildVaultSpend } from './buildSpend';
import { createUnsignedBundle } from './bundle';
import { ROOT_KEY_BYTES, signVaultBundleFlow, type SignVaultBundleDeps } from './signBundleFlow';
import { signerSupport } from './signer';
import { spendContextOf } from './vaultSpendContext';
import { verifyWitnessFile } from './witnesses';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, seededRandom, testOwner, testReader, testVaultRecord, type TestOwner } from './__fixtures__/testVault';

const TIP = 80_000_000;
const PRF_WALLET = { id: 21, network: 'Preprod', type: WalletType.Normal, encryptionMethod: 'prf' as const, prfEncryptedPrivateKey: 'sealed-by-prf', webAuthnCredentialId: 'credential' };

let owners: TestOwner[];
let records: VaultRecord[];
let bundle: UnsignedTxBundle;

beforeAll(async () => {
  owners = [await testOwner(1), await testOwner(2), await testOwner(3)];
  records = await Promise.all(owners.map((_, i) => testVaultRecord(owners, 2, i)));
  const proposer = await spendContextOf(records[0]);
  const funding = fundingTransaction([lovelaceOutput(proposer.baseAddress, 40_000_000n)]);
  const { reader } = testReader([funding]);
  const built = await buildVaultSpend({
    context: proposer,
    utxos: await reader.utxos(proposer.baseAddress),
    recipients: [{ address: payeeAddress(), lovelace: 10_000_000n }],
    protocolParameters: TEST_PARAMS,
    currentSlot: TIP,
    random: seededRandom(3),
  });
  bundle = await createUnsignedBundle(proposer, built, reader.txCbor, 1_700_000_000_000);
});

/** The background of owner `who`'s PassKey wallet, with its record stored. */
function background(who: number, wallet: Record<string, unknown> = PRF_WALLET, overrides: Partial<SignVaultBundleDeps> = {}) {
  const deps: SignVaultBundleDeps = {
    wallet: () => wallet as never,
    verifyPassword: vi.fn(async (password: string) => password === 'right'),
    decryptRootKey: vi.fn(() => { throw new Error('a PassKey wallet has no password-sealed key'); }),
    getVault: vi.fn(async (walletId: number, vaultId: string) => (walletId === PRF_WALLET.id && vaultId === records[who].vaultId ? records[who] : undefined)),
    acceptedVaults: vi.fn(async () => [records[who]]),
    currentSlot: () => TIP + 30,
    now: () => 1_700_000_005_000,
    ...overrides,
  };
  return deps;
}

/** The root key as a message carries it: an array of byte values. */
const keyOf = (who: number): number[] => Array.from(owners[who].rootKey);
const request = (who: number, privateKeyBytes: unknown, extra: Record<string, unknown> = {}) => ({ walletId: PRF_WALLET.id, vaultId: records[who].vaultId, bundle, privateKeyBytes, ...extra });
const refused = async (promise: Promise<unknown>) => promise.then(() => 'signed', (error: { code?: string; detail?: string }) => (error.detail ? `${error.code}:${error.detail}` : error.code));
const wiped = (bytes: number[] | Uint8Array) => bytes.every(b => b === 0);

describe('signing a vault bundle with a PassKey wallet', () => {
  it('counts a PassKey wallet as one that signs, by its own means', () => {
    expect(signerSupport(PRF_WALLET)).toBe('passkey');
    expect(owners[1].rootKey).toHaveLength(ROOT_KEY_BYTES);
  });

  it('signs with the root key the page handed over, never opens a stored key, and wipes the bytes', async () => {
    const deps = background(1);
    const bytes = keyOf(1);
    const file = await signVaultBundleFlow(request(1, bytes), deps);
    expect(file.signerKeyHash).toBe(owners[1].credential);
    expect(file.vkeyWitnesses).toEqual([expect.objectContaining({ vkey: owners[1].keys.payment })]);
    // The proposer's device accepts it as any cosigner's file.
    await expect(verifyWitnessFile(file, bundle, await spendContextOf(records[0]))).resolves.toMatchObject({ signer: { credential: owners[1].credential } });
    expect(deps.decryptRootKey).not.toHaveBeenCalled();
    expect(deps.verifyPassword).not.toHaveBeenCalled();
    expect(wiped(bytes)).toBe(true);
    expect(JSON.stringify(file)).not.toContain(Buffer.from(owners[1].rootKey).toString('hex').slice(0, 32));
  });

  it('takes a Uint8Array as well, and wipes it', async () => {
    const bytes = Uint8Array.from(owners[1].rootKey);
    await expect(signVaultBundleFlow(request(1, bytes), background(1))).resolves.toMatchObject({ signerKeyHash: owners[1].credential });
    expect(wiped(bytes)).toBe(true);
  });

  it('refuses a request with no root key bytes', async () => {
    expect(await refused(signVaultBundleFlow(request(1, undefined, { password: 'right' }), background(1)))).toBe('not-supported');
    expect(await refused(signVaultBundleFlow(request(1, null), background(1)))).toBe('not-supported');
  });

  it.each([
    ['one byte short', (k: number[]) => k.slice(1)],
    ['one byte long', (k: number[]) => [...k, 0]],
    ['empty', () => []],
    ['a value above 255', (k: number[]) => [256, ...k.slice(1)]],
    ['a negative value', (k: number[]) => [-1, ...k.slice(1)]],
    ['a fraction', (k: number[]) => [0.5, ...k.slice(1)]],
    ['a text value', (k: number[]) => ['7', ...k.slice(1)]],
    ['a hex string', (k: number[]) => Buffer.from(k).toString('hex')],
    ['an object', (k: number[]) => ({ ...k, length: 96 })],
  ])('refuses bytes that are not a root key: %s', async (_name, shape) => {
    const handed = shape(keyOf(1)) as unknown;
    const deps = background(1);
    expect(await refused(signVaultBundleFlow(request(1, handed), deps))).toBe('wrong-password');
    expect(deps.getVault).not.toHaveBeenCalled();
    if (Array.isArray(handed)) expect(handed.every(b => b === 0)).toBe(true);
  });

  it('refuses a root key that is not this wallet\'s: the vault\'s own key decides', async () => {
    // Owner 0's key, on owner 1's wallet.
    const bytes = keyOf(0);
    expect(await refused(signVaultBundleFlow(request(1, bytes), background(1)))).toBe('key-mismatch');
    expect(wiped(bytes)).toBe(true);
    // A root key of nobody in the vault.
    const stranger = Array.from((await testOwner(1)).rootKey);
    expect(await refused(signVaultBundleFlow(request(1, stranger), background(1)))).toBe('key-mismatch');
    expect(wiped(stranger)).toBe(true);
  });

  it('asks for the spending password too when the wallet set one', async () => {
    const wallet = { ...PRF_WALLET, prfSpendingPassword: 'pbkdf2-hash' };
    const missing = keyOf(1);
    expect(await refused(signVaultBundleFlow(request(1, missing), background(1, wallet)))).toBe('wrong-password:password-required');
    expect(wiped(missing)).toBe(true);
    const wrong = keyOf(1);
    const deps = background(1, wallet);
    expect(await refused(signVaultBundleFlow(request(1, wrong, { password: 'guess' }), deps))).toBe('wrong-password');
    expect(deps.verifyPassword).toHaveBeenCalledWith('guess');
    expect(wiped(wrong)).toBe(true);
    await expect(signVaultBundleFlow(request(1, keyOf(1), { password: 'right' }), background(1, wallet))).resolves.toMatchObject({ signerKeyHash: owners[1].credential });
  });

  it('wipes the bytes when the request ends anywhere else', async () => {
    const noVault = keyOf(1);
    expect(await refused(signVaultBundleFlow({ ...request(1, noVault), vaultId: 'ab'.repeat(32) }, background(1)))).toBe('not-found');
    expect(wiped(noVault)).toBe(true);
    const otherWallet = keyOf(1);
    expect(await refused(signVaultBundleFlow({ ...request(1, otherWallet), walletId: 99 }, background(1)))).toBe('not-found');
    expect(wiped(otherWallet)).toBe(true);
    const badBundle = keyOf(1);
    expect(await refused(signVaultBundleFlow({ ...request(1, badBundle), bundle: { ...bundle, txId: 'ab'.repeat(32) } }, background(1)))).toMatch(/^bundle-invalid/);
    expect(wiped(badBundle)).toBe(true);
    const expired = keyOf(1);
    expect(await refused(signVaultBundleFlow(request(1, expired), background(1, PRF_WALLET, { currentSlot: () => TIP + 400_000 })))).toMatch(/^bundle-refused/);
    expect(wiped(expired)).toBe(true);
  });

  it('never takes handed bytes in place of the password for a recovery-phrase wallet', async () => {
    const wallet = { id: 21, network: 'Preprod', type: WalletType.Normal, encryptionMethod: 'password', encryptedPrivateKey: 'sealed' };
    const bytes = keyOf(1);
    expect(await refused(signVaultBundleFlow(request(1, bytes), background(1, wallet)))).toBe('wrong-password');
    expect(wiped(bytes)).toBe(true);
    // And hardware and Google wallets still do not sign here, bytes or not.
    expect(await refused(signVaultBundleFlow(request(1, keyOf(1)), background(1, { ...wallet, type: WalletType.Ledger })))).toBe('not-supported');
    expect(await refused(signVaultBundleFlow(request(1, keyOf(1)), background(1, { ...wallet, encryptionMethod: 'mpc' })))).toBe('not-supported');
  });
});
