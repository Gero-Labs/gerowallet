<template>
  <ul class="rec-reasons">
    <li v-for="reason in reasons" :key="reason" class="t-body-sm rec-reasons__item">
      <v-icon size="16" color="var(--g-accent)" class="rec-reasons__check">mdi-check</v-icon>
      <span>{{ reason }}</span>
    </li>
  </ul>
</template>

<script setup lang="ts">
/** The plain reasons behind one of Gero's own suggestions (RecommendedNudge.vue). */
defineProps<{ reasons: string[] }>();
</script>

<style scoped>
.rec-reasons {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}

.rec-reasons__item {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-2);
  color: var(--g-text-2);
}

.rec-reasons__check {
  flex: none;
  margin-top: 2px;
}
</style>
