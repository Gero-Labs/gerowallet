/**
 * A vault transaction as the Ledger signs it (GV-106, issue 1862): the ledgerjs request in
 * `MULTISIG_TRANSACTION` mode, and whether the device can sign the body at all.
 *
 * The device rebuilds the body from the request's fields and hashes its own serialization, so a body
 * in any other encoding than the one it writes cannot be signed by a Ledger owner, whoever built it.
 * `isLedgerSignable` refuses such a body before the device is asked:
 * 1. the body is in canonical CBOR (CIP-21: definite lengths, minimal heads, map keys in canonical
 *    order and unique), the only form the device writes;
 * 2. it maps to a ledgerjs request (`toLedgerTx`, with the same two corrections the wallet's own
 *    Ledger signer applies: the original datum and script bytes, a testnet network id);
 * 3. ledgerjs's own request checks accept it in `MULTISIG_TRANSACTION` mode with the vault's witness
 *    paths (no device-owned keys or outputs, no collateral, script credentials only);
 * 4. and, read from the body itself, every certificate and withdrawal credential is a script and
 *    every voter a script: `toLedgerTx` hands an unknown key hash to the device as a script hash
 *    (@cardano-sdk/hardware-ledger 0.17.0), which ledgerjs then accepts and the device hashes wrong.
 *
 * Two corrections of `toLedgerTx` here, besides the wallet signer's two: a DRep certificate on a
 * script credential is mapped here (the agent requires it to be the wallet's own DRep key), and the
 * mode is set here rather than taken from the agent (see below).
 * The device's own hash, compared with the bundle's transaction id after signing, stays the last check.
 *
 * The mode is set here, never taken from the agent's `getSigningMode`: that would call a vote by a
 * script DRep a Plutus transaction, which multisig mode signs and Plutus mode does not.
 */
import {
  CertificateType as LedgerCertificateType,
  CredentialParamsType,
  TransactionSigningMode,
  type BIP32Path,
  type Certificate as LedgerCertificate,
  type SignTransactionRequest,
} from '@cardano-foundation/ledgerjs-hw-app-cardano';
import { parseSignTransactionRequest } from '@cardano-foundation/ledgerjs-hw-app-cardano/dist/parsing/transaction';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { toLedgerTx } from '@cardano-sdk/hardware-ledger';
import { HexBlob } from '@cardano-sdk/util';
import { DREP_ROLE, ROLE, type VaultNetwork } from '@/shared/gerovault';
import { hexToBytes } from '@/shared/gerovault/cbor';
import { CIP1854_ACCOUNT_PATH } from '@/shared/gerovault/paths';
import { outputFormat, withOriginalBytes } from '@/shared/utils/ledgerSignTransaction';

/** Which of the owner's vault keys a transaction needs: payment `0/i`, stake `2/i`, DRep `3/i`. */
export type VaultWitnessRole = 'payment' | 'stake' | 'drep';

const ROLE_NUMBER: Readonly<Record<VaultWitnessRole, number>> = { payment: ROLE.PAYMENT, stake: ROLE.STAKE, drep: DREP_ROLE };

/** `m/1854'/1815'/0'/role/index`, as ledgerjs takes a path. */
export function vaultWitnessPath(role: VaultWitnessRole, index: number): BIP32Path {
  if (!Number.isInteger(index) || index < 0 || index >= 0x80000000) throw new TypeError('Not a vault index');
  return [...CIP1854_ACCOUNT_PATH, ROLE_NUMBER[role], index];
}

/** The role of a path the device returned a witness for, or null for any other path. */
export function vaultWitnessRoleOf(path: readonly number[], index: number): VaultWitnessRole | null {
  for (const role of Object.keys(ROLE_NUMBER) as VaultWitnessRole[]) {
    const want = vaultWitnessPath(role, index);
    if (path.length === want.length && path.every((n, i) => n === want[i])) return role;
  }
  return null;
}

