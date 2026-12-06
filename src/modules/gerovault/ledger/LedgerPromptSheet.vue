<template>
  <BaseDialog
    :is-open="open"
    size="sm"
    :min-height="0"
    persistent
    :title="$t(TITLE_KEYS[prompt?.step ?? 'export'])"
    @close="dismissed = prompt"
  >
    <div class="ledger-prompt" data-test="ledger-prompt" aria-live="polite">
      <p v-if="prompt?.progress" class="t-label ledger-prompt__muted" data-test="ledger-prompt-progress">
        {{ $t('gerovault.ledger.progress', { n: prompt.progress.n, total: prompt.progress.total }) }}
      </p>
      <template v-if="prompt?.step === 'attest'">
        <p class="t-body-sm">{{ $t(kindKey) }}</p>
        <p class="t-body-sm ledger-prompt__muted">{{ $t('gerovault.ledger.confirm.body') }}</p>
        <dl class="ledger-prompt__facts">
          <dt class="t-label">{{ $t('gerovault.ledger.confirm.path') }}</dt>
          <dd class="g-mono t-body-sm" data-test="ledger-prompt-path">{{ prompt.path }}</dd>
          <dt class="t-label">{{ $t('gerovault.ledger.confirm.message') }}</dt>
          <dd class="g-mono t-body-sm ledger-prompt__digest" data-test="ledger-prompt-digest">{{ grouped(prompt.digest) }}</dd>
        </dl>
      </template>
      <template v-else-if="prompt?.step === 'script'">
        <p class="t-body-sm ledger-prompt__muted">{{ $t('gerovault.ledger.check.body') }}</p>
        <dl class="ledger-prompt__facts">
          <dt class="t-label">{{ $t('gerovault.ledger.check.script') }}</dt>
          <dd class="t-body-sm" data-test="ledger-prompt-role">{{ $t(prompt.role === 'stake' ? 'gerovault.ledger.check.role.stake' : 'gerovault.ledger.check.role.payment') }}</dd>
          <dt class="t-label">{{ $t('gerovault.ledger.check.hash') }}</dt>
          <dd class="g-mono t-body-sm ledger-prompt__digest" data-test="ledger-prompt-hash">{{ grouped(prompt.hash) }}</dd>
        </dl>
      </template>
      <p v-else class="t-body-sm ledger-prompt__muted">{{ $t('gerovault.ledger.export.body') }}</p>
      <p class="t-caption ledger-prompt__muted">{{ $t('gerovault.ledger.minVersion') }}</p>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import { LEDGER_ATTEST_KIND_KEYS } from './messages';
import { ledgerPrompt, type LedgerPrompt } from './ledgerPrompt';

/**
 * What the Ledger is being asked while it waits for the owner (GV-105): the account keys, or an
 * attestation with the path and the 32-byte digest exactly as the device shows them, so the owner
 * can compare before approving there. Hosted once by each vault screen. Closing it only hides it:
 * the request is answered on the device.
 */
const dismissed = ref<LedgerPrompt | null>(null);
const prompt = computed(() => ledgerPrompt.current);
const open = computed(() => prompt.value !== null && prompt.value !== dismissed.value);
const kindKey = computed(() => LEDGER_ATTEST_KIND_KEYS[prompt.value?.kind ?? 'binding']);
const TITLE_KEYS: Readonly<Record<LedgerPrompt['step'], string>> = {
  export: 'gerovault.ledger.export.title',
  attest: 'gerovault.ledger.confirm.title',
  script: 'gerovault.ledger.check.title',
};
/** Hex in groups of four, as the eye compares it against the device's screen. */
const grouped = (hex: string | undefined): string => (hex ?? '').match(/.{1,4}/g)?.join(' ') ?? '';
</script>

<style scoped>
.ledger-prompt {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding-top: var(--g-s-2);
}
.ledger-prompt p {
  margin: 0;
}
.ledger-prompt__muted {
  color: var(--g-text-2);
}
.ledger-prompt__facts {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: var(--g-s-2) var(--g-s-3);
  margin: 0;
}
.ledger-prompt__facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.ledger-prompt__digest {
  /* Four groups to a line: the digest reads in four even rows, steady while the prompt is up. */
  max-width: 20ch;
}
</style>
