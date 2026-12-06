/**
 * A vault transaction as the Trezor signs it (GV-107, issue 1863): the Connect request in
 * `MULTISIG_TRANSACTION` mode, and whether the device can sign the body at all.
 *
 * Like a Ledger, the device rebuilds the body from the request's fields and hashes its own
 * serialization, so a body in any other encoding cannot be signed by a Trezor owner, whoever built
 * it. `isTrezorSignable` refuses such a body before the device is asked:
 * 1. it does not act as the vault's DRep: the firmware has no DRep certificate, no vote, no
 *    proposal, treasury or donation field (`GOVERNANCE`, said apart: the screen names the other ways);
 * 2. the body is in canonical CBOR, as the device writes it (the Ledger's own checks,
 *    `canonicalProblem` and `bodyShapeProblem`: definite lengths, canonical key order, sets tagged
 *    alike, no empty collections);
 * 3. every certificate and withdrawal credential is a script, and there is no collateral or
 *    reference input (`scriptOnlyProblem`);
 * 4. it maps to a Connect request (`txToTrezor`, with no wallet keys: every credential by its hash,
 *    every output by its address), and the request is one multisig mode takes
 *    (`multisigRequestProblem`, read from `sign_tx/multisig_signer.py`).
 * The device's own hash, compared with the bundle's transaction id after signing, stays the last check.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import type * as Trezor from '@trezor/connect-webextension';
import * as PROTO from '@trezor/protobuf/lib/definitions';
import type { Keys } from '@/models/types';
import { DREP_ROLE, ROLE, type VaultNetwork } from '@/shared/gerovault';
import { CIP1854_ACCOUNT_PATH } from '@/shared/gerovault/paths';
import { hexToBytes } from '@/shared/gerovault/cbor';
import { bodyShapeProblem, canonicalProblem, scriptOnlyProblem } from '@/modules/gerovault/ledger/ledgerVaultTx';
import { txToTrezor } from '@/shared/utils/trezorTxMapping';
import { trezorKeyContext } from '@/shared/utils/trezorWitnesses';
import { governanceProblem } from './trezorVaultRules';

export { governanceProblem, trezorGovernanceRefused } from './trezorVaultRules';

/** Which of the owner's vault keys a transaction needs. A Trezor is never asked for `drep`. */
export type TrezorWitnessRole = 'payment' | 'stake' | 'drep';

const ROLE_NUMBER: Readonly<Record<TrezorWitnessRole, number>> = { payment: ROLE.PAYMENT, stake: ROLE.STAKE, drep: DREP_ROLE };

/** `m/1854'/1815'/0'/role/index`, as BIP32 numbers. */
export function trezorWitnessPath(role: TrezorWitnessRole, index: number): number[] {
  if (!Number.isInteger(index) || index < 0 || index >= 0x80000000) throw new TypeError('Not a vault index');
  return [...CIP1854_ACCOUNT_PATH, ROLE_NUMBER[role], index];
}

const HARDENED = 0x80000000;
/** `m/1854'/1815'/0'/0/3`, as Connect takes a path. */
const pathString = (path: readonly number[]): string => ['m', ...path.map(n => (n >= HARDENED ? `${n - HARDENED}'` : String(n)))].join('/');

const CHAIN: Readonly<Record<VaultNetwork, Cardano.ChainId>> = {
  mainnet: Cardano.ChainIds.Mainnet,
  preprod: Cardano.ChainIds.Preprod,
  preview: Cardano.ChainIds.Preview,
};

/** No wallet keys: the request names no path of the wallet's own (multisig mode allows none). */
const NO_KEYS: Keys = { ccCold: [], ccHot: [], change: [], drep105: [], drep129: [], payment: [], script: [], stake: [] };

/** ICARUS_TREZOR, the derivation every Gero Trezor wallet is paired with (`trezor.ts`). */
const DERIVATION = PROTO.CardanoDerivationType.ICARUS_TREZOR;

/**
 * The Connect request for a vault transaction body, in multisig mode, asking for `roles` at `index`.
 * Throws when the body does not map (a combined certificate, a vote).
 */
export async function trezorVaultSignRequest(
  bodyCbor: string,
  vault: { readonly network: VaultNetwork; readonly ownIndex: number; readonly roles: readonly TrezorWitnessRole[] },
): Promise<Trezor.CardanoSignTransaction> {
  if (vault.roles.includes('drep')) throw new Error('A Trezor is never asked for a DRep witness');
  const txBody = Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor));
  const chain = CHAIN[vault.network];
  const outputsFormat = txBody.outputs().map(out => (out.isBabbageOutput()
    ? PROTO.CardanoTxOutputSerializationFormat.MAP_BABBAGE
    : PROTO.CardanoTxOutputSerializationFormat.ARRAY_LEGACY));
  const tx = await txToTrezor(txBody, {
    accountIndex: 0,
    chainId: { networkId: chain.networkId, networkMagic: chain.networkMagic },
    knownAddresses: [],
    keyContext: trezorKeyContext(NO_KEYS, []),
    outputsFormat,
    tagCborSets: txBody.hasTaggedSets(),
  });
  return {
    ...tx,
    signingMode: PROTO.CardanoTxSigningMode.MULTISIG_TRANSACTION,
    additionalWitnessRequests: vault.roles.map(role => pathString(trezorWitnessPath(role, vault.ownIndex))),
    derivationType: DERIVATION,
  } as Trezor.CardanoSignTransaction;
}