const CHAIN: Readonly<Record<VaultNetwork, Cardano.ChainId>> = {
  mainnet: Cardano.ChainIds.Mainnet,
  preprod: Cardano.ChainIds.Preprod,
  preview: Cardano.ChainIds.Preview,
};

/** The ledgerjs request for a vault transaction body, in multisig mode, asking for `roles` at `index`. */
export async function ledgerVaultSignRequest(
  bodyCbor: string,
  vault: { readonly network: VaultNetwork; readonly ownIndex: number; readonly roles: readonly VaultWitnessRole[] },
): Promise<SignTransactionRequest> {
  const txBody = Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor));
  const body = txBody.toCore();
  const outputs = txBody.outputs();
  const collateralReturn = txBody.collateralReturn();
  // DRep certificates are mapped here; the agent maps the rest.
  const certificates = body.certificates ?? [];
  const others = certificates.filter(c => !DREP_CERTIFICATES.has(c.__typename));
  const tx = await toLedgerTx({ ...body, certificates: others.length > 0 ? others : undefined }, {
    accountIndex: 0,
    chainId: CHAIN[vault.network],
    outputsFormat: outputs.map(outputFormat),
    collateralReturnFormat: outputFormat(collateralReturn),
    knownAddresses: [],
    txInKeyPathMap: {},
  });
  tx.outputs = tx.outputs.map((ledgerOutput, i) => withOriginalBytes(ledgerOutput, outputs[i]));
  if (tx.collateralOutput && collateralReturn) tx.collateralOutput = withOriginalBytes(tx.collateralOutput, collateralReturn);
  tx.includeNetworkId = body.networkId !== undefined;
  if (others.length !== certificates.length) {
    const mapped = [...(tx.certificates ?? [])];
    tx.certificates = certificates.map(c => (DREP_CERTIFICATES.has(c.__typename) ? drepCertificate(c) : (mapped.shift() as LedgerCertificate)));
  }
  return {
    signingMode: TransactionSigningMode.MULTISIG_TRANSACTION,
    tx,
    additionalWitnessPaths: vault.roles.map(role => vaultWitnessPath(role, vault.ownIndex)),
    options: { tagCborSets: txBody.hasTaggedSets() },
  };
}

const DREP_CERTIFICATES = new Set<Cardano.CertificateType>([
  Cardano.CertificateType.RegisterDelegateRepresentative,
  Cardano.CertificateType.UnregisterDelegateRepresentative,
  Cardano.CertificateType.UpdateDelegateRepresentative,
]);

function scriptCredential(credential: Cardano.Credential): { type: CredentialParamsType.SCRIPT_HASH; scriptHashHex: string } {
  if (credential.type !== Cardano.CredentialType.ScriptHash) throw new Error('A DRep certificate in a vault transaction is on a script');
  return { type: CredentialParamsType.SCRIPT_HASH, scriptHashHex: credential.hash };
}

const anchorOf = (anchor: Cardano.Anchor | null | undefined) => (anchor ? { url: anchor.url, hashHex: anchor.dataHash } : null);

/** A DRep certificate on the vault's DRep script, as ledgerjs takes it. */
function drepCertificate(certificate: Cardano.Certificate): LedgerCertificate {
  switch (certificate.__typename) {
    case Cardano.CertificateType.RegisterDelegateRepresentative:
      return { type: LedgerCertificateType.DREP_REGISTRATION, params: { dRepCredential: scriptCredential(certificate.dRepCredential), deposit: certificate.deposit, anchor: anchorOf(certificate.anchor) } };
    case Cardano.CertificateType.UnregisterDelegateRepresentative:
      return { type: LedgerCertificateType.DREP_DEREGISTRATION, params: { dRepCredential: scriptCredential(certificate.dRepCredential), deposit: certificate.deposit } };
    case Cardano.CertificateType.UpdateDelegateRepresentative:
      return { type: LedgerCertificateType.DREP_UPDATE, params: { dRepCredential: scriptCredential(certificate.dRepCredential), anchor: anchorOf(certificate.anchor) } };
    default:
      throw new Error('Not a DRep certificate');
  }
}

