<template>
  <!-- The issuer is winding this token down (issue 1780), said beside the token's own button in
       the swap widget. A tooltip floats over the widget, so showing it never resizes the dialog
       around it. It is interactive, and it waits before closing, so the mouse can cross the gap
       from the token's button into it and reach its link and button. -->
  <v-tooltip
    v-if="sunset && activator"
    v-model="open"
    :activator="activator"
    location="bottom"
    interactive
    :open-delay="200"
    :close-delay="300"
    max-width="300"
    content-class="custom-tooltip token-sunset-tooltip"
  >
    <div role="status" class="token-sunset-tooltip__body" data-test="token-sunset-tooltip">
      <v-icon size="14" class="token-sunset-tooltip__icon" aria-hidden="true">mdi-alert-outline</v-icon>
      <div class="token-sunset-tooltip__text">
        <span class="d-block" data-test="token-sunset-notice">{{ sunset.notice }}</span>
        <span v-if="woundDown" class="d-block mt-1" data-test="token-sunset-wound-down">
          {{ $t('tokenSunset.buyingEnded') }}
        </span>
        <div v-if="sunset.url" class="mt-1">
          <!-- OX Agent: [javascript-xss-prevention] sunset.url comes only from parseTokenSunset, which keeps https links and drops javascript: and data: URLs; the notice renders as text -->
          <a
            :href="sunset.url"
            target="_blank"
            rel="noopener noreferrer"
            class="token-sunset-tooltip__link"
            data-test="token-sunset-link"
          >{{ $t('common.learnMore') }}</a>
        </div>
        <slot />
      </div>
    </div>
  </v-tooltip>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { isWoundDown, type TokenSunset } from '@/shared/utils/tokenSunset';

const props = defineProps<{ sunset?: TokenSunset | null; activator?: Element | null }>();
const open = defineModel<boolean>({ default: false });

const woundDown = computed(() => isWoundDown(props.sunset));
</script>

<style lang="scss">
/* Teleported with the tooltip, so not scoped. The warning glyph keeps it reading as a warning,
   as the notice it replaced did. */
.token-sunset-tooltip .token-sunset-tooltip__body {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-1);
}

.token-sunset-tooltip .token-sunset-tooltip__icon {
  flex: none;
  margin-top: 2px;
  color: var(--g-warning);
}

.token-sunset-tooltip .token-sunset-tooltip__text {
  flex: 1;
  min-width: 0;
}

.token-sunset-tooltip .token-sunset-tooltip__link {
  color: inherit;
  text-decoration: underline;
}
</style>
