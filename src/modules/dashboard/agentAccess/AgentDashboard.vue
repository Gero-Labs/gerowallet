<template>
  <div ref="root" class="agentic">
    <header class="page-header">
      <div class="title-line" v-if="filters">
        <v-btn icon size="small" variant="text" :aria-label="t('common.back')" @click="filters = null">
          <v-icon>mdi-arrow-left</v-icon>
        </v-btn>
        <h1 class="t-title">{{ t('agentWallet.log') }}</h1>
      </div>
      <template v-else>
        <div>
          <div class="title-line">
            <h1 class="t-title">{{ t('agentWallet.title') }}</h1>
            <InfoTooltip :label="t('agentWallet.title')" :text="t('settings.agentAccess.helper')" open-on-tap />
          </div>
          <div class="summary t-body-sm">
            <v-icon size="15">mdi-shield-check-outline</v-icon>{{ t(mayPropose ? 'agentWallet.approvalNeeded' : 'agentWallet.readOnly') }} <span>·</span
            ><span class="text-truncate">{{ walletStore.loggedWallet?.name }}</span> <span>·</span
            >{{ walletStore.loggedWallet?.network }}
          </div>
        </div>
        <div class="page-actions">
          <div class="d-flex align-center ga-2">
            <span class="t-body-sm">{{ t('agentWallet.access') }}</span>
            <ToggleSwitch
              text-left="OFF"
              text-right="ON"
              font-size="10px"
              :model-value="status?.enabled === true"
              :label="t('agentWallet.access')"
              :disabled="!!busy || !status || (!status.flag && !status.enabled)"
              @update:model-value="$event === true ? toggle(true) : (confirm = 'pause')"
            />
          </div>
          <!-- What every paired app uses that was not given its own. -->
          <GButton
            v-if="status"
            tier="secondary"
            :disabled="!!busy || !status.sharedScopes || !status.canPair"
            data-test="agent-settings-all"
            @click="settingsFor = ALL"
          >
            <v-icon start size="18">mdi-tune-variant</v-icon>{{ t('agentWallet.settings.all') }}
          </GButton>
          <GButton
            v-if="runs"
            tier="primary"
            :disabled="!!busy || !status.canPair || full"
            :loading="busy === 'pair'"
            data-test="pair"
            @click="pair"
          >
            <v-icon start size="18">mdi-plus</v-icon>{{ t('agentWallet.pair') }}
          </GButton>
        </div>
      </template>
    </header>

    <GNote v-if="unavailable || incomplete" role="alert" tone="error">
      {{ t(unavailable ? 'common.somethingWentWrong' : 'agentWallet.activityError') }}
      <v-btn variant="text" size="small" :disabled="!!busy" @click="refresh">{{ t('common.retry') }}</v-btn>
    </GNote>
    <v-progress-linear v-if="!status && !unavailable" indeterminate :aria-label="t('common.loading')" />
    <GNote v-if="errorText" role="alert" tone="error" class="agent-access-error">{{ errorText }}</GNote>
    <template v-if="status && !filters">
      <GNote v-if="offText" icon="mdi-pause-circle-outline">{{ offText }}</GNote>
      <GNote v-else-if="!status.canPair" tone="info" icon="mdi-information-outline">
        {{ t('settings.agentAccess.cannotPairHere', { networks: networkChoice }) }}
      </GNote>
      <GNote v-else-if="full" tone="info" icon="mdi-information-outline">
        {{ t('settings.agentAccess.errors.tooMany', { count: AGENT_MAX_PAIRINGS }) }}
      </GNote>
      <GNote v-if="!hidden && capped" tone="info" icon="mdi-history">{{ t('agentWallet.retention', retention) }}</GNote>
      <v-tabs v-if="toolsAvailable || proposalsOffered" v-model="section" color="var(--g-accent)" density="compact" show-arrows>
        <v-tab value="overview">{{ t('market.overview') }}</v-tab>
        <v-tab v-if="toolsAvailable" value="market" data-test="agent-trading">{{ t('settings.agentAccess.scope.trading') }}</v-tab>
        <v-tab v-if="checkoutOffered" value="x402" data-test="agent-x402">{{ t('agentWallet.services') }}</v-tab>
        <v-tab v-if="proposalsOffered" value="payments" data-test="agent-payments">{{ t('agentWallet.proposals.tab') }}</v-tab>
      </v-tabs>
      <AgentProposals v-if="proposalsOffered && section === 'payments'" :wallet-id="status.walletId!" :now="now" :names="names" />
      <AgentTrading v-else-if="toolsAvailable && section === 'market'" :wallet-id="status.walletId!" :now="now" />
      <AgentCheckout v-else-if="checkoutOffered && section === 'x402'" :wallet-id="status.walletId!" :now="now" :revision="settingsRevision" />
      <AgentUsage
        v-if="section === 'overview' && !incomplete"
        v-model:period="period"
        v-model:app="selected"
        :log="periodLog"
        :apps="apps"
        :now="now"
        :hidden="hidden"
        @inspect="openLog"
      />

      <div v-if="section === 'overview'" class="panels">
        <section class="glass-panel paired">
          <div class="heading">
            <h2 class="t-body-lg">{{ t('agentWallet.apps') }}</h2>
            <span class="t-caption" v-if="apps.length">{{
              t('agentWallet.connected', { count: online, total: apps.length })
            }}</span>
          </div>
          <div v-if="!apps.length" class="text-center d-flex flex-column ga-2 px-4 py-10 align-center">
            <v-icon size="36" color="var(--g-accent)">mdi-robot-outline</v-icon>
            <span class="t-body-lg">{{ t('agentWallet.emptyApps') }}</span>
            <span class="t-body-sm">{{ t('settings.agentAccess.helper') }}</span>
          </div>
          <div class="app-list" v-else>
            <!-- One row per app. Everything that is set for it opens in its settings dialog. -->
            <article v-for="app in apps" :key="app.id" class="agent-access-card glass-tier" :data-test="'agent-app-' + app.id">
              <div class="client">
                <v-avatar class="app-icon" size="34"
                  ><v-icon color="var(--g-accent)" size="19">mdi-robot-outline</v-icon></v-avatar
                >
                <span class="client-title">
                  <span class="text-truncate">{{ app.label }}</span>
                  <span class="t-caption status">
                    <i :class="{ online: runs && app.link === 'connected' }"></i>
                    <span>{{ runs ? linkText(app.link) : t('settings.agentAccess.statusNotConnected') }}</span>
                  </span>
                </span>
                <span class="g-num client-count t-body-sm" v-if="!hidden && !incomplete">
                  {{ t('agentWallet.callCount', { count: counts.get(app.id) ?? 0 }) }}
                </span>
              </div>
              <div class="actions-bar">
                <!-- Two facts, each its own sentence: never joined into one line of text. -->
                <span class="t-caption text-break app-facts">
                  <span>{{ walletLine(app) }}</span>
                  <span v-if="!hidden">{{
                    lastCall(app)
                      ? t('settings.agentAccess.lastUsed', { date: formatDate(lastCall(app)) })
                      : t('settings.agentAccess.notUsedYet')
                  }}</span>
                </span>
                <div class="agent-access-pairing-actions">
                  <v-btn
                    variant="text"
                    size="small"
                    color="primary"
                    :disabled="hidden || incomplete"
                    @click="openLog({ app: app.id, period })"
                    >{{ t('settings.agentAccess.activity') }}</v-btn
                  >
                  <v-btn
                    variant="text"
                    size="small"
                    color="primary"
                    :disabled="!!busy"
                    data-test="agent-settings-open"
                    @click="settingsFor = app.id"
                    ><v-icon start size="16">mdi-cog-outline</v-icon>{{ t('common.settings') }}</v-btn
                  >
                </div>
              </div>
            </article>
          </div>
        </section>
        <section class="glass-panel table-frost recent" v-if="!incomplete">
          <div class="heading">
            <h2 class="t-body-lg">{{ t('agentWallet.recent') }}</h2>
            <v-btn
              variant="text"
              color="primary"
              size="small"
              :disabled="hidden"
              @click="openLog({ app: selected, period })"
              >{{ t('dashboard.viewAll') }}<v-icon size="16" end>mdi-chevron-right</v-icon></v-btn
            >
          </div>
          <AgentCalls
            :entries="periodLog.slice(0, 7)"
            :hidden="hidden"
            :apps="apps"
            :now="now"
            @select="detail = $event"
          />
          <div class="privacy t-caption"><v-icon size="14">mdi-lock-outline</v-icon>{{ t('agentWallet.privacy') }}</div>
        </section>
      </div>
    </template>
    <AgentActivityLog
      v-else-if="status && !incomplete && filters"
      :initial="filters"
      :log="log"
      :apps="apps"
      :now="now"
      @select="detail = $event"
    />

    <AgentPairDialog
      v-if="setup"
      :code="setup.code"
      :pairing-id="setup.id"
      :naming="status?.naming === true"
      @close="closeSetup"
    />
    <!-- The settings of one app, or (`ALL`) the settings for all apps. Keyed, so opening another
         one never shows what was typed in the last. -->
    <AgentSettingsDialog
      v-if="status && settingsFor && (settingsFor === ALL ? !!status.sharedScopes : !!settingsApp)"
      :key="settingsFor"
      :status="status"
      :app="settingsApp"
      :wallet-line="settingsApp ? walletLine(settingsApp) : undefined"
      :can-grant="settingsApp ? canGrant(settingsApp) : runs"
      :proposals="proposalsOffered"
      :checkout="checkoutOffered"
      :checkout-network="onCheckoutNetwork"
      @close="settingsFor = ''"
      @saved="settingsSaved"
      @remove="askRemove"
    />
    <BaseDialog
      v-if="confirm"
      :is-open="true"
      size="sm"
      :min-height="0"
      :title="t(confirm === 'pause' ? 'agentWallet.pause' : 'agentWallet.remove')"
      :subtitle="confirm === 'pause' ? t('agentWallet.pauseHelp') : t('agentWallet.removeHelp', { id: confirm })"
      :icon="confirm === 'pause' ? 'mdi-pause-circle-outline' : 'mdi-link-off'"
      @close="confirm = ''"
    >
      <v-card-actions class="px-3 pb-3">
        <GButton tier="tertiary" @click="confirm = ''">{{ t('common.cancel') }}</GButton>
        <v-spacer />
        <GButton tier="destructive" :disabled="!!busy" data-test="confirm" @click="commit">
          {{ t(confirm === 'pause' ? 'agentWallet.pauseAction' : 'common.remove') }}
        </GButton>
      </v-card-actions>
    </BaseDialog>
    <BaseDialog
      v-if="detail && !hidden"
      :is-open="true"
      size="sm"
      :min-height="0"
      :title="t('agentWallet.detail')"
      icon="mdi-information-outline"
      @close="detail = null"
    >
      <v-card-text class="px-3 py-2">
        <dl class="facts t-body-sm">
          <div>
            <dt>{{ t('agentWallet.app') }}</dt>
            <dd>{{ names[detail.appId] ?? t('settings.agentAccess.pairingName', { id: detail.appId }) }}</dd>
          </div>
          <div>
            <dt>{{ t('agentWallet.tool') }}</dt>
            <dd class="g-mono">{{ detail.method }}</dd>
          </div>
          <div>
            <dt>{{ t('common.time') }}</dt>
            <dd>{{ new Date(detail.at).toLocaleString(getLocaleCode(i18n.locale)) }}</dd>
          </div>
          <div>
            <dt>{{ t('agentWallet.result') }}</dt>
            <dd>{{ t('agentWallet.result.' + resultOf(detail.outcome)) }}</dd>
          </div>
          <div>
            <dt>{{ t('common.status') }}</dt>
            <dd class="g-mono">{{ detail.outcome }}</dd>
          </div>
        </dl>
        <p class="t-caption">{{ t('agentWallet.privacy') }}</p>
      </v-card-text>
    </BaseDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch, getCurrentInstance } from 'vue';
