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
      <!-- Each thing to copy carries its own control: one button at the bottom did not say what it had copied. -->
      <div class="agent-access-code g-mono">
        <span class="agent-access-copy-text">{{ code }}</span>
        <CopyButton small class="agent-access-copy" :value="code" :label="t('settings.agentAccess.copyCode')" data-test="agent-copy-code" />
      </div>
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
      <!-- What the owner's phone will call this app when it asks for a payment. Suggested from the
           app picked above; theirs to change. Always in the same place, so the dialog keeps its size. -->
      <v-text-field
        v-if="naming"
        v-model="name"
        class="mt-4"
        :label="t('common.name')"
        :hint="t('agentWallet.appNameHelp')"
        persistent-hint
        :maxlength="AGENT_PAIRING_NAME_MAX"
        autocomplete="off"
        variant="outlined"
        density="comfortable"
        data-test="agent-app-name"
        @update:model-value="edited = true"
      />
      <ol class="t-body-sm agent-access-steps mt-3 mb-0">
        <template v-if="pairApp === 'claudeDesktop'">
          <li>{{ t('settings.agentAccess.pairDesktopInstall') }}</li>
          <li>{{ t('settings.agentAccess.pairStepPaste') }}</li>
        </template>
        <template v-else>
          <li>
            {{ t('settings.agentAccess.pairStepRun') }}
            <div class="agent-access-command g-mono">
              <span class="agent-access-copy-text">{{ pairCommand }}</span>
              <CopyButton small class="agent-access-copy" :value="pairCommand" :label="t('midnight.proofServerRestart.copyCommand')" data-test="agent-copy-pair" />
            </div>
          </li>
          <li>
            {{
              pairApp === 'claudeCode'
                ? t('settings.agentAccess.pairStepAdd')
                : t('settings.agentAccess.pairStepAddOther')
            }}
            <div class="agent-access-command g-mono">
              <span class="agent-access-copy-text">{{ addCommand }}</span>
              <CopyButton small class="agent-access-copy" :value="addCommand" :label="t('midnight.proofServerRestart.copyCommand')" data-test="agent-copy-add" />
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
      <v-spacer />
      <v-btn class="geroButton" @click="done">{{ t('common.done') }}</v-btn>
    </v-card-actions>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { AGENT_BRIDGE_GUIDE_URL, AGENT_BRIDGE_PACKAGE, AGENT_PAIRING_NAME_MAX, AGENT_PAIRING_UNUSED_TTL_MS } from '@/chrome/agentBridge/config';

const props = defineProps<{
  code: string;
  pairingId: string;
  /** The approval route is on: the app can be given a name here. */
  naming?: boolean;
}>();
/** `name`: what the owner left in the name field when they pressed Done; absent for any other way out. */
const emit = defineEmits<{ close: [name?: string] }>();
const { t } = useTranslation();
const pairApp = ref<PairApp>('claudeDesktop');

/** The apps the pairing steps are written for. Product names are not translated. */
type PairApp = 'claudeDesktop' | 'claudeCode' | 'other';
const PAIR_APPS: readonly { id: PairApp; name?: string }[] = [
  { id: 'claudeDesktop', name: 'Claude Desktop' },
  { id: 'claudeCode', name: 'Claude Code' },
  { id: 'other' },
];
// The name follows the picked app until the owner types their own. "Other" suggests none.
const suggested = (app: PairApp) => PAIR_APPS.find(entry => entry.id === app)?.name ?? '';
const name = ref(suggested(pairApp.value));
const edited = ref(false);
watch(pairApp, (app) => {
  if (!edited.value) name.value = suggested(app);
});
/** Done keeps the name in the field. Closing any other way names nothing. */
function done() {
  emit('close', props.naming ? name.value.trim() : undefined);
}
const PAIR_MINUTES = AGENT_PAIRING_UNUSED_TTL_MS / 60_000;
const serverCommand = `npx -y ${AGENT_BRIDGE_PACKAGE}`;
const pairCommand = `${serverCommand} pair`;
// On Windows an MCP client cannot start npx directly: it goes through cmd.
const onWindows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
const claudeCodeCommand = `claude mcp add gero -- ${onWindows ? 'cmd /c ' : ''}${serverCommand}`;
/** The second step's command: Claude Code has its own, every other app takes the bare server command. */
const addCommand = computed(() => (pairApp.value === 'claudeCode' ? claudeCodeCommand : serverCommand));
</script>

<style scoped lang="scss">
.agent-access-code {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
  background: var(--g-raised); // solid: a code to read and copy, like a QR box
  border: 1px solid var(--g-hairline-2);
}

// The text of a box: it takes the room, wraps anywhere, and one click selects it whole (the copy
// control beside it stays out of that selection).
.agent-access-copy-text {
  flex: 1;
  min-width: 0;
  word-break: break-all;
  user-select: all;
}

// Pulled into the box's padding, so a box with a control is as tall as one line of its text and
// the dialog keeps its height.
.agent-access-copy {
  flex: none;
  margin-block: calc(var(--g-s-1) * -1);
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
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  margin-top: var(--g-s-1);
  padding: var(--g-s-2) var(--g-s-3);
  border-radius: var(--g-r-control);
  background: var(--g-raised); // solid: a command to read and copy, like the code above
  border: 1px solid var(--g-hairline-2);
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
