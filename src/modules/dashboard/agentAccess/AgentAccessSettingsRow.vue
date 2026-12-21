<template>
  <v-row v-if="visible" ref="root" no-gutters class="py-2">
    <v-col cols="9" class="text-left">
      <div class="agent-access-title">
        <h3 class="agent-access-heading">{{ t('settings.agentAccess.title') }}</h3>
        <span v-if="runs" class="t-caption">
          {{ status.connected ? t('settings.agentAccess.statusConnected') : t('settings.agentAccess.statusNotConnected') }}
        </span>
      </div>
      <span class="helper my-0">{{ t('settings.agentAccess.helper') }}</span>
      <p class="t-caption mb-0 mt-1">{{ t('settings.agentAccess.networksOnly', { networks: networkList }) }}</p>
    </v-col>
    <v-col cols="3" class="agent-access-action">
      <ToggleSwitch
        text-left="OFF"
        text-right="ON"
        font-size="10px"
        :model-value="status?.enabled === true"
        :disabled="busy !== null || !status || (!status.flag && !status.enabled)"
        :label="t('settings.agentAccess.title')"
        class="agent-access-toggle"
        @update:model-value="toggle($event === true)"
      />
    </v-col>

    <!-- The cards stay whatever the flag and the switch say: what was let in can always be seen,
         narrowed and removed. Only pairing and giving more are held back, and the row says why. -->
    <v-col v-if="status && (status.enabled || status.pairings.length > 0)" cols="12" class="agent-access-body">
      <p v-if="offText" class="t-caption mb-0" role="status">{{ offText }}</p>
      <div v-for="pairing in status.pairings" :key="pairing.id" class="glass-tier agent-access-card">
        <div class="agent-access-pairing-head">
          <div>
            <div class="t-body">{{ t('settings.agentAccess.pairingName', { id: pairing.id }) }}</div>
            <div class="t-caption">{{ walletLine(pairing) }}</div>
            <div class="t-caption">
              {{ pairing.lastUsedAt ? t('settings.agentAccess.lastUsed', { date: formatDate(pairing.lastUsedAt) }) : t('settings.agentAccess.notUsedYet') }}
            </div>
            <div v-if="runs" class="t-caption agent-access-link" :class="`agent-access-link--${pairing.link}`" role="status">
              {{ linkText(pairing.link) }}
            </div>
          </div>
          <div class="agent-access-pairing-actions">
            <v-btn variant="text" size="small" @click="toggleActivity(pairing.id)">{{ t('settings.agentAccess.activity') }}</v-btn>
            <v-btn variant="text" size="small" color="error" :loading="busy === `remove:${pairing.id}`" @click="remove(pairing.id)">
              {{ t('common.remove') }}
            </v-btn>
          </div>
        </div>
        <div class="agent-access-scopes">
          <v-checkbox
            v-for="scope in SCOPE_KEYS"
            :key="scope"
            :model-value="pairing.scopes[scope]"
            :label="t(`settings.agentAccess.scope.${scope}`)"
            :disabled="busy !== null || (!pairing.scopes[scope] && !canGrant(pairing))"
            density="compact"
            hide-details
            @update:model-value="setScope(pairing.id, scope, $event === true)"
          />
        </div>
        <p v-if="runs && !canGrant(pairing)" class="t-caption mb-0 mt-1">{{ t('settings.agentAccess.otherWalletHint') }}</p>
        <div v-if="openActivity === pairing.id" class="agent-access-activity">
          <p v-if="!activity.length" class="t-caption mb-0">{{ t('settings.agentAccess.activityEmpty') }}</p>
          <table v-else class="agent-access-activity-table">
            <tbody>
              <tr v-for="(entry, index) in activity" :key="index">
                <td class="t-caption">{{ formatDate(entry.at) }}</td>
                <td class="g-mono t-caption">{{ entry.method }}</td>
                <td class="g-mono t-caption">{{ entry.outcome }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <template v-if="runs">
        <v-btn variant="outlined" color="var(--g-text-0)" :loading="busy === 'pair'" :disabled="busy !== null || !status.canPair" @click="pair()">
          <v-icon start>mdi-link-plus</v-icon>
          {{ t('settings.agentAccess.pair') }}
        </v-btn>
        <p v-if="!status.canPair" class="t-caption mt-2 mb-0">{{ t('settings.agentAccess.cannotPairHere', { networks: networkList }) }}</p>
      </template>
      <p v-if="errorText" class="t-caption agent-access-error mt-2 mb-0" role="alert">{{ errorText }}</p>
    </v-col>

    <BaseDialog
      v-if="code"
      :is-open="!!code"
      :title="t('settings.agentAccess.pairTitle')"
      :subtitle="t('settings.agentAccess.pairSubtitle')"
      :width="520"
      :min-height="0"
      icon="mdi-robot-outline"
      @close="closeCode()"
    >
      <v-card-text class="px-3 pt-4 pb-4">
        <div class="agent-access-code g-mono">{{ code }}</div>
        <p class="t-caption agent-access-warning mt-2 mb-0">{{ t('settings.agentAccess.pairWarning') }}</p>

        <div id="agent-access-app-label" class="t-label mt-4 mb-2">{{ t('settings.agentAccess.pairAppLabel') }}</div>
        <div class="agent-access-apps" role="group" aria-labelledby="agent-access-app-label">
          <button
            v-for="app in PAIR_APPS"
            :key="app.id"
            type="button"
            class="agent-access-app"
            :aria-pressed="pairApp === app.id"
            @click="pairApp = app.id"
          >
            {{ app.name ?? t('settings.agentAccess.pairAppOther') }}
          </button>
        </div>
        <ol class="t-body-sm agent-access-steps mt-3 mb-0">
          <template v-if="pairApp === 'claudeDesktop'">
            <li>{{ t('settings.agentAccess.pairDesktopInstall') }}</li>
            <li>{{ t('settings.agentAccess.pairStepPaste') }}</li>
          </template>
          <template v-else>
            <li>
              {{ t('settings.agentAccess.pairStepRun') }}
              <div class="agent-access-command g-mono">{{ pairCommand }}</div>
            </li>
            <li>
              {{ pairApp === 'claudeCode' ? t('settings.agentAccess.pairStepAdd') : t('settings.agentAccess.pairStepAddOther') }}
              <div class="agent-access-command g-mono">{{ pairApp === 'claudeCode' ? claudeCodeCommand : serverCommand }}</div>
            </li>
          </template>
          <li>{{ t('settings.agentAccess.pairStepAsk', { minutes: PAIR_MINUTES }) }}</li>
        </ol>
        <a class="t-caption agent-access-guide" :href="AGENT_BRIDGE_GUIDE_URL" target="_blank" rel="noopener noreferrer">
          {{ t('settings.agentAccess.setupGuide') }}
        </a>
      </v-card-text>
      <v-card-actions class="px-3 pb-3">
        <v-btn variant="outlined" color="var(--g-text-0)" @click="copyCode()">
          {{ copied ? t('common.copied') : t('common.copy') }}
        </v-btn>
        <v-spacer />
        <v-btn class="geroButton" @click="closeCode()">{{ t('common.done') }}</v-btn>
      </v-card-actions>
    </BaseDialog>
  </v-row>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { geroStore } from '@/stores/geroStore';
import { walletDisplayName } from '@/shared/utils/walletAccount';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import type { ActivityEntry } from '@/chrome/agentBridge/activity';
import { AGENT_BRIDGE_GUIDE_URL, AGENT_BRIDGE_PACKAGE, AGENT_MAX_PAIRINGS, AGENT_PAIRING_UNUSED_TTL_MS } from '@/chrome/agentBridge/config';
import type { LinkState } from '@/chrome/agentBridge/link';
import type { AgentScopes, PairingView } from '@/chrome/agentBridge/pairings';
import { AgentAccessError, type AgentAccessStatus, createAgentAccessClient } from './agentAccessClient';

const SCOPE_KEYS: readonly (keyof AgentScopes)[] = ['balance', 'tokens', 'history', 'address', 'staking', 'unlock'];

/** The apps the pairing steps are written for. Product names are not translated. */
type PairApp = 'claudeDesktop' | 'claudeCode' | 'other';
const PAIR_APPS: readonly { id: PairApp; name?: string }[] = [
  { id: 'claudeDesktop', name: 'Claude Desktop' },
  { id: 'claudeCode', name: 'Claude Code' },
  { id: 'other' },
];
const PAIR_MINUTES = AGENT_PAIRING_UNUSED_TTL_MS / 60_000;
const serverCommand = `npx -y ${AGENT_BRIDGE_PACKAGE}`;
const pairCommand = `${serverCommand} pair`;
// On Windows an MCP client cannot start npx directly: it goes through cmd.
const onWindows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
const claudeCodeCommand = `claude mcp add gero -- ${onWindows ? 'cmd /c ' : ''}${serverCommand}`;

/** While the row is on screen, its connection states follow the worker's. */
const STATUS_POLL_MS = 3_000;

const props = defineProps<{
  /** Whether the open wallet can be offered the connector (a Cardano wallet). Absent: yes. */
  offer?: boolean;
}>();

const { t } = useTranslation();
const client = createAgentAccessClient();

const status = ref<AgentAccessStatus | null>(null);
const busy = ref<string | null>(null);
const errorCode = ref<string | null>(null);
const code = ref<string | null>(null);
const copied = ref(false);
const openActivity = ref<string | null>(null);
const activity = ref<ActivityEntry[]>([]);
const pairApp = ref<PairApp>('claudeDesktop');
const root = ref<{ $el?: HTMLElement } | null>(null);
let poll: ReturnType<typeof setTimeout> | null = null;

// Offered with the flag on to a wallet it works for. With pairings already made it shows whatever
// the flag and the open wallet are: the person can always see and remove what reads their wallets.
const visible = computed(() => (props.offer !== false && featureFlagsStore.isAgentAccessEnabled())
  || (status.value?.pairings.length ?? 0) > 0);
const networkList = computed(() => (status.value?.networks ?? []).join(', '));

/** The connector answers only with Gero's flag and the person's switch both on. */
const runs = computed(() => status.value?.flag === true && status.value.enabled === true);

/** Why no assistant can read anything right now; empty while the connector runs. */
const offText = computed(() => {
  if (!status.value || runs.value) return '';
  return t(status.value.flag ? 'settings.agentAccess.switchedOff' : 'settings.agentAccess.unavailable');
});

const errorText = computed(() => {
  switch (errorCode.value) {
    case null: return '';
    case 'TOO_MANY': return t('settings.agentAccess.errors.tooMany', { count: AGENT_MAX_PAIRINGS });
    case 'NO_WALLET': return t('settings.agentAccess.errors.noWallet');
    case 'WRONG_WALLET': return t('settings.agentAccess.errors.wrongWallet');
    // The connector went off after this row last asked (the worker refuses pairing and more access).
    case 'NOT_AVAILABLE': return t('settings.agentAccess.unavailable');
    case 'NOT_ENABLED': return t('settings.agentAccess.switchedOff');
    case 'CHAIN_NOT_SUPPORTED':
    case 'NETWORK_NOT_ALLOWED': return t('settings.agentAccess.cannotPairHere', { networks: networkList.value });
    default: return t('common.somethingWentWrong');
  }
});

/**
 * Giving a pairing more to read needs the connector running and the pairing's own wallet open and
 * unlocked (the worker refuses it otherwise): a card of another wallet stays listed after a switch,
 * and must not be widened from the wallet that is open now. Taking a permission away, and Remove,
 * always work.
 */
function canGrant(pairing: PairingView): boolean {
  const open = status.value?.walletId ?? null;
  return runs.value && open !== null && pairing.walletIds.includes(open);
}

/** Which wallet a pairing reads, by the name the wallet list shows. */
function walletLine(pairing: PairingView): string {
  const wallets = geroStore.wallets ?? {};
  const record = pairing.walletIds.map(id => wallets[id]).find(Boolean);
  return record
    ? t('settings.agentAccess.pairingWallet', { name: walletDisplayName(record, wallets) })
    : t('settings.agentAccess.pairingWalletGone');
}

function linkText(link: LinkState): string {
  switch (link) {
    case 'connected': return t('settings.agentAccess.link.connected');
    case 'connecting': return t('settings.agentAccess.link.connecting');
    case 'outdated': return t('settings.agentAccess.link.outdated', { version: status.value?.bridge.recommended ?? '' });
    case 'refused': return t('settings.agentAccess.link.refused');
    default: return t('settings.agentAccess.link.waiting');
  }
}

function formatDate(at: number): string {
  return new Date(at).toLocaleString(getLocaleCode(i18n.locale), { dateStyle: 'medium', timeStyle: 'short' });
}

async function run(label: string, work: () => Promise<void>): Promise<void> {
  busy.value = label;
  errorCode.value = null;
  try {
    await work();
  } catch (error) {
    errorCode.value = error instanceof AgentAccessError ? error.code : 'SERVER';
  } finally {
    busy.value = null;
  }
}

async function refresh(): Promise<void> {
  try {
    status.value = await client.status();
  } catch {
    status.value = null;
  }
}

function toggle(on: boolean): Promise<void> {
  return run('toggle', async () => {
    await client.setEnabled(on);
    await refresh();
  });
}

function pair(): Promise<void> {
  return run('pair', async () => {
    const result = await client.pair();
    code.value = result.code;
    copied.value = false;
    await refresh();
  });
}

function closeCode(): void {
  // The code is gone from the page once the dialog closes; the worker never sends it again.
  code.value = null;
  copied.value = false;
}

async function copyCode(): Promise<void> {
  if (!code.value) return;
  try {
    await navigator.clipboard.writeText(code.value);
    copied.value = true;
  } catch {
    copied.value = false;
  }
}

function remove(id: string): Promise<void> {
  return run(`remove:${id}`, async () => {
    await client.remove(id);
    if (openActivity.value === id) openActivity.value = null;
    await refresh();
  });
}

function setScope(id: string, scope: keyof AgentScopes, on: boolean): Promise<void> {
  return run('scope', async () => {
    await client.setScopes(id, { [scope]: on });
    await refresh();
  });
}

async function toggleActivity(id: string): Promise<void> {
  if (openActivity.value === id) {
    openActivity.value = null;
    return;
  }
  openActivity.value = id;
  activity.value = [];
  await run('activity', async () => {
    activity.value = (await client.activity(id)).entries;
  });
}

/**
 * The worker connects to a bridge on its own schedule, so what this row shows goes stale: an AI
 * app opened after the page would stay "Waiting" until a reload. Asks again while the row is on
 * screen, the connector is on and nothing else is in flight. A hidden tab or a closed Settings
 * dialog asks nothing, so this never keeps the worker awake on its own.
 *
 * With the switch off it asks only while what it shows is known to be behind (`behind`): the
 * worker has not answered, or its answer and this page disagree about Gero's flag. Without that a
 * row drawn while the flag was off kept its switch disabled after the flag came back on, until
 * Settings was opened again.
 */
function onScreen(): boolean {
  const el = root.value?.$el;
  return document.visibilityState === 'visible' && !!el && el.offsetParent !== null;
}

/**
 * The worker reads Gero's flag from the mirror a page writes after the page itself has heard of a
 * change, so for a moment the two can differ. They settle on the same value.
 */
function behind(): boolean {
  return !status.value || status.value.flag !== featureFlagsStore.isAgentAccessEnabled();
}

function schedulePoll(): void {
  poll = setTimeout(async () => {
    if ((status.value?.enabled || behind()) && busy.value === null && onScreen()) {
      await refresh();
      const open = openActivity.value;
      if (open) {
        try {
          const { entries } = await client.activity(open);
          if (openActivity.value === open) activity.value = entries;
        } catch {
          // keep what is shown
        }
      }
    }
    if (poll !== null) schedulePoll();
  }, STATUS_POLL_MS);
}

// Gero's flag changed while the row is open: ask the worker now. If its mirror is not written yet
// the answer is still the old one, and the poll above asks again until the two agree.
watch(() => featureFlagsStore.isAgentAccessEnabled(), () => {
  void refresh();
});

onMounted(() => {
  void refresh();
  schedulePoll();
});

onBeforeUnmount(() => {
  if (poll !== null) clearTimeout(poll);
  poll = null;
});
</script>

<style scoped lang="scss">
.agent-access-title {
  display: flex;
  align-items: baseline;
  gap: var(--g-s-2);
}

.agent-access-heading {
  color: var(--g-text-0);
}

.agent-access-action {
  display: flex;
}

.agent-access-toggle {
  margin: auto;
}

.agent-access-body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-3);
  padding-top: var(--g-s-3);
  padding-bottom: var(--g-s-4);
}

