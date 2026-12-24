<template>
  <ol class="eternl-progress" :aria-label="t('reconnect.eternl')">
    <li
      v-for="(key, i) in PHASES"
      :key="key"
      class="t-body-sm"
      :class="{ complete: i < phase }"
      :aria-current="i === phase ? 'step' : undefined"
    >
      <span class="number g-num">
        <v-icon v-if="i < phase" size="14" aria-hidden="true">mdi-check</v-icon>
        <template v-else>{{ i + 1 }}</template>
      </span>
      {{ t('walletImport.eternlStep.' + key) }}
    </li>
  </ol>
</template>

<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';

/** `phase` is the step in progress; one past the last step means every step is finished. */
defineProps<{ phase: number }>();
const PHASES = ['backup', 'wallets', 'verify', 'import'] as const;
const { t } = useTranslation();
</script>

<style scoped lang="scss">
.eternl-progress {
  flex: 0 0 auto;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--g-s-2);
  margin: var(--g-s-2) 0 var(--g-s-3);
  padding: 0 var(--g-s-1);
  list-style: none;
}
li {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  padding-bottom: var(--g-s-3);
  font-weight: 500;
  color: var(--g-text-2);
}
li::after {
  position: absolute;
  content: '';
  inset: auto 0 0;
  height: 3px;
  border-radius: var(--g-r-pill);
  background: var(--g-hairline-2);
}
.number {
  display: grid;
  flex-shrink: 0;
  place-items: center;
  width: 21px;
  height: 21px;
  border: 1px solid var(--g-hairline-3);
  border-radius: var(--g-r-pill);
}
li[aria-current],
.complete .number {
  color: var(--g-accent);
}
li[aria-current] .number {
  background: var(--g-accent);
  color: var(--g-on-accent);
}
li[aria-current]::after,
li.complete::after {
  background: var(--g-grad-ui);
}
@media (max-width: 480px) {
  li {
    flex-direction: column;
    gap: var(--g-s-1);
    text-align: center;
    overflow-wrap: anywhere;
  }
}
</style>
