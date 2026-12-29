<template>
  <div>
    <GButton tier="tertiary" compact data-test="earn-back" @click="emit('back')">
      <v-icon size="small" start aria-hidden="true">mdi-arrow-left</v-icon>
      {{ $t('earn.hub.back') }}
    </GButton>
  </div>
</template>

<script setup lang="ts">
import GButton from '@/shared/components/GButton/GButton.vue';

/** The way back to the Earn hub, on every page that opens from it. The host decides where that is. */
defineOptions({ name: 'EarnBackButton' });
const emit = defineEmits<{ back: [] }>();
</script>
