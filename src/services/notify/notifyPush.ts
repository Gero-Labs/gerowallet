// Push notifications — the `push` and `notificationclick` handlers (background).
//
// Handover B3, B4, B5, B8. Runs on a push wake with NO dependency on login or
// unlock: everything it needs comes from storage (the notify store in the private store,
// the wallet list and the locale in chrome.storage). It never returns without a displayed notification (contract
// §6.7 rule 1), it makes no network call apart from queuing the self-heal DELETE
// for an unknown wallet tag, and it uses `registration.showNotification` (B5), with
// `tag = e` and `renotify: false` so a repeated `e` replaces quietly (rule 6).
//
// B8: before showing, the worker asks every open extension page (NOTIFY_PRESENT,
// 250 ms). A page that is visible AND focused renders the in-app toast and answers
// `{ shown: true }`; the system notification is then shown silently, and closed
// and the system notification is skipped. Otherwise the normal, audible one.
// B0 showed Chrome raises no generic notification on its own, so no case skips it.
//
// Dependencies are injected for the unit tests; notifyBackground.ts binds them.

import { pushStrings } from '@/plugins/i18n/push';
import { localeLanguage } from '@/plugins/i18n.config';
import { displayLabel } from '@/shared/gerovault/labels';
import type { PushLookup, StoredAnnouncement } from '@/services/announcements/announcementStore';
import { VAULT_PROPOSAL_PUSH_TYPE, VAULT_REMINDER_TYPE, announcementTag, parsePushPayload, vaultReminderTag, type PushPayload } from './notifyPayload';
import { pushLocale, renderPush, routeFor, type NotificationData, type NotifyAsset, type RenderedPush, type RouteIntent, type TokenLookup } from './notifyRender';
import type { NotifyStore } from './notifyStore';

/** The one tag every announcement push that could not be verified is shown under. */
export const GENERIC_ANNOUNCEMENT_TAG = 'announcement-generic';

/**
 * What a GeroVault push pointed at, once the worker fetched and opened it (`inviteService.forPush`):
 * an invitation for this device, or a cosigner's answer to one of its setups.
 */
export type VaultPushLookup =
  | { readonly kind: 'invite'; readonly ref: string; readonly inviter: string; readonly vault: string; readonly known: boolean }
  | { readonly kind: 'joined' | 'declined' | 'linked'; readonly setupId: string; readonly cosigner: string; readonly vault: string }
  /** A setup state for a vault this device joined: approve the device link, or the vault is ready here. */
  | { readonly kind: 'setup'; readonly ref: string; readonly vault: string; readonly step: 'approve' | 'ready' | 'update' }
  /** An invitation from an address this device blocked: nothing about it is shown or listed. */
  | { readonly kind: 'blocked' };

/**
 * What a `vault_proposal` push pointed at, once the worker pulled the room and opened what moved
 * (`proposalService.forPush`): who did what to which proposal of which vault.
 */
export interface VaultProposalPushLookup {
  /** `drepKey`: a co-owner shared their DRep key (GV-93); `addressBook`: a co-owner changed the vault's address book (GV-33); `note`: a co-owner commented on a transaction (GV-114). None names a proposal. */
  readonly kind: 'proposed' | 'signed' | 'ready' | 'submitted' | 'rejected' | 'cancelled' | 'drepKey' | 'addressBook' | 'note';
  /** `addressBook` only: nothing changed (an entry shared again). */
  readonly quiet?: boolean;
  /** This owner switched this kind of event off for the vault (GV-35). */
  readonly muted?: boolean;
  /** `who` is a proposer device's label (GV-111): the line names its role. */
  readonly byProposer?: true;
  readonly vaultId: string;
  readonly proposalId: string;
  /** The vault's local name, or empty. */
  readonly vault: string;
  /** The label of the owner who acted (a claim), or empty. */
  readonly who: string;
  readonly needsMe: boolean;
  /** What is asked of this owner when `needsMe`: a signature, or a send. */
  readonly need?: 'sign' | 'submit';
  /** A `signed` event after which this owner's signature is the last one the vault needs. */
  readonly completes?: boolean;
}

