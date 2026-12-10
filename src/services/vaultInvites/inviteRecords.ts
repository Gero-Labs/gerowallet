/**
 * What this device keeps about vault invitations, in the extension-origin private store
 * (`privateStore.ts`), never in `chrome.storage.local`: the records hold the device's X25519 invite
 * secret, revoke secrets, link capabilities and join tokens.
 *
 * - `vaultInviteDeviceKey`: this device's invite key pair (PROTOCOL 3.1), one for its life.
 * - `vaultDeviceKey`: this device's vault device key (Ed25519, PROTOCOL 9.1), one for its life: it
 *   signs the device's bindings.
 * - `vaultAck:<walletId>:<vaultId>`: what this device needs to check a vault's manifest again
 *   after a restart (its own account public key and device keys). Public keys only.
 * - `vaultInviteSetup:<setupId>`: a setup this device started (the initiator side).
 * - `vaultInviteReceived:<ref>`: an invitation this device opened (the cosigner side); `ref` is the
 *   server's `inviteId`, or `l` and the join token hash for one opened from a QR or link.
 *
 * - `vaultInviteKnownCosigners`: the stake credentials of cosigners this device verified (GV-61) in
 *   its own setups, so their later invitations are "for you", not requests. No secret.
 *
 * Pages never read these keys: they get views without secrets through the background
 * (`inviteService.ts`). Storage is injected so the service runs in a test without IndexedDB.
 */
import type { InviteNetwork, KeylessInviteRole } from '@/shared/gerovault/invite';
import type { VaultNetwork } from '@/shared/gerovault';
import type { InviteState, LinkState } from './inviteApi';

export interface InviteKv {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  entries(prefix: string): Promise<[string, unknown][]>;
}

export const DEVICE_KEY = 'vaultInviteDeviceKey';
export const VAULT_DEVICE_KEY = 'vaultDeviceKey';
export const ACK_PREFIX = 'vaultAck:';
export const SETUP_PREFIX = 'vaultInviteSetup:';
export const RECEIVED_PREFIX = 'vaultInviteReceived:';
export const KNOWN_COSIGNERS_KEY = 'vaultInviteKnownCosigners';
/** The addresses this device blocked from inviting it. Private store only: it says who the user refuses. */
export const BLOCKED_KEY = 'vaultInviteBlocked';
export const BLOCKED_MAX = 500;
/** The newest entries kept; older ones fall off. */
export const KNOWN_COSIGNERS_MAX = 200;

/**
 * An address blocked from inviting this device: the INVITER's stake credential on one network, as the
 * signed invitation names it. gero-sync never sees who an invitation is from, so this list is what
 * blocks an address; `blockIds` are gero-sync's own delivery blocks of the sender devices seen so far.
 */
export interface BlockedInviter {
  readonly network: VaultNetwork;
  /** 28 bytes, lowercase hex. */
  readonly stakeCredential: string;
  /** How the inviter named themselves in the blocked invitation (self-declared; show through `displayLabel`). */
  readonly label?: string;
  readonly handle?: string;
  /** Milliseconds. */
  readonly blockedAt: number;
  readonly blockIds: readonly string[];
}

/** A cosigner this device read the verification number with. */
export interface KnownCosigner {
  readonly network: VaultNetwork;
  /** The cosigner wallet's stake credential, hex (from their checked ACCEPT). */
  readonly stakeCredential: string;
  readonly verifiedAt: number;
}

export interface StoredDeviceKey {
  /** 32 random bytes, hex. Never leaves the worker. */
  readonly secret: string;
  readonly publicKey: string;
  readonly createdAt: number;
}

/** A device's two public keys, hex: the vault device key (Ed25519) and the invite key (X25519). */
export interface StoredDevice {
  readonly ed25519Pub: string;
  readonly x25519Pub: string;
}

/**
 * What this device keeps to acknowledge a vault's manifest again (`manifestCheck.ts`): the
 * acknowledgement itself lives in memory only, so the funding gate re-runs the check from these.
 */
