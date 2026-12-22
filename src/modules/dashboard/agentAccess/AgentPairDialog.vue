<template>
  <BaseDialog
    :is-open="true"
    :title="t('settings.agentAccess.pairTitle')"
    :subtitle="t('settings.agentAccess.pairSubtitle')"
    :width="520"
    :min-height="0"
    icon="mdi-robot-outline"
    @close="$emit('close')"
  >
    <v-card-text class="px-3 pt-4 pb-4">
      <p class="t-caption mb-2">{{ t('settings.agentAccess.pairingName', { id: pairingId }) }}</p>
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
            {{
              pairApp === 'claudeCode'
                ? t('settings.agentAccess.pairStepAdd')
                : t('settings.agentAccess.pairStepAddOther')
            }}
            <div class="agent-access-command g-mono">
              {{ pairApp === 'claudeCode' ? claudeCodeCommand : serverCommand }}
            </div>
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
      <v-btn class="geroButton" @click="$emit('close')">{{ t('common.done') }}</v-btn>
    </v-card-actions>
  </BaseDialog>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { AGENT_BRIDGE_GUIDE_URL, AGENT_BRIDGE_PACKAGE, AGENT_PAIRING_UNUSED_TTL_MS } from '@/chrome/agentBridge/config';

const props = defineProps<{ code: string; pairingId: string }>();
defineEmits<{ close: [] }>();
const { t } = useTranslation();
const copied = ref(false);
const pairApp = ref<PairApp>('claudeDesktop');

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

async function copyCode(): Promise<void> {
  if (!props.code) return;
  try {
    await navigator.clipboard.writeText(props.code);
    copied.value = true;
  } catch {
    copied.value = false;
  }
}
</script>

<style scoped lang="scss">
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
  background: var(--g-seg-track);
  color: var(--g-text-2);
  cursor: pointer;

  &[aria-pressed='true'] {
    @include g-glass-pill;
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

.agent-access-warning {
  color: var(--g-text-2);
}
</style>
