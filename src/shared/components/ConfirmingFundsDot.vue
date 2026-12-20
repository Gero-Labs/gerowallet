<template>
  <!-- Funds in the balance whose check against the chain is still running (utxoProofGate.ts,
       issue 1515). They are shown and spendable, so the sign is a dot and nothing more: on the
       dashboard it sits on the network status icon, whose tooltip has the words (ContentLayout);
       Mini Gero has no such tooltip, so there the dot explains itself (`explains`): one short
       line beside it, so the tooltip never covers the balance it is about. Never a
       banner, a chip or a line of the page: the first version took the funds out of the balance
       and the token table and put a banner above them, which read as funds gone missing. -->
  <span v-if="active" class="confirming-funds" :data-test="overdue ? 'confirming-dot-overdue' : 'confirming-dot'">
    <v-tooltip v-if="explains" location="start" content-class="custom-tooltip">
      <template v-slot:activator="{ props: activatorProps }">
        <!-- Focusable, so keyboard and touch users can open it. -->
        <span v-bind="activatorProps" class="confirming-funds__target" tabindex="0" role="img" :aria-label="hint">
          <span class="confirming-funds__dot" :class="{ 'confirming-funds__dot--overdue': overdue }" aria-hidden="true" />
        </span>
      </template>
      <span data-test="confirming-dot-label">{{ label }}</span>
    </v-tooltip>
    <span v-else class="confirming-funds__dot" :class="{ 'confirming-funds__dot--overdue': overdue }" aria-hidden="true" />
  </span>
</template>

<script setup lang="ts">
import { useConfirmingFunds } from '@/shared/composables/useConfirmingFunds';

defineProps<{
  /** Carries its own tooltip: for a place with no status tooltip beside it. */
  explains?: boolean;
}>();

const { active, overdue, label, hint } = useConfirmingFunds();
</script>

<style scoped lang="scss">
.confirming-funds {
  display: inline-flex;
}

// A pointer and focus target around a dot too small to aim at.
.confirming-funds__target {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: var(--g-r-pill);
  cursor: help;
}

// Neutral: nothing here should read as a warning.
.confirming-funds__dot {
  width: 6px;
  height: 6px;
  border-radius: var(--g-r-pill);
  background: var(--g-text-1);
}

// Unanswered for long: the warning tone, still a dot.
.confirming-funds__dot--overdue {
  background: var(--g-warning);
}
</style>
