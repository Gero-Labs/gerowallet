/**
 * Signing a vault transaction on the Keystone (GV-108), page side: the device is reached by QR
 * codes from a page. The worker decides what is signed (`ledgerSignFlow.ts`, Keystone messages); this
 * file relays.
 *
 * 1. PREPARE: the worker checks the request as for any signer and answers the body, the vault index,
 *    the witness roles, the key hash the record holds for each, and the vault's address; it allows
 *    that one transaction.
 * 2. The request: the body as a full transaction (never the hash-only request), no UTxOs, and the
 *    vault keys of those roles as extra signers (`vaultSignRequest`). The sheet lists what the device
 *    will show (`devicePreview.ts`); the device does not show which keys sign, so neither does the
 *    sheet claim it.
 * 3. BEGIN (the worker uses the allowance up), then the QR code; the camera reads the device's answer,
 *    whose request id must be this one's and whose every signature must verify over the transaction
 *    id. Each witness's key must hash to the record's key for one asked role, once.
 * 4. FINISH: the worker checks each witness against the vault record and makes the witness file.
 */
import { Ed25519PublicKey, Ed25519PublicKeyHex, ready } from '@cardano-sdk/crypto';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { debugLog } from '@/utils/debug';
import type { UnsignedTxBundle, VaultWitnessFile } from '@/modules/gerovault/contracts';
import { signingFileText } from '@/modules/gerovault/spend/bundle';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { parseWitnessFile } from '@/modules/gerovault/spend/witnesses';
import { devicePreview } from '@/modules/gerovault/ledger/devicePreview';
import { DREP_ROLE, ROLE, type VaultNetwork } from '@/shared/gerovault';
import { CIP1854_ACCOUNT_PATH } from '@/shared/gerovault/paths';
import { askKeystone, type KeystonePrompt, type ScannedUR } from './keystonePrompt';
import { SIGN_ANSWER, readVaultWitnesses, vaultSignRequest, vaultTxForDevice } from './keystoneVaultDevice';
import { KeystoneVaultError, keystoneFingerprint, keystoneVaultFailure, type KeystoneVaultErrorCode } from './keystoneVaultRules';

export interface KeystoneSignPlan {
  readonly txId: string;
  readonly bodyCbor: string;
  readonly network: VaultNetwork;
  readonly ownIndex: number;
  readonly roles: readonly VaultWitnessRole[];
  readonly vaultAddress: string;
  readonly keyHashes: Readonly<Partial<Record<VaultWitnessRole, string>>>;
}

type Send = (request: { method: string; data: unknown }) => Promise<unknown>;

export interface KeystoneVaultSignDeps {
  send: Send;
  /** Shows a request and waits for the device's answer (the QR sheet); tests stand in. */
  ask(prompt: KeystonePrompt): Promise<ScannedUR>;
}

const defaultDeps: KeystoneVaultSignDeps = {
  send: request => Messaging.sendToBackgroundFromOptions(request),
  ask: askKeystone,
};

const fail = (code: KeystoneVaultErrorCode): never => {
  throw new VaultSpendError('KEYSTONE', 'The vault transaction was not signed on the Keystone', code);
};

/** The worker's answer, or a `VaultSpendError`: its own codes map as the software signer's do. */
async function call<T>(send: Send, method: string, data: Record<string, unknown>): Promise<T> {
  const reply = await send({ method, data }).catch((error: unknown) => {
    // Why the worker did not answer, for support: the method and the error's name only, never the request.
    debugLog(`GeroVault Keystone: ${method} got no answer (${error instanceof Error ? error.name : typeof error})`);
    return undefined;
  }) as { data?: { success?: unknown; result?: unknown; error?: unknown; detail?: unknown } } | undefined;
  const answer = reply?.data;
  if (!answer) throw new VaultSpendError('UNSUPPORTED_WALLET', 'The background did not answer', 'unavailable');
  if (answer.success === true) return answer.result as T;
  const error = typeof answer.error === 'string' ? answer.error : '';
  const detail = typeof answer.detail === 'string' ? answer.detail : undefined;
  switch (error) {
    case 'not-authorized': return fail('KEYSTONE_EXPIRED');
    case 'not-accepted': throw new VaultSpendError('VAULT_NOT_ACCEPTED', 'Not accepted');
    case 'network-closed': throw new VaultSpendError('NETWORK_CLOSED', 'Network closed');
    case 'not-owner': throw new VaultSpendError('NOT_AN_OWNER', 'Not an owner');
    case 'bundle-invalid':
    case 'bundle-refused': throw new VaultSpendError('BUNDLE_INVALID', 'Bundle refused', error === 'bundle-refused' ? `refused:${detail ?? ''}` : detail);
    case 'key-mismatch': throw new VaultSpendError('KEY_MISMATCH', 'Key mismatch', detail);
    case 'vault-invalid': throw new VaultSpendError('VAULT_INVALID', 'Vault invalid');
    default: throw new VaultSpendError('UNSUPPORTED_WALLET', 'Not signed', detail);
  }
}

