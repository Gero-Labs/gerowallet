<template>
  <section class="glass-panel gvc-card" :aria-labelledby="titleId">
    <h2 :id="titleId" class="t-heading gvc-card__title">{{ $t('gerovault.create.template.title') }}</h2>

    <!-- Invitations went out with these terms: they show fixed, with the one way to change them. -->
    <GNote v-if="termsLocked" icon="mdi-lock-outline" role="status" data-test="create-terms-locked">
      <p class="t-body-sm">{{ $t(confirmingChange ? 'gerovault.create.template.changeConfirm' : 'gerovault.create.template.locked') }}</p>
      <div class="create-template__locked-actions">
        <template v-if="confirmingChange">
          <GButton compact tier="destructive" :loading="changing" data-test="create-terms-cancel-setup" @click="changeTerms()">
            {{ $t('gerovault.invite.setup.cancel') }}
          </GButton>
          <GButton compact tier="tertiary" :disabled="changing" data-test="create-terms-keep" @click="confirmingChange = false">
            {{ $t('gerovault.create.template.keepTerms') }}
          </GButton>
        </template>
        <GButton v-else compact tier="tertiary" data-test="create-terms-change" @click="confirmingChange = true">
          {{ $t('gerovault.create.template.changeTerms') }}
        </GButton>
      </div>
    </GNote>

    <v-text-field
      v-model="template.name"
      :label="$t('gerovault.create.template.name')"
      :hint="$t('gerovault.create.template.nameHint')"
      persistent-hint
      density="compact"
      variant="outlined"
      maxlength="64"
      :readonly="termsLocked"
      :error-messages="templateIssue === 'INVALID_NAME' ? [$t(TEMPLATE_PROBLEM_KEYS.INVALID_NAME)] : []"
      data-test="create-name"
    />

    <div class="create-template__kind">
      <v-icon size="small" color="primary" aria-hidden="true">mdi-shield-check-outline</v-icon>
      <div>
        <div class="t-label">{{ $t('gerovault.create.template.standard') }}</div>
        <p class="t-body-sm gvc-muted">
          {{ $t('gerovault.create.template.standardText', { threshold: template.threshold, owners: template.owners }) }}
        </p>
      </div>
    </div>

    <CountStepper
      :label="$t('gerovault.create.template.owners')"
      :info="$t('gerovault.create.template.ownersInfo')"
      :value="template.owners"
      :min="MIN_OWNERS"
      :max="MAX_OWNERS"
      :decrease-label="$t('gerovault.create.template.removeOwner')"
      :increase-label="$t('gerovault.create.template.addOwner')"
      :disabled="termsLocked"
      data-test="create-owners"
      @update="setOwners"
    />
    <CountStepper
      :label="$t('gerovault.create.template.threshold')"
      :info="$t('gerovault.create.template.thresholdInfo')"
      :value="template.threshold"
      :min="MIN_THRESHOLD"
      :max="template.owners"
      :display="`${template.threshold} / ${template.owners}`"
      :decrease-label="$t('gerovault.create.template.lowerThreshold')"
      :increase-label="$t('gerovault.create.template.raiseThreshold')"
      :disabled="termsLocked"
      data-test="create-threshold"
      @update="setThreshold"
    />

    <!-- The dated backup path (GV-69), chosen here: it decides how the keys are gathered. -->
    <fieldset class="create-template__backup" data-test="create-backup-choice">
      <legend class="t-label">{{ $t('gerovault.create.backup.choice') }}</legend>
      <v-radio-group
        :model-value="flow.backup.enabled ? 'dated' : 'none'"
        :disabled="flow.backupLocked.value"
        density="compact"
        hide-details
        @update:model-value="flow.setBackupEnabled($event === 'dated')"
      >
        <v-radio value="none" data-test="create-backup-none">
          <template #label>
            <span class="create-template__option">
              <span class="t-body-sm">{{ $t('gerovault.create.backup.none') }}</span>
              <span class="t-caption gvc-muted">{{ $t('gerovault.create.backup.noneText') }}</span>
            </span>
          </template>
        </v-radio>
        <v-radio value="dated" data-test="create-backup-dated">
          <template #label>
            <span class="create-template__option">
              <span class="t-body-sm">{{ $t('gerovault.create.backup.dated') }}</span>
              <span class="t-caption gvc-muted">{{ $t('gerovault.create.backup.datedText') }}</span>
            </span>
          </template>
        </v-radio>
      </v-radio-group>
      <GNote v-if="flow.backup.enabled" icon="mdi-content-paste" role="status" data-test="create-backup-paste">
        {{ $t('gerovault.create.backup.pasteOnly') }}
      </GNote>
      <p v-if="flow.backupLocked.value" class="t-caption gvc-faint" data-test="create-backup-locked">{{ $t('gerovault.create.backup.locked') }}</p>
    </fieldset>

    <template v-if="warnings.length > 0">
      <GNote icon="mdi-alert-outline" role="status">{{ $t('gerovault.create.template.allOwnersWarning') }}</GNote>
      <v-checkbox
        v-model="template.acknowledged"
        :label="$t('gerovault.create.template.acknowledge')"
        density="compact"
        hide-details
        data-test="create-acknowledge"
      />
    </template>
    <p v-if="shownIssue" class="t-caption gvc-error" role="alert">{{ $t(TEMPLATE_PROBLEM_KEYS[shownIssue]) }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { MAX_OWNERS, MIN_OWNERS, MIN_THRESHOLD } from '@/shared/gerovault';
import CountStepper from './CountStepper.vue';
import { TEMPLATE_PROBLEM_KEYS } from './messages';
import type { CreateVaultFlow } from './useCreateVault';

const props = defineProps<{ flow: CreateVaultFlow }>();
const { template, templateIssue, warnings, setOwners, setThreshold, termsLocked } = props.flow;

// "Change terms" asks once before the setup ends: its invitations and links stop working.
const confirmingChange = ref(false);
const changing = ref(false);
async function changeTerms(): Promise<void> {
  changing.value = true;
  try {
    if (await props.flow.restartWithNewTerms()) confirmingChange.value = false;
  } finally {
    changing.value = false;
  }
}

// The name's problem sits under its field and the acknowledgement is the checkbox itself.
const shownIssue = computed(() => (templateIssue.value === 'INVALID_NAME' || templateIssue.value === 'NOT_ACKNOWLEDGED' ? undefined : templateIssue.value));

const titleId = `create-template-${useId()}`;
</script>

<style scoped>
.create-template__locked-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  margin-top: var(--g-s-2);
}
.g-note p {
  margin: 0;
}
.create-template__kind {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-3);
}
.create-template__kind p {
  margin: 0;
}
.create-template__backup {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
  padding: 0;
  border: 0;
}
.create-template__option {
  display: flex;
  flex-direction: column;
}
</style>