export interface StoredAckContext {
  readonly walletId: number;
  readonly vaultId: string;
  /** The wallet's CIP-1854 account public key (128 hex). Public, but it derives every vault key: never leaves the worker. */
  readonly accountKey: string;
  readonly ownIndex: number;
  /** The device keys this device's binding carries. */
  readonly device: StoredDevice;
  /** The hash of the final manifest this device acknowledged, and when (ms). */
  readonly manifestHash?: string;
  readonly ackedAt?: number;
}

/**
 * The setup state the initiator relays (PROTOCOL 9): its own binding, the manifest at `seq`, and
 * which cosigner gero-sync took which `seq` for. Sending is resumed from this after a restart.
 */
export interface StoredRelay {
  readonly vaultId: string;
  /** Unix seconds, fixed when the manifest was first built, so every state carries the same one. */
  readonly revisedAt: number;
  /** This device's own binding, canonical CBOR hex. */
  readonly ownBinding: string;
  readonly seq: number;
  readonly status: 'bindings' | 'final';
  /** The manifest at `seq`, canonical CBOR hex. */
  readonly manifest: string;
  /** By ACCEPT response id: the `seq` gero-sync answered 202 for. */
  readonly sent: Readonly<Record<string, number>>;
  /** When the final manifest was built (ms). */
  readonly finalAt?: number;
  /** When the `bindings` state was first built (ms): keyless joiners have until `KEYLESS_SIGN_WAIT_MS` after it to sign (GV-153). */
  readonly bindingsAt?: number;
  /** The proposers the `bindings` state names for the cosigners to admit, by device id (GV-153): fixed when the relay starts. */
  readonly proposers?: readonly string[];
  /** The initiator chose to finish without the keyless joiners still to sign (GV-153). */
  readonly finishNow?: true;
  /** Keyless joiners the final manifest holds, and those it left out, by device id (GV-153). */
  readonly keylessIncluded?: readonly string[];
  readonly keylessLeftOut?: readonly string[];
  /** gero-sync no longer takes states for this setup (it expired, or is gone): nothing more is sent. */
  readonly stopped?: 'expired' | 'not_found';
}

/** A remote invitation the initiator sent to one cosigner slot. */
export interface StoredInvite {
  readonly inviteId: string;
  readonly stakeCredential: string;
  readonly handle?: string;
  readonly digest: string;
  /** The revoke secret of this one invitation, hex (PROTOCOL 4.4). */
  readonly revokeSecret: string;
  /** Unix seconds, as signed. */
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly state: InviteState;
  readonly remindedAt?: number;
  /**
   * The five directory keys this invitation was sealed to, in slot order. A reminder compares them
   * with a fresh directory: other keys mean the cosigner's devices changed and the invitation is
   * sent again. Absent on an invitation from before this was kept (treated as changed).
   */
  readonly recipientKeys?: readonly string[];
}

/** An invitation a reminder replaced: an answer to it that was already on its way still opens. */
export interface SupersededInvite {
  readonly inviteId: string;
  readonly digest: string;
  /** Its revoke secret, hex: an ACCEPT of it may still arrive, and a cancel must be provable to that cosigner. */
  readonly revokeSecret?: string;
  /** Unix seconds, as signed. */
  readonly expiresAt: number;
}

/** A second ACCEPT from a wallet that already fills a slot of the setup: never used. */
export interface DuplicateJoin {
  readonly label: string;
  readonly stakeCredential: string;
  readonly via: 'invite' | 'qr' | 'link';
  readonly receivedAt: number;
}