/** The credentials a certificate names (stake, DRep, committee cold), or null for a pool certificate. */
function certificateCredentials(certificate: Cardano.Certificate): Cardano.Credential[] | null {
  if (certificate.__typename === Cardano.CertificateType.PoolRegistration || certificate.__typename === Cardano.CertificateType.PoolRetirement) return null;
  const c = certificate as unknown as Record<string, unknown>;
  return ['stakeCredential', 'dRepCredential', 'coldCredential']
    .map(field => c[field] as Cardano.Credential | undefined)
    .filter((credential): credential is Cardano.Credential => !!credential && typeof credential === 'object');
}

/** Why the body names anything but scripts where multisig mode allows only scripts, or null. */
export function scriptOnlyProblem(body: Cardano.TxBody): string | null {
  for (const certificate of body.certificates ?? []) {
    const credentials = certificateCredentials(certificate);
    if (credentials === null) return 'pool certificate';
    if (credentials.some(credential => credential.type !== Cardano.CredentialType.ScriptHash)) return 'certificate on a key';
  }
  for (const withdrawal of body.withdrawals ?? []) {
    const credential = Cardano.Address.fromString(withdrawal.stakeAddress)?.asReward()?.getPaymentCredential();
    if (credential?.type !== Cardano.CredentialType.ScriptHash) return 'withdrawal from a key';
  }
  for (const procedure of body.votingProcedures ?? []) {
    const voter = procedure.voter.__typename;
    if (voter !== Cardano.VoterType.dRepScriptHash && voter !== Cardano.VoterType.ccHotScriptHash) return 'voter that is not a script';
  }
  if ((body.collaterals?.length ?? 0) > 0 || (body.referenceInputs?.length ?? 0) > 0 || body.collateralReturn || body.totalCollateral !== undefined) return 'collateral or reference inputs';
  return null;
}

/**
 * - `NOT_CANONICAL`: the body is not in the encoding the device writes.
 * - `UNMAPPABLE`: the body has something the ledgerjs mapping does not take.
 * - `REFUSED_BY_APP`: ledgerjs refuses the request in multisig mode.
 * - `NOT_SCRIPT_ONLY`: the body names a key credential, a key voter or collateral.
 */
export type LedgerUnsignableReason = 'NOT_CANONICAL' | 'UNMAPPABLE' | 'REFUSED_BY_APP' | 'NOT_SCRIPT_ONLY';

export type LedgerSignability = { readonly ok: true } | { readonly ok: false; readonly reason: LedgerUnsignableReason; readonly detail?: string };

/** Whether a Ledger can sign this vault transaction body (see the file comment). */
export async function isLedgerSignable(
  bodyCbor: string,
  vault: { readonly network: VaultNetwork; readonly ownIndex: number; readonly roles: readonly VaultWitnessRole[] },
): Promise<LedgerSignability> {
  const bytes = hexToBytes(bodyCbor);
  const problem = bytes ? (canonicalProblem(bytes) ?? bodyShapeProblem(bytes)) : 'not hex';
  if (problem) return { ok: false, reason: 'NOT_CANONICAL', detail: problem };
  let scriptProblem: string | null;
  try {
    scriptProblem = scriptOnlyProblem(Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor)).toCore());
  } catch (error) {
    return { ok: false, reason: 'UNMAPPABLE', detail: error instanceof Error ? error.message : String(error) };
  }
  if (scriptProblem) return { ok: false, reason: 'NOT_SCRIPT_ONLY', detail: scriptProblem };
  let request: SignTransactionRequest;
  try {
    request = await ledgerVaultSignRequest(bodyCbor, vault);
  } catch (error) {
    return { ok: false, reason: 'UNMAPPABLE', detail: error instanceof Error ? error.message : String(error) };
  }
  try {
    parseSignTransactionRequest(request);
  } catch (error) {
    return { ok: false, reason: 'REFUSED_BY_APP', detail: error instanceof Error ? error.message : String(error) };
  }
  return { ok: true };
}

