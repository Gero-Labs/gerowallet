/**
 * What a spend needs to know about one vault, read again from the stored record: the payment
 * script, its threshold and owner keys, the vault's full address, and each participant's payment
 * key. The store checked the record on write; this reads it back and checks it once more, because
 * every signature and every "change to vault" decision below compares against these values and
 * never against anything a bundle or a witness file says.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519PublicKey, Hash28ByteBase16, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import {
  ROLE,
  decodeManifest,
  parseVaultPublicKeys,
  parseVaultScript,
  vaultId as vaultIdOf,
  vaultKeyHashes,
  vaultScript,
  type ParsedVaultScript,
  type VaultNetwork,
} from '@/shared/gerovault';
import { vaultDRepScript, type VaultDRepScript } from '@/shared/gerovault/drep';
import type { KeylessVaultRecord, VaultParticipantRole, VaultRecord } from '@/modules/gerovault/contracts';
import { spendError } from './errors';

export interface VaultSpendParticipant {
  readonly role: VaultParticipantRole;
  /** Payment vault key hash, 28 bytes of lowercase hex. */
  readonly credential: string;
  /** Stake vault key hash. */
  readonly stakeKeyHash: string;
  /** The raw Ed25519 payment public key, 32 bytes of lowercase hex. */
  readonly paymentKey: string;
  /** The raw Ed25519 stake public key, 32 bytes of lowercase hex. */
  readonly stakeKey: string;
  /** The owner's DRep key (role 3) and its hash, once exchanged (GV-93). */
  readonly drepKey?: string;
  readonly drepKeyHash?: string;
  /** A claim from whoever named the participant. Show it only through `displayLabel`. */
  readonly label?: string;
  readonly self: boolean;
}

export interface VaultSpendContext {
  readonly vaultId: string;
  readonly network: VaultNetwork;
  /** The network id every address of the vault's transactions carries. */
  readonly networkId: 0 | 1;
  readonly name?: string;
  /** The payment script, as the transaction's witness set carries it. */
  readonly paymentScript: Cardano.NativeScript;
  readonly paymentScriptHash: string;
  /** The stake script, as the witness set carries it when a transaction acts on the vault's stake credential. */
  readonly stakeScript: Cardano.NativeScript;
  readonly stakeScriptHash: string;
  /** The vault's DRep script (GV-93), present once every owner's DRep key is known. */
  readonly drep?: VaultDRepScript;
  readonly template: ParsedVaultScript;
  /** Signatures the owners' branch needs. */
  readonly threshold: number;
  /** Owner payment key hashes, in script order. */
  readonly owners: readonly string[];
  /** Signatures the owners' branch of the stake script needs. */
  readonly stakeThreshold: number;
  /** The key hashes of the stake script's owners' branch, in script order. */
  readonly stakeOwners: readonly string[];
  /**
   * The stake credential is the payment script itself, as some CIP-1854 wallets build a vault:
   * then the payment keys also authorise every stake operation, and the one script serves both.
   */
  readonly sharedStakeCredential: boolean;
  /** The reward address of the vault's stake credential, bech32. */
  readonly rewardAccount: string;
  /** The vault's full address (script payment, script stake), bech32. */
  readonly baseAddress: string;
  /** The same address, raw bytes as lowercase hex: what an output's address is compared with. */
  readonly baseAddressHex: string;
  readonly participants: readonly VaultSpendParticipant[];
  /** This wallet's own participant. */
  readonly self: VaultSpendParticipant;
  /** This wallet's CIP-1854 index in the vault. */
  readonly ownIndex: number;
  readonly accepted: boolean;
  /**
   * `backup`: this context signs on the dated backup path (GV-71), as a backup holder. `threshold`
   * and `owners` are then that path's: the backup threshold and the backup holders' payment key
   * hashes, and every transaction must start at or after `backupAfterSlot`. Absent: the owners' path.
   */
  readonly signingPath?: 'backup';
  readonly backupAfterSlot?: number;
}

/** The role whose signatures count on this context's path. */
export function signingRole(context: Pick<VaultSpendContext, 'signingPath'>): 'owner' | 'backupHolder' {
  return context.signingPath === 'backup' ? 'backupHolder' : 'owner';
}

const NETWORK_ID: Readonly<Record<VaultNetwork, 0 | 1>> = { mainnet: 1, preprod: 0, preview: 0 };

