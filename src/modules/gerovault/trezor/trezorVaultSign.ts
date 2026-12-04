/**
 * Signing a vault transaction on the Trezor (GV-107), page side: Connect needs a page. The worker
 * decides what is signed (`spend/ledgerSignFlow.ts`, with `walletType` Trezor); this file relays.
 * The generic Trezor signer is never used here: it keeps refusing every vault key.
 *
 * 0. A transaction that acts as the vault's DRep or votes is refused at once (`TREZOR_GOVERNANCE`):
 *    no Trezor firmware can sign it, so neither the worker nor the device is asked.
 * 1. PREPARE: the worker checks the request as for any signer and answers the body, the vault index,
 *    the witness roles, the vault's address and the key hash the record holds for each role; it
 *    allows that one transaction. It never allows a DRep witness for a Trezor.
 * 2. Before the device is asked: the body must be one a Trezor can sign (`isTrezorSignable`), or the
 *    owner is told so and nothing is sent to it. The sheet lists what the device will show.
 * 3. The device: the firmware check, BEGIN (the worker uses the allowance up), then
 *    `cardanoSignTransaction` in multisig mode with the vault paths only. The device's transaction
 *    id must be the bundle's, and every witness's key must hash to the record's key of a role
 *    asked (Connect returns the public key, not the path); otherwise nothing is kept. When no
 *    witness is the record's key at all, the device holds another wallet (another Trezor, or the
 *    right one opened with another passphrase): `TREZOR_WRONG_DEVICE`, which names both.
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
import type { VaultNetwork } from '@/shared/gerovault';
import { trezorPrompt } from './trezorPrompt';
import { assertVaultFirmware, signVaultTransaction, withTrezorVaultDevice, type TrezorVaultDevice } from './trezorVaultDevice';
import { TrezorVaultError, trezorVaultFailure, type TrezorVaultErrorCode } from './trezorVaultRules';
import { isTrezorSignable, trezorGovernanceRefused, trezorVaultSignRequest, trezorWitnessPath, type TrezorWitnessRole } from './trezorVaultTx';

export interface TrezorSignPlan {
  readonly txId: string;
  readonly bodyCbor: string;
  readonly network: VaultNetwork;
  readonly ownIndex: number;
  readonly roles: readonly TrezorWitnessRole[];
  /** The vault's own address (bech32): an output paying it is the change. */
  readonly vaultAddress: string;
  /** The key hash the vault record holds for this owner in each role asked. */
  readonly keyHashes: Readonly<Partial<Record<TrezorWitnessRole, string>>>;
}

type Send = (request: { method: string; data: unknown }) => Promise<unknown>;

export interface TrezorVaultSignDeps {
  send: Send;
  /** Runs `use` with Connect; tests stand in. */
  device<T>(use: (device: TrezorVaultDevice) => Promise<T>): Promise<T>;
}

const defaultDeps: TrezorVaultSignDeps = {
  send: request => Messaging.sendToBackgroundFromOptions(request),
  device: use => withTrezorVaultDevice(use),
};

const fail = (code: TrezorVaultErrorCode): never => {
  throw new VaultSpendError('TREZOR', 'The vault transaction was not signed on the Trezor', code);
};

/** The worker's answer, or a `VaultSpendError`: its own codes map as the software signer's do. */
async function call<T>(send: Send, method: string, data: Record<string, unknown>): Promise<T> {
  const reply = await send({ method, data }).catch((error: unknown) => {
    // Why the worker did not answer, for support: the method and the error's name only, never the request.
    debugLog(`GeroVault Trezor: ${method} got no answer (${error instanceof Error ? error.name : typeof error})`);
    return undefined;
  }) as { data?: { success?: unknown; result?: unknown; error?: unknown; detail?: unknown } } | undefined;
  const answer = reply?.data;
  if (!answer) throw new VaultSpendError('UNSUPPORTED_WALLET', 'The background did not answer', 'unavailable');
  if (answer.success === true) return answer.result as T;
  const error = typeof answer.error === 'string' ? answer.error : '';
  const detail = typeof answer.detail === 'string' ? answer.detail : undefined;
  switch (error) {
    case 'not-authorized': return fail('TREZOR_EXPIRED');
    case 'not-accepted': throw new VaultSpendError('VAULT_NOT_ACCEPTED', 'Not accepted');
    case 'network-closed': throw new VaultSpendError('NETWORK_CLOSED', 'Network closed');
    case 'not-owner': throw new VaultSpendError('NOT_AN_OWNER', 'Not an owner');
    case 'bundle-invalid':
    case 'bundle-refused': throw new VaultSpendError('BUNDLE_INVALID', 'Bundle refused', error === 'bundle-refused' ? `refused:${detail ?? ''}` : detail);
    case 'key-mismatch': throw new VaultSpendError('KEY_MISMATCH', 'Key mismatch', detail);
    case 'vault-invalid': throw new VaultSpendError('VAULT_INVALID', 'Vault invalid');
    case 'not-supported':
      if (detail === 'governance') return fail('TREZOR_GOVERNANCE');
      throw new VaultSpendError('UNSUPPORTED_WALLET', 'Not signed', detail);
    default: throw new VaultSpendError('UNSUPPORTED_WALLET', 'Not signed', detail);
  }
}

