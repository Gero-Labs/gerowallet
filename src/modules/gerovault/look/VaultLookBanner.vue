<template>
  <!-- The vault's banner, behind whatever its parent holds: a preset, or the owner's own image.
       The parent is positioned and clips; this layer never takes a click. -->
  <span
    class="vault-banner"
    :class="`vault-banner--${shownPreset}`"
    aria-hidden="true"
    data-test="vault-banner"
    :data-banner="imageUrl || $slots['media'] ? 'image' : shownPreset"
  >
    <slot name="media">
      <img v-if="imageUrl" class="vault-banner__media" :src="imageUrl" alt="" draggable="false" />
    </slot>
    <span class="vault-banner__wash" :class="{ 'vault-banner__wash--image': imageUrl || $slots['media'] }"></span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { bannerImageOf, bannerPresetOf, type VaultLook } from './lookRules';
import { useLookImageUrl } from './useLookImageUrl';
import './vaultLook.css';

defineOptions({ name: 'VaultLookBanner' });

const props = defineProps<{ look: VaultLook | undefined }>();

const shownPreset = computed(() => bannerPresetOf(props.look));
const imageUrl = useLookImageUrl(() => bannerImageOf(props.look));
</script>
