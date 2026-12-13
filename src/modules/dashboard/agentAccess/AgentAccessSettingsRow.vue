<template>
  <v-row v-if="visible" no-gutters class="py-2">
    <v-col cols="9" class="text-left">
      <div class="agent-access-title">
        <h3 class="agent-access-heading">{{ t('settings.agentAccess.title') }}</h3>
        <span v-if="status?.enabled" class="t-caption">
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
        :disabled="busy !== null || !status"
        :label="t('settings.agentAccess.title')"
        class="agent-access-toggle"
        @update:model-value="toggle($event === true)"
      />
    </v-col>

    <v-col v-if="status?.enabled" cols="12" class="agent-access-body">
      <div v-if="!status.permission" class="glass-tier agent-access-card">
        <p class="t-body-sm mb-2">{{ t('settings.agentAccess.permissionHelper') }}</p>
        <v-btn variant="outlined" color="var(--g-text-0)" :loading="busy === 'allow'" @click="allowApps()">
          {{ t('settings.agentAccess.allowApps') }}
        </v-btn>
      </div>

      <div v-for="pairing in status.pairings" :key="pairing.id" class="glass-tier agent-access-card">
        <div class="agent-access-pairing-head">
          <div>
            <div class="t-body">{{ t('settings.agentAccess.pairingName', { id: pairing.id }) }}</div>
            <div class="t-caption">
              {{ pairing.lastUsedAt ? t('settings.agentAccess.lastUsed', { date: formatDate(pairing.lastUsedAt) }) : t('settings.agentAccess.notUsedYet') }}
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
            :disabled="busy !== null"
            density="compact"
            hide-details
            @update:model-value="setScope(pairing.id, scope, $event === true)"
          />
        </div>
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

      <v-btn variant="outlined" color="var(--g-text-0)" :loading="busy === 'pair'" :disabled="busy !== null" @click="pair()">
        <v-icon start>mdi-link-plus</v-icon>
        {{ t('settings.agentAccess.pair') }}
      </v-btn>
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
        <p class="t-body-sm mt-3 mb-2">{{ t('settings.agentAccess.pairStep') }}</p>
        <div class="agent-access-command g-mono">gero-agent pair</div>
        <p class="t-caption agent-access-warning mt-3 mb-0">{{ t('settings.agentAccess.pairWarning') }}</p>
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
import { computed, onMounted, ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import type { ActivityEntry } from '@/chrome/agentBridge/activity';
import { AGENT_MAX_PAIRINGS } from '@/chrome/agentBridge/config';
import type { AgentScopes } from '@/chrome/agentBridge/pairings';
import { AgentAccessError, type AgentAccessStatus, createAgentAccessClient } from './agentAccessClient';

const SCOPE_KEYS: readonly (keyof AgentScopes)[] = ['balance', 'tokens', 'history', 'address', 'staking', 'unlock'];
const NATIVE_MESSAGING: chrome.permissions.Permissions = { permissions: ['nativeMessaging'] };

const { t } = useTranslation();
const client = createAgentAccessClient();

const status = ref<AgentAccessStatus | null>(null);
const busy = ref<string | null>(null);
const errorCode = ref<string | null>(null);
const code = ref<string | null>(null);
const copied = ref(false);
const openActivity = ref<string | null>(null);
const activity = ref<ActivityEntry[]>([]);

// Flag on, or pairings already made: the person can always see and remove what reads their wallet.
const visible = computed(() => featureFlagsStore.isAgentAccessEnabled() || (status.value?.pairings.length ?? 0) > 0);
const networkList = computed(() => (status.value?.networks ?? []).join(', '));

const errorText = computed(() => {
  switch (errorCode.value) {
    case null: return '';
    case 'TOO_MANY': return t('settings.agentAccess.errors.tooMany', { count: AGENT_MAX_PAIRINGS });
    case 'NO_WALLET': return t('settings.agentAccess.errors.noWallet');
    default: return t('common.somethingWentWrong');
  }
});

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
    // Turning it on asks for the permission in the same click, the browser's first call in it
    // (the browser asks only in answer to the person). Declined: access is still on and the
    // Allow card below asks again.
    if (on && status.value?.permission === false) await chrome.permissions.request(NATIVE_MESSAGING);
    await client.setEnabled(on);
    await refresh();
  });
}

function allowApps(): Promise<void> {
  return run('allow', async () => {
    // Must run in the click: the browser asks only in answer to the person.
    await chrome.permissions.request(NATIVE_MESSAGING);
    await client.setEnabled(true);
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

onMounted(refresh);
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

.agent-access-code,
.agent-access-command {
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
  background: var(--g-raised); // solid: a code to read and copy, like a QR box
  border: 1px solid var(--g-hairline-2);
  word-break: break-all;
  user-select: all;
}

.agent-access-warning,
.agent-access-error {
  color: var(--g-text-2);
}
</style>
