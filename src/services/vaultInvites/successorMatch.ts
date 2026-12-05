/**
 * "Successor of <vault>" on a received invitation (GV-110), decided on this device from what it
 * already holds. No claim travels in the invitation: `gero-vault-invite/v1` readers refuse a key
 * they do not know (PROTOCOL.md 2.1), so a field there would make every older client refuse a
 * successor's invitation.
 *
 * What it reads instead: an INVITE's `replyKey`, inside the body the inviter's vault key attested,
 * is the initiator device's X25519 invite key, and every vault manifest binds an owner's devices
 * with that same key (`x25519Pub`). So an invitation whose `replyKey` is an OWNER device binding of
 * a vault accepted here, in which the wallet that would answer is an owner too, names a device that
 * owner uses in that vault. Every such vault is named (two people may share several).
 *
 * It is a hint, never proof, and the copy says so. Nothing can make it name a vault this device does
 * not hold. But the invite key is public (gero-sync's directory hands it out), so someone who copies
 * a co-owner's key into their own invitation gets the note too; all they get is an invitation whose
 * ACCEPT is sealed to the co-owner's device, which they cannot open, and the GV-61 number is checked
 * before anything is funded either way. The same co-owner inviting to an unrelated vault gets the
 * note as well. Nothing in the invitation says who its other owners are beyond self-declared labels,
 * so "the same remaining owners" is left to that number.
 */
import { decodeManifest } from '@/shared/gerovault/manifest';
import type { VaultNetwork } from '@/shared/gerovault';
import type { VaultRecord } from '@/modules/gerovault/contracts';

export interface SuccessorMatch {
  /** The vault held here that the invitation may succeed. */
  readonly vaultId: string;
  readonly name?: string;
  /** The inviting owner's name in that vault, as this device holds it. */
  readonly ownerLabel?: string;
}

const HEX32 = /^[0-9a-f]{64}$/;

/**
 * The vaults `replyKey` (lowercase hex) points to, among `held` (the accepted vaults of each wallet
 * that may answer the invitation), in name order, or undefined for none: no match, or only matches
 * in vaults where the answering wallet is not an owner or the key is bound to a backup holder or a
 * viewer.
 */
export function successorOf(replyKey: string, network: VaultNetwork, held: readonly (readonly VaultRecord[])[]): readonly SuccessorMatch[] | undefined {
  if (!HEX32.test(replyKey)) return undefined;
  const matches = new Map<string, SuccessorMatch>();
  for (const records of held) {
    for (const record of records) {
      if (record.status !== 'accepted' || record.network !== network || !record.manifest || record.closeOut) continue;
      if (!record.participants.some(p => p.self && p.role === 'owner')) continue;
      const decoded = decodeManifest(record.manifest.cbor);
      if (decoded.ok === false || decoded.manifest.vaultId !== record.vaultId) continue;
      const owner = decoded.manifest.roles.owners.find(entry => entry.devices.some(d => d.x25519Pub === replyKey));
      if (!owner) continue;
      // The answering wallet's own devices are not "from a co-owner".
      const participant = record.participants.find(p => p.credential === owner.credential);
      if (!participant || participant.self) continue;
      matches.set(record.vaultId, {
        vaultId: record.vaultId,
        ...(record.name ? { name: record.name } : {}),
        ...(participant.label !== undefined ? { ownerLabel: participant.label } : {}),
      });
    }
  }
  if (matches.size === 0) return undefined;
  return [...matches.values()].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a.vaultId.localeCompare(b.vaultId));
}
