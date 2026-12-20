<template>
  <section class="eternl" :data-stage="stage" @keydown.esc.stop="cancel">
    <div class="step-scroll" ref="scroller">
      <header class="line">
        <h2 class="t-heading">{{ t('welcome.eternl.title') }}</h2>
        <div class="line tools">
          <label class="scenario line t-caption">
            <v-icon size="15">mdi-flask-outline</v-icon>
            {{ t('welcome.eternl.sample') }}
            <v-icon v-if="scenarios.length" size="16">mdi-chevron-down</v-icon>
            <select v-if="scenarios.length" data-test="scenario" :aria-label="t('welcome.eternl.scenarios')"
              :value="problem" :disabled="pending" @change="simulate">
              <option value="">{{ t('welcome.eternl.normal') }}</option>
              <option v-for="key in scenarios" :key="key" :value="key">{{ t('welcome.eternl.case.' + key) }}</option>
            </select>
          </label>
          <button v-if="stage !== 'done'" type="button" class="exit" :aria-label="t('common.cancel')" @click="cancel">
            <v-icon size="20">mdi-close</v-icon>
          </button>
        </div>
      </header>

      <ol class="progress" :aria-label="t('welcome.eternl.title')">
        <li v-for="(key, i) in phases" :key="key" class="line t-body-sm"
          :class="{ complete: i < phase }" :aria-current="i === phase ? 'step' : undefined">
          <span class="number g-num">
            <v-icon size="14" v-if="i < phase">mdi-check</v-icon>
            <template v-else>{{ i + 1 }}</template>
          </span>
          {{ t('welcome.eternl.phase.' + key) }}
        </li>
      </ol>

      <div :key="stage" class="panel">
        <div class="line context">
          <img :src="network.icon" width="20" height="20" alt="" />
          <span class="t-body-sm">Cardano · {{ network.network }}</span>
          <span v-if="stage === 'accounts'" class="t-body-sm">· &nbsp; {{ filename }}</span>
        </div>
        <h3 ref="heading" class="t-title" tabindex="-1">{{ t('welcome.eternl.heading.' + stage) }}</h3>
        <p class="t-body">{{ t('welcome.eternl.copy.' + (single && stage === 'accounts' ? 'single' : stage)) }}</p>

        <template v-if="stage === 'file'">
          <div class="file-art line">
            <div class="art"><IsoFeatureScene kind="security" /></div>
            <div>
              <strong class="t-body-lg">{{ t('welcome.eternl.fileTitle') }}</strong>
              <p class="t-body-sm">{{ t('welcome.eternl.fileDetail') }}</p>
            </div>
          </div>
          <details class="instructions">
            <summary class="t-body line">
              <v-icon size="18">mdi-help-circle-outline</v-icon>
              {{ t('welcome.eternl.export') }}
              <v-icon class="chevron" size="18">mdi-chevron-down</v-icon>
            </summary>
            <p class="t-body-sm">{{ t('welcome.eternl.single') }}</p>
            <p class="t-body-sm">{{ t('welcome.eternl.multiple') }}</p>
          </details>
          <p class="hint line t-body-sm"><v-icon size="18">mdi-shield-check-outline</v-icon>{{ t('welcome.eternl.local') }}</p>
        </template>

        <template v-else-if="stage === 'accounts'">
          <div v-if="single" class="picker line glass-tier">
            <v-icon size="20">mdi-wallet-outline</v-icon>
            {{ wallet.name }} · {{ t('welcome.eternl.software') }}
          </div>
          <div v-else class="picker line glass-tier t-body">
            <v-icon size="20">mdi-wallet-outline</v-icon>
            <select v-model="chosen" data-test="wallet" :aria-label="t('welcome.eternl.choose')">
              <option v-for="(item, i) in wallets" :key="item.name" :value="i">
                {{ item.name }} · {{ item.kind === 'software' ? t('welcome.eternl.software') : t('welcome.eternl.' + item.kind) }}
              </option>
            </select>
            <v-icon class="chevron" size="20">mdi-chevron-down</v-icon>
          </div>
          <template v-if="wallet.kind === 'software'">
            <button v-for="item in wallet.accounts" :key="item.index" type="button" role="checkbox"
              :aria-checked="included(item.index)" :disabled="item.index === 0"
              class="account line glass-tier" :class="{ selected: included(item.index) }" @click="optional = !optional">
              <v-icon size="20">{{ included(item.index) ? 'mdi-checkbox-marked' : 'mdi-checkbox-blank-outline' }}</v-icon>
              <span class="account-info">
                <span class="t-body">{{ t('accounts.label', { index: item.index }) }}</span>
                <span class="t-body-sm g-mono">{{ item.address }}</span>
              </span>
              <span class="meta t-body-sm">{{ t(item.index === 0 ? 'welcome.eternl.required' : 'welcome.eternl.optional') }}</span>
            </button>
            <p class="hint t-body-sm">{{ t('welcome.eternl.scope') }}</p>
          </template>
          <GNote v-else tone="warning" role="status" icon="mdi-information-outline">
            {{ t('welcome.eternl.reason.' + wallet.kind) }}
          </GNote>
        </template>

        <template v-else>
          <div class="summary glass-tier line">
            <v-icon size="24">{{ stage === 'backup' ? 'mdi-file-lock-outline' : stage === 'done' ? 'mdi-check-circle-outline' : 'mdi-wallet-outline' }}</v-icon>
            <div>
              <strong class="t-body-lg">{{ stage === 'backup' ? filename : wallet.name }}</strong>
              <p class="t-body-sm">{{ stage === 'backup' ? t('welcome.eternl.protected') : selection }}</p>
            </div>
            <GButton v-if="stage === 'backup'" tier="tertiary" compact @click="go('file')" :disabled="pending">
              {{ t('welcome.eternl.change') }}
            </GButton>
          </div>
          <template v-if="stage === 'backup' || stage === 'spending'">
            <h4 class="t-body">{{ t('welcome.eternl.password.' + stage) }}</h4>
            <!-- Purposefully inert. No input, autofill, file reader or authenticator in this preview. -->
            <div class="mock-password line" data-test="sample-only">
              <v-icon size="19">mdi-lock-outline</v-icon>
              <span aria-hidden="true">••••••••••••</span>
              <span class="meta t-body-sm">{{ t('welcome.eternl.example') }}</span>
            </div>
            <p class="hint line t-body-sm"><v-icon size="17">mdi-information-outline</v-icon>{{ t('welcome.eternl.hint.' + stage) }}</p>
          </template>
          <template v-else-if="stage === 'protect' || stage === 'confirm'">
            <div class="hint line t-body">
              <v-icon size="24">mdi-fingerprint</v-icon>
              {{ t('welcome.eternl.hint.' + stage) }}
            </div>
            <GNote tone="warning" icon="mdi-shield-alert-outline">{{ t('welcome.eternl.recovery') }}</GNote>
          </template>
          <GNote v-else tone="success" role="status" icon="mdi-check-circle-outline">{{ t('welcome.eternl.unsaved') }}</GNote>
        </template>
        <GNote v-if="problem" tone="error" role="alert" icon="mdi-alert-circle-outline">
          {{ t('welcome.eternl.error.' + problem) }}
        </GNote>
      </div>
    </div>

    <div class="onboarding-actions d-flex">
      <GButton v-if="stage === 'done'" tier="tertiary" @click="go('file')">{{ t('welcome.eternl.again') }}</GButton>
      <GButton v-else tier="secondary" :disabled="pending" @click="back">
        {{ t(stage === 'confirm' ? 'common.cancel' : 'common.back') }}
      </GButton>
      <v-spacer />
      <GButton tier="primary" class="step-next" :disabled="blocked" :loading="pending" @click="advance">
        {{ problem && !blocked ? t('common.tryAgain') : t('welcome.eternl.action.' + stage) }}
        <v-icon v-if="stage !== 'done'" end size="18">{{ stage === 'protect' || stage === 'confirm' ? 'mdi-fingerprint' : 'mdi-arrow-right' }}</v-icon>
      </GButton>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { Network } from '@/models/types';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { NetworkInfo } from '@/utils/networks';
