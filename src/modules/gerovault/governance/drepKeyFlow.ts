/**
 * GEROVAULT_ANNOUNCE_DREP_KEY in the background (GV-93, slice 2): this wallet's DRep key
 * announcement for one vault. The root key is opened behind the wallet's unlock back-off (the same
 * key material as cosigner invitations: `openVaultKey`), the vault payment key at the record's own
 * index attests the digest, and the DRep key (role 3) at that index signs it too. Only the
 * announcement leaves: public keys and signatures. It is also stored on this wallet's own record,
 * since the vault's DRep script needs every owner's key, this one's included.
 */
import { drepKeyDigest, drepKeyText, encodeDRepKeyAnnouncement, verifyDRepKeyAnnouncement } from '@/shared/gerovault/drepKeys';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import type { VaultKeyAuth, VaultKeyMaterial } from '@/services/vaultInvites/inviteKeys';

export interface AnnounceDRepKeyDeps {
  getVault(walletId: number, vaultId: string): Promise<VaultRecord | undefined>;
  openKey(walletId: number, auth: VaultKeyAuth, index: number): Promise<VaultKeyMaterial>;
  storeDRepKey(walletId: number, vaultId: string, announcement: string): Promise<unknown>;
}

/**
 * - `not-found`: no such wallet or vault; `not-accepted`: a candidate vault; `not-owner`: this wallet
 *   holds no owner key of the vault;
 * - `key-mismatch`: the key at the record's index is not the owner key the vault holds;
 * - the key material's own codes (`wrong-password`, `not-supported`, `locked`), passed through.
 */
export class DRepKeyFlowError extends Error {
  constructor(readonly code: string) {
    super(`DRep key: ${code}`);
    this.name = 'DRepKeyFlowError';
  }
}

const HEX32 = /^[0-9a-f]{64}$/;

export async function announceDRepKeyFlow(
  input: { readonly walletId?: unknown; readonly vaultId?: unknown; readonly password?: unknown; readonly privateKeyBytes?: unknown },
  deps: AnnounceDRepKeyDeps,
): Promise<{ readonly announcement: string; readonly text: string }> {
  const { walletId, vaultId } = input ?? {};
  if (typeof walletId !== 'number' || typeof vaultId !== 'string' || !HEX32.test(vaultId)) throw new DRepKeyFlowError('not-found');
  const record = await deps.getVault(walletId, vaultId);
  if (!record) throw new DRepKeyFlowError('not-found');
  if (record.status !== 'accepted') throw new DRepKeyFlowError('not-accepted');
  const self = record.participants.find(p => p.self);
  if (!self || self.role !== 'owner') throw new DRepKeyFlowError('not-owner');

  const auth: VaultKeyAuth = {
    ...(typeof input.password === 'string' && input.password ? { password: input.password } : {}),
    ...(input.privateKeyBytes instanceof Uint8Array ? { privateKeyBytes: input.privateKeyBytes } : {}),
  };
  const key = await deps.openKey(walletId, auth, record.ownIndex);
  let announcement: string;
  try {
    if (key.credential !== self.credential) throw new DRepKeyFlowError('key-mismatch');
    const body = { network: record.network, vaultId: record.vaultId, credential: self.credential, drepKey: key.drepKey };
    const digest = drepKeyDigest(body);
    const attestation = await key.attest({ kind: 'drepKey', digest, network: record.network });
    announcement = encodeDRepKeyAnnouncement({ ...body, attestation, possession: key.signWithDRepKey(digest) });
  } finally {
    key.wipe();
  }
  const owners = record.participants.filter(p => p.role === 'owner').map(p => p.credential);
  const check = await verifyDRepKeyAnnouncement(announcement, { vaultId: record.vaultId, network: record.network, owners });
  if (!check.ok) throw new DRepKeyFlowError('not-supported');
  await deps.storeDRepKey(walletId, record.vaultId, announcement);
  return { announcement, text: drepKeyText(announcement) };
}
