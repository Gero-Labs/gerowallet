<template>
  <div class="gero-toast-host" aria-live="polite" aria-atomic="false">
    <div v-for="message in toastMessages" :key="message.id"
      class="gero-toast" :class="`gero-toast--${message.theme}`" role="status">
      <span>{{ message.text }}</span>
      <button v-if="message.action" type="button" class="gero-toast__action"
        @click="dismissToast(message.id); message.action.run()">
        {{ message.action.label }}
      </button>
      <v-btn icon variant="text" :size="24" class="gero-toast__close"
        :aria-label="$t('common.close')" @click="dismissToast(message.id)">
        <v-icon :size="16">mdi-close</v-icon>
      </v-btn>
    </div>
  </div>
</template>

<script setup lang="ts">
import { toastMessages, dismissToast } from '@/plugins/snackbar';
</script>

<style scoped>
.gero-toast-host {
  position: fixed;
  bottom: var(--g-s-4);
  right: var(--g-s-4);
  z-index: var(--g-z-toast);
  display: grid;
  gap: var(--g-s-2);
  max-width: min(480px, calc(100vw - 40px));
  pointer-events: none;
}
.gero-toast {
  position: relative;
  padding: var(--g-s-3) var(--g-s-4);
  padding-inline-end: calc(var(--g-s-4) + var(--g-s-6));
  font-size: 14px;
  line-height: 1.5;
  border: 1px solid var(--g-hairline-3);
  border-radius: var(--g-r-control);
  background: var(--g-overlay);
  color: var(--g-text-1);
  box-shadow: var(--g-shadow-menu);
  overflow-wrap: anywhere;
  pointer-events: auto;
}
.gero-toast__action {
  display: block;
  margin-top: var(--g-s-1);
  padding: var(--g-s-1) 0;
  /* Toasts render outside .v-application, where the wallet's button reset does not reach. */
  background: none;
  border: 0;
  color: var(--g-accent);
  font-weight: 600;
  text-align: start;
}
.gero-toast__action:hover { text-decoration: underline; }
.gero-toast__close {
  position: absolute;
  inset-inline-end: var(--g-s-3);
  top: 0;
  bottom: 0;
  margin-block: auto;
}
.gero-toast--error { border-color: rgb(var(--v-theme-error)); }
.gero-toast--success { border-color: rgb(var(--v-theme-success)); }
</style>
