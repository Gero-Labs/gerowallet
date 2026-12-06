<template>
  <!-- The issuer is winding this token down (issue 1780), said beside the token's own button in
       the swap widget. A tooltip floats over the widget, so showing it never resizes the dialog
       around it. It is interactive, so its link and button can be reached with the mouse. -->
  <v-tooltip
    v-if="sunset && activator"
    v-model="open"
    :activator="activator"
    location="bottom"
    interactive
    :open-delay="200"
    max-width="300"
    content-class="custom-tooltip token-sunset-tooltip"
  >
    <div role="status" data-test="token-sunset-tooltip">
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
/* Teleported with the tooltip, so not scoped. */
.token-sunset-tooltip .token-sunset-tooltip__link {
  color: inherit;
  text-decoration: underline;
}
</style>
