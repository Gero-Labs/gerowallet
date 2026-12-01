<template>
  <!-- The vault's picture: the owner's own, the name's initials on a customized vault, or the
       shield of the default look. Decoration beside the name, so hidden from a screen reader. -->
  <span
    class="vault-avatar"
    :class="[`vault-avatar--${size}`, `vault-avatar--${tint}`]"
    aria-hidden="true"
    data-test="vault-avatar"
    :data-avatar="imageUrl || $slots['media'] ? 'picture' : fallback"
  >
    <slot name="media">
      <img v-if="imageUrl" class="vault-avatar__image" :src="imageUrl" alt="" draggable="false" />
      <span v-else-if="fallback === 'initials'" class="vault-avatar__initials">{{ initials }}</span>
      <v-icon v-else class="vault-avatar__shield" :size="SHIELD_SIZE[size]">mdi-shield-lock-outline</v-icon>
    </slot>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { bannerPresetOf, initialsOf, type VaultLook } from './lookRules';
import { useLookImageUrl } from './useLookImageUrl';
import './vaultLook.css';

defineOptions({ name: 'VaultLookAvatar' });

const props = withDefaults(defineProps<{
  look: VaultLook | undefined;
  /** The vault's name as stored. */
  name?: string;
  /** `xl` is the Vaults screen's card. */
  size?: 'sm' | 'md' | 'lg' | 'xl';
}>(), { name: undefined, size: 'md' });

/** The shield of the default look, in step with the circle. */
const SHIELD_SIZE = { sm: 20, md: 24, lg: 28, xl: 36 } as const;

const imageUrl = useLookImageUrl(() => props.look?.picture);
const initials = computed(() => initialsOf(props.name));
// Without a picture: a vault never customized keeps the shield; initials are a look.
const fallback = computed(() => (props.look && initials.value ? 'initials' : 'shield'));
const tint = computed(() => bannerPresetOf(props.look));
</script>

<style scoped>
.vault-avatar {
  flex: none;
  display: grid;
  place-items: center;
  overflow: hidden;
  border-radius: var(--g-r-pill);
  border: 2px solid var(--g-iso-edge);
  box-shadow: var(--g-shadow-menu);
  color: var(--g-text-1);
  font-weight: 600;
}
.vault-avatar--sm { width: 40px; height: 40px; font-size: 14px; }
.vault-avatar--md { width: 56px; height: 56px; font-size: 18px; }
.vault-avatar--lg { width: 64px; height: 64px; font-size: 20px; }
.vault-avatar--xl { width: 80px; height: 80px; font-size: 24px; }
.vault-avatar__image,
.vault-avatar :deep(canvas) {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.vault-avatar__shield {
  color: var(--g-accent);
}
</style>
