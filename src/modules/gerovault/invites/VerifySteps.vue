<template>
  <ol class="verify-steps t-body-sm" data-test="verify-steps">
    <li v-for="(key, i) in keys" :key="key">
      <span class="verify-steps__n t-caption" aria-hidden="true">{{ i + 1 }}</span>
      <span>{{ $t(key, { name: peerName }) }}</span>
    </li>
  </ol>
</template>

<script setup lang="ts">
/**
 * The three steps of the call check, the same shape on both sides: call where you know the voice,
 * read in turns (the initiator reads groups 1 to 4, the cosigner 5 to 8), tick what matches.
 */
import { computed } from 'vue';
import { displayLabel } from '@/shared/gerovault';

const props = defineProps<{ role: 'initiator' | 'cosigner'; peer?: string }>();

const keys = computed(() => (props.role === 'initiator'
  ? ['gerovault.create.verify.step1', 'gerovault.create.verify.step2', 'gerovault.create.verify.step3']
  : ['gerovault.invite.verify.step1', 'gerovault.invite.verify.step2', 'gerovault.invite.verify.step3']));
const peerName = computed(() => (props.peer ? displayLabel(props.peer) : ''));
</script>

<style scoped>
.verify-steps {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
  padding: 0;
  list-style: none;
  color: var(--g-text-1);
}
.verify-steps li {
  display: flex;
  align-items: baseline;
  gap: var(--g-s-3);
}
.verify-steps__n {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 1px solid var(--g-accent);
  border-radius: var(--g-r-pill);
  color: var(--g-text-1);
}
</style>
