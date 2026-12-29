<template>
  <!-- What a CIP-30 signData request signs, and with which address. Shared by the side panel and
       the popup so neither can show less than the other. -->
  <div>
    <div v-if="addressLabel" class="sign-data-address mb-2">
      <div class="t-caption sign-data-muted">{{ $t('signTx.signingAddress') }}</div>
      <div class="t-caption g-mono sign-data-break" data-testid="sign-data-address">{{ addressLabel }}</div>
    </div>
    <p class="t-body mb-2">{{ $t('navigation.signData') }}</p>
    <div class="sign-data-box">
      <p v-if="review.malformed" class="t-caption sign-data-error mb-0">{{ $t('signTx.malformedSignData') }}</p>
      <template v-else>
        <p v-if="review.isHex" class="t-caption sign-data-warning mb-1" data-testid="sign-data-hex-note">
          {{ $t('signTx.signDataHex', { count: review.byteLength }, review.byteLength) }}
        </p>
        <p class="t-caption sign-data-break mb-0" :class="{ 'g-mono': review.isHex }" data-testid="sign-data-message">{{ review.text }}</p>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { reviewSignDataPayload, signDataAddressLabel } from '@/shared/utils/signDataReview';

const props = defineProps<{
  /** The exact payload handed to the signer. */
  payload: unknown;
  address?: unknown;
}>();
const review = computed(() => reviewSignDataPayload(props.payload));
const addressLabel = computed(() => signDataAddressLabel(props.address));
</script>

<style scoped>
.sign-data-box {
  padding: var(--g-s-3);
  background: var(--g-tint-03);
  border: 1px solid var(--g-tint-08);
  border-radius: var(--g-r-control);
  max-height: 40vh;
  overflow-y: auto;
  white-space: pre-line;
}
.sign-data-break { word-break: break-all; color: var(--g-text-1); }
.sign-data-muted { color: var(--g-text-3); }
.sign-data-warning { color: var(--g-warning); }
.sign-data-error { color: var(--g-error); }
</style>