/** A QR shown or a link copied: one capability each (PROTOCOL 5). */
export interface StoredLink {
  readonly joinTokenHash: string;
  /** The capability, hex: secret. */
  readonly cap: string;
  readonly digest: string;
  readonly kind: 'qr' | 'link';
  /** The revoke secret of this link copy, hex: secret. Kept so a cosigner who joined through it can be told of a cancel. */
  readonly revokeSecret?: string;
  /** Unix seconds. */
  readonly expiresAt: number;
  /** The link copy's own expiry (`INVITE.expiresAt`), unix seconds: an ACCEPT must predate it. */
  readonly inviteExpiresAt: number;
  readonly state: LinkState;
  readonly createdAt: number;
  /** A viewer's or proposer's link (GV-153): its ACCEPT is a keyless one, and it fills no owner slot. */
  readonly role?: KeylessInviteRole;
}

/** A viewer or proposer who joined the setup by link (GV-153, PROTOCOL 12): from its checked keyless ACCEPT. */
export interface StoredKeyless {
  readonly role: KeylessInviteRole;
  readonly label: string;
  readonly device: StoredDevice;
  /** Its device id (16 bytes hex): how its keyless BINDING names it. */
  readonly deviceId: string;
  readonly digest: string;
  /** Unix seconds, as signed. */
  readonly acceptedAt: number;
  readonly receivedAt: number;
  /** gero-sync's id of the ACCEPT: where setup states for it are filed. */
  readonly responseId: string;
  readonly joinTokenHash: string;
  /** The revoke secret of the link copy it answered, hex: secret. Proves a cancel to it. */
  readonly revokeSecret?: string;
  /** Its signature over its binding body, once its keyless BINDING checked out (hex). */
  readonly deviceSig?: string;
  /**
   * The initiator admitted it (GV-153): ticked on the create screen before the round. This device's
   * own admission is made at the round's start for those only; anyone not ticked is never ready.
   */
  readonly initiatorAdmits?: true;
  /** Admissions by owner devices (this device's own included), by admitting device id: signature hex. */
  readonly admissions?: Readonly<Record<string, string>>;
}

/** A cosigner's opened and checked ACCEPT. */
export interface StoredAccept {
  readonly label: string;
  readonly stakeCredential: string;
  /** The cosigner's vault keys, raw Ed25519 public keys (hex). */
  readonly payment: string;
  readonly stake: string;
  readonly digest: string;
  /** Unix seconds, as signed. */
  readonly acceptedAt: number;
  readonly via: 'invite' | 'qr' | 'link';
  readonly receivedAt: number;
  /** gero-sync's id of the ACCEPT: where the setup state for this cosigner is filed. */
  readonly responseId?: string;
  /** The link the cosigner joined through (QR or copied link); absent for an invitation by name. */
  readonly joinTokenHash?: string;
  /** The revoke secret of the very invitation or link copy this ACCEPT answered, hex: secret. Proves a cancel to this cosigner. */
  readonly revokeSecret?: string;
  /** The cosigner's device, from the attested ACCEPT. Absent on an ACCEPT from before devices were carried. */
  readonly device?: StoredDevice;
  /** The cosigner's checked device binding, canonical CBOR hex (from the ACCEPT, or a BINDING). */
  readonly binding?: string;
}

export interface SetupSlot {
  /** 0 for the first cosigner (owner 2). */
  readonly n: number;
  readonly label?: string;
  readonly invite?: StoredInvite;
  /** Earlier invitations of this slot that a reminder replaced. */
  readonly superseded?: readonly SupersededInvite[];
  readonly accept?: StoredAccept;
  readonly declinedAt?: number;
  /** The number was read with this cosigner on this device (GV-61). */
  readonly verifiedAt?: number;
  /** `qr`: verified by the in-person invite QR (a two-owner vault, PROTOCOL 5); else by the number. */
  readonly verifiedBy?: 'number' | 'qr';
}