/** This wallet's witness file for `bundle`, signed on its Trezor. Throws `VaultSpendError`. */
export async function signVaultBundleOnTrezor(
  input: { readonly walletId: number; readonly vaultId: string; readonly bundle: UnsignedTxBundle },
  deps: TrezorVaultSignDeps = defaultDeps,
): Promise<VaultWitnessFile> {
  // A DRep action or a vote: no Trezor can sign it, so nothing is asked of the worker or the device.
  if (trezorGovernanceRefused(input.bundle.bodyCbor)) return fail('TREZOR_GOVERNANCE');
  const plan = await call<TrezorSignPlan>(deps.send, MessageTypes.GEROVAULT_TREZOR_SIGN_PREPARE, {
    walletId: input.walletId,
    vaultId: input.vaultId,
    bundle: input.bundle,
  });
  if (!plan || plan.txId !== input.bundle.txId || plan.bodyCbor !== input.bundle.bodyCbor) return fail('TREZOR_UNSIGNABLE');
  const signable = await isTrezorSignable(plan.bodyCbor, plan);
  if (signable.ok === false) return fail(signable.reason === 'GOVERNANCE' ? 'TREZOR_GOVERNANCE' : 'TREZOR_UNSIGNABLE');
  const request = await trezorVaultSignRequest(plan.bodyCbor, plan);

  trezorPrompt.current = { step: 'sign', sign: devicePreview({ ...plan, paths: plan.roles.map(role => trezorWitnessPath(role, plan.ownIndex)) }) };
  // A device call that fails after BEGIN leaves the worker's allowance used until it expires: the
  // retry prepares again, which replaces it (one allowance per wallet), so it never blocks a retry.
  let witnesses: { role: TrezorWitnessRole; vkey: string; signature: string }[];
  try {
    witnesses = await deps.device(async (device) => {
      await assertVaultFirmware(device);
      await call(deps.send, MessageTypes.GEROVAULT_TREZOR_SIGN_BEGIN, { walletId: input.walletId, vaultId: input.vaultId, txId: plan.txId });
      const result = await signVaultTransaction(device, request);
      if (result.hash !== plan.txId) throw new TrezorVaultError('TREZOR_HASH_MISMATCH');
      await ready();
      const roleOf = (witness: { pubKey: string }): TrezorWitnessRole | undefined => {
        let hash: string;
        try {
          hash = Ed25519PublicKey.fromHex(Ed25519PublicKeyHex(witness.pubKey)).hash().hex();
        } catch {
          return undefined;
        }
        return plan.roles.find(r => plan.keyHashes[r] === hash);
      };
      const roles = result.witnesses.map(roleOf);
      // Not one of the record's keys: this device holds another wallet.
      if (roles.length > 0 && roles.every(role => role === undefined)) throw new TrezorVaultError('TREZOR_WRONG_DEVICE');
      const seen = new Set<TrezorWitnessRole>();
      const kept = result.witnesses.map((witness, i) => {
        const role = roles[i];
        // An extra witness, or the same key twice: not what was asked.
        if (!role || seen.has(role)) throw new TrezorVaultError('TREZOR_WRONG_PATH');
        seen.add(role);
        return { role, vkey: witness.pubKey, signature: witness.signature };
      });
      if (plan.roles.some(role => !seen.has(role))) throw new TrezorVaultError('TREZOR_WRONG_PATH');
      return kept;
    });
  } catch (error) {
    if (error instanceof VaultSpendError) throw error;
    return fail(trezorVaultFailure(error).code);
  } finally {
    trezorPrompt.current = null;
  }

  const file = await call<unknown>(deps.send, MessageTypes.GEROVAULT_TREZOR_SIGN_FINISH, {
    walletId: input.walletId,
    vaultId: input.vaultId,
    txId: plan.txId,
    witnesses,
  });
  if (!file || typeof file !== 'object') return fail('TREZOR_BAD_SIGNATURE');
  return parseWitnessFile(signingFileText(file));
}
