/**
 * The gate a keyless participation (GV-153: a viewer or a proposer) passes before its device joins
 * the vault's room, as the funding gate is for an owner's (`vaultFundingVerified`):
 * - the stored manifest decodes and is this record's vault;
 * - this device's own check of it passes as a keyless device in the record's role: its binding is
 *   there with exactly this device's keys, every signature verifies, and its admission stands;
 * - the user compared the verification number with whoever invited them, and what they compared is
 *   this manifest's verification digest.
 * False on any doubt, never throws.
 */
import { checkManifestBeforeAck, decodeManifest, type OwnDevice } from '@/shared/gerovault';
import type { KeylessVaultRecord } from '@/modules/gerovault/contracts';

export async function keylessManifestVerified(record: KeylessVaultRecord | undefined, device: OwnDevice): Promise<boolean> {
  try {
    if (!record || record.kind !== 'keyless' || !record.verified) return false;
    const decoded = decodeManifest(record.manifest.cbor);
    // Version 1 only, as the owners' funding gate: with no accepted history a later revision cannot
    // be acknowledged (`UNKNOWN_VAULT`), and keyless devices get revisions only with #1936.
    if (decoded.ok !== true || decoded.manifest.version !== 1 || decoded.manifest.vaultId !== record.vaultId || decoded.manifest.network !== record.network) return false;
    const ack = await checkManifestBeforeAck({
      manifest: decoded.manifest,
      network: record.network,
      own: { kind: 'keyless', role: record.role, device },
      accepted: [],
    });
    return ack.ok === true && ack.ownRole === record.role && ack.verificationDigest === record.verified.digest;
  } catch {
    return false;
  }
}