export interface StoredSetup {
  readonly v: 1;
  readonly setupId: string;
  readonly walletId: number;
  readonly network: VaultNetwork;
  readonly name: string;
  readonly owners: number;
  readonly threshold: number;
  readonly ownIndex: number;
  readonly ownLabel: string;
  readonly ownStakeCredential: string;
  readonly ownPayment: string;
  readonly ownStake: string;
  /** Milliseconds. */
  readonly createdAt: number;
  readonly expiresAt: number;
  /** `POST /vault-setups` answered. */
  readonly registered: boolean;
  readonly slots: readonly SetupSlot[];
  readonly links: readonly StoredLink[];
  /** Response ids already handled, and ACCEPT digests already used (gero-sync may redeliver). */
  readonly seenResponses: readonly string[];
  /** Wallets that answered a second time (by link after an invitation, or twice by link). */
  readonly duplicates?: readonly DuplicateJoin[];
  readonly state: 'open' | 'closed' | 'expired' | 'completed';
  readonly vaultId?: string;
  /**
   * The vault this setup's new vault replaces, as the release stage's count validated it when the
   * setup started (GV-37, `stageReservations.ts`): no other reservation may claim it meanwhile.
   */
  readonly replacing?: string;
  /** The setup state relay, once every cosigner joined and this device made its binding. */
  readonly relay?: StoredRelay;
  /** Viewers and proposers who joined by link (GV-153), in the order they joined. */
  readonly keyless?: readonly StoredKeyless[];
  /**
   * Keyless ACCEPTs not taken, or joiners the initiator removed (GV-153): each is told once, with a
   * `cancelled` state proven by its link's revoke secret, so its device stops waiting.
   */
  readonly keylessRefused?: readonly { readonly responseId: string; readonly x25519Pub: string; readonly revokeSecret?: string; readonly told?: true }[];
  /** BINDING responses already handled, by response id: the `receivedAt` handled. */
  readonly seenBindings?: Readonly<Record<string, number>>;
  /**
   * The setup was cancelled with cosigners already joined: each is told with a `cancelled` setup
   * state (PROTOCOL 9.8). `sent` holds the ACCEPT response ids gero-sync took it for.
   */
  readonly cancel?: { readonly seq: number; readonly sent: Readonly<Record<string, true>>; readonly stopped?: 'expired' | 'not_found' };
}

/** The parts of a checked INVITE a screen shows, kept so the invitation reads without opening again. */
export interface ReceivedSummary {
  readonly vaultName: string;
  readonly threshold: number;
  readonly owners: number;
  readonly inviterLabel: string;
  readonly inviterCredential: string;
  readonly inviterHandle?: string;
  readonly inviterPayment: string;
  readonly inviterStake: string;
  readonly participants: readonly { readonly label: string; readonly status: string }[];
  readonly replyKey: string;
  readonly invitee?: string;
  /** Unix seconds. */
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly revokeHash: string;
  /** The role the invitation names when it is not owner (GV-153): it is answered with a keyless ACCEPT. */
  readonly role?: KeylessInviteRole;
}

export interface ReceivedJoin {
  readonly walletId: number;
  readonly ownIndex: number;
  readonly payment: string;
  readonly stake: string;
  readonly label: string;
  readonly acceptDigest: string;
  readonly acceptedAt: number;
  readonly verifiedAt?: number;
  readonly vaultId?: string;
  /** gero-sync's id of this device's ACCEPT: setup states for it are filed under it. */
  readonly responseId?: string;
  /** `qr`: verified by scanning the inviter's QR in person (a two-owner vault); else by the number. */
  readonly verifiedBy?: 'number' | 'qr';
  /** The device keys this device named in its ACCEPT. */
  readonly device?: StoredDevice;
  /** This device's own binding once made, canonical CBOR hex. */
  readonly binding?: string;
  /** The `seq` gero-sync took this device's BINDING for (three or more owners). */
  readonly bindingSentSeq?: number;
  /**
   * The newest setup state this device checked and applied. `proposers`: those a `bindings` state
   * asked this owner to admit (GV-153), by Ed25519 key, label and invite key.
   */
  readonly setupState?: {
    readonly seq: number;
    readonly status: 'bindings' | 'final';
    readonly vaultId: string;
    readonly manifest: string;
    readonly proposers?: readonly { readonly ed25519Pub: string; readonly x25519Pub: string; readonly label: string }[];
  };
  /**
   * The proposers this owner admitted for the `bindings` state at `seq` (GV-153), by device id: what
   * its BINDING carries. Set when the owner approves the round (`linkDevice`); until then no BINDING goes.
   */
  readonly admitted?: { readonly seq: number; readonly proposers: readonly string[] };
  /** A setup state arrived that did not check out (never applied): the last refusal code. */
  readonly setupStateRefused?: string;
  /** The inviter's `cancelled` state, proven by the invitation's revoke secret: the `seq` it came with. */
  readonly cancelledSeq?: number;
}

