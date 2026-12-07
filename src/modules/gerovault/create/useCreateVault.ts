/**
 * State of the create flow, for `GerovaultCreate.vue`: the steps (template, cosigners, the dated
 * backup path when chosen, verify), this wallet's keys, the cosigners as typed and as read, the built vault, its first
 * manifest, the verification records and the save. Every decision is a call into `createVault.ts`;
 * this file only keeps the results and drops stale ones.
 *
 * Dependencies are passed in, so the flow runs in a test without a wallet, a database or a page.
 */
import { computed, getCurrentInstance, getCurrentScope, onActivated, onDeactivated, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue';
import { chainScanProblem, encodeVaultPublicKeys, multisigAccountPublicKey, vaultKeyHashes, type CosignerVerification, type MultisigAccountPublicKey, type VaultNetwork } from '@/shared/gerovault';
import { InviteClientError, type InviteAuth, type InviteClient, type InviteClientCode, type LinkAnswer, type SetupViewModel } from '@/modules/gerovault/invites/inviteClient';
import { createPoller, pauseWhileHidden, type Poller } from '@/modules/gerovault/invites/poller';
import { vaultKeysFromRaw } from '@/modules/gerovault/invites/rawKeys';
import type { VaultPushEvent } from '@/modules/gerovault/invites/useVaultPush';
import type { VaultChainReader, VaultIndexRow, VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import {
  DEFAULT_TEMPLATE,
  EMPTY_COSIGNER,
  IndexHeldError,
  allocateOwnIndex,
  allocateOwnIndexOnChain,
  invitationTakesIndex,
  backupTerms,
  buildCreatedVault,
  candidateInput,
  clampOwners,
  clampThreshold,
  defaultBackupChoice,
  finalManifestState,
  firstManifest,
  holdersNamedLikeOwners,
  holdersWithoutDuplicates,
  localDateTime,
  ownVaultKeys,
  readCosigner,
  recordInviteQr,
  recordNumberMatch,
  recordQrScan,
  saveCreatedVault,
  templateProblem,
  templateWarnings,
  verificationState,
  verificationView,
  withoutDuplicates,
  type BackupChoice,
  type BackupTerms,
  type CosignerDraft,
  type CosignerReading,
  type CreatedVault,
  type ManifestState,
  type OwnVaultKeys,
  type QrRefusal,
  type ReadyCosigner,
  type VerificationState,
  type VerificationView,
} from './createVault';
import { OwnAccountKeyError, type OwnAccountKeyErrorCode } from './ownAccountKeyFlow';
import { LedgerVaultError, isLedgerVaultErrorCode, type LedgerVaultErrorCode } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { KeystoneVaultError, isKeystoneVaultErrorCode, type KeystoneVaultErrorCode } from '@/modules/gerovault/keystone/keystoneVaultRules';
import { TrezorVaultError, isTrezorVaultErrorCode, type TrezorVaultErrorCode } from '@/modules/gerovault/trezor/trezorVaultRules';
import type { RenewalTerms } from '@/modules/gerovault/backup/backupCountdown';
import type { SuccessorCosigner, SuccessorTerms } from '@/modules/gerovault/changeOwners/changeOwnersModel';
import { VaultKeyGroupError, resolveSameKeyWalletIds, vaultsOfRecords } from './vaultKeyGroup';
import type { ReplacementClaim } from '@/modules/gerovault/release/stageVaultCount';

export const CREATE_STEPS = ['template', 'cosigners', 'backup', 'verify'] as const;
export type CreateStep = (typeof CREATE_STEPS)[number];

/** The steps a vault without a dated backup path goes through. */
export const STANDARD_STEPS: readonly CreateStep[] = CREATE_STEPS.filter(s => s !== 'backup');

export interface CreateVaultDeps {
  readonly store: VaultStore;
  /** `walletStore.loggedWallet.id`: the wallet whose vaults table keeps the vault. */
  readonly walletId: number;
  readonly network: VaultNetwork;
  /**
   * The other wallet records of the same CIP-1854 account key (`sameVaultKeyWalletIds` over the
   * wallet list): the same recovery phrase stored twice. Their vaults take indexes too. Asked at
   * unlock and again at save; a throw refuses both (`KEY_GROUP_UNAVAILABLE`). Absent: none.
   */
  readonly sameKeyWalletIds?: () => Promise<readonly number[]>;
  /** This wallet's CIP-1854 account key after its credential (`ownAccountKey.ts`). */
  readonly unlockAccountKey: (password: string) => Promise<MultisigAccountPublicKey>;
  /**
   * Every key hash in a registered native script on the network (`walletRegisteredKeyHashes`), so
   * the new vault never takes an index another wallet of the same recovery phrase already used.
   * A throw refuses the unlock: `CHAIN_UNREADABLE` when trying again may help, `CHAIN_UNSUPPORTED`
   * when it cannot (`chainScanProblem`).
   */
  readonly registeredKeyHashes: (network: VaultNetwork) => Promise<ReadonlySet<string>>;
  /**
   * The vault network's chain reader (`createVaultChainReader`), to say whether the new vault's
   * address already has transactions. A display only: nothing waits on it. Absent: not checked.
   */
  readonly reader?: Pick<VaultChainReader, 'history'>;
  /** Milliseconds since the epoch. */
  readonly now?: () => number;
  /**
   * Cosigners by invitation (`GEROVAULT_INVITE_*`). Absent, or a background that does not answer:
   * the flow is the paste flow only.
   */
  readonly invites?: CreateInviteDeps;
  /**
   * The release stage's vault count (`release/stageVaultCount.ts`; counted in the worker). Absent:
   * not counted (a test of something else).
   */
  readonly stage?: CreateStageDeps;
}

/** The release stage's vault count as the create flow uses it (GV-37). */
export interface CreateStageDeps {
  /** Whether the new vault fits, taking no place: asked at unlock, before anything else. Null when it fits. */
  check(adding: readonly string[]): Promise<StageProblem | null>;
  /** Takes a place for the save (its vault id and its own setup completed), given back by `release`. */
  reserve(adding: readonly string[]): Promise<{ readonly problem: StageProblem | null; release(): Promise<void> }>;
  /** The vault this one validly replaces, as the page found it; the worker checks it again. */
  replacing(): ReplacementClaim | undefined;
}

/** Why the release stage's vault count refused a new vault. */
export type StageProblem = 'STAGE_FULL' | 'COUNT_UNKNOWN';

export interface CreateInviteDeps {
  readonly client: Pick<InviteClient, 'status' | 'holds' | 'startSetup' | 'unlockSetup' | 'updateTerms' | 'getSetup' | 'refreshSetup' | 'invite' | 'link' | 'withdrawLink' | 'remind' | 'revoke' | 'markVerified' | 'completeSetup' | 'cancelSetup'>
    /** Viewers and proposers (GV-153); absent where the setup has none to manage. */
    & Partial<Pick<InviteClient, 'removeKeyless' | 'admitKeyless' | 'finishSetupNow'>>;
  /** The credential of one request from what the user typed (`passKeyAuth` for a PassKey wallet). */
  readonly auth: (password: string) => Promise<InviteAuth>;
  /** Reopen this setup (the Vaults overview's "Continue setup"). */
  readonly resumeSetupId?: string;
  /** The vault's name when the user left it empty: an invitation always names the vault. */
  readonly untitledName: string;
  /**
   * The fallback poll of an open setup, in milliseconds (default one minute). A `vault_response`
   * push refreshes at once; the poll only covers a push that never arrived, and runs only while
   * the page is active and visible. gero-sync allows 120 reads an hour.
   */
  readonly pollMs?: number;
  /** The poll while a one-time QR is on screen (default 10 s), for `FAST_POLL_WINDOW_MS` after it opens. */
  readonly fastPollMs?: number;
  /** Vault pushes that arrive while the page is open (`useVaultPush`). */
  readonly push?: (onPush: (event: VaultPushEvent) => void) => void;
  /** The document whose visibility pauses the poll. Absent: the page's own. */
  readonly document?: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>;
}

export const DEFAULT_POLL_MS = 60_000;
export const DEFAULT_FAST_POLL_MS = 10_000;
/** How long the QR dialog's faster poll lasts after it opens; then the slow one takes over. */
export const FAST_POLL_WINDOW_MS = 120_000;
/** The wait shown when gero-sync is busy and named none. */
const DEFAULT_BUSY_MS = 60_000;

/** `checking`: asking the background; `on`: invitations; `off`: the paste flow only. */
export type InviteMode = 'checking' | 'on' | 'off';

export interface InviteProblem {
  readonly code: InviteClientCode;
  /** The cosigner slot the problem is about, when there is one. */
  readonly n?: number;
  readonly details?: Record<string, unknown>;
}

/**
 * What the chain says about the built vault's address, as a provider reports it (never proof):
 * `used` means a vault with these very scripts has been paid or spent from before.
 */
export type AddressActivity = 'unknown' | 'checking' | 'none' | 'used' | 'unreadable';

/** Why this wallet's keys could not be unlocked. */
export type UnlockProblem =
  | OwnAccountKeyErrorCode
  | LedgerVaultErrorCode
  | KeystoneVaultErrorCode
  | TrezorVaultErrorCode
  | 'TOO_MANY_PENDING'
  | 'INDEX_SPACE_EXHAUSTED'
  | 'INVALID_HISTORY'
  | 'STORE_UNAVAILABLE'
  | 'DEVICE_NOT_OPEN'
  | 'KEY_GROUP_UNAVAILABLE'
  /** The chain could not be checked for vaults that already use this wallet's keys. */
  | 'CHAIN_UNREADABLE'
  /** The chain cannot be checked on this network until Gero changes (`chainScanProblem`). */
  | 'CHAIN_UNSUPPORTED'
  | 'NETWORK'
  | 'EXPIRED'
  | StageProblem;

export interface DraftRow extends CosignerDraft {
  /** A local key for lists. */
  readonly id: number;
  /** `invite`: by name, QR or link (the setup's slot at this row's position); `paste`: keys typed or pasted. */
  readonly mode: 'invite' | 'paste';
}

/** The unlock problem of an invitation error. */
function unlockProblemOf(code: InviteClientCode): UnlockProblem {
  if (isLedgerVaultErrorCode(code) || isKeystoneVaultErrorCode(code) || isTrezorVaultErrorCode(code)) return code;
  switch (code) {
    case 'WRONG_PASSWORD': return 'wrong-password';
    case 'THROTTLED': return 'throttled';
    case 'WALLET_LOCKED': return 'locked';
    case 'CANCELLED': return 'cancelled';
    case 'NOT_FOUND': return 'not-found';
    case 'UNAVAILABLE': return 'unavailable';
    case 'TOO_MANY_PENDING':
    case 'INDEX_SPACE_EXHAUSTED':
    case 'INVALID_HISTORY':
    case 'CHAIN_UNREADABLE':
    case 'CHAIN_UNSUPPORTED':
    case 'EXPIRED':
    case 'DEVICE_NOT_OPEN':
    case 'STAGE_FULL':
    case 'COUNT_UNKNOWN':
      return code;
    case 'NETWORK':
    case 'RATE_LIMITED':
    case 'BROKEN_SERVER':
    case 'SERVER':
      return 'NETWORK';
    default:
      return 'not-supported';
  }
}

/** A cosigner's keys from their checked ACCEPT, read as the paste flow reads keys. */
async function acceptedCosigner(accept: { label: string; payment: string; stake: string }): Promise<CosignerReading> {
  try {
    const vaultKeys = vaultKeysFromRaw(accept.payment, accept.stake);
    const cosigner: ReadyCosigner = Object.freeze({ source: 'gero', label: accept.label, vaultKeys, encoded: encodeVaultPublicKeys(vaultKeys), hashes: await vaultKeyHashes(vaultKeys) });
    return { ok: true, cosigner };
  } catch {
    return { ok: false, problem: 'INVALID_VAULT_KEYS' };
  }
}

function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' ? code : undefined;
}

/** A saved vault's setup whose device bindings are still being exchanged (`RelayView`). */
function relayUnfinished(setup: SetupViewModel): boolean {
  const relay = setup.relay;
  return (setup.state === 'open' || setup.state === 'completed') && relay !== undefined && (relay.status !== 'final' || relay.unsent.length > 0);
}

export function useCreateVault(deps: CreateVaultDeps) {
  const now = deps.now ?? (() => Date.now());
  const nowSeconds = () => Math.floor(now() / 1000);

  // 1. Template ---------------------------------------------------------------------------------
  const step = ref<CreateStep>('template');
  const template = reactive({ ...DEFAULT_TEMPLATE });
  const templateIssue = computed(() => templateProblem(template));
  const warnings = computed(() => templateWarnings(template.owners, template.threshold));

  function setOwners(owners: number): void {
    if (termsLocked.value) return;
    template.owners = clampOwners(owners);
    template.threshold = clampThreshold(template.threshold, template.owners);
    template.acknowledged = false;
    syncDrafts();
  }

  function setThreshold(threshold: number): void {
    if (termsLocked.value) return;
    template.threshold = clampThreshold(threshold, template.owners);
    template.acknowledged = false;
  }

  // The dated backup path (GV-69) ---------------------------------------------------------------
  // Chosen on the template step, before this wallet's keys: invitations carry the standard template
  // only, so a vault with a backup path takes every key by paste or QR and allocates its index here.
  const backup = reactive<{ -readonly [K in keyof BackupChoice]: BackupChoice[K] }>({ ...defaultBackupChoice(now()) });
  const steps = computed<readonly CreateStep[]>(() => (backup.enabled ? CREATE_STEPS : STANDARD_STEPS));

  // Invitations (GV-87): a setup in the background, one slot per cosigner -------------------------
  const inviteMode = ref<InviteMode>(deps.invites ? 'checking' : 'off');
  /** Invitations answer and this vault can use them (no backup path). */
  const invitesActive = computed(() => inviteMode.value === 'on' && !backup.enabled);
  const setup = shallowRef<SetupViewModel | null>(null);
  const inviteProblem = shallowRef<InviteProblem | null>(null);
  const inviteBusy = ref<number | 'setup' | null>(null);
  /**
   * Invitations, a QR or a link went out with these terms. The background refuses to change them
   * (`TERMS_LOCKED`, the same test as `updateTerms`), so the template shows them fixed.
   */
  const termsLocked = computed(() => {
    const s = setup.value;
    return !!s && s.state === 'open' && (s.slots.some(slot => slot.invite || slot.accept) || s.links.length > 0);
  });

  function setupFailure(error: unknown, n?: number): void {
    const code = error instanceof InviteClientError ? error.code : 'SERVER';
    const details = error instanceof InviteClientError ? error.details : undefined;
    // The vault key closed in the worker: the own card asks for the credential again.
    if (code === 'LOCKED' && setup.value) setup.value = { ...setup.value, signerReady: false };
    inviteProblem.value = { code, ...(n !== undefined ? { n } : {}), ...(details ? { details } : {}) };
  }

  async function checkInvites(): Promise<void> {
    const inv = deps.invites;
    if (!inv) return;
    try {
      await inv.client.status();
    } catch {
      inviteMode.value = 'off';
      return;
    }
    if (inv.resumeSetupId) {
      try {
        const resumed = await inv.client.getSetup(inv.resumeSetupId);
        if (resumed.state === 'open' && resumed.walletId === deps.walletId && resumed.network === deps.network) {
          setup.value = resumed;
          template.name = resumed.name;
          template.owners = clampOwners(resumed.owners);
          template.threshold = clampThreshold(resumed.threshold, template.owners);
          template.acknowledged = true;
          syncDrafts();
          step.value = 'cosigners';
        } else {
          inviteProblem.value = { code: resumed.state === 'expired' ? 'EXPIRED' : 'NOT_FOUND' };
        }
      } catch (error) {
        setupFailure(error);
      }
    }
    inviteMode.value = 'on';
    if (setup.value) void refreshSetup();
  }

  /** Starts the setup (this wallet's index and keys, in the worker), or reopens its vault key. */
  async function unlockByInvitation(inv: CreateInviteDeps, password: string): Promise<void> {
    let answer: { setup: SetupViewModel; accountKey: string };
    try {
      const auth = await inv.auth(password);
      answer = setup.value
        ? await inv.client.unlockSetup(setup.value.setupId, auth)
        : await inv.client.startSetup({ walletId: deps.walletId, name: template.name.trim() || inv.untitledName, owners: template.owners, threshold: template.threshold, ...stageReplacing() }, auth);
    } catch (error) {
      const code = error instanceof InviteClientError ? error.code : 'SERVER';
      unlockProblem.value = unlockProblemOf(code);
      if (error instanceof InviteClientError && error.details) inviteProblem.value = { code, details: error.details };
      return;
    }
    const keys = await ownVaultKeys(multisigAccountPublicKey(answer.accountKey), { index: answer.setup.ownIndex, reused: false });
    // The page derives the same keys the worker signs with, or nothing goes further.
    if (keys.vaultKeys.payment !== answer.setup.ownPayment || keys.vaultKeys.stake !== answer.setup.ownStake) {
      unlockProblem.value = 'not-supported';
      return;
    }
    setup.value = answer.setup;
    own.value = keys;
    inviteProblem.value = null;
  }

  /** The template changed after the setup started: the background takes it while nobody is invited. */
  async function syncTerms(): Promise<void> {
    const current = setup.value;
    if (!current || !deps.invites) return;
    const name = template.name.trim() || deps.invites.untitledName;
    if (current.name === name && current.owners === template.owners && current.threshold === template.threshold) return;
    try {
      setup.value = await deps.invites.client.updateTerms(current.setupId, { name, owners: template.owners, threshold: template.threshold });
    } catch (error) {
      // Invitations went out with the old terms: keep them.
      template.name = current.name;
      template.owners = current.owners;
      template.threshold = current.threshold;
      syncDrafts();
      setupFailure(error);
    }
  }

  async function onSetup(run: (inv: CreateInviteDeps, setupId: string) => Promise<SetupViewModel>, n?: number): Promise<boolean> {
    const inv = deps.invites;
    const current = setup.value;
    if (!inv || !current || inviteBusy.value !== null) return false;
    inviteBusy.value = n ?? 'setup';
    inviteProblem.value = null;
    try {
      setup.value = await run(inv, current.setupId);
      return true;
    } catch (error) {
      setupFailure(error, n);
      return false;
    } finally {
      inviteBusy.value = null;
    }
  }

  const inviteCosigner = (n: number, target: { stakeCredential: string; handle?: string; label?: string }) =>
    onSetup((inv, id) => inv.client.invite(id, n, target), n);
  /** The slot a reminder was just sent for, so the card can say so. */
  const reminded = ref<{ n: number; at: number } | null>(null);
  async function remindCosigner(n: number): Promise<boolean> {
    reminded.value = null;
    const ok = await onSetup((inv, id) => inv.client.remind(id, n), n);
    if (ok) reminded.value = { n, at: now() };
    return ok;
  }
  const revokeCosigner = (n: number) => onSetup((inv, id) => inv.client.revoke(id, n), n);

  /**
   * A one-time QR (10 minutes) or a link to copy, for an owner, or for a viewer or a proposer (`role`,
   * GV-153). Null when it could not be made (`inviteProblem` says why).
   */
  async function makeLink(kind: 'qr' | 'link', role?: 'viewer' | 'proposer'): Promise<LinkAnswer | null> {
    const inv = deps.invites;
    const current = setup.value;
    if (!inv || !current) return null;
    inviteProblem.value = null;
    try {
      const answer = await inv.client.link(current.setupId, kind, role);
      setup.value = answer.setup;
      return answer;
    } catch (error) {
      setupFailure(error);
      return null;
    }
  }

  /** Removes a viewer or proposer before the bindings round (GV-153); its device is told. */
  const removeKeyless = (deviceId: string) => onSetup((inv, id) => (inv.client.removeKeyless ? inv.client.removeKeyless(id, deviceId) : Promise.reject(new Error('unsupported'))));
  /** The initiator admits a viewer or proposer, or takes it back (GV-153). */
  const admitKeyless = (deviceId: string, admit: boolean) => onSetup((inv, id) => (inv.client.admitKeyless ? inv.client.admitKeyless(id, deviceId, admit) : Promise.reject(new Error('unsupported'))));
  /** Finishes the setup without the viewers and proposers still to sign or be admitted (GV-153). */
  const finishKeylessNow = () => onSetup((inv, id) => (inv.client.finishSetupNow ? inv.client.finishSetupNow(id) : Promise.reject(new Error('unsupported'))));

  async function withdrawLink(joinTokenHash: string): Promise<void> {
    const current = setup.value;
    if (!current || !deps.invites) return;
    setup.value = await deps.invites.client.withdrawLink(current.setupId, joinTokenHash).catch(() => current);
  }

  let refreshing: Promise<void> | null = null;
  let poller: Poller | null = null;
  /** gero-sync answered 429: no read before this time (ms), and the screen says "busy, retrying in N s". */
  const busyUntil = ref<number | null>(null);
  /** Reads the answers gero-sync holds (a cosigner's keys fill in once their ACCEPT checked out). */
  function refreshSetup(): Promise<void> {
    const inv = deps.invites;
    const current = setup.value;
    if (!inv || !current || !(current.state === 'open' || relayUnfinished(current))) return Promise.resolve();
    // Rate limited: nothing is asked until the wait is over (the poll resumes by itself).
    if (busyUntil.value !== null && now() < busyUntil.value) return Promise.resolve();
    refreshing ??= inv.client.refreshSetup(current.setupId)
      .then(next => {
        setup.value = next;
        busyUntil.value = null;
      })
      .catch(error => {
        const code = error instanceof InviteClientError ? error.code : 'SERVER';
        if (code === 'RATE_LIMITED') {
          const wait = error instanceof InviteClientError ? error.details?.['retryAfterMs'] : undefined;
          busyUntil.value = now() + (typeof wait === 'number' && wait > 0 ? wait : DEFAULT_BUSY_MS);
          poller?.holdUntil(busyUntil.value);
          return;
        }
        // A poll that fails offline is quiet; the next one tries again.
        if (code !== 'NETWORK' && code !== 'UNAVAILABLE') setupFailure(error);
      })
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  async function markSlotVerified(credential: string): Promise<void> {
    const inv = deps.invites;
    const current = setup.value;
    const cosigner = vault.value?.cosigners.find(c => c.hashes.payment === credential);
    if (!inv || !current || !cosigner) return;
    const slot = current.slots.find(s => s.accept?.payment === cosigner.vaultKeys.payment);
    if (!slot) return;
    setup.value = await inv.client.markVerified(current.setupId, slot.n).catch(() => current);
  }

  /** Ends the setup: its invitations read as cancelled, and this wallet's index is released. */
  async function cancelSetup(): Promise<boolean> {
    return onSetup((inv, id) => inv.client.cancelSetup(id));
  }

  /**
   * "Change terms" on a locked template: the setup ends (its invitations and links with it, and this
   * wallet's index is released), the template is editable again, and Next starts a new setup.
   */
  async function restartWithNewTerms(): Promise<boolean> {
    if (!termsLocked.value || !(await cancelSetup())) return false;
    setup.value = null;
    own.value = null;
    inviteProblem.value = null;
    template.acknowledged = false;
    syncDrafts();
    step.value = 'template';
    return true;
  }

  // The poll: slow, and only while this page is the one on screen ---------------------------------
  let fastUntil = 0;
  /** A one-time QR is on screen: read more often for a short while (one scan, one card). */
  function setFastPoll(on: boolean): void {
    fastUntil = on ? now() + FAST_POLL_WINDOW_MS : 0;
    poller?.reschedule();
  }
  /** Stops the poll while `reason` holds (the page was left inside keep-alive, the tab is hidden). */
  const pausePolling = (reason: string): void => poller?.pause(reason);
  const resumePolling = (reason: string): void => poller?.resume(reason);

  if (deps.invites) {
    const inv = deps.invites;
    void checkInvites();
    poller = createPoller({
      // After the save the poll goes on only while the owners' devices are still being linked.
      run: () => (step.value !== 'template' && (!saved.value || (setup.value !== null && relayUnfinished(setup.value))) ? refreshSetup() : undefined),
      intervalMs: () => (now() < fastUntil ? inv.fastPollMs ?? DEFAULT_FAST_POLL_MS : inv.pollMs ?? DEFAULT_POLL_MS),
      now,
    });
    poller.start();
    const unhide = pauseWhileHidden(poller, inv.document);
    // A response was filed: the worker has opened it, and this reads the result at once.
    inv.push?.(event => {
      if (event.t !== 'vault_response' || !setup.value) return;
      if (event.setupId === undefined || event.setupId === setup.value.setupId) void refreshSetup();
    });
    if (getCurrentInstance()) {
      // The routes live inside <keep-alive>: leaving the page deactivates it, it is not unmounted.
      onDeactivated(() => pausePolling('inactive'));
      onActivated(() => resumePolling('inactive'));
    }
    if (getCurrentScope()) {
      onScopeDispose(() => {
        poller?.stop();
        unhide();
      });
    }
  }

  // 2 and 3. This wallet's keys ------------------------------------------------------------------
  const own = shallowRef<OwnVaultKeys | null>(null);
  const unlocking = ref(false);
  const unlockProblem = ref<UnlockProblem | null>(null);

  /** The replacement claim for a new setup, when the page found one (the worker checks it again). */
  function stageReplacing(): { replacing?: ReplacementClaim } {
    const replacing = deps.stage?.replacing();
    return replacing ? { replacing } : {};
  }

  async function unlock(password: string): Promise<void> {
    if (unlocking.value) return;
    if (own.value && !(invitesActive.value && setup.value && !setup.value.signerReady)) return;
    unlocking.value = true;
    unlockProblem.value = null;
    try {
      // The stage's vault count first: nothing is asked for or read once it is full. A new setup is
      // counted again by the worker as it starts, and the save takes its place in the worker too.
      const counted = await deps.stage?.check(setup.value ? [`setup:${setup.value.setupId}`] : []);
      if (counted) {
        unlockProblem.value = counted;
        return;
      }
      if (invitesActive.value && deps.invites) {
        await unlockByInvitation(deps.invites, password);
        return;
      }
      let records: readonly VaultIndexRow[];
      try {
        records = await deps.store.indexes(deps.walletId);
      } catch {
        unlockProblem.value = 'STORE_UNAVAILABLE';
        return;
      }
      // The same recovery phrase stored as another record derives the same vault keys.
      try {
        const others = (await resolveSameKeyWalletIds(deps.sameKeyWalletIds)).filter(id => id !== deps.walletId);
        records = [...records, ...await vaultsOfRecords(deps.store, others)];
      } catch (error) {
        unlockProblem.value = error instanceof VaultKeyGroupError ? error.code : 'STORE_UNAVAILABLE';
        return;
      }
      // The indexes invitations hold count too, this record's and those of every other record of
      // the same recovery phrase (the background reads the group): a pasted vault never takes one.
      // They are this device's own records, so they are read whether or not gero-sync answers, and
      // a read that fails refuses the index instead of counting as none.
      let holds;
      try {
        holds = deps.invites ? await deps.invites.client.holds(deps.walletId) : undefined;
      } catch {
        unlockProblem.value = 'INVALID_HISTORY';
        return;
      }
      // What this device holds alone can already refuse (too many open setups): said before the
      // credential is asked for and before the chain is read.
      const local = allocateOwnIndex(records, holds);
      if (local.ok === false) {
        unlockProblem.value = local.code;
        return;
      }
      // Registered vaults that already use this wallet's keys, from another wallet of the same
      // recovery phrase. Without that answer no index is chosen. Read while the credential is
      // checked, so a wrong password is said at once; an unused scan still keeps its progress.
      const scan = deps.registeredKeyHashes(deps.network);
      scan.catch(() => undefined);
      let account: MultisigAccountPublicKey;
      try {
        account = await deps.unlockAccountKey(password);
      } catch (error) {
        unlockProblem.value = error instanceof OwnAccountKeyError || error instanceof LedgerVaultError || error instanceof KeystoneVaultError || error instanceof TrezorVaultError ? error.code : 'not-supported';
        return;
      }
      let registered: ReadonlySet<string>;
      try {
        registered = await scan;
      } catch (error) {
        unlockProblem.value = chainScanProblem(error);
        return;
      }
      const allocation = await allocateOwnIndexOnChain(account, registered, records, holds);
      if (allocation.ok === false) {
        unlockProblem.value = allocation.code;
        return;
      }
      own.value = await ownVaultKeys(account, allocation);
    } finally {
      unlocking.value = false;
    }
  }

  // 4. Cosigners -------------------------------------------------------------------------------
  let nextId = 1;
  const drafts = ref<DraftRow[]>([]);
  const readings = shallowRef<readonly CosignerReading[]>([]);
  let readSeq = 0;

  function syncDrafts(): void {
    const wanted = Math.max(0, template.owners - 1);
    const rows = drafts.value.slice(0, wanted);
    while (rows.length < wanted) rows.push({ id: nextId++, ...EMPTY_COSIGNER, mode: 'invite' });
    drafts.value = rows;
  }
  syncDrafts();

  function updateDraft(id: number, patch: Partial<CosignerDraft> & { mode?: DraftRow['mode'] }): void {
    if (holderDrafts.value.some(row => row.id === id)) {
      // A backup holder's keys are always pasted.
      holderDrafts.value = holderDrafts.value.map(row => (row.id === id ? { ...row, ...patch, mode: 'paste' } : row));
      return;
    }
    drafts.value = drafts.value.map(row => (row.id === id ? { ...row, ...patch } : row));
  }

  async function readRow(row: DraftRow, position: number): Promise<CosignerReading> {
    if (!invitesActive.value || row.mode === 'paste') return readCosigner(row);
    const accept = setup.value?.slots[position]?.accept;
    return accept ? acceptedCosigner(accept) : { ok: false, problem: 'INVITE_PENDING' };
  }

  // Backup holders: keys pasted or scanned, never invited. ------------------------------------------
  const holderDrafts = ref<DraftRow[]>([{ id: nextId++, ...EMPTY_COSIGNER, mode: 'paste' }]);
  const holderReadings = shallowRef<readonly CosignerReading[]>([]);

  async function readAll(): Promise<readonly CosignerReading[]> {
    const seq = ++readSeq;
    const [raw, rawHolders] = await Promise.all([
      Promise.all(drafts.value.map((row, i) => readRow(row, i))),
      Promise.all(holderDrafts.value.map(row => readCosigner(row))),
    ]);
    const checked = withoutDuplicates(own.value?.hashes, raw);
    const holders = holdersWithoutDuplicates(own.value?.hashes, checked, rawHolders);
    if (seq === readSeq) {
      readings.value = checked;
      holderReadings.value = holders;
    }
    return checked;
  }
  watch([drafts, holderDrafts, own, setup, inviteMode, () => backup.enabled], () => { void readAll(); }, { immediate: true });

  /** The choice can't change once this wallet's keys or an invitation setup exist: they depend on it. */
  const backupLocked = computed(() => own.value !== null || setup.value !== null);

  function setBackupEnabled(enabled: boolean): void {
    if (backupLocked.value || saved.value) return;
    backup.enabled = enabled;
  }

  function setBackupThreshold(threshold: number): void {
    backup.threshold = Math.min(holderDrafts.value.length, Math.max(1, Math.trunc(threshold) || 1));
  }

  function setBackupTime(patch: Partial<Pick<BackupChoice, 'date' | 'time'>>): void {
    if (patch.date !== undefined) backup.date = patch.date;
    if (patch.time !== undefined) backup.time = patch.time;
  }

  function addHolder(): void {
    if (holderDrafts.value.length >= 20) return;
    holderDrafts.value = [...holderDrafts.value, { id: nextId++, ...EMPTY_COSIGNER, mode: 'paste' }];
  }

  function removeHolder(id: number): void {
    if (holderDrafts.value.length <= 1) return;
    holderDrafts.value = holderDrafts.value.filter(row => row.id !== id);
    setBackupThreshold(backup.threshold);
  }

  /** The vault a renewal replaces (GV-70), once the page prefilled from it. */
  const renewalOf = shallowRef<{ readonly vaultId: string; readonly name?: string } | null>(null);

  /**
   * Starts a renewal: the old vault's owners count, threshold and names, a dated backup path with
   * its backup holders and their threshold, and the default date (two years from now). Every key
   * is pasted again: a new vault takes new keys. Only before this wallet's keys exist.
   */
  function prefillRenewal(from: RenewalTerms, name: string): void {
    if (own.value || setup.value || saved.value) return;
    renewalOf.value = { vaultId: from.vaultId, ...(from.name ? { name: from.name } : {}) };
    template.name = name;
    template.owners = clampOwners(from.owners);
    template.threshold = clampThreshold(from.threshold, template.owners);
    template.acknowledged = false;
    backup.enabled = true;
    syncDrafts();
    drafts.value = drafts.value.map((row, i) => ({ ...row, label: from.cosignerLabels[i] ?? '', mode: 'paste' }));
    const labels = from.holderLabels.length > 0 ? from.holderLabels.slice(0, 20) : [''];
    holderDrafts.value = labels.map(label => ({ id: nextId++, ...EMPTY_COSIGNER, label, mode: 'paste' }));
    setBackupThreshold(from.backupThreshold);
  }

  /** The vault a change of owners replaces (GV-110), once the page prefilled from it. */
  const successorOf = shallowRef<{ readonly vaultId: string; readonly name?: string; readonly cosigners: readonly SuccessorCosigner[]; readonly replacesSelf: boolean } | null>(null);

  /**
   * Starts a change of owners: the old vault's threshold as changed, the owners who stay (by their
   * names here) and those added, and its dated backup path with the same holders, threshold and,
   * while it still passes the rules, the same date. Every owner gives a new key, so the rows are
   * invitations (a vault with a backup path takes keys by paste or QR, as any such vault does).
   * Only before this wallet's keys exist.
   */
  function prefillSuccessor(terms: SuccessorTerms, name: string): void {
    if (own.value || setup.value || saved.value) return;
    markSuccessor(terms);
    template.name = name;
    template.owners = clampOwners(terms.owners);
    template.threshold = clampThreshold(terms.threshold, template.owners);
    template.acknowledged = false;
    backup.enabled = terms.backup !== undefined;
    syncDrafts();
    const mode: DraftRow['mode'] = terms.backup ? 'paste' : 'invite';
    drafts.value = drafts.value.map((row, i) => ({ ...row, label: terms.cosigners[i]?.label ?? '', mode }));
    if (terms.backup) {
      const labels = terms.backup.holderLabels.length > 0 ? terms.backup.holderLabels.slice(0, 20) : [''];
      holderDrafts.value = labels.map(label => ({ id: nextId++, ...EMPTY_COSIGNER, label, mode: 'paste' }));
      setBackupThreshold(terms.backup.threshold);
      // The old date where it still passes; otherwise the default stays and the step says why.
      if (terms.backup.opensAtMs !== undefined) {
        const kept = { ...backup, ...localDateTime(terms.backup.opensAtMs) };
        if (backupTerms(deps.network, now(), kept, holderDrafts.value.length).ok) setBackupTime(localDateTime(terms.backup.opensAtMs));
      }
    }
  }

  /**
   * Names the vault this page builds a successor for, and changes nothing else: for a resumed setup
   * of a change of owners, whose terms come from the setup itself.
   */
  function markSuccessor(terms: SuccessorTerms): void {
    if (saved.value) return;
    successorOf.value = {
      vaultId: terms.fromVaultId,
      ...(terms.fromName ? { name: terms.fromName } : {}),
      cosigners: terms.cosigners,
      replacesSelf: terms.replacesSelf,
    };
  }

  /** The script terms of the backup choice now: the slot, or the first rule it breaks. */
  const backupCheck = computed<BackupTerms>(() => backupTerms(deps.network, now(), { ...backup }, holderDrafts.value.length));

  /** Backup holders named like an owner: allowed with other keys, and the screen says what it means. */
  const holderOwnerNames = computed(() => {
    const owners = readings.value.flatMap(r => (r.ok ? [r.cosigner] : []));
    const holders = holderReadings.value.flatMap(r => (r.ok ? [r.cosigner] : []));
    return holdersNamedLikeOwners(owners, holders);
  });

  const backupReady = computed(() => backup.enabled
    && backupCheck.value.ok
    && holderReadings.value.length === holderDrafts.value.length
    && holderReadings.value.every(r => r.ok));

  const cosignersReady = computed(() => own.value !== null
    && readings.value.length === drafts.value.length
    && readings.value.every(r => r.ok));

  // 5 and 6. Build and verify ------------------------------------------------------------------
  const vault = shallowRef<CreatedVault | null>(null);
  const manifestState = shallowRef<ManifestState | null>(null);
  const view = computed<VerificationView | null>(() => (manifestState.value?.ok ? verificationView(manifestState.value.manifest) : null));
  const records = shallowRef<readonly CosignerVerification[]>([]);
  const verification = shallowRef<VerificationState | null>(null);
  const building = ref(false);
  const buildProblem = ref<string | null>(null);

  const addressActivity = ref<AddressActivity>('unknown');
  let activitySeq = 0;

  async function checkAddress(address: string): Promise<void> {
    const seq = ++activitySeq;
    if (!deps.reader) return;
    addressActivity.value = 'checking';
    let activity: AddressActivity;
    try {
      activity = (await deps.reader.history(address, { pageSize: 1 })).length > 0 ? 'used' : 'none';
    } catch {
      activity = 'unreadable';
    }
    if (seq === activitySeq) addressActivity.value = activity;
  }

  async function refreshVerification(): Promise<void> {
    const state = manifestState.value;
    verification.value = state?.ok ? await verificationState(state.manifest, state.ack, records.value) : null;
  }

  // The final manifest (every owner's device binding in it) replaces the page's own first manifest:
  // the same vault and the same verification number, so the records made so far still count.
  let adoptedFinal: string | null = null;
  async function adoptFinalManifest(): Promise<void> {
    const current = vault.value;
    const relay = setup.value?.relay;
    if (!current || relay?.status !== 'final' || !relay.manifest || relay.vaultId !== current.vaultId || adoptedFinal === relay.manifest) return;
    const state = await finalManifestState(current, relay.manifest);
    if (!state || vault.value !== current) return;
    adoptedFinal = relay.manifest;
    manifestState.value = state;
    await refreshVerification();
    if (!saved.value) return;
    try {
      saved.value = await deps.store.update(deps.walletId, current.vaultId, { manifest: relay.manifest });
    } catch {
      // The background writes it too; the vault screen reads the stored one.
    }
  }
  watch(setup, () => { void adoptFinalManifest(); });

  /** A cosigner who joined through this device's in-person invite QR (two owners) is verified by it. */
  function applyInviteQr(): void {
    const current = vault.value;
    const state = manifestState.value;
    if (!current || !state?.ok || !setup.value) return;
    let next = records.value;
    for (const slot of setup.value.slots) {
      if (slot.verifiedBy !== 'qr' || !slot.accept) continue;
      const cosigner = current.cosigners.find(c => c.vaultKeys.payment === slot.accept?.payment);
      if (cosigner) next = recordInviteQr(current, state.manifest, next, cosigner.hashes.payment, nowSeconds());
    }
    records.value = next;
  }

  function goToCosigners(): void {
    if (templateIssue.value !== undefined || saved.value) return;
    syncDrafts();
    step.value = 'cosigners';
    void syncTerms();
  }

  async function goToVerify(): Promise<void> {
    if ((step.value !== 'cosigners' && step.value !== 'backup') || building.value || !own.value || saved.value) return;
    building.value = true;
    buildProblem.value = null;
    try {
      const current = await readAll();
      if (!current.every(r => r.ok)) return;
      // With a backup path the owners step leads to the backup step first.
      if (step.value === 'cosigners' && backup.enabled) {
        step.value = 'backup';
        return;
      }
      const cosigners = current.flatMap(r => (r.ok ? [r.cosigner] : []));
      let backupInput;
      if (backup.enabled) {
        // Checked again now: the 180 days count from the moment the vault is built.
        const terms = backupTerms(deps.network, now(), { ...backup }, holderDrafts.value.length);
        if ('problem' in terms || !terms.ok || !holderReadings.value.every(r => r.ok)) {
          buildProblem.value = 'problem' in terms ? terms.problem : 'BACKUP_HOLDERS';
          return;
        }
        const holders = holderReadings.value.flatMap(r => (r.ok ? [r.cosigner] : []));
        backupInput = { threshold: terms.threshold, afterSlot: terms.afterSlot, opensAtMs: terms.opensAtMs, holders };
      }
      try {
        vault.value = await buildCreatedVault({ network: deps.network, template, own: own.value, cosigners, ...(backupInput ? { backup: backupInput } : {}) });
      } catch (error) {
        buildProblem.value = codeOf(error) ?? 'UNKNOWN';
        return;
      }
      try {
        manifestState.value = await firstManifest(vault.value, nowSeconds());
        records.value = [];
        adoptedFinal = null;
        await adoptFinalManifest();
        applyInviteQr();
        await refreshVerification();
      } catch (error) {
        vault.value = null;
        manifestState.value = null;
        buildProblem.value = codeOf(error) ?? 'UNKNOWN';
        return;
      }
      void checkAddress(String(vault.value.addresses.base));
      step.value = 'verify';
    } finally {
      building.value = false;
    }
  }

  /** Back one step. The built vault, its manifest and the records made for it are dropped. */
  function back(): void {
    if (saved.value) return;
    if (step.value === 'verify') {
      vault.value = null;
      manifestState.value = null;
      records.value = [];
      verification.value = null;
      activitySeq++;
      addressActivity.value = 'unknown';
      step.value = backup.enabled ? 'backup' : 'cosigners';
    } else if (step.value === 'backup') {
      step.value = 'cosigners';
    } else if (step.value === 'cosigners') {
      step.value = 'template';
    }
  }

  // Records made after the save are written to the stored vault as well.
  async function keepRecords(next: readonly CosignerVerification[]): Promise<void> {
    records.value = next;
    await refreshVerification();
    if (!saved.value || !vault.value) return;
    try {
      saved.value = await deps.store.update(deps.walletId, vault.value.vaultId, { verifications: next });
      saveProblem.value = null;
    } catch (error) {
      saveProblem.value = codeOf(error) ?? 'UNKNOWN';
    }
  }

  async function confirmNumber(credential: string): Promise<void> {
    const state = manifestState.value;
    if (!vault.value || !state?.ok) return;
    await keepRecords(recordNumberMatch(vault.value, state.manifest, records.value, credential, nowSeconds()));
    await markSlotVerified(credential);
  }

  /** The cosigner's scanned or pasted QR. Resolves with why it was refused, or undefined when recorded. */
  async function applyQr(credential: string, payload: string): Promise<QrRefusal | undefined> {
    const state = manifestState.value;
    if (!vault.value || !state?.ok) return 'MALFORMED_QR';
    const result = recordQrScan(vault.value, state.manifest, records.value, credential, payload, nowSeconds());
    if (result.ok === false) return result.code;
    await keepRecords(result.records);
    return undefined;
  }

  // 7. Save ------------------------------------------------------------------------------------
  const saving = ref(false);
  const saveProblem = ref<string | null>(null);
  const saved = shallowRef<VaultRecord | null>(null);

  async function save(): Promise<VaultRecord | null> {
    if (saving.value || saved.value || !vault.value) return saved.value;
    saving.value = true;
    saveProblem.value = null;
    try {
      const state = manifestState.value;
      const input = candidateInput(vault.value, template.name, state?.ok ? state.manifest : undefined);
      const others = await resolveSameKeyWalletIds(deps.sameKeyWalletIds);
      // The index was chosen at unlock and, on the paste path, held nowhere since: an invitation
      // answered meanwhile (this record's or another record's of the same phrase) may hold it now.
      // The holds are read again, as the allocation read them; this flow's own setup is not a
      // conflict. Unreadable holds refuse the save. The stored vaults are checked right after, in
      // `saveCreatedVault`, and once saved the vault itself is what every later allocation sees.
      if (deps.invites) {
        let holds;
        try {
          holds = await deps.invites.client.holds(deps.walletId);
        } catch {
          saveProblem.value = 'INVALID_HISTORY';
          return null;
        }
        if (invitationTakesIndex(input.ownIndex, holds, setup.value?.setupId)) throw new IndexHeldError();
      }
      // The stage's vault count takes a place in the worker for this save (its own setup and the vault
      // itself are no new place, and a replacement is checked against the stored record again), and
      // gives it back once the vault is stored or the save failed.
      const held = await deps.stage?.reserve([input.vaultId, ...(setup.value ? [`setup:${setup.value.setupId}`] : [])]);
      if (held?.problem) {
        saveProblem.value = held.problem;
        return null;
      }
      try {
        saved.value = await saveCreatedVault(deps.store, deps.walletId, input, records.value, others);
      } finally {
        await held?.release();
      }
      // The vault holds the index now: the setup closes on gero-sync (its open invitations end).
      if (setup.value && deps.invites) {
        const done = await deps.invites.client.completeSetup(setup.value.setupId, saved.value.vaultId).catch(() => null);
        if (done) setup.value = done;
      }
      return saved.value;
    } catch (error) {
      saveProblem.value = codeOf(error) ?? 'UNKNOWN';
      return null;
    } finally {
      saving.value = false;
    }
  }

  return {
    step,
    template,
    templateIssue,
    warnings,
    setOwners,
    setThreshold,
    own,
    unlocking,
    unlockProblem,
    unlock,
    inviteMode,
    invitesActive,
    steps,
    backup,
    backupLocked,
    backupCheck,
    backupReady,
    holderDrafts,
    holderReadings,
    holderOwnerNames,
    setBackupEnabled,
    setBackupThreshold,
    setBackupTime,
    addHolder,
    removeHolder,
    renewalOf,
    prefillRenewal,
    successorOf,
    prefillSuccessor,
    markSuccessor,
    setup,
    inviteProblem,
    inviteBusy,
    inviteCosigner,
    remindCosigner,
    reminded,
    busyUntil,
    setFastPoll,
    pausePolling,
    resumePolling,
    revokeCosigner,
    makeLink,
    removeKeyless,
    admitKeyless,
    finishKeylessNow,
    withdrawLink,
    refreshSetup,
    cancelSetup,
    termsLocked,
    restartWithNewTerms,
    relay: computed(() => setup.value?.relay ?? null),
    drafts,
    readings,
    updateDraft,
    cosignersReady,
    vault,
    manifestState,
    view,
    records,
    verification,
    addressActivity,
    building,
    buildProblem,
    goToCosigners,
    goToVerify,
    back,
    confirmNumber,
    applyQr,
    saving,
    saveProblem,
    saved,
    save,
  };
}

export type CreateVaultFlow = ReturnType<typeof useCreateVault>;