import { AGENT_MAX_PAIRINGS } from '@/chrome/agentBridge/config';
import networks from '@/utils/networks';
import { useTranslation } from '@/shared/composables/useTranslation';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { walletStore } from '@/stores/walletStore';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import AgentPairDialog from './AgentPairDialog.vue';
import AgentSettingsDialog from './AgentSettingsDialog.vue';
import AgentUsage from './AgentUsage.vue';
import AgentTrading from './AgentTrading.vue';
import AgentCheckout from './AgentCheckout.vue';
import AgentProposals from './AgentProposals.vue';
import AgentCalls from './AgentCalls.vue';
import AgentActivityLog from './AgentActivityLog.vue';
import {
  activity,
  filterCalls,
  resultOf,
  retention,
  type Assistant,
  type Filters,
  type LogItem,
  type Period,
} from './agentUsage';
import { useAgentAccess } from './useAgentAccess';

const { t } = useTranslation();
const {
  status,
  busy,
  runs,
  setup,
  offText,
  errorText,
  networkChoice,
  linkText,
  appLabel,
  walletLine,
  formatDate,
  canGrant,
  pair,
  remove,
  rename,
  toggle,
  changed,
  refresh,
  unavailable,
  incomplete,
  now,
  entries,
} = useAgentAccess(true);
const hidden = computed(() => !!walletStore.config?.hideBalances);
const section = ref('overview');
// The page can serve the open wallet at all. With balances hidden the tools are put away, but a
// payment request still waits for an answer: its tab stays, and draws nothing until asked.
const pageUsable = computed(() => runs.value && status.value?.canPair && status.value.walletId != null);
const toolsAvailable = computed(() => pageUsable.value && !hidden.value);
// Checkout exists where the wallet's network registry names an x402 network (the worker refuses
// it elsewhere). Elsewhere a wallet gets the reads and the price comparison, not the Services tab
// or a new x402 permission.
const onCheckoutNetwork = computed(() => {
  const wallet = walletStore.loggedWallet;
  return !!wallet && !!networks.resolveX402Network(wallet.chain, wallet.network);
});
const checkoutOffered = computed(() => !!toolsAvailable.value && onCheckoutNetwork.value);
// Proposals have their own flag beside the connector's. Off, the page offers neither the tab nor
// a new permission; one already given stays listed so it can be taken away.
const proposalsOffered = computed(() => !!pageUsable.value && featureFlagsStore.isAgentProposalsEnabled() === true);
// The worker opens this page on a proposal (`?proposal=<id>` after the route): start on its tab.
const openedOnProposal = typeof location !== 'undefined' && new URLSearchParams(location.hash.split('?')[1] ?? '').has('proposal');
watch(proposalsOffered, (offered) => {
  if (offered && openedOnProposal && section.value === 'overview') section.value = 'payments';
}, { immediate: true });
// A link to a proposal that arrives while this page is open (the bell's row, a click on the
// request's notification) goes to its tab as well.
const page = getCurrentInstance()?.proxy as { $route?: { query?: Record<string, unknown> } } | null | undefined;
watch(() => page?.$route?.query?.['proposal'], (proposal) => {
  if (proposal && proposalsOffered.value) section.value = 'payments';
});
watch([toolsAvailable, checkoutOffered, proposalsOffered], ([available, checkout, payments]) => {
  if (section.value === 'payments') {
    if (!payments) section.value = 'overview';
    return;
  }
  if (!available || (!checkout && section.value === 'x402')) section.value = 'overview';
});
const period = ref<Period>('7D');
const selected = ref('');
/** Whose settings dialog is open: a pairing id, `ALL` for the settings for all apps, or none. */
const ALL = 'all';
const settingsFor = ref('');
/** Counts what the settings dialogs saved, for the tabs that show something a setting decides. */
const settingsRevision = ref(0);
const confirm = ref('');
const filters = ref<Filters | null>(null);
const detail = ref<LogItem | null>(null);
const apps = computed(() =>
  (status.value?.pairings ?? []).map(p => ({
    ...p,
    label: appLabel(p),
  }))
);
/** What each paired app is called, by id: the name its owner gave it, else "Assistant <id>". */
const names = computed<Record<string, string>>(() => Object.fromEntries(apps.value.map(app => [app.id, app.label])));
const ids = computed(() => apps.value.map(p => p.id));
const settingsApp = computed(() => apps.value.find(app => app.id === settingsFor.value));
// An app that may propose payments is more than a reader: the header says what protects the owner.
const mayPropose = computed(() => apps.value.some(p => p.scopes.propose));
const full = computed(() => apps.value.length >= AGENT_MAX_PAIRINGS);
const online = computed(() => (runs.value ? apps.value.filter(a => a.link === 'connected').length : 0));
const log = computed(() => activity(ids.value, entries.value, now.value));
const capped = computed(() => ids.value.some(id => entries.value[id]?.length >= retention.count));
const periodLog = computed(() => filterCalls(log.value, now.value, { app: selected.value, period: period.value }));
const counts = computed(() => {
  const totals = new Map<string, number>();
  for (const item of filterCalls(log.value, now.value, { app: '', period: period.value })) {
    totals.set(item.appId, (totals.get(item.appId) ?? 0) + 1);
  }
  return totals;
});