const ALLOWED_CERTIFICATES = new Set<number>([
  PROTO.CardanoCertificateType.STAKE_REGISTRATION,
  PROTO.CardanoCertificateType.STAKE_DEREGISTRATION,
  PROTO.CardanoCertificateType.STAKE_DELEGATION,
  PROTO.CardanoCertificateType.STAKE_REGISTRATION_CONWAY,
  PROTO.CardanoCertificateType.STAKE_DEREGISTRATION_CONWAY,
  PROTO.CardanoCertificateType.VOTE_DELEGATION,
]);

/**
 * Why multisig mode refuses `request`, or null: what `multisig_signer.py` and the base signer's
 * checks refuse. No wallet key anywhere (inputs, outputs, certificates, withdrawals, required
 * signers), no collateral or reference inputs, no pool registration.
 */
export function multisigRequestProblem(request: Trezor.CardanoSignTransaction): string | null {
  if (request.inputs.some(input => !!input.path)) return 'an input by path';
  if (request.outputs.some(output => 'addressParameters' in output && !!output.addressParameters)) return 'an output by path';
  for (const certificate of request.certificates ?? []) {
    if (!ALLOWED_CERTIFICATES.has(certificate.type)) return `certificate type ${certificate.type}`;
    if (certificate.path || certificate.keyHash || !certificate.scriptHash) return 'a certificate not on a script';
  }
  if ((request.withdrawals ?? []).some(w => !!w.path || !!w.keyHash || !w.scriptHash)) return 'a withdrawal not from a script';
  if ((request.requiredSigners ?? []).some(signer => !!signer.keyPath)) return 'a required signer by path';
  if ((request.collateralInputs?.length ?? 0) > 0 || request.collateralReturn || request.totalCollateral !== undefined) return 'collateral';
  if ((request.referenceInputs?.length ?? 0) > 0) return 'reference inputs';
  if ((request.mint?.length ?? 0) > 0) return 'minting';
  return null;
}

/**
 * - `GOVERNANCE`: the body acts as a DRep or votes; no Trezor firmware can sign it.
 * - `NOT_CANONICAL`: the body is not in the encoding the device writes.
 * - `NOT_SCRIPT_ONLY`: a key credential, collateral or reference inputs.
 * - `UNMAPPABLE`: the body has something the Connect request does not take (a combined certificate).
 * - `REFUSED_BY_FIRMWARE`: multisig mode refuses the request.
 */
export type TrezorUnsignableReason = 'GOVERNANCE' | 'NOT_CANONICAL' | 'NOT_SCRIPT_ONLY' | 'UNMAPPABLE' | 'REFUSED_BY_FIRMWARE';

export type TrezorSignability = { readonly ok: true } | { readonly ok: false; readonly reason: TrezorUnsignableReason; readonly detail?: string };

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Whether a Trezor can sign this vault transaction body (see the file comment). */
export async function isTrezorSignable(
  bodyCbor: string,
  vault: { readonly network: VaultNetwork; readonly ownIndex: number; readonly roles: readonly TrezorWitnessRole[] },
): Promise<TrezorSignability> {
  let body: Cardano.TxBody;
  try {
    body = Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor)).toCore();
  } catch (error) {
    return { ok: false, reason: 'UNMAPPABLE', detail: message(error) };
  }
  const governance = governanceProblem(body);
  if (governance || vault.roles.includes('drep')) return { ok: false, reason: 'GOVERNANCE', detail: governance ?? 'DRep witness' };
  const bytes = hexToBytes(bodyCbor);
  const problem = bytes ? (canonicalProblem(bytes) ?? bodyShapeProblem(bytes)) : 'not hex';
  if (problem) return { ok: false, reason: 'NOT_CANONICAL', detail: problem };
  const scriptProblem = scriptOnlyProblem(body);
  if (scriptProblem) return { ok: false, reason: 'NOT_SCRIPT_ONLY', detail: scriptProblem };
  let request: Trezor.CardanoSignTransaction;
  try {
    request = await trezorVaultSignRequest(bodyCbor, vault);
  } catch (error) {
    return { ok: false, reason: 'UNMAPPABLE', detail: message(error) };
  }
  const refused = multisigRequestProblem(request);
  if (refused) return { ok: false, reason: 'REFUSED_BY_FIRMWARE', detail: refused };
  return { ok: true };
}
