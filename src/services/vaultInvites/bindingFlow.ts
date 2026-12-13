/**
 * The pieces of the device binding exchange (`PROTOCOL.md` section 9) that need a key but no
 * network: this device's own binding, the setup's manifest, this device's acknowledgement of it,
 * and the funding gate's answer for a stored vault. `inviteService.ts` puts them in order.
 *
 * Background only: the binding is signed by the vault device key and attested by the wallet's
 * vault payment key, and neither leaves the worker.
 */
import {
  bindingDeviceDigest,
  bindingDigest,
  checkManifestBeforeAck,
  decodeManifest,
  decodeParticipantBinding,
  deriveRoleKeys,
  deviceBinding,
  encodeManifest,
  encodeParticipantBinding,
  fundingVerified,
  multisigAccountPublicKey,
  newManifest,
  vaultPublicKeysFromHex,
  verificationDigest,
  type CosignerVerification,
  type ManifestAckResult,
  type OwnerDeviceBinding,
  type VaultManifest,
  type VaultNetwork,
} from '@/shared/gerovault';
import { WIRE_NETWORK, inviteVault, type InviteNetwork, type InviteVaultKeys } from '@/shared/gerovault/invite';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { signWithDeviceKey, type DeviceVaultKey } from './deviceVaultKey';
import type { VaultKeyMaterial } from './inviteKeys';
import type { StoredAckContext, StoredDevice } from './inviteRecords';

const wire = (network: VaultNetwork): InviteNetwork => WIRE_NETWORK[network] as InviteNetwork;

export function rawKeys(payment: string, stake: string): InviteVaultKeys {
  const p = hexToBytes(payment);
  const s = hexToBytes(stake);
  if (p?.length !== 32 || s?.length !== 32) throw new TypeError('A vault key is 32 bytes of hex');
  return { payment: p, stake: s };
}

export const bindingHex = (binding: OwnerDeviceBinding): string => bytesToHex(encodeParticipantBinding(binding));

/** A stored binding (canonical CBOR hex) back as a binding, or undefined when it does not read. */
export function bindingOfHex(hex: string | undefined): OwnerDeviceBinding | undefined {
  const bytes = typeof hex === 'string' ? hexToBytes(hex) : undefined;
  return bytes ? decodeParticipantBinding(bytes) : undefined;
}

/**
 * This device's binding for `vaultId`: the vault device key as `ed25519Pub`, the device invite key
 * as `x25519Pub`, signed by the device key and attested by the owner's vault payment key (the one
 * approval `material` stands for). Throws `GeroVaultError` or `OwnAccountKeyError`.
 */
export async function makeOwnBinding(input: {
  readonly vaultId: string;
  readonly network: VaultNetwork;
  readonly label: string;
  readonly material: Pick<VaultKeyMaterial, 'payment' | 'stake' | 'attest'>;
  readonly deviceKey: DeviceVaultKey;
  readonly inviteKey: Uint8Array;
}): Promise<OwnerDeviceBinding> {
  const body = deviceBinding({
    vaultId: input.vaultId,
    role: 'owner',
    vaultKeys: vaultPublicKeysFromHex(input.material.payment, input.material.stake),
    ed25519Pub: bytesToHex(input.deviceKey.publicKey),
    x25519Pub: bytesToHex(input.inviteKey),
    label: input.label,
  });
  const deviceSig = signWithDeviceKey(input.deviceKey, bindingDeviceDigest(body));
  const attestation = await input.material.attest({ kind: 'binding', digest: bindingDigest(body), network: input.network });
  return { ...body, deviceSig, attestation };
}

export interface SetupOwner {
  readonly payment: string;
  readonly stake: string;
  readonly binding?: OwnerDeviceBinding;
}

