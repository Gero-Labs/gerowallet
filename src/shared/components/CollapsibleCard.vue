<template>
  <!-- A card whose body folds away: the title is the button (aria-expanded), and a one-line summary
       says what is inside while it is folded. -->
  <section class="glass-panel collapsible-card" :aria-labelledby="titleId" :data-open="open ? 'true' : 'false'">
    <h2 :id="titleId" class="collapsible-card__heading">
      <button
        type="button"
        class="collapsible-card__toggle"
        :aria-expanded="open ? 'true' : 'false'"
        :aria-controls="bodyId"
        data-test="collapsible-toggle"
        @click="toggle()"
      >
        <span class="collapsible-card__titles">
          <span class="t-heading">{{ title }}</span>
          <span v-if="summary && !open" class="t-body-sm collapsible-card__summary" data-test="collapsible-summary">{{ summary }}</span>
        </span>
        <v-icon class="collapsible-card__chevron" :class="{ 'collapsible-card__chevron--open': open }" aria-hidden="true">mdi-chevron-down</v-icon>
      </button>
    </h2>
    <div v-show="open" :id="bodyId" class="collapsible-card__body" data-test="collapsible-body">
      <slot />
    </div>
  </section>
</template>

<script setup lang="ts">
/**
 * A folding card. `storageKey` remembers the choice on this device (localStorage, best effort: it
 * holds only open or closed). Without a remembered choice, `defaultOpen` decides.
 */
import { ref, useId, watch } from 'vue';

defineOptions({ name: 'CollapsibleCard' });

const props = withDefaults(defineProps<{
  title: string;
  /** What the card holds, shown while it is folded. */
  summary?: string;
  defaultOpen?: boolean;
  /** Remembers open or closed on this device under this key. */
  storageKey?: string;
}>(), { summary: '', defaultOpen: false, storageKey: undefined });

function remembered(): boolean | undefined {
  if (!props.storageKey) return undefined;
  try {
    const value = localStorage.getItem(props.storageKey);
    return value === '1' ? true : value === '0' ? false : undefined;
  } catch {
    return undefined;
  }
}

const open = ref(remembered() ?? props.defaultOpen);
// A default that changes later (the data it depends on arrived) applies while nothing was chosen.
watch(() => props.defaultOpen, next => { if (remembered() === undefined) open.value = next; });

function toggle(): void {
  open.value = !open.value;
  if (!props.storageKey) return;
  try {
    localStorage.setItem(props.storageKey, open.value ? '1' : '0');
  } catch {
    // Not remembered: the card still folds.
  }
}

const base = `collapsible-${useId()}`;
const titleId = `${base}-title`;
const bodyId = `${base}-body`;
</script>

<style scoped>
.collapsible-card {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
}
.collapsible-card__heading {
  margin: 0;
}
.collapsible-card__toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
  width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: var(--g-text-1);
  text-align: left;
  cursor: pointer;
}
.collapsible-card__titles {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
.collapsible-card__summary {
  color: var(--g-text-2);
}
.collapsible-card__chevron {
  flex: none;
  color: var(--g-text-2);
  transition: transform var(--g-dur-fast) ease;
}
.collapsible-card__chevron--open {
  transform: rotate(180deg);
}
.collapsible-card__body {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
</style>
