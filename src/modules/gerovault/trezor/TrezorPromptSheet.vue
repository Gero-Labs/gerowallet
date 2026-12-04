<template>
  <BaseDialog
    :is-open="open"
    size="sm"
    :min-height="0"
    persistent
    :title="$t(TITLE_KEYS[prompt?.step ?? 'export'])"
    @close="dismissed = prompt"
  >
    <div class="trezor-prompt" data-test="trezor-prompt" aria-live="polite">
      <template v-if="prompt?.step === 'attest'">
        <p class="t-body-sm">{{ $t(kindKey) }}</p>
        <p class="t-body-sm trezor-prompt__muted">{{ $t('gerovault.trezor.confirm.body') }}</p>
        <dl class="trezor-prompt__facts">
          <dt class="t-label">{{ $t('gerovault.ledger.confirm.path') }}</dt>
          <dd class="g-mono t-body-sm" data-test="trezor-prompt-path">{{ prompt.path }}</dd>
          <dt class="t-label">{{ $t('gerovault.ledger.confirm.message') }}</dt>
          <dd class="g-mono t-body-sm trezor-prompt__digest" data-test="trezor-prompt-digest">{{ grouped(prompt.digest) }}</dd>
        </dl>
      </template>
      <template v-else-if="prompt?.step === 'sign' && prompt.sign">
        <p class="t-body-sm trezor-prompt__muted">{{ $t('gerovault.trezor.sign.body') }}</p>
        <DeviceTxPreview :preview="prompt.sign" />
        <dl class="trezor-prompt__facts">
          <dt class="t-label">{{ $t('gerovault.ledger.confirm.path') }}</dt>
          <dd class="g-mono t-body-sm" data-test="trezor-prompt-paths">
            <span v-for="path in prompt.sign.paths" :key="path.join('/')" class="trezor-prompt__path">{{ formatPath(path) }}</span>
          </dd>
        </dl>
        <p v-if="prompt.sign.withdrawals.length" class="t-caption trezor-prompt__muted" data-test="trezor-prompt-details">{{ $t('gerovault.trezor.sign.details') }}</p>
        <p v-if="prompt.sign.more" class="t-caption trezor-prompt__muted" data-test="trezor-prompt-more">{{ $t('gerovault.trezor.sign.more') }}</p>
        <p v-if="prompt.sign.validFrom" class="t-caption trezor-prompt__muted" data-test="trezor-prompt-valid-from">{{ $t('gerovault.trezor.sign.validFrom') }}</p>
      </template>
      <p v-else class="t-body-sm trezor-prompt__muted">{{ $t('gerovault.trezor.export.body') }}</p>
      <p class="t-caption trezor-prompt__muted">{{ $t('gerovault.trezor.minVersion') }}</p>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import DeviceTxPreview from '@/modules/gerovault/ledger/DeviceTxPreview.vue';
import { TREZOR_ATTEST_KIND_KEYS } from './messages';
import { trezorPrompt, type TrezorPrompt } from './trezorPrompt';

/**
 * What the Trezor is being asked while it waits for the owner (GV-107): the account keys, an
 * attestation with the path and the 32-byte digest exactly as the device shows them, or a vault
 * transaction with what the device lists. Hosted once by each vault screen. Closing it only hides
 * it: the request is answered on the device or in Trezor Suite.
 */
const dismissed = ref<TrezorPrompt | null>(null);
const prompt = computed(() => trezorPrompt.current);
const open = computed(() => prompt.value !== null && prompt.value !== dismissed.value);
const kindKey = computed(() => TREZOR_ATTEST_KIND_KEYS[prompt.value?.kind ?? 'binding']);
const TITLE_KEYS: Readonly<Record<TrezorPrompt['step'], string>> = {
  export: 'gerovault.trezor.export.title',
  attest: 'gerovault.trezor.confirm.title',
  sign: 'gerovault.trezor.sign.title',
};
const HARDENED = 0x80000000;
/** `m/1854'/1815'/0'/0/3` from BIP32 numbers, as the device shows each key it signs with. */
const formatPath = (path: readonly number[]): string => ['m', ...path.map(n => (n >= HARDENED ? `${n - HARDENED}'` : String(n)))].join('/');
/** Hex in groups of four, as the eye compares it against the device's screen. */
const grouped = (hex: string | undefined): string => (hex ?? '').match(/.{1,4}/g)?.join(' ') ?? '';
</script>

<style scoped>
.trezor-prompt {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding-top: var(--g-s-2);
}
.trezor-prompt p {
  margin: 0;
}
.trezor-prompt__muted {
  color: var(--g-text-2);
}
.trezor-prompt__path {
  display: block;
}
.trezor-prompt__facts {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: var(--g-s-2) var(--g-s-3);
  margin: 0;
}
.trezor-prompt__facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.trezor-prompt__digest {
  /* Four groups to a line: the digest reads in four even rows, steady while the prompt is up. */
  max-width: 20ch;
}
</style>