/**
 * A reminder this device worked out for a request still waiting for its owner's signature
 * (`proposalService.reminders`, GV-30). Never from a push: it is shown by the worker's own alarm.
 */
export interface VaultReminderLookup {
  readonly kind: 'waiting' | 'expiring';
  readonly vaultId: string;
  readonly proposalId: string;
  /** The vault's local name, or empty. */
  readonly vault: string;
  /** The label of the owner who proposed, or of the proposer device that prepared it (a claim), or empty. */
  readonly who: string;
  /** A proposer device prepared it (GV-111): named as one, never as a co-owner. */
  readonly byProposer?: true;
}

export { VAULT_PROPOSAL_PUSH_TYPE, VAULT_REMINDER_TYPE, vaultReminderTag };

/** The two push types of GeroVault invitations (`gerovault/invite/PROTOCOL.md` 7.8). */
export const VAULT_PUSH_TYPES: readonly string[] = ['vault_invite', 'vault_response', 'vault_setup_state'];

export interface ToastRequest {
  e: string;
  title: string;
  body: string;
  route: RouteIntent;
  walletId: number | null;
  assets?: NotifyAsset[];
  /** Set when the toast is a verified broadcast announcement: the id the page opens. */
  announcementId?: string;
}

export interface NotifyPushDeps {
  store: NotifyStore;
  showNotification: (title: string, options: NotificationOptions & { data: NotificationData; tag: string; silent: boolean; renotify: boolean; requireInteraction: boolean; timestamp: number; icon: string }) => Promise<void>;
  /** NOTIFY_PRESENT to the open pages; resolves true when one rendered a toast (within 250 ms). */
  presentToPages: (request: ToastRequest) => Promise<boolean>;
  locale: () => Promise<string>;
  /** The wallet's registry data for a unit, to name and scale received assets (B3). */
  tokenInfo?: TokenLookup;
  walletName: (walletId: number) => Promise<string>;
  loggedWalletId: () => Promise<number | null>;
  /** Focus or open the dashboard on this route (B4). */
  openDashboard: (route: RouteIntent) => Promise<void>;
  /**
   * The broadcast announcement with this id, fetched and signature-verified by the worker, or none
   * (announcementEngine.forPush). `kind` is the push's own claim, used only to stay quiet about a
   * kind the user switched off. Absent: every announcement push shows the generic text.
   */
  announcement?: (aid: string, kind?: string) => Promise<PushLookup>;
  /**
   * Fetch and open what a vault push points at (`t`, `setupId`), so the notification says who and
   * what. Absent, failing or null: the generic line ("You have a vault invitation").
   */
  vaultInvite?: (t: string, setupId: string) => Promise<VaultPushLookup | null>;
  /**
   * Pull the room a `vault_proposal` push names (`roomId`, `seq`) and say what changed. Absent,
   * failing or null: the generic line ("A vault has a new signing request").
   */
  vaultProposal?: (roomId: string, seq: number) => Promise<VaultProposalPushLookup | null>;
  /** The vault a proposal room belongs to on this device: where a push that opened nothing leads. */
  vaultOfRoom?: (roomId: string) => Promise<string | null>;
  /**
   * Holds the bell's vault request rows to what each request still asks of this owner (GV-30),
   * after a vault push added its row: a cancel, a send or a signature it pulled may close a request
   * an older row still asks about. Absent: nothing is settled. Never fatal.
   */
  settleVaultRows?: () => Promise<void>;
  iconUrl: string;
  now?: () => number;
  log?: (message: string) => void;
}