import IsoFeatureScene from '../../onboarding/IsoFeatureScene.vue';

const props = defineProps<{ network: NetworkInfo }>();
const emit = defineEmits<{ (e: 'back'): void; (e: 'finish'): void }>();
const { t } = useTranslation();
const phases = ['backup', 'accounts', 'verify', 'passkey'];
const stages = {
  file:     { phase: 0, next: 'backup',   back: null,       cases: ['single', 'format', 'device'] },
  backup:   { phase: 0, next: 'accounts', back: 'file',     cases: ['open', 'network', 'empty'] },
  accounts: { phase: 1, next: 'spending', back: 'backup',   cases: [] },
  spending: { phase: 2, next: 'protect',  back: 'accounts', cases: ['password', 'mismatch'] },
  protect:  { phase: 3, next: 'confirm',  back: 'spending', cases: ['cancelled', 'unsupported'] },
  confirm:  { phase: 3, next: 'done',     back: null,       cases: ['lookup', 'save'] },
  done:     { phase: 4, next: null,       back: null,       cases: [] },
} as const;
type Stage = keyof typeof stages;
const stage = ref<Stage>('file');
const phase = computed(() => stages[stage.value].phase);
const scenarios = computed<readonly string[]>(() => stages[stage.value].cases);
const problem = ref('');
const pending = ref(false);
const scroller = ref<HTMLElement>();
const heading = ref<HTMLElement>();