export type ReceivedState = 'open' | 'accepted' | 'declined' | 'revoked' | 'expired' | 'answeredElsewhere' | 'blocked' | 'cancelled' | 'completed';

export interface StoredReceived {
  readonly v: 1;
  readonly ref: string;
  readonly source: 'mailbox' | 'link';
  readonly inviteId?: string;
  /** The join token (link only), hex: secret. */
  readonly joinToken?: string;
  /** The link's MAC key, hex: secret. */
  readonly macKey?: string;
  /** Opened by scanning the inviter's QR on this device (never a pasted link): PROTOCOL 5, GV-61 amendment 2. */
  readonly scanned?: boolean;
  readonly setupId: string;
  readonly network: InviteNetwork;
  /** The signed INVITE's canonical CBOR, hex (to check a later REVOKE against). */
  readonly signedInvite: string;
  readonly digest: string;
  readonly summary: ReceivedSummary;
  /** The stake credential gero-sync filed it under (mailbox only). */
  readonly addressedTo?: string;
  /** From a contact or someone this device already shares a vault with: "Needs you", else "Requests". */
  readonly known: boolean;
  readonly receivedAt: number;
  readonly state: ReceivedState;
  readonly endedAt?: number;
  /** The REVOKE gero-sync relayed opened against this invitation's revoke hash. */
  readonly revokeProven?: boolean;
  readonly join?: ReceivedJoin;
  /** This device joined as a viewer or a proposer (GV-153): no vault key, no index. */
  readonly keylessJoin?: ReceivedKeylessJoin;
}

/** A keyless join (GV-153, PROTOCOL 12): what this device sent and what came back. */
export interface ReceivedKeylessJoin {
  /** The wallet that holds the keyless record once the vault is final. */
  readonly walletId: number;
  readonly role: KeylessInviteRole;
  readonly label: string;
  readonly acceptDigest: string;
  readonly acceptedAt: number;
  readonly responseId: string;
  readonly device: StoredDevice;
  /** The newest setup state checked and applied. */
  readonly setupState?: { readonly seq: number; readonly status: 'bindings' | 'final'; readonly vaultId: string; readonly manifest: string };
  /** The `seq` gero-sync took this device's keyless BINDING for. */
  readonly bindingSentSeq?: number;
  readonly setupStateRefused?: string;
  /** The final manifest left this device out (it did not sign in time, or was not admitted). */
  readonly leftOut?: true;
  /** The keyless record was stored (`keylessVaultStore.add`). */
  readonly stored?: true;
  readonly cancelledSeq?: number;
}