// ---- what the device writes back ---------------------------------------------------------------

/** Body fields that are sets: one `tagCborSets` flag (read off the inputs) tags every one of them on the device. */
const SET_FIELDS = new Set([0, 4, 13, 14, 18, 20]);
/** Body fields the ledger rules require non-empty; an empty one would not come back from the mapping as it was. */
const NON_EMPTY_FIELDS = new Set([0, 4, 5, 9, 13, 14, 18, 19, 20]);
const OUTPUTS = 1;
const MINT = 9;
const COLLATERAL_RETURN = 16;

/**
 * Why a canonical body would not be the body the device builds again from the mapped request, or
 * null. The device re-encodes the body from ledgerjs's fields, and those come from the SDK's core
 * value: sets tagged all alike, by the inputs; an output's tokens as a flat list (an empty token map,
 * or a policy with no tokens, is lost); empty collections and zero quantities have no place in it.
 * Such a body would be signed only to be refused for a different transaction id afterwards.
 * `bytes` must already be canonical (`canonicalProblem`).
 */
export function bodyShapeProblem(bytes: Uint8Array): string | null {
  const top = argument(bytes, 0);
  if (top.major !== 5) return 'body is not a map';
  let p = top.next;
  let tagged: boolean | undefined;
  for (let i = 0; i < top.value; i++) {
    const key = argument(bytes, p);
    if (key.major !== 0) return 'body key is not a number';
    let at = key.next;
    const end = item(bytes, at, 0);
    let head = argument(bytes, at);
    if (head.major === 6) {
      if (head.value !== 258 || !SET_FIELDS.has(key.value)) return `field ${key.value} is tagged`;
      at = head.next;
      head = argument(bytes, at);
    }
    if (SET_FIELDS.has(key.value)) {
      const isTagged = at !== key.next;
      if (tagged !== undefined && tagged !== isTagged) return 'sets tagged differently';
      tagged = isTagged;
    }
    if (NON_EMPTY_FIELDS.has(key.value) && (head.major === 4 || head.major === 5) && head.value === 0) return `field ${key.value} is empty`;
    const fieldProblem = key.value === OUTPUTS ? outputsProblem(bytes, at)
      : key.value === COLLATERAL_RETURN ? outputProblem(bytes, at)
        : key.value === MINT ? tokensProblem(bytes, at)
          : null;
    if (fieldProblem) return `field ${key.value}: ${fieldProblem}`;
    p = end;
  }
  return null;
}

function outputsProblem(bytes: Uint8Array, at: number): string | null {
  const list = argument(bytes, at);
  if (list.major !== 4) return 'not a list';
  let p = list.next;
  for (let i = 0; i < list.value; i++) {
    const problem = outputProblem(bytes, p);
    if (problem) return `output ${i}: ${problem}`;
    p = item(bytes, p, 0);
  }
  return null;
}

/** An output's amount: `[address, amount, …]` or `{0: address, 1: amount, …}`. */
function outputProblem(bytes: Uint8Array, at: number): string | null {
  const head = argument(bytes, at);
  if (head.major === 4) return head.value >= 2 ? amountProblem(bytes, item(bytes, head.next, 0)) : 'too short';
  if (head.major !== 5) return 'not an output';
  let p = head.next;
  for (let i = 0; i < head.value; i++) {
    const key = argument(bytes, p);
    const valueAt = item(bytes, p, 0);
    if (key.major === 0 && key.value === 1) return amountProblem(bytes, valueAt);
    p = item(bytes, valueAt, 0);
  }
  return null;
}

