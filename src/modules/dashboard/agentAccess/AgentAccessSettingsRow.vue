<template>
  <v-row v-if="visible" ref="root" no-gutters class="py-2">
    <v-col cols="9" class="text-left">
      <div class="agent-access-title">
        <h3 class="agent-access-heading">{{ t('settings.agentAccess.title') }}</h3>
        <span v-if="runs" class="t-caption">
          {{
            status.connected ? t('settings.agentAccess.statusConnected') : t('settings.agentAccess.statusNotConnected')
          }}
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
        :disabled="!!busy || !status || (!(flag && status.flag) && !status.enabled)"
        :label="t('settings.agentAccess.title')"
        class="agent-access-toggle"
        @update:model-value="toggle($event === true)"
      />
    </v-col>

    <v-col v-if="offText" cols="12" class="t-caption mt-2" role="status">{{ offText }}</v-col>
    <v-col v-if="offered" cols="12" class="d-flex align-center flex-wrap ga-2 mt-2">
      <span class="t-caption" v-if="status">{{ t('agentWallet.pairCount', { count: status.pairings.length }) }}</span>
      <v-spacer />
      <v-btn size="small" variant="outlined" color="var(--g-text-0)" @click="$emit('manage')">
        {{ t('agentWallet.manage') }}
      </v-btn>
    </v-col>
    <v-col v-if="unavailable || errorText" cols="12" role="alert" class="t-caption mt-2">
      {{ errorText || t('common.somethingWentWrong') }}
    </v-col>
    <!-- Never strand existing grants when the dashboard goes away. With the flag off or
         another chain open the owner can still inspect, narrow and remove old pairings. -->
    <v-col v-if="!offered && status" cols="12" class="agent-access-body">
      <div v-for="pairing in status.pairings" :key="pairing.id" class="glass-tier agent-access-card">
        <div class="agent-access-pairing-head">
          <div>
            <div class="t-body">{{ t('settings.agentAccess.pairingName', { id: pairing.id }) }}</div>
            <div class="t-caption">{{ walletLine(pairing) }}</div>
            <div class="t-caption">
              {{
                pairing.lastUsedAt
                  ? t('settings.agentAccess.lastUsed', { date: formatDate(pairing.lastUsedAt) })
                  : t('settings.agentAccess.notUsedYet')
              }}
            </div>
            <div
              v-if="runs"
              class="t-caption agent-access-link"
              :class="`agent-access-link--${pairing.link}`"
              role="status"
            >
              {{ linkText(pairing.link) }}
            </div>
          </div>
          <div class="agent-access-pairing-actions">
            <v-btn variant="text" size="small" @click="toggleActivity(pairing.id)">{{
              t('settings.agentAccess.activity')
            }}</v-btn>
            <v-btn
              variant="text"
              size="small"
              color="error"
              :disabled="!!busy"
              :loading="busy === `remove:${pairing.id}`"
              @click="remove(pairing.id)"
            >
              {{ t('common.remove') }}
            </v-btn>
          </div>
        </div>
        <AgentPermissions
          :pairing="pairing"
          :can-grant="false"
          :busy="!!busy"
          @change="(scope, on) => setScope(pairing, scope, on)"
        />
        <p v-if="runs" class="t-caption mb-0 mt-1">{{ t('settings.agentAccess.otherWalletHint') }}</p>
        <div v-if="openActivity === pairing.id" class="agent-access-activity">
          <p v-if="incomplete" class="t-caption mb-0" role="alert">{{ t('agentWallet.activityError') }}</p>
          <p v-else-if="!activity.length" class="t-caption mb-0">{{ t('settings.agentAccess.activityEmpty') }}</p>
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
    </v-col>
  </v-row>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import AgentPermissions from './AgentPermissions.vue';
import { useAgentAccess } from './useAgentAccess';

const props = defineProps<{ offer?: boolean }>();
defineEmits<{ manage: [] }>();
const { t } = useTranslation();
const {
  flag,
  status,
  runs,
  busy,
  offText,
  errorText,
  networkList,
  walletLine,
  linkText,
  formatDate,
  toggle,
  remove,
  setScope,
  refresh,
  unavailable,
  incomplete,
  entries,
  openActivity,
} = useAgentAccess();
const offered = computed(() => props.offer !== false && flag.value);
const visible = computed(() => offered.value || (status.value?.pairings.length ?? 0) > 0);
const activity = computed(() => entries.value[openActivity.value] ?? []);
function toggleActivity(id: string) {
  openActivity.value = openActivity.value === id ? null : id;
  void refresh();
}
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

.agent-access-link {
  color: var(--g-text-2);
}

.agent-access-link--connected {
  color: var(--g-text-1);
}
</style>