export interface InviteRecords {
  deviceKey(): Promise<StoredDeviceKey | undefined>;
  setDeviceKey(key: StoredDeviceKey): Promise<void>;
  vaultDeviceKey(): Promise<StoredDeviceKey | undefined>;
  setVaultDeviceKey(key: StoredDeviceKey): Promise<void>;
  ackContext(walletId: number, vaultId: string): Promise<StoredAckContext | undefined>;
  putAckContext(context: StoredAckContext): Promise<void>;
  setup(setupId: string): Promise<StoredSetup | undefined>;
  setups(): Promise<StoredSetup[]>;
  putSetup(setup: StoredSetup): Promise<void>;
  removeSetup(setupId: string): Promise<void>;
  received(ref: string): Promise<StoredReceived | undefined>;
  receivedAll(): Promise<StoredReceived[]>;
  putReceived(received: StoredReceived): Promise<void>;
  knownCosigners(): Promise<KnownCosigner[]>;
  blocked(): Promise<BlockedInviter[]>;
  putBlocked(list: readonly BlockedInviter[]): Promise<void>;
  addKnownCosigner(cosigner: KnownCosigner): Promise<void>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function createInviteRecords(kv: InviteKv): InviteRecords {
  async function knownCosigners(): Promise<KnownCosigner[]> {
    const rows = await kv.get<unknown>(KNOWN_COSIGNERS_KEY);
    return Array.isArray(rows)
      ? rows.filter((r): r is KnownCosigner => isRecord(r) && typeof r['network'] === 'string' && typeof r['stakeCredential'] === 'string' && typeof r['verifiedAt'] === 'number')
      : [];
  }
  return {
    deviceKey: () => kv.get<StoredDeviceKey>(DEVICE_KEY),
    setDeviceKey: key => kv.set(DEVICE_KEY, key),
    vaultDeviceKey: () => kv.get<StoredDeviceKey>(VAULT_DEVICE_KEY),
    setVaultDeviceKey: key => kv.set(VAULT_DEVICE_KEY, key),
    ackContext: (walletId, vaultId) => kv.get<StoredAckContext>(`${ACK_PREFIX}${walletId}:${vaultId}`),
    putAckContext: context => kv.set(`${ACK_PREFIX}${context.walletId}:${context.vaultId}`, context),
    setup: setupId => kv.get<StoredSetup>(SETUP_PREFIX + setupId),
    async setups() {
      const rows = await kv.entries(SETUP_PREFIX);
      return rows.map(([, v]) => v).filter((v): v is StoredSetup => isRecord(v) && v['v'] === 1);
    },
    putSetup: setup => kv.set(SETUP_PREFIX + setup.setupId, setup),
    removeSetup: setupId => kv.remove(SETUP_PREFIX + setupId),
    received: ref => kv.get<StoredReceived>(RECEIVED_PREFIX + ref),
    async receivedAll() {
      const rows = await kv.entries(RECEIVED_PREFIX);
      return rows.map(([, v]) => v).filter((v): v is StoredReceived => isRecord(v) && v['v'] === 1);
    },
    putReceived: received => kv.set(RECEIVED_PREFIX + received.ref, received),
    knownCosigners,
    async blocked() {
      const rows = await kv.get<unknown>(BLOCKED_KEY);
      return Array.isArray(rows)
        ? rows.filter((r): r is BlockedInviter => isRecord(r) && typeof r['network'] === 'string' && typeof r['stakeCredential'] === 'string' && /^[0-9a-f]{56}$/.test(r['stakeCredential'])
          && typeof r['blockedAt'] === 'number' && Array.isArray(r['blockIds']))
        : [];
    },
    putBlocked: list => kv.set(BLOCKED_KEY, list.slice(0, BLOCKED_MAX)),
    async addKnownCosigner(cosigner) {
      const rest = (await knownCosigners()).filter(k => !(k.network === cosigner.network && k.stakeCredential === cosigner.stakeCredential));
      await kv.set(KNOWN_COSIGNERS_KEY, [cosigner, ...rest].slice(0, KNOWN_COSIGNERS_MAX));
    },
  };
}

/** An in-memory store for tests and for a worker without IndexedDB. */
export function memoryInviteKv(): InviteKv & { readonly map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)) as T);
  return {
    map,
    get: async <T>(key: string) => clone(map.get(key)) as T | undefined,
    set: async (key, value) => { map.set(key, clone(value)); },
    remove: async key => { map.delete(key); },
    entries: async prefix => [...map.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, clone(v)]),
  };
}
