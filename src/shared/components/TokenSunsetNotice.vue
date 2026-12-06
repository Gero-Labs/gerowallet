<template>
  <!-- The issuer is winding this token down (issue 1780). The text is the server's notice; the
       link is its https URL (parseTokenSunset drops any other). Once buying is over, the second
       line says that selling still works, so a holder knows the way out. -->
  <GNote v-if="sunset" tone="warning" icon="mdi-alert-outline" role="status" class="token-sunset-notice">
    <span data-test="token-sunset-notice">{{ sunset.notice }}</span>
    <span v-if="woundDown" class="d-block mt-1" data-test="token-sunset-wound-down">
      {{ $t('tokenSunset.buyingEnded') }}
    </span>
    <!-- A line of its own: inline, the link ran into the notice's last word. -->
    <div v-if="sunset.url" class="mt-1">
      <a
        :href="sunset.url"
        target="_blank"
        rel="noopener noreferrer"
        class="token-sunset-notice__link"
        data-test="token-sunset-link"
      >{{ $t('common.learnMore') }}</a>
    </div>
    <slot />
  </GNote>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import GNote from '@/shared/components/GNote.vue';
import { isWoundDown, type TokenSunset } from '@/shared/utils/tokenSunset';

const props = defineProps<{ sunset?: TokenSunset | null }>();

const woundDown = computed(() => isWoundDown(props.sunset));
</script>

<style scoped lang="scss">
.token-sunset-notice__link {
  color: inherit;
  text-decoration: underline;
}
</style>