// Abbreviated fictional examples only. They cannot be used as payment addresses.
const wallets = computed(() => {
  const prefix = props.network.network === Network.MAINNET ? 'addr1' : 'addr_test1';
  return [
    { name: 'Everyday', kind: 'software', accounts: [
      { index: 0, address: prefix + 'q8example…3kh9xv6u' },
      { index: 7, address: prefix + 'qyexample…2zmjcr90' },
    ] },
    { name: 'Savings', kind: 'software', accounts: [{ index: 0, address: prefix + 'q2example…8r3ku9a5' }] },
    { name: 'Travel', kind: 'duplicate', accounts: [] },
    { name: 'Ledger', kind: 'hardware', accounts: [] },
    { name: 'Shared', kind: 'readonly', accounts: [] },
  ];
});
const single = ref(false);
const filename = computed(() => single.value ? 'eternl-wallet.json' : 'eternl-backup.json');
const chosen = ref(0);
const wallet = computed(() => wallets.value[chosen.value]);
const optional = ref(true);
watch(chosen, () => { optional.value = true; });
const included = (index: number) => index === 0 || optional.value;
const selection = computed(() => wallet.value.accounts.filter(a => included(a.index))
  .map(a => t('accounts.label', { index: a.index })).join(' · '));
const blocked = computed(() =>
  (stage.value === 'accounts' && wallet.value.kind !== 'software') ||
  ['device', 'network', 'empty', 'mismatch', 'unsupported', 'save'].includes(problem.value)
);

function focusStage(): void {
  if (scroller.value) scroller.value.scrollTop = 0;
  heading.value?.focus({ preventScroll: true });
}
onMounted(focusStage);

function go(next: Stage): void {
  if (pending.value) return;
  problem.value = '';
  if (next === 'file') single.value = false;
  if (next === 'file' || next === 'backup') {
    chosen.value = 0;
    optional.value = true;
  }
  stage.value = next;
  void nextTick(focusStage);
}

function cancel(): void {
  if (stage.value === 'done') emit('finish');
  else emit('back');
}

function back(): void {
  const target = stages[stage.value].back;
  if (target) go(target);
  else cancel();
}

// The sample menu previews an outcome on the current screen. Retrying a
// failed lookup stays with the same passkey, never back at registration.
function simulate(event: Event): void {
  const control = event.target as HTMLSelectElement;
  if (pending.value) return;
  if (stage.value === 'file' && control.value === 'single') {
    single.value = true;
    go('backup');
    return;
  }
  problem.value = scenarios.value.includes(control.value) ? control.value : '';
  void nextTick(() => {
    if (problem.value) scroller.value?.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' });
  });
}

let timer: ReturnType<typeof setTimeout> | undefined;
onUnmounted(() => clearTimeout(timer));
function advance(): void {
  if (pending.value || blocked.value) return;
  const target = stages[stage.value].next;
  if (!target) return emit('finish');
  if (stage.value === 'file' || stage.value === 'accounts') return go(target);
  pending.value = true;
  timer = setTimeout(() => {
    pending.value = false;
    go(target);
  }, 450);
}
</script>

<style scoped lang="scss" src="./eternl.scss" />