function readScript(cbor: string, role: typeof ROLE.PAYMENT | typeof ROLE.STAKE, storedHash: string) {
  let core: Cardano.NativeScript;
  try {
    core = Serialization.NativeScript.fromCbor(HexBlob(cbor)).toCore();
  } catch {
    return spendError('VAULT_INVALID', 'A stored script is not a native script');
  }
  const script = vaultScript(role, core);
  if (script.cbor !== cbor || script.hash !== storedHash) spendError('VAULT_INVALID', 'A stored script does not give its stored hash');
  const parsed = parseVaultScript(core);
  if (!parsed) spendError('VAULT_INVALID', 'A stored script is not a vault template');
  return { script, parsed };
}

/** The vault's full address on its network, bech32 and raw hex. */
export function vaultBaseAddress(network: VaultNetwork, paymentScriptHash: string, stakeScriptHash: string): { bech32: string; hex: string } {
  const credential = (hash: string): Cardano.Credential => ({ type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(hash) });
  const address = Cardano.BaseAddress.fromCredentials(NETWORK_ID[network], credential(paymentScriptHash), credential(stakeScriptHash)).toAddress();
  return { bech32: address.toBech32(), hex: address.toBytes() };
}

/** Reads a stored vault record into a spend context. Throws `VaultSpendError` (`VAULT_INVALID`, `NOT_AN_OWNER`). */
/** The blake2b-224 hash of an Ed25519 public key (32 bytes of hex). */
async function keyHashOfPublicKey(hex: string): Promise<string> {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('not a public key');
  await ready();
  return Ed25519PublicKey.fromHex(hex as Parameters<typeof Ed25519PublicKey.fromHex>[0]).hash().hex();
}

/**
 * The vault's spend context for this wallet. `path: 'backup'` (GV-71) reads it for a backup holder of
 * a vault with a dated backup path: the record may be a candidate (a restored package), and the
 * signers are the backup holders. Otherwise this wallet must be an owner (`NOT_AN_OWNER`).
 */
export function spendContextOf(record: VaultRecord): Promise<VaultSpendContext> {
  return contextOf(record, {});
}

/** The context of a backup holder on the dated backup path (GV-71); `NOT_AN_OWNER` for anyone else. */
export function backupSpendContextOf(record: VaultRecord): Promise<VaultSpendContext> {
  return contextOf(record, { path: 'backup' });
}

