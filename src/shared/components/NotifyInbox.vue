<template>
  <v-card :variant="inSheet ? 'flat' : 'outlined'" :flat="inSheet" :color="inSheet ? 'transparent' : undefined" class="notifications-card notify-inbox" :class="{ 'notify-inbox--sheet': inSheet }" role="dialog" :aria-label="$t('navigation.notifications')">
    <!-- Header: title, "N new" pill, mark-all -->
    <div class="notify-inbox__head">
      <div class="notify-inbox__title">
        <span class="notify-inbox__heading">{{ $t('navigation.notifications') }}</span>
        <span v-if="unread" class="notify-inbox__pill g-mono">{{ $t('notify.inbox.new', { n: unread }) }}</span>
      </div>
      <button v-if="unread" type="button" class="notify-inbox__link" @click="markAllRead()">{{ $t('notify.inbox.markAllRead') }}</button>
      <button v-else-if="items.length" type="button" class="notify-inbox__link" @click="clearAll()">{{ $t('notify.inbox.clear') }}</button>
    </div>

    <div class="notify-inbox__list">
      <!-- Needs you: critical service notices from Gero, sticky security items, the SPO key warning and items stuck on a closed marketplace -->
      <template v-if="needsYou.length || kesVisible || legacyVisible || vaultDepositCount > 0 || vaultBackups.length > 0 || earnNotices.length > 0 || criticalNotices.length || agentRequests > 0">
        <div class="t-label notify-inbox__section">{{ $t('notify.inbox.needsYou') }}</div>
        <!-- First: a network or service issue affects everything below it. -->
        <button v-for="a in criticalNotices" :key="a.document.id" type="button" class="notify-inbox__row" :class="{ 'notify-inbox__row--read': !isUnread(a) }" @click="openAnnouncement(a)">
          <span class="notify-inbox__tile" :class="toneClass('notify-inbox__tile', a)"><v-icon size="15" :color="toneColor(toneOf(a))">{{ iconOf(a) }}</v-icon></span>
          <span class="notify-inbox__text">
            <span v-if="toneOf(a) !== 'neutral'" class="d-sr-only">{{ $t(`announce.severity.${a.document.severity}`) }}</span>
            <span class="notify-inbox__row-title">{{ textOf(a).title }}</span>
            <span class="notify-inbox__row-body notify-inbox__row-body--clamp">{{ isHeadline(a) ? $t('announce.headline.source') : textOf(a).summary }}</span>
          </span>
          <span class="notify-inbox__meta">
            <span class="notify-inbox__time g-mono">{{ when(a.document.ts) }}</span>
            <span v-if="isUnread(a)" class="notify-inbox__dot" :class="toneClass('notify-inbox__dot', a)" aria-hidden="true"></span>
          </span>
        </button>
        <button v-if="kesVisible" type="button" class="notify-inbox__row" @click="$emit('kes')">
          <span class="notify-inbox__tile notify-inbox__tile--warn"><v-icon size="15" color="var(--g-warning)">mdi-key-chain</v-icon></span>
          <span class="notify-inbox__text">
            <span class="notify-inbox__row-title" style="color: var(--g-warning)">{{ $t('poolOperator.kesWarningTitle', { remaining: kesRemaining }) }}</span>
            <span class="notify-inbox__row-body">{{ $t('poolOperator.kesWarningSubtitle') }}</span>
          </span>
          <span class="notify-inbox__meta"><span class="notify-inbox__dot notify-inbox__dot--warn" aria-hidden="true"></span></span>
        </button>
        <template v-for="item in needsYou" :key="item.e">
        <button type="button" class="notify-inbox__row" :class="{ 'notify-inbox__row--read': item.readAt !== null }" @click="open(item)">
          <span class="notify-inbox__tile">
            <NotifyAssetIcons v-if="item.assets && item.assets.length" :assets="item.assets" :wallet-id="item.walletId" />
            <v-icon v-else size="15" color="var(--g-text-1)">{{ iconFor(item) }}</v-icon>
          </span>
          <span class="notify-inbox__text">
            <span class="notify-inbox__row-title">{{ item.title }}</span>
            <span class="notify-inbox__row-body">{{ item.body }}</span>
          </span>
          <span class="notify-inbox__meta">
            <span class="notify-inbox__time g-mono">{{ when(item.ts) }}</span>
            <span v-if="item.readAt === null" class="notify-inbox__dot" aria-hidden="true"></span>
          </span>
        </button>
        <!-- A vault invitation: Review opens its sheet, Decline answers without opening it. -->
        <div v-if="vaultInviteRef(item)" class="notify-inbox__vault-actions">
          <button type="button" class="notify-inbox__link" data-test="inbox-vault-review" @click="open(item)">{{ $t('gerovault.invite.overview.review') }}</button>
          <button type="button" class="notify-inbox__link" data-test="inbox-vault-decline" @click="declineVaultInvite(item)">{{ $t('gerovault.invite.review.decline') }}</button>
        </div>
        <!-- A vault request that waits for this owner (GV-30): every action opens the request's own
             approval sheet, Reject with its reasons on top; nothing is signed or refused from here. -->
        <div v-else-if="vaultNeed(item)" class="notify-inbox__vault-actions">
          <button type="button" class="notify-inbox__link" :data-test="`inbox-vault-${vaultNeed(item)}`" @click="open(item)">{{ vaultNeed(item) === 'submit' ? $t('common.submit') : $t('common.sign') }}</button>
          <button v-if="vaultNeed(item) === 'sign'" type="button" class="notify-inbox__link" data-test="inbox-vault-reject" @click="open(item, 'reject')">{{ $t('gerovault.proposals.reject.action') }}</button>
        </div>
        </template>
        <!-- Last: a standing to-do of the wallet, not an event, so it never outranks a security row. -->
        <button v-if="legacyVisible" type="button" class="notify-inbox__row" @click="$emit('legacy')">
          <span class="notify-inbox__tile"><v-icon size="15" color="var(--g-text-1)">mdi-image-multiple-outline</v-icon></span>
          <span class="notify-inbox__text">
            <span class="notify-inbox__row-title">{{ tc('legacyListings.inboxTitle', legacyCount, { count: legacyCount }) }}</span>
            <span class="notify-inbox__row-body">{{ tc('legacyListings.inboxBody', legacyCount) }}</span>
          </span>
          <span class="notify-inbox__meta"><span class="notify-inbox__dot" aria-hidden="true"></span></span>
        </button>
        <!-- Claims and withdrawals waiting on Earn. A read one stays, dimmed, until it is claimed. -->
        <button v-for="n in earnNotices" :key="`earn-${n.id}`" type="button" class="notify-inbox__row" :class="{ 'notify-inbox__row--read': !n.unread }" :data-test="`inbox-earn-${n.id}`" @click="$emit('earn', n.id)">
          <span class="notify-inbox__tile"><v-icon size="15" color="var(--g-text-1)">{{ n.icon }}</v-icon></span>
          <span class="notify-inbox__text">
            <span class="notify-inbox__row-title">{{ n.title }}</span>
            <span class="notify-inbox__row-body">{{ n.body }}</span>
          </span>
          <span class="notify-inbox__meta"><span v-if="n.unread" class="notify-inbox__dot" aria-hidden="true"></span></span>
        </button>
        <!-- A paired AI app's payment request that waits for an answer: worked out on this device,
             so it shows whatever the request's own route and with push turned off. -->
        <button v-if="agentRequests > 0" type="button" class="notify-inbox__row" data-test="inbox-agent-requests" @click="$emit('agentRequests')">
          <span class="notify-inbox__tile"><v-icon size="15" color="var(--g-text-1)">mdi-robot-outline</v-icon></span>
          <span class="notify-inbox__text">
            <span class="notify-inbox__row-title">{{ tc('agentWallet.proposals.inboxTitle', agentRequests, { count: agentRequests }) }}</span>
            <span class="notify-inbox__row-body">{{ $t('agentWallet.proposals.inboxBody') }}</span>
          </span>
          <span class="notify-inbox__meta"><span class="notify-inbox__dot" aria-hidden="true"></span></span>
        </button>
        <!-- Funds that arrived at a closed-out vault (GV-91): a standing to-do too. -->
        <button v-if="vaultDepositCount > 0" type="button" class="notify-inbox__row" data-test="inbox-vault-deposit" @click="$emit('vaultDeposit')">
          <span class="notify-inbox__tile"><v-icon size="15" color="var(--g-text-1)">mdi-shield-alert-outline</v-icon></span>
          <span class="notify-inbox__text">
            <span class="notify-inbox__row-title">{{ $t('gerovault.closed.inboxTitle', { count: vaultDepositCount }) }}</span>
            <span class="notify-inbox__row-body">{{ $t('gerovault.closed.inboxBody') }}</span>
          </span>
          <span class="notify-inbox__meta"><span class="notify-inbox__dot" aria-hidden="true"></span></span>
        </button>
        <!-- A vault's dated backup path, 90 days away or less, or open (GV-70): worked out on this
             device, so it shows with push turned off. -->
        <button v-for="b in vaultBackups" :key="b.vaultId" type="button" class="notify-inbox__row" data-test="inbox-vault-backup" @click="$emit('vaultBackup', b.vaultId)">
          <span class="notify-inbox__tile"><v-icon size="15" color="var(--g-text-1)">mdi-calendar-clock</v-icon></span>
          <span class="notify-inbox__text">
            <span class="notify-inbox__row-title">{{ b.passed ? $t('gerovault.backup.inboxPassed', { name: backupName(b) }) : $t('gerovault.backup.inboxSoon', { name: backupName(b), n: b.daysLeft }) }}</span>
            <span class="notify-inbox__row-body">{{ $t(b.passed ? 'gerovault.backup.inboxPassedBody' : 'gerovault.backup.inboxSoonBody', { date: new Date(b.opensAtMs).toLocaleString() }) }}</span>
          </span>
          <span class="notify-inbox__meta"><span class="notify-inbox__dot" aria-hidden="true"></span></span>
        </button>
      </template>

      <!-- From Gero: signed announcements (product updates, news, service notices below critical) -->
      <template v-if="fromGero.length">
        <div class="t-label notify-inbox__section">{{ $t('announce.section.fromGero') }}</div>
        <button v-for="a in fromGero" :key="a.document.id" type="button" class="notify-inbox__row" :class="{ 'notify-inbox__row--read': !isUnread(a) }" @click="openAnnouncement(a)">
          <span class="notify-inbox__tile" :class="toneClass('notify-inbox__tile', a)"><v-icon size="15" :color="toneColor(toneOf(a))">{{ iconOf(a) }}</v-icon></span>
          <span class="notify-inbox__text">
            <span v-if="toneOf(a) !== 'neutral'" class="d-sr-only">{{ $t(`announce.severity.${a.document.severity}`) }}</span>
            <span class="notify-inbox__row-title">{{ textOf(a).title }}</span>
            <span class="notify-inbox__row-body notify-inbox__row-body--clamp">{{ isHeadline(a) ? $t('announce.headline.source') : textOf(a).summary }}</span>
          </span>
          <span class="notify-inbox__meta">
            <span class="notify-inbox__time g-mono">{{ when(a.document.ts) }}</span>
            <span v-if="isUnread(a)" class="notify-inbox__dot" :class="toneClass('notify-inbox__dot', a)" aria-hidden="true"></span>
          </span>
        </button>
      </template>

      <!-- Activity: everything else, newest first -->
      <template v-if="activity.length">
        <div class="t-label notify-inbox__section">{{ $t('notify.inbox.activity') }}</div>
        <button v-for="item in activity" :key="item.e" type="button" class="notify-inbox__row" :class="{ 'notify-inbox__row--read': item.readAt !== null }" @click="open(item)">
          <span class="notify-inbox__tile">
            <NotifyAssetIcons v-if="item.assets && item.assets.length" :assets="item.assets" :wallet-id="item.walletId" />
            <v-icon v-else size="15" color="var(--g-text-1)">{{ iconFor(item) }}</v-icon>
          </span>
          <span class="notify-inbox__text">
            <span class="notify-inbox__row-title">{{ item.title }}</span>
            <span class="notify-inbox__row-body">{{ item.body }}</span>
          </span>
          <span class="notify-inbox__meta">
            <span class="notify-inbox__time g-mono">{{ when(item.ts) }}</span>
            <span v-if="item.readAt === null" class="notify-inbox__dot" aria-hidden="true"></span>
          </span>
        </button>
      </template>

      <div v-if="!items.length && !kesVisible && !legacyVisible && vaultDepositCount === 0 && agentRequests === 0 && !vaultBackups.length && !earnNotices.length && !criticalNotices.length && !fromGero.length" class="notify-inbox__empty">
        <v-icon size="small" color="var(--g-text-3)" class="mr-1">mdi-bell-check-outline</v-icon>
        {{ $t('navigation.nothingNew') }}
      </div>
    </div>

    <!-- Footer: where pushes go, and the way to the settings tab -->
    <div class="notify-inbox__foot">
      <span class="notify-inbox__status">
        <v-icon size="14" :color="pushOn ? 'var(--g-accent)' : 'var(--g-text-3)'">{{ pushOn ? 'mdi-bell-ring-outline' : 'mdi-bell-off-outline' }}</v-icon>
        {{ pushOn ? $t('notify.inbox.pushOn') : $t('notify.inbox.pushOff') }}
      </span>
      <button type="button" class="notify-inbox__link" @click="$emit('settings')">{{ $t('settings.settings') }}</button>
    </div>
  </v-card>