/** The owner's vault keys a transaction needs (the worker's `LedgerWitnessRole`). */
export type VaultWitnessRole = 'payment' | 'stake' | 'drep';

const ROLE_NUMBER: Readonly<Record<VaultWitnessRole, number>> = { payment: ROLE.PAYMENT, stake: ROLE.STAKE, drep: DREP_ROLE };
const HARDENED = 0x80000000;

/** `[1854', 1815', 0', role, index]` as BIP32 numbers, and as `m/1854'/1815'/0'/role/index`. */
function witnessPath(role: VaultWitnessRole, index: number): { readonly numbers: readonly number[]; readonly text: string } {
  if (!Number.isInteger(index) || index < 0 || index >= HARDENED) throw new KeystoneVaultError('KEYSTONE_WRONG_KEY');
  const numbers = [...CIP1854_ACCOUNT_PATH, ROLE_NUMBER[role], index];
  return { numbers, text: ['m', ...numbers.map(n => (n >= HARDENED ? `${n - HARDENED}'` : String(n)))].join('/') };
}

/** This wallet's witness file for `bundle`, signed on its Keystone. Throws `VaultSpendError`. */
export async function signVaultBundleOnKeystone(
  input: { readonly walletId: number; readonly vaultId: string; readonly bundle: UnsignedTxBundle; readonly wallet: { readonly xfp?: string } },
  deps: KeystoneVaultSignDeps = defaultDeps,
): Promise<VaultWitnessFile> {
  let xfp: string;
  try {
    xfp = keystoneFingerprint(input.wallet);
  } catch (error) {
    return fail(keystoneVaultFailure(error).code);
  }
  const plan = await call<KeystoneSignPlan>(deps.send, MessageTypes.GEROVAULT_KEYSTONE_SIGN_PREPARE, {
    walletId: input.walletId,
    vaultId: input.vaultId,
    bundle: input.bundle,
  });
  if (!plan || plan.txId !== input.bundle.txId || plan.bodyCbor !== input.bundle.bodyCbor || !plan.roles?.length) return fail('KEYSTONE_WRONG_KEY');
  const signers = plan.roles.map(role => {
    const keyHash = plan.keyHashes?.[role];
    if (!(role in ROLE_NUMBER) || typeof keyHash !== 'string' || !/^[0-9a-f]{56}$/.test(keyHash)) return fail('KEYSTONE_WRONG_KEY');
    const path = witnessPath(role, plan.ownIndex);
    return { role, keyHash, path: path.text, numbers: path.numbers };
  });

  let witnesses: { role: VaultWitnessRole; vkey: string; signature: string }[];
  try {
    // Before BEGIN: a body the firmware cannot read never uses the allowance.
    const { request, requestId } = vaultSignRequest({ txCbor: vaultTxForDevice(plan.bodyCbor, input.bundle.auxiliaryDataCbor), xfp, signers });
    await call(deps.send, MessageTypes.GEROVAULT_KEYSTONE_SIGN_BEGIN, { walletId: input.walletId, vaultId: input.vaultId, txId: plan.txId });
    const answer = await deps.ask({
      step: 'sign',
      sign: devicePreview({ ...plan, paths: signers.map(s => s.numbers) }),
      request,
      answerTypes: [SIGN_ANSWER],
    });
    const read = await readVaultWitnesses(answer, requestId, plan.txId);
    await ready();
    const byRole = new Map<VaultWitnessRole, { role: VaultWitnessRole; vkey: string; signature: string }>();
    for (const witness of read) {
      const hash = Ed25519PublicKey.fromHex(Ed25519PublicKeyHex(witness.vkey)).hash().hex();
      const signer = signers.find(s => s.keyHash === hash);
      // A key that was not asked, or one asked twice: none of the answer is kept.
      if (!signer || byRole.has(signer.role)) throw new KeystoneVaultError('KEYSTONE_WRONG_KEY');
      byRole.set(signer.role, { role: signer.role, vkey: witness.vkey, signature: witness.signature });
    }
    if (signers.some(s => !byRole.has(s.role))) throw new KeystoneVaultError('KEYSTONE_WRONG_KEY');
    witnesses = signers.map(s => byRole.get(s.role)!);
  } catch (error) {
    if (error instanceof VaultSpendError) throw error;
    return fail(keystoneVaultFailure(error).code);
  }

  const file = await call<unknown>(deps.send, MessageTypes.GEROVAULT_KEYSTONE_SIGN_FINISH, {
    walletId: input.walletId,
    vaultId: input.vaultId,
    txId: plan.txId,
    witnesses,
  });
  if (!file || typeof file !== 'object') return fail('KEYSTONE_BAD_SIGNATURE');
  return parseWitnessFile(signingFileText(file));
}