async function contextOf(record: VaultRecord, options: { readonly path?: 'backup' }): Promise<VaultSpendContext> {
  if (!record || record.kind !== 'native' || !Object.prototype.hasOwnProperty.call(NETWORK_ID, record.network)) {
    spendError('VAULT_INVALID', 'Not a native vault record');
  }
  const payment = readScript(record.paymentScriptCbor, ROLE.PAYMENT, record.paymentScriptHash);
  const stake = readScript(record.stakeScriptCbor, ROLE.STAKE, record.stakeScriptHash);
  if (vaultIdOf({ payment: payment.script, stake: stake.script }, record.network) !== record.vaultId) {
    spendError('VAULT_INVALID', 'The vault id is not the one its scripts give');
  }

  const participants: VaultSpendParticipant[] = [];
  for (const stored of record.participants) {
    let paymentKey: string;
    let stakeKey: string;
    try {
      const keys = parseVaultPublicKeys(stored.vaultKeys);
      const hashes = await vaultKeyHashes(keys);
      if (hashes.payment !== stored.credential || hashes.stake !== stored.stakeKeyHash) throw new Error('hash');
      paymentKey = keys.payment;
      stakeKey = keys.stake;
    } catch {
      return spendError('VAULT_INVALID', 'A participant\'s keys do not give their stored hashes');
    }
    const drepKey = record.drep?.keys[stored.credential];
    let drepKeyHash: string | undefined;
    if (drepKey !== undefined) {
      try {
        drepKeyHash = await keyHashOfPublicKey(drepKey);
      } catch {
        return spendError('VAULT_INVALID', 'A participant\'s DRep key does not read');
      }
    }
    participants.push(Object.freeze({
      role: stored.role,
      credential: stored.credential,
      stakeKeyHash: stored.stakeKeyHash,
      paymentKey,
      stakeKey,
      ...(drepKey !== undefined && drepKeyHash !== undefined ? { drepKey, drepKeyHash } : {}),
      ...(stored.label !== undefined ? { label: stored.label } : {}),
      self: stored.self === true,
    }));
  }
  const owners = [...payment.parsed.owners];
  for (const owner of owners) {
    if (!participants.some(p => p.role === 'owner' && p.credential === owner)) spendError('VAULT_INVALID', 'An owner key of the script has no participant');
  }
  const sharedStakeCredential = stake.script.hash === payment.script.hash;
  const stakeOwners = [...stake.parsed.owners];
  if (!sharedStakeCredential) {
    for (const owner of stakeOwners) {
      if (!participants.some(p => p.role === 'owner' && p.stakeKeyHash === owner)) spendError('VAULT_INVALID', 'An owner key of the stake script has no participant');
    }
  }
  const selves = participants.filter(p => p.self);
  if (selves.length !== 1) spendError('VAULT_INVALID', 'Exactly one participant is this wallet');
  const self = selves[0];
  const rewardAccount = Cardano.RewardAddress.fromCredentials(NETWORK_ID[record.network], {
    type: Cardano.CredentialType.ScriptHash,
    hash: Hash28ByteBase16(stake.script.hash),
  }).toAddress().toBech32();
  const address = vaultBaseAddress(record.network, payment.script.hash, stake.script.hash);
  if (options.path === 'backup') {
    const parsed = payment.parsed;
    if (parsed.kind !== 'backup') spendError('NOT_AN_OWNER', 'The vault has no dated backup path');
    const backups = [...parsed.backups];
    for (const holder of backups) {
      if (!participants.some(p => p.role === 'backupHolder' && p.credential === holder)) spendError('VAULT_INVALID', 'A backup key of the script has no participant');
    }
    if (self.role !== 'backupHolder' || !backups.includes(self.credential)) spendError('NOT_AN_OWNER', 'This wallet holds no backup key of the vault');
    return Object.freeze({
      vaultId: record.vaultId,
      network: record.network,
      networkId: NETWORK_ID[record.network],
      ...(record.name !== undefined ? { name: record.name } : {}),
      paymentScript: payment.script.script,
      paymentScriptHash: payment.script.hash,
      stakeScript: stake.script.script,
      stakeScriptHash: stake.script.hash,
      template: parsed,
      threshold: parsed.backupThreshold,
      owners: Object.freeze(backups),
      stakeThreshold: stake.parsed.threshold,
      stakeOwners: Object.freeze(stakeOwners),
      sharedStakeCredential,
      rewardAccount,
      baseAddress: address.bech32,
      baseAddressHex: address.hex,
      participants: Object.freeze(participants),
      self,
      ownIndex: record.ownIndex,
      accepted: record.status === 'accepted',
      signingPath: 'backup' as const,
      backupAfterSlot: parsed.backupAfterSlot,
    });
  }
  if (self.role !== 'owner' || !owners.includes(self.credential)) {
    spendError('NOT_AN_OWNER', 'This wallet holds no owner key of the vault');
  }

  // The DRep script once every owner's DRep key is here; a key for anyone else is not the vault's.
  const ownerParticipants = owners.map(owner => participants.find(p => p.role === 'owner' && p.credential === owner));
  const drepHashes = ownerParticipants.map(p => p?.drepKeyHash);
  if (record.drep && Object.keys(record.drep.keys).some(credential => !owners.includes(credential))) {
    spendError('VAULT_INVALID', 'A DRep key is not an owner\'s');
  }
  const drep = drepHashes.every((h): h is string => typeof h === 'string')
    ? vaultDRepScript(payment.parsed.threshold, drepHashes)
    : undefined;
  return Object.freeze({
    vaultId: record.vaultId,
    network: record.network,
    networkId: NETWORK_ID[record.network],
    ...(record.name !== undefined ? { name: record.name } : {}),
    paymentScript: payment.script.script,
    paymentScriptHash: payment.script.hash,
    stakeScript: stake.script.script,
    stakeScriptHash: stake.script.hash,
    ...(drep ? { drep } : {}),
    template: payment.parsed,
    threshold: payment.parsed.threshold,
    owners: Object.freeze(owners),
    stakeThreshold: stake.parsed.threshold,
    stakeOwners: Object.freeze(stakeOwners),
    sharedStakeCredential,
    rewardAccount,
    baseAddress: address.bech32,
    baseAddressHex: address.hex,
    participants: Object.freeze(participants),
    self,
    ownIndex: record.ownIndex,
    accepted: record.status === 'accepted',
  });
}

/** The owner whose stake key hashes to `stakeKeyHash`, if any. */
export function participantByStakeKey(context: VaultSpendContext, stakeKeyHash: string): VaultSpendParticipant | undefined {
  return context.participants.find(p => p.stakeKeyHash === stakeKeyHash);
}