function amountProblem(bytes: Uint8Array, at: number): string | null {
  const head = argument(bytes, at);
  if (head.major === 0) return null;
  if (head.major !== 4 || head.value !== 2) return 'amount is not [coin, tokens]';
  return tokensProblem(bytes, item(bytes, head.next, 0));
}

/** `{ policy: { name: quantity } }`, with every map non-empty and no zero quantity. */
function tokensProblem(bytes: Uint8Array, at: number): string | null {
  const policies = argument(bytes, at);
  if (policies.major !== 5) return 'tokens are not a map';
  if (policies.value === 0) return 'empty token map';
  let p = policies.next;
  for (let i = 0; i < policies.value; i++) {
    const namesAt = item(bytes, p, 0);
    const names = argument(bytes, namesAt);
    if (names.major !== 5) return 'policy tokens are not a map';
    if (names.value === 0) return 'a policy with no tokens';
    let q = names.next;
    for (let j = 0; j < names.value; j++) {
      const quantityAt = item(bytes, q, 0);
      const quantity = argument(bytes, quantityAt);
      if (quantity.major === 0 && quantity.value === 0) return 'a zero quantity';
      q = item(bytes, quantityAt, 0);
    }
    p = q;
  }
  return null;
}

// ---- canonical CBOR (CIP-21) -------------------------------------------------------------------

/** Tags a transaction body may carry: 24 (embedded CBOR: an inline datum, a reference script), 258 (a set). */
const BODY_TAGS = new Set([24, 258]);
const MAX_DEPTH = 32;

/** RFC 7049 canonical key order: shorter encodings first, then bytewise. */
function before(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return a.length < b.length;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

/** Why `bytes` is not one canonical CBOR item, or null when it is. Byte strings are not looked into. */
export function canonicalProblem(bytes: Uint8Array): string | null {
  try {
    const end = item(bytes, 0, 0);
    return end === bytes.length ? null : 'trailing bytes';
  } catch (error) {
    return error instanceof Error ? error.message : 'malformed';
  }
}

function argument(bytes: Uint8Array, at: number): { major: number; value: number; next: number } {
  if (at >= bytes.length) throw new Error('truncated');
  const major = bytes[at] >> 5;
  const info = bytes[at] & 0x1f;
  if (info < 24) return { major, value: info, next: at + 1 };
  if (info === 31) throw new Error('indefinite length');
  if (info > 27) throw new Error('reserved head');
  const size = 1 << (info - 24);
  if (at + 1 + size > bytes.length) throw new Error('truncated');
  let value = 0;
  for (let i = 1; i <= size; i++) value = value * 256 + bytes[at + i];
  const floor = size === 1 ? 24 : 2 ** (8 * (size / 2));
  if (value < floor) throw new Error('non-minimal head');
  return { major, value, next: at + 1 + size };
}

function item(bytes: Uint8Array, at: number, depth: number): number {
  if (depth > MAX_DEPTH) throw new Error('too deep');
  const { major, value, next } = argument(bytes, at);
  switch (major) {
    case 0:
    case 1:
      return next;
    case 2:
    case 3:
      if (next + value > bytes.length) throw new Error('truncated');
      return next + value;
    case 4: {
      let p = next;
      for (let i = 0; i < value; i++) p = item(bytes, p, depth + 1);
      return p;
    }
    case 5: {
      let p = next;
      let previous: Uint8Array | null = null;
      for (let i = 0; i < value; i++) {
        const keyEnd = item(bytes, p, depth + 1);
        const key = bytes.subarray(p, keyEnd);
        if (previous && !before(previous, key)) throw new Error('map keys out of order or repeated');
        previous = key;
        p = item(bytes, keyEnd, depth + 1);
      }
      return p;
    }
    case 6:
      if (!BODY_TAGS.has(value)) throw new Error(`tag ${value}`);
      return item(bytes, next, depth + 1);
    default:
      // `null` is a value of the body (an anchor that is not there); floats and other simple values are not.
      if (bytes[at] === 0xf6) return next;
      throw new Error('float or simple value');
  }
}
