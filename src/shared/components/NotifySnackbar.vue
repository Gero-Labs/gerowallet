<template>
  <div class="notify-snack-host" aria-live="polite">
    <transition-group name="notify-snack" tag="div" class="notify-snack-stack">
      <!-- Always role="status": a critical announcement's tile is error-toned, but a push is never an alert. -->
      <GToast v-for="snack in items" :key="snack.id" class="notify-snack" role="status"
        :theme="tileTheme(snack)" :tile-class="tileClass(snack)" @close="dismiss(snack.id)">
        <template v-if="snack.assets && snack.assets.length" #icon>
          <NotifyAssetIcons :assets="snack.assets" :wallet-id="snack.walletId" />
        </template>
        <!-- A broadcast announcement: its kind's icon, toned by severity (the title says the rest). -->
        <template v-else-if="snack.announcementId" #icon>
          <v-icon size="15" :color="toneColor(tone(snack))">{{ icon(snack) }}</v-icon>
        </template>
        <div class="notify-snack__text">
          <span v-if="tone(snack) !== 'neutral'" class="d-sr-only">{{ severityWord(snack) }}</span>
          <span class="notify-snack__title">{{ snack.title }}</span>
          <span class="notify-snack__body" :class="{ 'notify-snack__body--clamp': !!snack.announcementId }">{{ snack.body }}</span>
          <button type="button" class="notify-snack__open" @click="open(snack)">
            {{ label(snack) }}
            <!-- A headline has no page in the wallet: its one action names the site it opens. -->
            <v-icon v-if="headlineHost(snack)" size="13" color="var(--g-accent)">mdi-open-in-new</v-icon>
          </button>
        </div>
      </GToast>
    </transition-group>
  </div>
</template>

<script setup lang="ts">
// Top-right stack for pushes that arrive while this page is focused (B8). The same card (GToast) as
// the app's other snackbars, in its own host so the two never move each other. "Open" follows the
// push's route the way a notification click does. An announcement's "Read" opens the dialog (or the
// side panel's sheet) through announcementsStore; a blog headline opens its page on gerowallet.io.
import { computed, getCurrentInstance } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { notifySnackStore, type NotifySnack } from '@/stores/notifySnackStore';
import { announcementsStore, isHeadline } from '@/stores/announcementsStore';
import NotifyAssetIcons from '@/shared/components/NotifyAssetIcons.vue';
import GToast, { type GToastTheme } from '@/shared/components/toast/GToast.vue';
import { iconOf, openGeroUrl, toneColor, toneOf, type AnnouncementTone } from '@/shared/components/announcements/announcementView';
import { requestSettingsTabOnLoad } from '@/services/notify/notifyStorage';

const { t } = useTranslation();
const items = computed(() => notifySnackStore.state.items);
const router = getCurrentInstance()?.proxy?.$router;

function dismiss(id: number) { notifySnackStore.dismiss(id); }

const announcement = (snack: NotifySnack) => announcementsStore.byId(snack.announcementId ?? null);
function tone(snack: NotifySnack): AnnouncementTone { const item = announcement(snack); return item ? toneOf(item) : 'neutral'; }
function icon(snack: NotifySnack): string { const item = announcement(snack); return item ? iconOf(item) : 'mdi-bell-outline'; }
/** The tile's tint: an announcement's severity; a receipt's asset icons sit on the neutral tile. */
function tileTheme(snack: NotifySnack): GToastTheme {
  return snack.announcementId && !snack.assets?.length ? tone(snack) : 'neutral';
}
function tileClass(snack: NotifySnack): string[] {
  return snack.assets?.length ? ['notify-snack__tile'] : ['notify-snack__tile', `notify-snack__tile--${tone(snack)}`];
}
/** "Warning" or "Critical", for a screen reader: the tile's colour and shape say it to the eye. */
function severityWord(snack: NotifySnack): string { const item = announcement(snack); return item ? t(`announce.severity.${item.document.severity}`) : ''; }
/** The host a headline's action opens, or null when this snack is not a headline. */
function headlineHost(snack: NotifySnack): string | null {
  const item = announcement(snack);
  const url = item && isHeadline(item) ? announcementsStore.safeUrl(item) : null;
  try { return url ? new URL(url).host : null; } catch { return null; }
}
function label(snack: NotifySnack): string {
  if (!snack.announcementId) return t('notify.inbox.open');
  const host = headlineHost(snack);
  return host ? t('announce.action.readOn', { host }) : t('announce.action.read');
}

function open(snack: NotifySnack) {
  if (snack.announcementId) {
    const item = announcement(snack);
    if (item && isHeadline(item)) {
      void announcementsStore.markRead(item.document.id);
      openGeroUrl(announcementsStore.safeUrl(item));
    } else {
      announcementsStore.open(snack.announcementId);
    }
    dismiss(snack.id);
    return;
  }
  if (snack.settingsTab) void requestSettingsTabOnLoad({ tab: snack.settingsTab });
  if (router && router.currentRoute.value.fullPath !== snack.path) router.push(snack.path).catch(() => undefined);
  dismiss(snack.id);
}
</script>

<style scoped lang="scss">
.notify-snack-host {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: var(--g-z-toast);
  width: max-content;
  max-width: min(420px, calc(100vw - 32px));
  pointer-events: none;
}
.notify-snack-stack { display: flex; flex-direction: column; gap: var(--g-s-2); }
.notify-snack__text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.notify-snack__title { font-weight: 600; }
.notify-snack__body { color: var(--g-text-2); overflow-wrap: anywhere; }
/* An announcement's summary can run to 200 characters: two lines, the rest is in the dialog. */
.notify-snack__body--clamp { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.notify-snack__open {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  margin-top: 4px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--g-accent);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.notify-snack-enter-active { transition: opacity var(--g-dur-base) var(--g-ease), transform var(--g-dur-base) var(--g-ease-spring); }
.notify-snack-leave-active { transition: opacity var(--g-dur-fast) var(--g-ease), transform var(--g-dur-fast) var(--g-ease); }
.notify-snack-enter-from,
.notify-snack-leave-to { opacity: 0; transform: translateY(-6px); }
</style>