.agent-access-card {
  width: 100%;
  padding: var(--g-s-3);
  border-radius: var(--g-r-card);
}

.agent-access-pairing-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--g-s-2);
}

.agent-access-pairing-actions {
  display: flex;
  gap: var(--g-s-1);
}

.agent-access-scopes {
  display: flex;
  flex-wrap: wrap;
  column-gap: var(--g-s-4);
}

.agent-access-activity {
  margin-top: var(--g-s-2);
  max-height: 240px;
  overflow-y: auto;
}

.agent-access-activity-table {
  width: 100%;
  border-collapse: collapse;

  td {
    padding: var(--g-s-1) var(--g-s-2) var(--g-s-1) 0;
    border-bottom: 1px solid var(--g-hairline-1);
  }
}

.agent-access-code {
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
  background: var(--g-raised); // solid: a code to read and copy, like a QR box
  border: 1px solid var(--g-hairline-2);
  word-break: break-all;
  user-select: all;
}

.agent-access-apps {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}

.agent-access-app {
  padding: var(--g-s-1) var(--g-s-3);
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised); // solid: a control
  color: var(--g-text-2);
  cursor: pointer;

  &[aria-pressed="true"] {
    border-color: var(--g-accent);
    color: var(--g-text-1);
  }
}

.agent-access-steps {
  padding-left: var(--g-s-4);
  // Room for the longest set of steps, so the dialog keeps its height when the app changes.
  min-height: 16.5em;

  li + li {
    margin-top: var(--g-s-2);
  }
}

.agent-access-command {
  margin-top: var(--g-s-1);
  padding: var(--g-s-2) var(--g-s-3);
  border-radius: var(--g-r-control);
  background: var(--g-raised); // solid: a command to read and copy, like the code above
  border: 1px solid var(--g-hairline-2);
  word-break: break-all;
  user-select: all;
}

.agent-access-guide {
  display: inline-block;
  margin-top: var(--g-s-2);
  color: var(--g-accent);
}

.agent-access-link {
  color: var(--g-text-2);
}

.agent-access-link--connected {
  color: var(--g-text-1);
}

.agent-access-warning,
.agent-access-error {
  color: var(--g-text-2);
}
</style>
