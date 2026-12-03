<template>
  <BaseDialog
    :is-open="open"
    size="sm"
    :min-height="0"
    persistent
    :title="$t(TITLE_KEYS[prompt?.step ?? 'export'])"
    @close="close()"
  >
    <div class="keystone-prompt" data-test="keystone-prompt" aria-live="polite">
      <template v-if="prompt?.step === 'attest'">
        <p class="t-body-sm keystone-prompt__muted">{{ $t('gerovault.keystone.attest.body') }}</p>
        <dl class="keystone-prompt__facts">
          <dt class="t-label">{{ $t('gerovault.ledger.confirm.path') }}</dt>
          <dd class="g-mono t-body-sm" data-test="keystone-prompt-path">{{ prompt.path }}</dd>
          <dt class="t-label">{{ $t('gerovault.ledger.confirm.message') }}</dt>
          <dd class="g-mono t-body-sm keystone-prompt__digest" data-test="keystone-prompt-digest">{{ grouped(prompt.digest) }}</dd>
        </dl>
        <p class="t-caption keystone-prompt__muted">{{ $t('gerovault.keystone.attest.metadata') }}</p>
      </template>
      <template v-else-if="prompt?.step === 'sign' && prompt.sign">
        <p class="t-body-sm keystone-prompt__muted">{{ $t('gerovault.keystone.sign.body') }}</p>
        <DeviceTxPreview :preview="prompt.sign" />
        <p v-if="prompt.sign.more" class="t-caption keystone-prompt__muted" data-test="keystone-prompt-more">{{ $t('gerovault.ledger.sign.more') }}</p>
        <p class="t-caption keystone-prompt__muted" data-test="keystone-prompt-no-paths">{{ $t('gerovault.keystone.sign.noPaths') }}</p>
      </template>
      <p v-else class="t-body-sm keystone-prompt__muted">{{ $t('gerovault.keystone.export.body') }}</p>

      <!-- The request for the device, then the camera for its answer: one size, so the sheet keeps its height. -->
      <p class="t-caption keystone-prompt__muted" data-test="keystone-prompt-stage">
        {{ $t(reading ? 'gerovault.keystone.scan.read' : 'gerovault.keystone.scan.show') }}
      </p>
      <div class="keystone-prompt__qr">
        <AnimatedQRCode v-if="!reading && prompt" :type="prompt.request.type" :cbor="prompt.request.cbor" :size="QR_SIZE" data-test="keystone-prompt-request" />
        <QrViewfinder v-else-if="reading && prompt" :size="QR_SIZE">
          <AnimatedQRScanner purpose="sign" :ur-types="[...prompt.answerTypes]" width="100%" height="100%" data-test="keystone-prompt-scanner" @scan="onScan" />
        </QrViewfinder>
      </div>
      <p class="t-caption keystone-prompt__muted">{{ $t('gerovault.keystone.scan.firmware') }}</p>

      <div class="keystone-prompt__actions">
        <GButton tier="tertiary" data-test="keystone-prompt-back" @click="reading ? (reading = false) : close()">
          {{ reading ? $t('common.back') : $t('common.cancel') }}
        </GButton>
        <v-spacer />
        <GButton v-if="!reading" tier="primary" data-test="keystone-prompt-next" @click="reading = true">
          {{ $t('common.next') }}
        </GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import AnimatedQRCode from '@/shared/components/AnimatedQRCode.vue';
import AnimatedQRScanner from '@/shared/components/AnimatedQRScanner.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import QrViewfinder from '@/shared/components/QrViewfinder.vue';
import DeviceTxPreview from '@/modules/gerovault/ledger/DeviceTxPreview.vue';
import { answerKeystone, cancelKeystone, keystonePrompt, type KeystonePrompt, type ScannedUR } from './keystonePrompt';

/**
 * A vault request for the Keystone (GV-108): what it is for, what the device will show, the QR code
 * the device scans, then the camera for the device's answer. Hosted once by each vault screen.
 * Closing it refuses the request here; the answer is checked where it is used, never here.
 */
const QR_SIZE = 260;
const TITLE_KEYS: Readonly<Record<KeystonePrompt['step'], string>> = {
  export: 'gerovault.keystone.title.export',
  attest: 'gerovault.keystone.title.attest',
  sign: 'gerovault.keystone.title.sign',
};

const prompt = computed(() => keystonePrompt.current);
const open = computed(() => prompt.value !== null);
const reading = ref(false);

// Every request starts on its own QR code.
watch(() => prompt.value?.id, () => { reading.value = false; });

function close(): void {
  reading.value = false;
  cancelKeystone(prompt.value?.id);
}

function onScan(ur: ScannedUR): void {
  const id = prompt.value?.id;
  if (id !== undefined) answerKeystone(id, ur);
}

/** Hex in groups of four, as the eye compares it against the device's screen. */
const grouped = (hex: string | undefined): string => (hex ?? '').match(/.{1,4}/g)?.join(' ') ?? '';
</script>

<style scoped>
.keystone-prompt {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding-top: var(--g-s-2);
}
.keystone-prompt p {
  margin: 0;
}
.keystone-prompt__muted {
  color: var(--g-text-2);
}
.keystone-prompt__facts {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: var(--g-s-2) var(--g-s-3);
  margin: 0;
}
.keystone-prompt__facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.keystone-prompt__digest {
  /* Four groups to a line, as the Ledger sheet shows it. */
  max-width: 20ch;
}
.keystone-prompt__qr {
  display: flex;
  justify-content: center;
}
/* Back or Cancel on the left, Next on the right, as in the other Keystone screens. */
.keystone-prompt__actions {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  padding-top: var(--g-s-4);
  border-top: 1px solid var(--g-hairline-1);
}
</style>
