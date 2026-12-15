<template>
  <BaseDialog :is-open="isOpen" size="sm" :min-height="0" :persistent="busy" :title="$t('gerovault.invite.link.action')" @close="emit('close')">
    <!-- One size whatever it shows (the field, a problem), and the action always at the foot. -->
    <div class="link-device" data-test="link-device">
      <p class="t-body-sm gvc-muted">{{ $t('gerovault.detail.link.text') }}</p>
      <v-text-field
        v-if="keySource === 'password'"
        v-model="password"
        type="password"
        autocomplete="current-password"
        :label="$t('wallet.spendingPassword')"
        density="compact"
        variant="outlined"
        hide-details="auto"
        :disabled="busy"
        data-test="link-device-password"
        @keyup.enter="submit()"
      />
      <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="link-device-problem">{{ $t(problem) }}</GNote>
      <div class="link-device__actions">
        <GButton tier="primary" :loading="busy" :disabled="keySource === null || (keySource === 'password' && !password)" data-test="link-device-submit" @click="submit()">
          {{ $t('gerovault.invite.link.action') }}
        </GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import type { KeySource } from '@/modules/gerovault/create/eligibility';
import { inviteErrorCode } from '@/modules/gerovault/invites/inviteClient';
import { inviteProblemKey } from '@/modules/gerovault/invites/messages';

/**
 * The way back for a vault this wallet started whose key closed (a worker restart) before this
 * device's own binding was made: the one approval the Create page asks for, from the vault's own
 * screen. The password goes to `link` and nowhere else.
 */
const props = defineProps<{
  isOpen: boolean;
  keySource: KeySource | null;
  /** Opens the vault key and links this device; throws an `InviteClientError`. */
  link: (password: string) => Promise<void>;
}>();
const emit = defineEmits<{ (e: 'close'): void }>();

const password = ref('');
const busy = ref(false);
const problem = ref<string | null>(null);

async function submit(): Promise<void> {
  if (busy.value || props.keySource === null) return;
  busy.value = true;
  problem.value = null;
  const typed = password.value;
  password.value = '';
  try {
    await props.link(typed);
  } catch (error) {
    problem.value = inviteProblemKey(inviteErrorCode(error));
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.link-device {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  /* The tallest state (field and a two-line problem): nothing moves when a problem shows. */
  min-height: 240px;
  padding-top: var(--g-s-2);
}
.link-device p {
  margin: 0;
}
.link-device__actions {
  display: flex;
  justify-content: flex-end;
  margin-top: auto;
}
</style>
