/**
 * Signing a vault transaction on the Ledger (GV-106), page side: the device needs a page. The worker
 * decides what is signed (`ledgerSignFlow.ts`); this file relays.
 *
 * 1. PREPARE: the worker checks the request as for any signer and answers the body, the vault index,
 *    the witness roles and the vault's address; it allows that one transaction.
 * 2. Before the device is asked: the body must be one a Ledger can sign (`isLedgerSignable`), or the
 *    owner is told so and nothing is sent to it. The sheet then lists what the device will show, in
 *    its order: each output (the change back to the vault marked, which the device cannot do), the
 *    fee, and each witness path.
 * 3. The device: the version check and the wallet's own keys (`exportVaultAccountKeys`, the account
 *    keys that also give each witness its public key), BEGIN (the worker uses the allowance up), then
 *    `signTransaction` in multisig mode with the vault paths only. The device's transaction id must
 *    be the bundle's, and every witness must be at a path asked; otherwise nothing is kept.
 * 4. FINISH: the worker checks each witness against the vault record and makes the witness file.
 */
import { Bip32PublicKey, Bip32PublicKeyHex, ready } from '@cardano-sdk/crypto';
import { Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { debugLog } from '@/utils/debug';
import type { Wallet } from '@/models/types';
import type { UnsignedTxBundle, VaultWitnessFile } from '@/modules/gerovault/contracts';
import { signingFileText } from '@/modules/gerovault/spend/bundle';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { parseWitnessFile } from '@/modules/gerovault/spend/witnesses';
import { DREP_ROLE, ROLE, type VaultNetwork } from '@/shared/gerovault';
import { formatLovelaceAsAda } from '@/shared/utils/format';
import { assertOwnLedger } from './ledgerAttester';
import { ledgerPrompt } from './ledgerPrompt';
import { exportVaultAccountKeys, ledgerVaultFailure, withLedgerVaultDevice, type LedgerVaultDevice } from './ledgerVaultDevice';
import { LedgerVaultError, type LedgerVaultErrorCode } from './ledgerVaultRules';
import { isLedgerSignable, ledgerVaultSignRequest, vaultWitnessPath, vaultWitnessRoleOf, type VaultWitnessRole } from './ledgerVaultTx';

export interface LedgerSignPlan {
  readonly txId: string;
  readonly bodyCbor: string;
  readonly network: VaultNetwork;
  readonly ownIndex: number;
  readonly roles: readonly VaultWitnessRole[];
  /** The vault's own address (bech32): an output paying it is the change. */
  readonly vaultAddress: string;
}

type Send = (request: { method: string; data: unknown }) => Promise<unknown>;

export interface LedgerVaultSignDeps {
  send: Send;
  /** Runs `use` on the device; tests stand in. */
  device<T>(use: (device: LedgerVaultDevice) => Promise<T>): Promise<T>;
}

const defaultDeps: LedgerVaultSignDeps = {
  send: request => Messaging.sendToBackgroundFromOptions(request),
  device: use => withLedgerVaultDevice(use),
};

const fail = (code: LedgerVaultErrorCode): never => {
  throw new VaultSpendError('LEDGER', 'The vault transaction was not signed on the Ledger', code);
};

/** The worker's answer, or a `VaultSpendError`: its own codes map as the software signer's do. */
async function call<T>(send: Send, method: string, data: Record<string, unknown>): Promise<T> {
  const reply = await send({ method, data }).catch((error: unknown) => {
    // Why the worker did not answer, for support: the method and the error's name only, never the request.
    debugLog(`GeroVault Ledger: ${method} got no answer (${error instanceof Error ? error.name : typeof error})`);
    return undefined;
  }) as { data?: { success?: unknown; result?: unknown; error?: unknown; detail?: unknown } } | undefined;
  const answer = reply?.data;
  if (!answer) throw new VaultSpendError('UNSUPPORTED_WALLET', 'The background did not answer', 'unavailable');
  if (answer.success === true) return answer.result as T;
  const error = typeof answer.error === 'string' ? answer.error : '';
  const detail = typeof answer.detail === 'string' ? answer.detail : undefined;
  switch (error) {
    case 'not-authorized': return fail('LEDGER_EXPIRED');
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

const ROLE_NUMBER: Readonly<Record<VaultWitnessRole, number>> = { payment: ROLE.PAYMENT, stake: ROLE.STAKE, drep: DREP_ROLE };

/** What the device will show, in its order, for the sheet. */
function devicePreview(plan: LedgerSignPlan) {
  const body = Serialization.TransactionBody.fromCbor(HexBlob(plan.bodyCbor)).toCore();
  return {
    outputs: body.outputs.map(output => ({
      address: output.address,
      ada: formatLovelaceAsAda(output.value.coins),
      assets: output.value.assets?.size ?? 0,
      change: output.address === plan.vaultAddress,
    })),
    fee: formatLovelaceAsAda(body.fee),
    paths: plan.roles.map(role => vaultWitnessPath(role, plan.ownIndex)),
    validFrom: body.validityInterval?.invalidBefore !== undefined,
  };
}

/** This wallet's witness file for `bundle`, signed on its Ledger. Throws `VaultSpendError`. */
export async function signVaultBundleOnLedger(
  input: { readonly walletId: number; readonly vaultId: string; readonly bundle: UnsignedTxBundle; readonly wallet: Pick<Wallet, 'publicKey'> },
  deps: LedgerVaultSignDeps = defaultDeps,
): Promise<VaultWitnessFile> {
  const plan = await call<LedgerSignPlan>(deps.send, MessageTypes.GEROVAULT_LEDGER_SIGN_PREPARE, {
    walletId: input.walletId,
    vaultId: input.vaultId,
    bundle: input.bundle,
  });
  if (!plan || plan.txId !== input.bundle.txId || plan.bodyCbor !== input.bundle.bodyCbor) return fail('LEDGER_UNSIGNABLE');
  if (!(await isLedgerSignable(plan.bodyCbor, plan)).ok) return fail('LEDGER_UNSIGNABLE');
  const request = await ledgerVaultSignRequest(plan.bodyCbor, plan);

  ledgerPrompt.current = { step: 'sign', sign: devicePreview(plan) };
  // A device call that fails after BEGIN leaves the worker's allowance used until it expires: the
  // retry prepares again, which replaces it (one allowance per wallet), so it never blocks a retry.
  let witnesses: { role: VaultWitnessRole; vkey: string; signature: string }[];
  try {
    witnesses = await deps.device(async (device) => {
      const keys = await exportVaultAccountKeys(device);
      assertOwnLedger(input.wallet, keys);
      await call(deps.send, MessageTypes.GEROVAULT_LEDGER_SIGN_BEGIN, { walletId: input.walletId, vaultId: input.vaultId, txId: plan.txId });
      let result: Awaited<ReturnType<LedgerVaultDevice['signTransaction']>>;
      try {
        result = await device.signTransaction(request);
      } catch (error) {
        throw ledgerVaultFailure(error);
      }
      if (result.txHashHex !== plan.txId) throw new LedgerVaultError('LEDGER_HASH_MISMATCH');
      await ready();
      const account = Bip32PublicKey.fromHex(Bip32PublicKeyHex(keys.multisigAccountKey));
      return result.witnesses.map(witness => {
        const role = vaultWitnessRoleOf(witness.path, plan.ownIndex);
        if (!role || !plan.roles.includes(role)) throw new LedgerVaultError('LEDGER_WRONG_PATH');
        return { role, vkey: account.derive([ROLE_NUMBER[role], plan.ownIndex]).toRawKey().hex(), signature: witness.witnessSignatureHex };
      });
    });
  } catch (error) {
    if (error instanceof VaultSpendError) throw error;
    return fail(ledgerVaultFailure(error).code);
  } finally {
    ledgerPrompt.current = null;
  }

  const file = await call<unknown>(deps.send, MessageTypes.GEROVAULT_LEDGER_SIGN_FINISH, {
    walletId: input.walletId,
    vaultId: input.vaultId,
    txId: plan.txId,
    witnesses,
  });
  if (!file || typeof file !== 'object') return fail('LEDGER_BAD_SIGNATURE');
  return parseWitnessFile(signingFileText(file));
}