/** The participant whose payment key hashes to `credential`, if any. */
export function participantByCredential(context: Pick<VaultSpendContext, 'participants'>, credential: string): VaultSpendParticipant | undefined {
  return context.participants.find(p => p.credential === credential);
}

/**
 * What a device that holds no key of the vault (GV-153: a viewer or a proposer) knows of it: the
 * spend context without this wallet's own entry or index. Everything that reads only the vault (its
 * scripts, owners, threshold, address, participants) takes it, and so does a spend context.
 */
export type VaultReadContext = Omit<VaultSpendContext, 'self' | 'ownIndex'> & {
  readonly self?: VaultSpendParticipant;
  readonly ownIndex?: number;
};

/**
 * The read context of a keyless record, from its manifest: the scripts the record stores, which
 * must be the manifest's, and the owners and backup holders the manifest names with their keys.
 * A participant's label is its first device's (a claim, shown only through `displayLabel`). No
 * DRep script: a keyless device keeps no DRep keys. Throws `VaultSpendError('VAULT_INVALID')`.
 */
export async function keylessReadContextOf(record: KeylessVaultRecord): Promise<VaultReadContext> {
  if (!record || record.kind !== 'keyless' || !Object.prototype.hasOwnProperty.call(NETWORK_ID, record.network)) {
    spendError('VAULT_INVALID', 'Not a keyless vault record');
  }
  const decoded = decodeManifest(record.manifest?.cbor);
  if (decoded.ok === false) return spendError('VAULT_INVALID', 'The stored manifest does not decode');
  const manifest = decoded.manifest;
  if (manifest.vaultId !== record.vaultId || manifest.network !== record.network
    || manifest.paymentScript !== record.paymentScriptCbor || manifest.stakeScript !== record.stakeScriptCbor) {
    spendError('VAULT_INVALID', 'The stored manifest describes another vault');
  }
  const payment = readScript(record.paymentScriptCbor, ROLE.PAYMENT, record.paymentScriptHash);
  const stake = readScript(record.stakeScriptCbor, ROLE.STAKE, record.stakeScriptHash);
  if (vaultIdOf({ payment: payment.script, stake: stake.script }, record.network) !== record.vaultId) {
    spendError('VAULT_INVALID', 'The vault id is not the one its scripts give');
  }
  const participants: VaultSpendParticipant[] = [];
  const entries = [
    ...manifest.roles.owners.map(e => ({ role: 'owner' as const, e })),
    ...manifest.roles.backupHolders.map(e => ({ role: 'backupHolder' as const, e })),
  ];
  for (const { role, e } of entries) {
    const hashes = await vaultKeyHashes(e.vaultKeys);
    if (hashes.payment !== e.credential) spendError('VAULT_INVALID', 'The keys of a participant do not give their credential');
    const label = e.devices[0]?.label;
    participants.push(Object.freeze({
      role,
      credential: e.credential,
      stakeKeyHash: hashes.stake,
      paymentKey: e.vaultKeys.payment,
      stakeKey: e.vaultKeys.stake,
      ...(label ? { label } : {}),
      self: false,
    }));
  }
  const owners = [...payment.parsed.owners];
  for (const owner of owners) {
    if (!participants.some(p => p.role === 'owner' && p.credential === owner)) spendError('VAULT_INVALID', 'An owner key of the script has no participant');
  }
  const sharedStakeCredential = stake.script.hash === payment.script.hash;
  const stakeOwners = [...stake.parsed.owners];
  const rewardAccount = Cardano.RewardAddress.fromCredentials(NETWORK_ID[record.network], {
    type: Cardano.CredentialType.ScriptHash,
    hash: Hash28ByteBase16(stake.script.hash),
  }).toAddress().toBech32();
  const address = vaultBaseAddress(record.network, payment.script.hash, stake.script.hash);
  return Object.freeze({
    vaultId: record.vaultId,
    network: record.network,
    networkId: NETWORK_ID[record.network],
    ...(record.name !== undefined ? { name: record.name } : {}),
    paymentScript: payment.script.script,
    paymentScriptHash: payment.script.hash,
    stakeScript: stake.script.script,
    stakeScriptHash: stake.script.hash,
    template: payment.parsed,
    threshold: payment.parsed.threshold,
    owners: Object.freeze(owners),
    stakeThreshold: stake.parsed.threshold,
    stakeOwners: Object.freeze(stakeOwners),
    sharedStakeCredential,
    rewardAccount,
    baseAddress: address.bech32,
    baseAddressHex: address.hex,
    participants: Object.freeze(participants),
    accepted: true,
  });
}
