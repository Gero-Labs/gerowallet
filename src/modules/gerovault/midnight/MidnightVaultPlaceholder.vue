<template>
  <!-- A non-interactive state. Never imply that a preprod action is available. -->
  <section class="glass-liquid gvm-empty" data-test="gvm-placeholder" :aria-labelledby="headingId">
    <div class="gvm-empty__symbol" aria-hidden="true">
      <v-icon size="30">{{ icon }}</v-icon>
    </div>
    <h2 :id="headingId" class="t-heading">{{ title }}</h2>
    <p class="t-body">{{ $t('common.comingSoon') }}</p>
  </section>
</template>

<script setup lang="ts">
import { useId } from 'vue';

defineProps<{ icon: string; title: string }>();
const headingId = useId();
</script>

<style scoped>
.gvm-empty {
  display: grid;
  justify-items: center;
  align-content: center;
  gap: var(--g-s-2);
  min-block-size: 14rem;
  min-inline-size: 0;
  padding: var(--g-s-6) var(--g-s-4);
  text-align: center;
  overflow-wrap: anywhere;
}

.gvm-empty__symbol {
  display: grid;
  place-items: center;
  inline-size: 4rem;
  block-size: 4rem;
  margin-block-end: var(--g-s-2);
  border-radius: var(--g-r-pill);
  background: var(--g-pill-glass);
  box-shadow: var(--g-pill-glass-light);
  color: var(--g-accent);
}

.gvm-empty h2, .gvm-empty p {
  margin: 0;
  max-inline-size: 40ch;
  text-wrap: balance;
}

@media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
  .gvm-empty__symbol {
    background: var(--g-raised);
    box-shadow: none;
    border: 1px solid var(--g-hairline-3);
  }
}
</style>