function lastCall(app: Assistant) {
  return entries.value[app.id]?.[0]?.at ?? app.lastUsedAt;
}

watch(ids, (current) => {
  if (!current.includes(selected.value)) selected.value = '';
  if (settingsFor.value && settingsFor.value !== ALL && !current.includes(settingsFor.value)) settingsFor.value = '';
  if (confirm.value !== 'pause' && !current.includes(confirm.value)) confirm.value = '';
  if (detail.value && !current.includes(detail.value.appId)) detail.value = null;
});
// The settings for all apps are the open wallet's: gone with it.
watch(() => status.value?.sharedScopes, (shared) => {
  if (!shared && settingsFor.value === ALL) settingsFor.value = '';
});
watch(hidden, value => {
  if (value) {
    filters.value = null;
    detail.value = null;
  }
});
function openLog(next: Filters) {
  if (!hidden.value) filters.value = next;
}
/** The pair dialog closed. Done hands over the name left in its field; any other way out names nothing. */
function closeSetup(name?: string) {
  const id = setup.value?.id;
  setup.value = null;
  if (id && name) void rename(id, name);
}
/** A settings dialog saved something: read the connector's state again, and tell the tabs. */
function settingsSaved() {
  settingsRevision.value++;
  void changed();
}
/** Remove, from an app's settings: its dialog closes and the question is asked. */
function askRemove(id: string) {
  settingsFor.value = '';
  confirm.value = id;
}
function commit() {
  const action = confirm.value;
  confirm.value = '';
  if (action === 'pause') void toggle(false);
  else if (action) void remove(action);
}
</script>