export interface NotifyPushHandlers {
  handlePush(text: string | null): Promise<RenderedPush>;
  /**
   * Shows a reminder the worker worked out (GV-30) the way a vault push is shown: a "Needs you" row
   * in the bell, the snackbar on a focused page, else a system notification when this browser has
   * notifications turned on (a reminder is the wallet's own, so it never asks for a permission).
   */
  showVaultReminder(reminder: VaultReminderLookup): Promise<void>;
  /** Shows each reminder not `muted` (one failing does not stop the others), then settles the bell's vault rows. Never throws. */
  showVaultReminders(reminders: readonly (VaultReminderLookup & { readonly muted?: boolean })[]): Promise<void>;
  handleNotificationClick(notification: { data?: unknown; tag?: string; close(): void }): Promise<RouteIntent>;
}

export function createNotifyPushHandlers(deps: NotifyPushDeps): NotifyPushHandlers {
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? (() => undefined);

  async function walletFor(w: string): Promise<{ walletId: number; name: string } | null> {
    if (!w) return null;
    const wallets = await deps.store.getWallets();
    const entry = Object.entries(wallets).find(([, s]) => s.walletTag === w);
    if (!entry) return null;
    const walletId = Number(entry[0]);
    return { walletId, name: await deps.walletName(walletId) };
  }

  /**
   * A broadcast announcement (t = announcement). It belongs to no wallet, so it never reaches the
   * wallet lookup: an absent `w` here is not an unknown wallet and must not queue a DELETE.
   *
   * The push carries an id and no text. The words shown are either the announcement's own, once the
   * worker has fetched it and verified its signature (deps.announcement), or the two fixed strings
   * from push.ts. Nothing else can be shown, whoever sent the push. It is not added to the inbox:
   * announcements have their own store, which only verified documents enter.
   *
   * A push the wallet knows is not for this user (its kind is switched off, it is for another
   * network or version, it was taken down) cannot simply be dropped: the subscription is
   * userVisibleOnly, so Chrome requires a notification. It gets the generic text without a sound,
   * under the one shared tag, and no in-page snackbar.
   */
  async function handleAnnouncementPush(p: PushPayload): Promise<RenderedPush> {
    const locale = pushLocale(await deps.locale());
    const aid = p.x?.aid;
    let item: StoredAnnouncement | null = null;
    let quiet = false;
    if (aid && deps.announcement) {
      try {
        const found = await deps.announcement(aid, p.x?.kind);
        item = found.item;
        quiet = found.item === null && found.quiet;
      } catch (e) { log(`announcement lookup failed: ${String(e)}`); }
    }
    const text = item ? (item.document.content[localeLanguage(locale)] ?? item.document.content['en']) : undefined;
    // A headline (feed tier) is signed by the key the server holds, so the least of it is shown: its
    // title and a fixed line that says where it is from. Its summary never reaches a notification.
    const shown = item && text && aid ? { aid, title: text.title, body: item.tier === 'feed' ? pushStrings[locale].PUSH_ANNOUNCEMENT_BLOG : text.summary } : null;
    const verified = shown !== null;
    const title = shown ? shown.title : pushStrings[locale].PUSH_ANNOUNCEMENT_TITLE;
    const body = shown ? shown.body : pushStrings[locale].PUSH_ANNOUNCEMENT_BODY;
    // The tag comes from the verified id, not from the push's own `e`. Unverified ones share one tag,
    // so a flood of them is one notification.
    const tag = shown ? announcementTag(shown.aid) : GENERIC_ANNOUNCEMENT_TAG;
    const details = shown ? { aid: shown.aid } : undefined;
    const route = routeFor('announcement', details, verified);
    const timestamp = p.ts || now();
    const data: NotificationData = { v: p.v, t: 'announcement', c: p.c, w: '', e: tag, d: 'announcement', ...(details ? { x: details } : {}), walletId: null, degraded: verified ? 'none' : 'generic' };
    await deps.store.markSeen(tag, now());
    let presented = false;
    if (!quiet) {
      try {
        presented = await deps.presentToPages({ e: tag, title, body, route, walletId: null, ...(shown ? { announcementId: shown.aid } : {}) });
      } catch (e) { log(`NOTIFY_PRESENT failed: ${String(e)}`); }
    }
    if (!presented) {
      await deps.showNotification(title, { body, icon: deps.iconUrl, tag, silent: quiet, renotify: false, requireInteraction: false, timestamp, data });
    }
    log(`announcement push shown: verified=${verified} quiet=${quiet} inPage=${presented}`);
    return { title, body, tag, requireInteraction: false, timestamp, data, route, unknownWalletTag: null };
  }

  /**
   * A GeroVault push (t = vault_invite / vault_response). Its payload is a pointer (`setupId`, no
   * text): the worker fetches and decrypts the invitation or the answer first, and the words come
   * from that signed content, else from the fixed lines. An invitation from a contact or someone
   * this device already shares a vault with is a "Needs you" row; any other goes to Activity (and
   * to the Requests list on the Vaults screen).
   */
  async function handleVaultPush(p: PushPayload, raw: string | null): Promise<RenderedPush> {
    const locale = pushLocale(await deps.locale());
    const strings = pushStrings[locale];
    let setupId: string | null = null;
    try {
      const value = (JSON.parse(raw ?? 'null') as { setupId?: unknown } | null)?.setupId;
      setupId = typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) ? value : null;
    } catch { setupId = null; }
    let found: VaultPushLookup | null = null;
    if (setupId && deps.vaultInvite) {
      try { found = await deps.vaultInvite(p.t, setupId); } catch (e) { log(`vault push lookup failed: ${String(e)}`); }
    }
    const invite = p.t === 'vault_invite';
    const fill = (template: string, name: string, vault: string) => template.replace('{name}', displayLabel(name)).replace('{vault}', displayLabel(vault));
    const setupState = p.t === 'vault_setup_state';
    const title = invite ? strings.PUSH_VAULT_INVITE_TITLE : setupState ? strings.PUSH_VAULT_SETUP_STATE_TITLE : strings.PUSH_VAULT_RESPONSE_TITLE;
    let body = invite ? strings.PUSH_VAULT_INVITE_BODY : setupState ? strings.PUSH_VAULT_SETUP_STATE_BODY : strings.PUSH_VAULT_RESPONSE_BODY;
    if (found?.kind === 'invite') body = fill(strings.PUSH_VAULT_INVITE_NAMED, found.inviter, found.vault);
    else if (found?.kind === 'joined') body = fill(strings.PUSH_VAULT_JOINED, found.cosigner, found.vault);
    else if (found?.kind === 'declined') body = fill(strings.PUSH_VAULT_DECLINED, found.cosigner, found.vault);
    else if (found?.kind === 'linked') body = fill(strings.PUSH_VAULT_LINKED, found.cosigner, found.vault);
    else if (found?.kind === 'setup') body = fill(found.step === 'approve' ? strings.PUSH_VAULT_SETUP_APPROVE : found.step === 'ready' ? strings.PUSH_VAULT_SETUP_READY : strings.PUSH_VAULT_SETUP_STATE_BODY, '', found.vault);
    const x = { ...(setupId ? { setupId } : {}), ...(found?.kind === 'invite' || found?.kind === 'setup' ? { ref: found.ref } : {}) };
    const route = routeFor('vault', x, true);
    const tag = p.e;
    const timestamp = p.ts || now();
    const verified = found !== null;
    const data: NotificationData = { v: p.v, t: p.t, c: p.c || 'vault_invite', w: '', e: tag, d: 'vault', x, walletId: null, degraded: verified ? 'none' : 'generic' };
    const needsYou = (found?.kind === 'invite' && found.known) || (found?.kind === 'setup' && found.step === 'approve');
    if (found?.kind === 'blocked') {
      // The subscription is userVisibleOnly, so a push cannot be dropped: the fixed line, silent, with
      // no row in the bell and no snackbar (as an announcement push that is not for this user).
      await deps.store.markSeen(tag, now());
      await deps.showNotification(title, { body, icon: deps.iconUrl, tag, silent: true, renotify: false, requireInteraction: false, timestamp, data: { ...data, degraded: 'generic' } });
      log('vault push shown: blocked inviter, quiet');
      return { title, body, tag, requireInteraction: false, timestamp, data: { ...data, degraded: 'generic' }, route: routeFor('vault', {}, true), unknownWalletTag: null };
    }
    await deps.store.markSeen(tag, now());
    await deps.store.addInbox({ e: tag, t: p.t, c: data.c, d: 'vault', x, walletId: null, walletName: null, title, body, ts: timestamp, readAt: null, needsYou });
    let presented = false;
    try {
      presented = await deps.presentToPages({ e: tag, title, body, route, walletId: null });
    } catch (e) { log(`NOTIFY_PRESENT failed: ${String(e)}`); }
    if (!presented) {
      await deps.showNotification(title, { body, icon: deps.iconUrl, tag, silent: false, renotify: false, requireInteraction: needsYou, timestamp, data });
    }
    log(`vault push shown: t=${p.t} opened=${verified} inPage=${presented}`);
    return { title, body, tag, requireInteraction: needsYou, timestamp, data, route, unknownWalletTag: null };
  }

  /**
   * A GeroVault proposal push (t = vault_proposal). Its payload is a pointer (`roomId`, `seq`, no
   * text, and nothing that names the vault): the worker pulls the room, checks and opens what
   * moved, and the words come from that, else the fixed line. A proposal that waits for this
   * device's owner is a "Needs you" row.
   */
  async function handleVaultProposalPush(p: PushPayload, raw: string | null): Promise<RenderedPush> {
    const strings = pushStrings[pushLocale(await deps.locale())];
    let roomId: string | null = null;
    let seq = 0;
    try {
      const value = JSON.parse(raw ?? 'null') as { roomId?: unknown; seq?: unknown } | null;
      roomId = typeof value?.roomId === 'string' && /^[0-9a-f]{32}$/.test(value.roomId) ? value.roomId : null;
      seq = typeof value?.seq === 'number' && Number.isSafeInteger(value.seq) && value.seq >= 0 ? value.seq : 0;
    } catch { roomId = null; }
    let found: VaultProposalPushLookup | null = null;
    if (roomId && deps.vaultProposal) {
      try { found = await deps.vaultProposal(roomId, seq); } catch (e) { log(`vault proposal lookup failed: ${String(e)}`); }
    }
    const title = strings.PUSH_VAULT_PROPOSAL_TITLE;
    let body = strings.PUSH_VAULT_PROPOSAL_BODY;
    if (found?.muted) {
      // Switched off for this vault: the subscription is userVisibleOnly, so a push cannot be dropped.
      // The fixed line, silent, with no row in the bell and no snackbar (as for a blocked inviter).
      const tag = p.e;
      const timestamp = p.ts || now();
      const data: NotificationData = { v: p.v, t: p.t, c: p.c || VAULT_PROPOSAL_PUSH_TYPE, w: '', e: tag, d: 'vault', x: {}, walletId: null, degraded: 'generic' };
      await deps.store.markSeen(tag, now());
      await deps.showNotification(title, { body, icon: deps.iconUrl, tag, silent: true, renotify: false, requireInteraction: false, timestamp, data });
      log('vault proposal push shown: switched off for this vault, quiet');
      return { title, body, tag, requireInteraction: false, timestamp, data, route: routeFor('vault', {}, true), unknownWalletTag: null };
    }
    if (found?.kind === 'addressBook') {
      // A push must show something (userVisibleOnly): an address book change is told silently, with a
      // row in Activity (who changed whom the vault pays is worth seeing); a mere re-share has no row.
      const bookTitle = strings.PUSH_VAULT_BOOK_TITLE;
      const bookBody = (found.quiet ? strings.PUSH_VAULT_BOOK_SHARED : strings.PUSH_VAULT_BOOK_CHANGED)
        .replace('{name}', found.who ? displayLabel(found.who) : strings.PUSH_VAULT_PROPOSAL_COOWNER)
        .replace('{vault}', found.vault ? displayLabel(found.vault) : strings.PUSH_VAULT_PROPOSAL_VAULT);
      const bx = { vaultId: found.vaultId, vaultTab: 'policy' };
      const tag = p.e;
      const timestamp = p.ts || now();
      const data: NotificationData = { v: p.v, t: p.t, c: p.c || VAULT_PROPOSAL_PUSH_TYPE, w: '', e: tag, d: 'vault', x: bx, walletId: null, degraded: 'none' };
      await deps.store.markSeen(tag, now());
      if (!found.quiet) await deps.store.addInbox({ e: tag, t: p.t, c: data.c, d: 'vault', x: bx, walletId: null, walletName: null, title: bookTitle, body: bookBody, ts: timestamp, readAt: null, needsYou: false });
      await deps.showNotification(bookTitle, { body: bookBody, icon: deps.iconUrl, tag, silent: true, renotify: false, requireInteraction: false, timestamp, data });
      log(`vault address book push shown: quiet=${found.quiet === true}`);
      return { title: bookTitle, body: bookBody, tag, requireInteraction: false, timestamp, data, route: routeFor('vault', bx, true), unknownWalletTag: null };
    }
    if (found) {
      const template = found.kind === 'proposed' ? strings.PUSH_VAULT_PROPOSAL_NEW
        : found.kind === 'signed' ? (found.completes ? strings.PUSH_VAULT_PROPOSAL_COMPLETES : strings.PUSH_VAULT_PROPOSAL_SIGNED)
          : found.kind === 'ready' ? strings.PUSH_VAULT_PROPOSAL_READY
            : found.kind === 'submitted' ? strings.PUSH_VAULT_PROPOSAL_SENT
              : found.kind === 'rejected' ? strings.PUSH_VAULT_PROPOSAL_REJECTED
                : found.kind === 'drepKey' ? strings.PUSH_VAULT_DREP_KEY
                  : found.kind === 'note' ? strings.PUSH_VAULT_NOTE
                  : strings.PUSH_VAULT_PROPOSAL_CANCELLED;
      // Both names are claims (a participant label, a local vault name): shown through displayLabel.
      body = template
        // A proposer device (GV-111) is named with its role: it is no co-owner and signs nothing.
        .replace('{name}', found.who ? (found.byProposer ? strings.PUSH_VAULT_PROPOSER.replace('{name}', displayLabel(found.who)) : displayLabel(found.who)) : strings.PUSH_VAULT_PROPOSAL_COOWNER)
        .replace('{vault}', found.vault ? displayLabel(found.vault) : strings.PUSH_VAULT_PROPOSAL_VAULT);
    }
    // A DRep key opens the vault's Governance tab, where the keys are listed; anything else its proposal.
    // A push that opened nothing still names its room: it leads to that vault's requests, not the list.
    let roomVault: string | null = null;
    if (!found && roomId && deps.vaultOfRoom) {
      try { roomVault = await deps.vaultOfRoom(roomId); } catch (e) { log(`vault room lookup failed: ${String(e)}`); }
    }
    const x = !found ? (roomVault ? { vaultId: roomVault } : {})
      : found.kind === 'drepKey' ? { vaultId: found.vaultId, vaultTab: 'governance' }
      : found.kind === 'note' ? { vaultId: found.vaultId, vaultTab: 'history' }
        : { vaultId: found.vaultId, proposalId: found.proposalId, ...(found.needsMe && found.need ? { need: found.need } : {}) };
    const route = routeFor('vault', x, true);
    const tag = p.e;
    const timestamp = p.ts || now();
    const needsYou = found?.needsMe === true;
    const data: NotificationData = { v: p.v, t: p.t, c: p.c || VAULT_PROPOSAL_PUSH_TYPE, w: '', e: tag, d: 'vault', x, walletId: null, degraded: found ? 'none' : 'generic' };
    await deps.store.markSeen(tag, now());
    await deps.store.addInbox({ e: tag, t: p.t, c: data.c, d: 'vault', x, walletId: null, walletName: null, title, body, ts: timestamp, readAt: null, needsYou });
    // After the add, so this row is judged too (a request it names may have closed meanwhile).
    if (deps.settleVaultRows) await deps.settleVaultRows().catch((e: unknown) => { log(`vault rows settle failed: ${String(e)}`); });
    let presented = false;
    try {
      presented = await deps.presentToPages({ e: tag, title, body, route, walletId: null });
    } catch (e) { log(`NOTIFY_PRESENT failed: ${String(e)}`); }
    if (!presented) {
      await deps.showNotification(title, { body, icon: deps.iconUrl, tag, silent: false, renotify: false, requireInteraction: needsYou, timestamp, data });
    }
    log(`vault proposal push shown: opened=${found !== null} inPage=${presented}`);
    return { title, body, tag, requireInteraction: needsYou, timestamp, data, route, unknownWalletTag: null };
  }

  async function showVaultReminder(reminder: VaultReminderLookup): Promise<void> {
    const strings = pushStrings[pushLocale(await deps.locale())];
    const title = strings.PUSH_VAULT_REMINDER_TITLE;
    const body = (reminder.kind === 'expiring' ? strings.PUSH_VAULT_REMINDER_EXPIRING : strings.PUSH_VAULT_REMINDER)
      .replace('{name}', reminder.who ? (reminder.byProposer ? strings.PUSH_VAULT_PROPOSER.replace('{name}', displayLabel(reminder.who)) : displayLabel(reminder.who)) : strings.PUSH_VAULT_PROPOSAL_COOWNER)
      .replace('{vault}', reminder.vault ? displayLabel(reminder.vault) : strings.PUSH_VAULT_PROPOSAL_VAULT);
    const x = { vaultId: reminder.vaultId, proposalId: reminder.proposalId, need: 'sign' };
    const route = routeFor('vault', x, true);
    const tag = vaultReminderTag(reminder.proposalId);
    const timestamp = now();
    const data: NotificationData = { v: 1, t: VAULT_REMINDER_TYPE, c: VAULT_PROPOSAL_PUSH_TYPE, w: '', e: tag, d: 'vault', x, walletId: null, degraded: 'none' };
    await deps.store.addInbox({ e: tag, t: VAULT_REMINDER_TYPE, c: data.c, d: 'vault', x, walletId: null, walletName: null, title, body, ts: timestamp, readAt: null, needsYou: true });
    let presented = false;
    try {
      presented = await deps.presentToPages({ e: tag, title, body, route, walletId: null });
    } catch (e) { log(`NOTIFY_PRESENT failed: ${String(e)}`); }
    if (!presented && (await deps.store.getDevice()).browserEnabled) {
      await deps.showNotification(title, { body, icon: deps.iconUrl, tag, silent: false, renotify: true, requireInteraction: false, timestamp, data });
    }
    log(`vault reminder shown: ${reminder.kind} inPage=${presented}`);
  }

  async function showVaultReminders(reminders: readonly (VaultReminderLookup & { readonly muted?: boolean })[]): Promise<void> {
    try {
      for (const reminder of reminders) {
        if (reminder.muted) continue;
        // One that cannot be shown does not take the others with it.
        try { await showVaultReminder(reminder); } catch (e) { log(`vault reminder failed: ${String(e)}`); }
      }
    } finally {
      if (deps.settleVaultRows) await deps.settleVaultRows().catch((e: unknown) => { log(`vault rows settle failed: ${String(e)}`); });
    }
  }

  return {
    showVaultReminder,
    showVaultReminders,
    async handlePush(text) {
      const parsed = parsePushPayload(text ?? '');
      if (parsed.ok && parsed.payload.t === 'announcement') return handleAnnouncementPush(parsed.payload);
      if (parsed.ok && VAULT_PUSH_TYPES.includes(parsed.payload.t)) return handleVaultPush(parsed.payload, text);
      if (parsed.ok && parsed.payload.t === VAULT_PROPOSAL_PUSH_TYPE) return handleVaultProposalPush(parsed.payload, text);
      const wallet = parsed.ok ? await walletFor(parsed.payload.w) : null;
      const rendered = renderPush({ parsed, wallet, locale: await deps.locale(), now: now(), tokenInfo: deps.tokenInfo });
      if (rendered.unknownWalletTag) {
        // Rule 5: heal the server; the DELETE itself runs on the next re-assertion (no network here).
        await deps.store.enqueueDelete({ kind: 'wallet', walletTag: rendered.unknownWalletTag, enqueuedAt: now() });
        log(`push for unknown wallet tag ${rendered.unknownWalletTag.slice(0, 8)}: generic text, DELETE queued`);
      }
      const repeat = await deps.store.markSeen(rendered.tag, now());
      // The in-app notification centre (the bell) keeps what was shown, unread until opened there or clicked.
      await deps.store.addInbox({
        e: rendered.tag, t: rendered.data.t, c: rendered.data.c, d: rendered.data.d, ...(rendered.data.x ? { x: rendered.data.x as Record<string, unknown> } : {}),
        walletId: rendered.data.walletId, walletName: wallet?.name ?? null, title: rendered.title, body: rendered.body,
        ts: rendered.timestamp, readAt: null, needsYou: rendered.requireInteraction, ...(rendered.assets ? { assets: rendered.assets } : {}),
      });
      let presented = false;
      try {
        presented = await deps.presentToPages({ e: rendered.tag, title: rendered.title, body: rendered.body, route: rendered.route, walletId: rendered.data.walletId, ...(rendered.assets ? { assets: rendered.assets } : {}) });
      } catch (e) { log(`NOTIFY_PRESENT failed: ${String(e)}`); }
      // A focused wallet page showed the snackbar: no system bubble on top of it. Chrome waives
      // userVisibleOnly when a window client of the origin is visible and focused, which is exactly
      // the condition the page checked before answering { shown: true }.
      if (!presented) {
        await deps.showNotification(rendered.title, {
          body: rendered.body,
          icon: deps.iconUrl,
          tag: rendered.tag,
          silent: false,
          renotify: false,
          requireInteraction: rendered.requireInteraction,
          timestamp: rendered.timestamp,
          data: rendered.data,
        });
      }
      log(`push shown: t=${rendered.data.t || '?'} degraded=${rendered.data.degraded} inPage=${presented} repeat=${repeat}`);
      return rendered;
    },

    async handleNotificationClick(notification) {
      notification.close();
      const data = (notification.data && typeof notification.data === 'object' ? notification.data : {}) as Partial<NotificationData>;
      if (typeof data.e === 'string') await deps.store.markInboxRead(data.e, now());
      const route = routeFor(data.d ?? 'home', data.x, data.degraded === 'none');
      // B4: a notification about a wallet that is not the open one never switches by itself.
      const logged = await deps.loggedWalletId();
      if (typeof data.walletId === 'number' && logged !== null && data.walletId !== logged) {
        await deps.store.setPendingOpen({ walletId: data.walletId, d: data.d ?? 'home', ...(data.x ? { x: data.x as Record<string, unknown> } : {}), at: now() });
        await deps.openDashboard({ dashboard: '/', sidepanel: '/' });
        return { dashboard: '/', sidepanel: '/' };
      }
      await deps.openDashboard(route);
      return route;
    },

  };
}
