<template>
  <!-- The ownership check told as eight pictures, one sentence each. Nothing moves on its own:
       the reader steps with Back and Next. The step being read shares one cell with an invisible
       copy of every step, so the panel keeps one height from the first step to the last, in
       every language. Beside the dialog it is a column in the drawer, which the dialog asks for
       in its large size so the details of each picture can be seen, and as tall as the dialog:
       the buttons sit at the bottom and the spare room is above them (a picture cut to fill it
       would lose the figures at its edges). Where the window has no room beside the dialog it
       opens in place as a short row, so the dialog's own buttons stay in view. -->
  <section class="eli5" :class="{ 'eli5--inline glass-tier': inline }" :aria-label="t('settings.ownership.eli5.title')">
    <header class="eli5__head">
      <span class="t-caption g-num">{{ t('gerovault.changeOwners.stepOf', { n: step + 1, of: STEPS.length }) }}</span>
      <v-btn icon variant="text" size="x-small" class="eli5__close" :aria-label="t('common.close')" @click="emit('close')">
        <v-icon size="16" aria-hidden="true">mdi-window-close</v-icon>
      </v-btn>
    </header>

    <div class="eli5__body">
      <div class="eli5__art" aria-hidden="true">
        <img
          v-for="(src, index) in STEPS"
          :key="src"
          :src="src"
          alt=""
          width="864"
          height="576"
          decoding="async"
          class="eli5__frame"
          :class="{ 'eli5__frame--on': index === step }"
        >
      </div>

      <div class="eli5__stack">
        <!-- Sizers only: never shown and never read. -->
        <div v-for="n in STEPS.length" :key="n" class="eli5__step eli5__sizer" aria-hidden="true">
          <h3 class="t-body-lg eli5__title">{{ t('settings.ownership.eli5.s' + n + '.title') }}</h3>
          <p class="t-body-sm eli5__text">{{ t('settings.ownership.eli5.s' + n + '.text') }}</p>
        </div>
        <!-- The step being read is one element whose text changes, which a screen reader
             announces; a hidden sibling turning visible is announced by some and not others. -->
        <div class="eli5__step eli5__current" aria-live="polite" aria-atomic="true">
          <h3 class="t-body-lg eli5__title">{{ t('settings.ownership.eli5.s' + (step + 1) + '.title') }}</h3>
          <p class="t-body-sm eli5__text">{{ t('settings.ownership.eli5.s' + (step + 1) + '.text') }}</p>
        </div>
      </div>
    </div>

    <div class="eli5__actions">
      <GButton compact tier="secondary" class="eli5__back" :disabled="step === 0" @click="step -= 1">
        {{ t('common.back') }}
      </GButton>
      <GButton compact tier="primary" class="eli5__next" @click="next()">
        {{ t(last ? 'common.done' : 'common.next') }}
      </GButton>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { DIALOG_DRAWER_HOST } from '@/shared/dialogs/dialogDrawer';
import step1 from '@/assets/ownership/eli5/step-1.webp';
import step2 from '@/assets/ownership/eli5/step-2.webp';
import step3 from '@/assets/ownership/eli5/step-3.webp';
import step4 from '@/assets/ownership/eli5/step-4.webp';
import step5 from '@/assets/ownership/eli5/step-5.webp';
import step6 from '@/assets/ownership/eli5/step-6.webp';
import step7 from '@/assets/ownership/eli5/step-7.webp';
import step8 from '@/assets/ownership/eli5/step-8.webp';

// One picture per step, in story order: one master key, a copied small key, the master key
// nobody can copy, the private room, the recipe, many helpers at once, the new key tried on
// the address, and the answer. The texts are settings.ownership.eli5.s1 … s8.
const STEPS = [step1, step2, step3, step4, step5, step6, step7, step8];

const emit = defineEmits<{ close: [] }>();
const { t } = useTranslation();
const step = ref(0);
const last = computed(() => step.value === STEPS.length - 1);

// The dialog's drawer host says whether the drawer sits beside the dialog. Without one
// (or without room) the panel is in the dialog's own flow and takes the short layout.
const host = inject(DIALOG_DRAWER_HOST, null);
const inline = computed(() => !host?.el.value || !host.roomBeside.value);

function next(): void {
  if (last.value) emit('close');
  else step.value += 1;
}
</script>

<style scoped>
.eli5 { display: flex; flex: 1 1 auto; flex-direction: column; gap: var(--g-s-3); text-align: left; }
.eli5--inline { margin-top: var(--g-s-3); padding: var(--g-s-3); border-radius: var(--g-r-control); }
.eli5__head { display: flex; align-items: center; justify-content: space-between; gap: var(--g-s-2); }
.eli5__body { display: flex; flex-direction: column; gap: var(--g-s-3); }
.eli5--inline .eli5__body { flex-direction: row; align-items: flex-start; }
.eli5__art { position: relative; aspect-ratio: 3 / 2; overflow: hidden; border-radius: var(--g-r-control); background: var(--g-surface); }
.eli5--inline .eli5__art { flex: 0 0 38%; }
.eli5__frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transition: opacity var(--g-dur-slow) var(--g-ease);
}
.eli5__frame--on { opacity: 1; }
.eli5__stack { display: grid; }
.eli5--inline .eli5__stack { flex: 1 1 0; min-width: 0; }
.eli5__step { grid-area: 1 / 1; display: flex; flex-direction: column; gap: var(--g-s-1); }
.eli5__sizer { visibility: hidden; }
.eli5__title { margin: 0; font-weight: 600; text-wrap: balance; }
.eli5__text { margin: 0; }
.eli5__actions { display: flex; justify-content: flex-end; gap: var(--g-s-2); margin-top: auto; }
</style>