<style scoped lang="scss">
.agent-access-card {
  padding: var(--g-s-3);
  border-radius: var(--g-r-card);
}
.agent-access-pairing-actions {
  display: flex;
  gap: var(--g-s-1);
}
.app-icon {
  background: var(--g-hairline-1);
}
.agentic {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
}
.page-header > div {
  min-width: 0;
  max-width: 100%;
}
.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--g-s-4);
}
.title-line {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  min-width: 0;
}
.title-line h1 {
  margin: 0;
}
.page-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
}
.agentic {
  .summary,
  .heading,
  .actions-bar,
  .privacy,
  .status,
  .client {
    display: flex;
    align-items: center;
    gap: var(--g-s-2);
  }
  .summary {
    margin-top: var(--g-s-1);
    color: var(--g-text-2);
  }

  .summary .v-icon {
    color: var(--g-accent);
  }
  .panels {
    display: grid;
    grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
    gap: var(--g-s-4);
    align-items: start;
  }
  .heading {
    flex-wrap: wrap;
    justify-content: space-between;
    min-height: 52px;
    padding: 0 var(--g-s-4);
  }
  .heading h2 {
    font-weight: 600;
  }
  .panels .paired {
    align-self: stretch;
    display: flex;
    flex-direction: column;
  }

  .app-list .agent-access-card .actions-bar {
    justify-content: space-between;
    flex-wrap: wrap;
    margin-top: var(--g-s-2);
  }
  .heading .v-btn {
    margin-right: calc(-1 * var(--g-s-2));
  }
  .app-list {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: var(--g-s-2);
    margin: 0 var(--g-s-4) var(--g-s-4);
  }
  .client {
    gap: var(--g-s-3);
  }
  .app-facts {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .client-title {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 2px;
    flex: 1;
  }
  .client-title > span:first-child {
    font-size: 14px;
    font-weight: 550;
    color: var(--g-text-1);
  }
  .status {
    overflow-wrap: anywhere;
    gap: var(--g-s-1);
    color: var(--g-text-2);
  }
  .status i {
    width: 6px;
    height: 6px;
    flex: none;
    border-radius: 50%;
    background: var(--g-text-3);
    margin-right: 2px;
  }
  .status i.online {
    background: var(--g-success);
  }
  .client-count {
    white-space: nowrap;
  }
  .privacy {
    padding: var(--g-s-3) var(--g-s-4);
    border-top: 1px solid var(--g-hairline-1);
  }
  .privacy,
  .client .t-caption,
  .heading .t-caption,
  .actions-bar .t-caption {
    color: var(--g-text-2);
  }
}
.facts {
  padding: var(--g-s-3) 0;
}
.facts > div {
  display: flex;
  gap: var(--g-s-3);
  justify-content: space-between;
  padding: var(--g-s-2) 0;
}
.facts dd {
  text-align: right;
  overflow-wrap: anywhere;
  color: var(--g-text-1);
}

@media (max-width: 980px) {
  .agentic .panels {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 680px) {
  .agentic {
    padding: var(--g-s-2) 0 var(--g-s-4);
    gap: var(--g-s-3);
  }
  .agentic .page-actions {
    justify-content: space-between;
    width: 100%;
    gap: var(--g-s-1);
  }
  .agentic .client {
    gap: var(--g-s-2);
  }
  .agentic .app-list {
    margin: 0 var(--g-s-2) var(--g-s-2);
  }
  .agentic .agent-access-card {
    padding: var(--g-s-2);
  }
  .agentic .client-count {
    font-size: 12px;
  }
}
@media (max-width: 380px) {
  .agentic .page-actions :deep(:is(.left‐text, .right‐text)) {
    display: none;
  }
  .agentic .page-actions .switch {
    display: flex;
  }
  .agentic .client-count {
    display: none;
  }
  .agentic .agent-access-pairing-actions {
    gap: 0;
  }
  .agentic .actions-bar {
    gap: 0;
    flex-wrap: wrap;
  }
}
</style>
