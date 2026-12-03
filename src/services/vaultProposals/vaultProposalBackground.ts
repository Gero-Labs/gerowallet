/**
 * The vault proposal service of the service worker, with its real dependencies: gero-sync's room
 * routes through the notify client's signed transport, the private store, this device's vault
 * device key and invite key (read, never made here: a device without them is bound to no vault),
 * the vault store of every wallet, the funding gate's manifest check, and the wallet's own signing
 * flow. `background.ts` registers the page requests (`vaultProposalHandlers.ts`), and the push
 * handler reaches it through `vaultProposalHooks` (bound here).
 *
 * The whole feature sits behind the GeroVault flag, as the invitations do: with it off a push is
 * not opened (the generic line shows), nothing is joined, and no page can reach the requests.
 */
import { ed25519 } from '@noble/curves/ed25519';
import type { KeylessVaultRecord, UnsignedTxBundle, VaultRecord, VaultWitnessFile } from '@/modules/gerovault/contracts';
import { readFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';
import { readDeviceInviteKey } from '@/services/vaultInvites/deviceInviteKey';
import { readDeviceVaultKey } from '@/services/vaultInvites/deviceVaultKey';
import type { InviteKv, InviteRecords } from '@/services/vaultInvites/inviteRecords';
import { createProposalApi, type RoomTransport } from './proposalApi';
import { createProposalService, type ProposalService } from './proposalService';
import { vaultProposalHooks } from './vaultProposalHooks';

/** Vault proposals are available in this worker: the GeroVault flag, as the push handler reads it. */
async function vaultProposalsAvailable(): Promise<boolean> {
  if (import.meta.env['VITE_GEROVAULT_FORCE_ON'] === 'true') return true;
  return (await readFeatureFlagMirror())['isVaultsEnabled'] === true;
}

export interface VaultProposalBackgroundDeps {
  readonly transport: RoomTransport;
  /** The private store (`privateInviteKv`). */
  readonly kv: InviteKv;
  /** The invitation records, which hold this device's two keys. */
  readonly inviteRecords: InviteRecords;
  readonly walletIds: () => Promise<number[]>;
  readonly vaults: {
    list(walletId: number): Promise<readonly VaultRecord[]>;
    get(walletId: number, vaultId: string): Promise<VaultRecord | undefined>;
    update(walletId: number, vaultId: string, patch: { readonly drepKey: string }): Promise<unknown>;
    remove(walletId: number, vaultId: string): Promise<unknown>;
  };
  /** The keyless participations of every wallet (`keylessVaultStore`, GV-153): viewers and proposers. */
  readonly keylessVaults: {
    list(walletId: number): Promise<readonly KeylessVaultRecord[]>;
    get(walletId: number, vaultId: string): Promise<KeylessVaultRecord | undefined>;
    remove(walletId: number, vaultId: string): Promise<unknown>;
  };
  /** The funding gate of the invitation service: this device's own check of the stored manifest. */
  readonly manifestVerified: (walletId: number, vaultId: string) => Promise<boolean>;
  readonly signBundle: (input: { walletId: number; vaultId: string; bundle: UnsignedTxBundle; password?: unknown; privateKeyBytes?: unknown }) => Promise<VaultWitnessFile>;
  readonly log: (message: string) => void;
}

/** Built once, on the first request or push, so a worker start does not open the stores. */
export function createVaultProposalBackground(deps: VaultProposalBackgroundDeps): () => Promise<ProposalService> {
  let service: ProposalService | null = null;

  const get = async (): Promise<ProposalService> => {
    service ??= createProposalService({
      api: createProposalApi(deps.transport),
      kv: deps.kv,
      device: {
        vaultKey: () => readDeviceVaultKey(deps.inviteRecords),
        inviteKey: () => readDeviceInviteKey(deps.inviteRecords),
        sign: (key, digest) => ed25519.sign(digest, key.secret),
      },
      vaults: {
        walletIds: deps.walletIds,
        list: deps.vaults.list,
        get: deps.vaults.get,
        update: deps.vaults.update,
        remove: deps.vaults.remove,
        keyless: { list: deps.keylessVaults.list, get: deps.keylessVaults.get, remove: deps.keylessVaults.remove },
      },
      manifestVerified: deps.manifestVerified,
      signBundle: deps.signBundle,
      random: n => globalThis.crypto.getRandomValues(new Uint8Array(n)),
      now: () => Date.now(),
      later: (ms, work) => { setTimeout(work, ms); },
      log: deps.log,
    });
    return service;
  };

  vaultProposalHooks.forPush = async (roomId, seq) => {
    if (!(await vaultProposalsAvailable())) return null;
    return (await get()).forPush(roomId, seq);
  };
  vaultProposalHooks.resume = async () => {
    if (!(await vaultProposalsAvailable())) return;
    await (await get()).syncAll();
  };
  return get;
}