</template>

<script setup lang="ts">
// The bell's dropdown (B-M3), after the "In-wallet notifications" artboard of the GeroVault
// design board: header with the unread pill, "Needs you" and "Activity" sections, 28px icon
// tiles, mono timestamps, an accent dot per unread row, and a footer that says where pushes go.
// Rows come from notifyInboxStore (the worker's notifyInbox key); the SPO key warning keeps
// its place at the top as a "Needs you" row, and so do the items stuck on a closed marketplace
// (`legacyCount`, from the host's useLegacyListings: the count is the host's, the row only shows it).
// Claims waiting on Earn (`earnNotices`, from the host's useEarnNotices) are "Needs you" rows too: reading
// one, or "Mark all read", also takes it off the Earn menu item's count.
// Announcements from Gero (announcementsStore: what the worker verified) add a "From Gero" section,
// and a critical service notice sits first in "Needs you". They are not inbox rows: "Clear" leaves
// them, and they go when they end.
import { computed, getCurrentInstance, onMounted, watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { notifyInboxStore, type NotifyInboxItem } from '@/stores/notifyInboxStore';
import { announcementsStore, isHeadline, type StoredAnnouncement } from '@/stores/announcementsStore';
import { iconOf, openGeroUrl, toneColor, toneOf } from '@/shared/components/announcements/announcementView';
import { requestSettingsTabOnLoad, writeNotifyKey } from '@/services/notify/notifyStorage';
import { notifySettingsStore } from '@/stores/notifySettingsStore';
import { walletStore } from '@/stores/walletStore';
import { routeFor } from '@/services/notify/notifyRender';
import { VAULT_INVITE_REF } from '@/services/notify/notifyPayload';
import { displayLabel } from '@/shared/gerovault';
import type { EarnNotice } from '@/modules/earn/useEarnNotices';
import NotifyAssetIcons from '@/shared/components/NotifyAssetIcons.vue';
import { openFullDashboard } from '@/shared/utils/openFullDashboard';

// `surface`: the dashboard hosts this in the bell menu and routes on its own router; Mini Gero
// hosts it in a bottom sheet, routes on the side panel's router where a route exists, and
// opens the full dashboard for everything that has no side-panel equivalent.
/** A vault's dated backup path near or open (GV-70), as the host worked it out. */
export interface InboxVaultBackup { readonly vaultId: string; readonly name?: string; readonly daysLeft: number; readonly opensAtMs: number; readonly passed: boolean }
const props = withDefaults(defineProps<{ open: boolean; kesVisible?: boolean; kesRemaining?: number | null; legacyCount?: number; vaultDepositCount?: number; agentRequests?: number; vaultBackups?: readonly InboxVaultBackup[]; earnNotices?: readonly EarnNotice[]; surface?: 'dashboard' | 'sidepanel' }>(), { surface: 'dashboard', legacyCount: 0, vaultDepositCount: 0, agentRequests: 0, vaultBackups: () => [], earnNotices: () => [] });
const emit = defineEmits<{ (e: 'kes'): void; (e: 'legacy'): void; (e: 'vaultDeposit'): void; (e: 'agentRequests'): void; (e: 'vaultBackup', vaultId: string): void; (e: 'earn', id: EarnNotice['id']): void; (e: 'earnRead'): void; (e: 'settings'): void; (e: 'close'): void }>();
const backupName = (b: InboxVaultBackup) => (b.name ? displayLabel(b.name) : t('gerovault.vault.title'));
const { t, tc } = useTranslation();
const router = getCurrentInstance()?.proxy?.$router;
const inSheet = computed(() => props.surface === 'sidepanel');
const legacyVisible = computed(() => props.legacyCount > 0);

const items = computed(() => notifyInboxStore.state.items);
const unread = computed(() => notifyInboxStore.unread() + announcementsStore.unread() + props.earnNotices.filter((n) => n.unread).length);
const criticalNotices = computed(() => announcementsStore.needsYou());
const fromGero = computed(() => announcementsStore.fromGero());
const isUnread = (a: StoredAnnouncement) => announcementsStore.isUnread(a);
const textOf = (a: StoredAnnouncement) => announcementsStore.text(a);
/** `block--warn` / `block--error` for a toned tile or dot; nothing for plain information. */
function toneClass(block: string, a: StoredAnnouncement): string | undefined {
  const tone = toneOf(a);
  return tone === 'neutral' ? undefined : `${block}--${tone === 'warning' ? 'warn' : 'error'}`;
}
const needsYou = computed(() => items.value.filter((i) => i.needsYou));
const activity = computed(() => items.value.filter((i) => !i.needsYou));
const pushOn = computed(() => !!notifySettingsStore.device()?.browserEnabled);

const ICONS: Record<string, string> = {
  funds: 'mdi-arrow-down-circle-outline', staking: 'mdi-chart-timeline-variant', swap: 'mdi-swap-horizontal',
  remoteSigning: 'mdi-cellphone-link', adam: 'mdi-robot-outline', governance: 'mdi-vote-outline', system: 'mdi-bell-outline',
  vault_invite: 'mdi-shield-account-outline', vault_proposal: 'mdi-file-sign',
};

/** The opened invitation a vault push led to (`x.ref`, set by the worker after it opened it). */
function vaultInviteRef(item: NotifyInboxItem): string | null {
  const ref = item.t === 'vault_invite' && item.d === 'vault' ? item.x?.['ref'] : undefined;
  return typeof ref === 'string' && VAULT_INVITE_REF.test(ref) ? ref : null;
}

/** Decline from the bell: the worker sends a DECLINE, which says nothing about the wallet. */
async function declineVaultInvite(item: NotifyInboxItem): Promise<void> {
  const ref = vaultInviteRef(item);
  if (!ref) return;
  const { inviteClient } = await import('@/modules/gerovault/invites/inviteClient');
  try {
    await inviteClient.decline(ref);
    void notifyInboxStore.markRead(item.e);
  } catch {
    // Already answered or gone: its review says which.
    open(item);
  }
}
function iconFor(item: NotifyInboxItem): string { return ICONS[item.c] ?? 'mdi-bell-outline'; }

/** What a vault request row asks of this owner (`x.need`, the worker's own reading), or null. */
function vaultNeed(item: NotifyInboxItem): 'sign' | 'submit' | null {
  if (item.d !== 'vault' || typeof item.x?.['proposalId'] !== 'string') return null;
  const need = item.x['need'];
  return need === 'sign' || need === 'submit' ? need : null;
}

/** 2m · 3h · 1d, then a short date, as on the artboard. */
function when(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const m = Math.floor(diff / 60_000);
  if (m < 1) return t('notify.inbox.justNow');
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function markAllRead() {
  void notifyInboxStore.markRead(null);
  void announcementsStore.markRead(null);
  emit('earnRead');
}

/** A headline opens its page on gerowallet.io; everything else opens in full, here in the wallet. */
function openAnnouncement(a: StoredAnnouncement) {
  emit('close');
  if (isHeadline(a)) {
    void announcementsStore.markRead(a.document.id);
    openGeroUrl(announcementsStore.safeUrl(a));
    return;
  }
  announcementsStore.open(a.document.id);
}
function clearAll() { void notifyInboxStore.clear(); }

/**
 * Same routing as a notification click (B4): another wallet asks before switching. `decide` opens a
 * vault request's sheet with its rejection reasons on top (`?decide=reject`, read by ProposalDialog).
 */
function open(item: NotifyInboxItem, decide?: 'reject') {
  void notifyInboxStore.markRead(item.e);
  emit('close');
  const loggedId = (walletStore.loggedWallet as { id?: number } | null)?.id ?? null;
  if (item.walletId !== null && loggedId !== null && item.walletId !== loggedId) {
    void writeNotifyKey('notifyPendingOpen', { walletId: item.walletId, d: item.d, ...(item.x ? { x: item.x } : {}), at: Date.now() });
    // The switch prompt lives on the dashboard; the panel hands over to it.
    if (inSheet.value) void openFullDashboard();
    return;
  }
  const routed = routeFor(item.d, item.x as Parameters<typeof routeFor>[1], true);
  const route = decide && vaultNeed(item) === 'sign' && routed.dashboard.includes('/proposal/') ? { ...routed, dashboard: `${routed.dashboard}?decide=${decide}` } : routed;
  if (route.settingsTab) void requestSettingsTabOnLoad({ tab: route.settingsTab });
  if (inSheet.value) {
    // A vault request's actions are hand-offs to its sheet: an open dashboard tab goes there too.
    if (route.settingsTab || route.sidepanel === null) { void openFullDashboard(`#${route.dashboard}`, vaultNeed(item) !== null); return; }
    if (router && router.currentRoute.value.fullPath !== route.sidepanel) router.push(route.sidepanel).catch(() => undefined);
    return;
  }
  if (router && router.currentRoute.value.fullPath !== route.dashboard) router.push(route.dashboard).catch(() => undefined);
}

onMounted(() => {
  notifyInboxStore.init();
  announcementsStore.init();
});
// Opening the menu refreshes the push status line (cheap: the worker's stored state, no /config),
// asks the worker to look for new announcements (it decides whether that means a request), and
// moves vault invitations and proposals already answered out of "Needs you" (local records only).
watch(() => props.open, (isOpen) => {
  if (!isOpen) return;
  void notifySettingsStore.refresh();
  announcementsStore.refreshIfStale();
  void notifyInboxStore.settle().catch(() => undefined);
}, { immediate: true });
</script>

<style scoped lang="scss">
.notify-inbox {
  width: 360px;
  max-height: 560px;
  display: flex;
  flex-direction: column;
}
.notify-inbox__head,
.notify-inbox__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-2);
  padding: 12px 14px;
}
.notify-inbox__head { border-bottom: 1px solid var(--g-hairline-1); }
/* In Mini Gero's bottom sheet the sheet is the surface: fill it, no card chrome of its own. */
.notify-inbox--sheet { display: flex; flex-direction: column; height: 100%; max-height: none; }
.notify-inbox__foot { border-top: 1px solid var(--g-hairline-1); padding-top: 10px; padding-bottom: 10px; }
.notify-inbox__title { display: flex; align-items: center; gap: var(--g-s-2); }
.notify-inbox__heading { font-size: 14px; font-weight: 600; color: var(--g-text-1); }
.notify-inbox__pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: var(--g-r-chip);
  /* The accent at 12% / 25%, like the semantic *-fill / *-line tints, without a second accent token. */
  background: color-mix(in srgb, var(--g-accent) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--g-accent) 25%, transparent);
  color: var(--g-accent);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  word-break: normal;
}
.notify-inbox__link {
  padding: 0 4px;
  border: 0;
  background: none;
  color: var(--g-accent);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.notify-inbox__list { overflow-y: auto; flex: 1 1 auto; min-height: 0; }
.notify-inbox__section { padding: 8px 14px 4px; }
.notify-inbox__row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  padding: 10px 14px;
  border: 0;
  border-bottom: 1px solid var(--g-hairline-1);
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--g-dur-fast);
  &:hover { background: var(--g-hairline-1); }
  &--read { opacity: 0.72; }
}
.notify-inbox__tile {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--g-r-control);
  background: var(--g-hairline-1);
  border: 1px solid var(--g-hairline-2);
  &--warn { background: var(--g-warning-fill); border-color: var(--g-warning-line); }
  &--error { background: var(--g-error-fill); border-color: var(--g-error-line); }
}
.notify-inbox__text { display: flex; flex-direction: column; gap: 2px; flex: 1 1 auto; min-width: 0; }
.notify-inbox__row-title { font-size: 13px; font-weight: 500; color: var(--g-text-1); }
.notify-inbox__row-body { font-size: 12px; color: var(--g-text-3); }
/* An announcement's summary: the row never grows past its title and two lines. */
.notify-inbox__row-body--clamp { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.notify-inbox__vault-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--g-s-3);
  padding: 0 14px var(--g-s-2);
  border-bottom: 1px solid var(--g-hairline-1);
}
.notify-inbox__meta { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; flex-shrink: 0; }
.notify-inbox__time { font-size: 11px; color: var(--g-text-3); line-height: 1.2; word-break: normal; }
.notify-inbox__dot {
  width: 6px;
  height: 6px;
  border-radius: var(--g-r-pill);
  background: var(--g-accent);
  &--warn { background: var(--g-warning); }
  &--error { background: var(--g-error); }
}
.notify-inbox__empty {
  padding: 16px;
  text-align: center;
  font-size: 13px;
  color: var(--g-text-3);
}
.notify-inbox__status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--g-text-3); }
</style>