/** The first manifest of a setup's vault with the bindings there are so far. Throws `GeroVaultError`. */
export async function setupManifest(input: {
  readonly network: VaultNetwork;
  readonly threshold: number;
  readonly owners: readonly SetupOwner[];
  /** Unix seconds. */
  readonly revisedAt: number;
  /** Keyless entries of the final manifest (GV-153): each a complete, admitted binding. */
  readonly viewers?: readonly OwnerDeviceBinding[];
  readonly proposers?: readonly OwnerDeviceBinding[];
}): Promise<{ manifest: VaultManifest; cbor: string; vaultId: string }> {
  const vault = await inviteVault(wire(input.network), input.threshold, input.owners.map(o => rawKeys(o.payment, o.stake)));
  const manifest = newManifest({
    vault: vault.scripts,
    network: input.network,
    owners: input.owners.map(o => ({ vaultKeys: vaultPublicKeysFromHex(o.payment, o.stake), devices: o.binding ? [o.binding] : [] })),
    ...(input.viewers?.length ? { viewers: input.viewers.map(b => ({ devices: [b] })) } : {}),
    ...(input.proposers?.length ? { proposers: input.proposers.map(b => ({ devices: [b] })) } : {}),
    revisedAt: input.revisedAt,
  });
  return { manifest, cbor: encodeManifest(manifest), vaultId: vault.vaultId };
}

/** The vault id of a setup's owners, before anything is signed. */
export async function setupVaultId(network: VaultNetwork, threshold: number, owners: readonly Pick<SetupOwner, 'payment' | 'stake'>[]): Promise<string> {
  return (await inviteVault(wire(network), threshold, owners.map(o => rawKeys(o.payment, o.stake)))).vaultId;
}

/**
 * This device's check of a manifest (`checkManifestBeforeAck`), from what it kept: its own account
 * public key and index (so its own entry is compared with keys derived here) and its device keys
 * (so its own binding must be in the manifest). Never throws.
 */
export async function acknowledge(manifest: VaultManifest, context: Pick<StoredAckContext, 'accountKey' | 'ownIndex' | 'device'>): Promise<ManifestAckResult> {
  try {
    const roleKeys = await deriveRoleKeys(multisigAccountPublicKey(context.accountKey));
    return await checkManifestBeforeAck({
      manifest,
      network: manifest.network,
      own: { kind: 'participant', roleKeys, index: context.ownIndex, role: 'owner', device: context.device },
      accepted: [],
    });
  } catch {
    return { ok: false, code: 'INVALID_INPUT' };
  }
}

/**
 * The funding gate for a stored vault (spec 6.1): this device's acknowledgement of the stored
 * manifest, made again here, and its verification records. False on any doubt: no manifest, no
 * kept context (a vault not set up by invitation), an owner without a binding, a cosigner not
 * verified. Never throws.
 */
export async function vaultFundingVerified(record: Pick<VaultRecord, 'status' | 'manifest' | 'verifications' | 'vaultId'> | undefined, context: StoredAckContext | undefined): Promise<boolean> {
  try {
    if (!record || record.status !== 'accepted' || !record.manifest || !context || context.vaultId !== record.vaultId) return false;
    const decoded = decodeManifest(record.manifest.cbor);
    if (decoded.ok !== true) return false;
    const ack = await acknowledge(decoded.manifest, context);
    if (ack.ok !== true) return false;
    return await fundingVerified(decoded.manifest, ack, record.verifications);
  } catch {
    return false;
  }
}

/** The verification record of a cosigner verified by the in-person invite QR, over this manifest's verification digest. */
export function inviteQrVerification(manifest: VaultManifest, credential: string, atSeconds: number): CosignerVerification {
  return Object.freeze({ method: 'qr', credential, verificationDigest: verificationDigest(manifest), at: atSeconds }) as CosignerVerification;
}

export const deviceOf = (deviceKey: DeviceVaultKey, inviteKey: Uint8Array): StoredDevice => ({ ed25519Pub: bytesToHex(deviceKey.publicKey), x25519Pub: bytesToHex(inviteKey) });
