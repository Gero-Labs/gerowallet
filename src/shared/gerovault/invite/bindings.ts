/**
 * Device bindings in an invitation setup (`PROTOCOL.md` section 9): the vault a setup's keys give,
 * and the checks one owner's binding must pass before anyone uses it.
 *
 * A binding names the vault id, and the vault id hashes every owner's keys. So a binding can be
 * checked only by someone who knows all of them: the initiator after the last ACCEPT, a cosigner
 * of a two-owner vault at once, any other cosigner once the setup state told it the manifest.
 *
 * Pure: no clock, no randomness, no storage.
 */
import { verifyAttestation } from '../attestation';
import { OwnerDeviceBinding, bindingDigest, vaultPublicKeysFromHex, verifyDeviceSignature } from '../manifest';
import { buildVaultFromParticipants } from '../scripts';
import type { VaultNetwork, VaultPublicKeys, VaultScripts } from '../types';
import { vaultId as vaultIdOf } from '../vaultId';
import { InviteNetwork, vaultNetworkOf } from './constants';
import { InviteResult, attemptAsync, bytesToHex, refuse } from './codec';

/** A vault's two raw Ed25519 public keys (32 bytes each), never an extended key. */
export interface InviteVaultKeys {
  readonly payment: Uint8Array;
  readonly stake: Uint8Array;
}

/** A device's two public keys: the vault device key (Ed25519) and the invite key (X25519). */
export interface InviteDevice {
  readonly ed25519Pub: Uint8Array;
  readonly x25519Pub: Uint8Array;
}

/** The typed vault keys of an invitation's raw keys. Throws `GeroVaultError` for unusable or equal keys. */
export function typedVaultKeys(keys: InviteVaultKeys): VaultPublicKeys {
  return vaultPublicKeysFromHex(bytesToHex(keys.payment), bytesToHex(keys.stake));
}

export interface InviteVault {
  readonly scripts: VaultScripts;
  readonly vaultId: string;
}

/**
 * The standard vault of a setup: `threshold` of these owners, in any order (the scripts sort the
 * key hashes). Every owner who runs this with the same keys gets the same scripts and vault id.
 * Throws `GeroVaultError` for terms or keys outside the template.
 */
export async function inviteVault(network: InviteNetwork, threshold: number, owners: readonly InviteVaultKeys[]): Promise<InviteVault> {
  const scripts = await buildVaultFromParticipants({
    template: { kind: 'standard', threshold },
    owners: owners.map(keys => ({ vaultKeys: typedVaultKeys(keys) })),
    // The owners saw the all-owners warning on the screens that set or showed the terms.
    acknowledged: threshold === owners.length ? ['ALL_OWNERS_REQUIRED'] : [],
  });
  return { scripts, vaultId: vaultIdOf(scripts, vaultNetworkOf(network)) };
}

export interface BindingExpectation {
  /** The vault id the checker computed itself. */
  readonly vaultId: string;
  readonly network: VaultNetwork;
  /** The owner's vault keys, as their ACCEPT, the invitation or the manifest entry gives them. */
  readonly vaultKeys: InviteVaultKeys;
  /** The device the owner named (an ACCEPT's `device`); absent when nothing named one. */
  readonly device?: InviteDevice;
}

/**
 * One owner's binding, checked: an owner binding for this vault id, carrying exactly the owner's
 * vault keys and (when named) device keys, signed by its device key, and attested by the owner's
 * vault payment key. Refuses `BAD_BINDING` with the rule broken. Never throws for untrusted input.
 */
export function checkOwnerBinding(binding: OwnerDeviceBinding, expect: BindingExpectation): Promise<InviteResult<OwnerDeviceBinding>> {
  return attemptAsync(async () => {
    if (binding.role !== 'owner') refuse('BAD_BINDING', 'role');
    if (binding.vaultId !== expect.vaultId) refuse('BAD_BINDING', 'vaultId');
    if (binding.vaultKeys?.payment !== bytesToHex(expect.vaultKeys.payment) || binding.vaultKeys?.stake !== bytesToHex(expect.vaultKeys.stake)) {
      refuse('BAD_BINDING', 'vaultKeys');
    }
    if (expect.device) {
      if (binding.ed25519Pub !== bytesToHex(expect.device.ed25519Pub)) refuse('BAD_BINDING', 'ed25519Pub');
      if (binding.x25519Pub !== bytesToHex(expect.device.x25519Pub)) refuse('BAD_BINDING', 'x25519Pub');
    }
    if (!(await verifyDeviceSignature(binding))) refuse('BAD_BINDING', 'deviceSig');
    if (!binding.attestation || !binding.credential) return refuse('BAD_BINDING', 'attestation');
    const check = await verifyAttestation(binding.attestation, binding.credential, { kind: 'binding', digest: bindingDigest(binding), network: expect.network });
    if (check.ok === false) refuse('BAD_BINDING', check.code);
    return binding;
  });
}
