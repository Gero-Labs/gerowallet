<template>
  <section class="eternl" :data-stage="stage" :aria-busy="busy">
    <div class="step-scroll" ref="scroller">
      <header class="line">
        <h2 class="t-heading">{{ t('welcome.eternl.title') }}</h2>
        <span class="scenario line t-caption"
          ><v-icon size="16">mdi-shield-lock-outline</v-icon>{{ copy('badge') }}</span
        >
      </header>
      <ol v-if="phase >= 0" class="progress" :aria-label="t('welcome.eternl.title')">
        <li
          v-for="(key, i) in phases"
          :key="key"
          class="line t-body-sm"
          :class="{ complete: i < phase }"
          :aria-current="i === phase ? 'step' : undefined"
        >
          <span class="number g-num"
            ><v-icon v-if="i < phase" size="14">mdi-check</v-icon><template v-else>{{ i + 1 }}</template></span
          >
          {{ key }}
        </li>
      </ol>
      <div class="panel" :key="stage">
        <div v-if="stage !== 'init' && stage !== 'stop'" class="line context t-body-sm">
          <img width="20" height="20" :src="network.icon" alt="" /> Cardano · {{ restoredNetwork || network.network }}
        </div>
        <h3 ref="heading" tabindex="-1" class="t-title">{{ titles[stage] }}</h3>
        <template v-if="stage === 'file'">
          <GNote tone="success" icon="mdi-shield-check-outline" role="status">{{ copy('ready') }}</GNote>
          <p class="hint t-body">
            {{ copy('intro') }}
          </p>
          <div class="file-art line">
            <div class="art"><IsoFeatureScene kind="security" /></div>
            <div>
              <label class="t-body-lg" for="source-file">{{ t('welcome.eternl.fileTitle') }}</label>
              <input
                type="file"
                class="file-picker t-body-sm"
                id="source-file"
                accept=".json"
                :disabled="busy"
                @change="selectFile"
              />
            </div>
          </div>
          <p class="hint line t-body-sm">
            <v-icon size="18">mdi-shield-check-outline</v-icon>{{ t('welcome.eternl.local') }}
          </p>
        </template>
        <template v-if="stage === 'backup' || stage === 'spending'">
          <p v-if="stage === 'backup'" class="t-body">{{ t('welcome.eternl.copy.backup') }}</p>
          <p v-else class="t-body">
            {{ t('welcome.eternl.copy.spending') }}
          </p>
          <div class="summary glass-tier line">
            <v-icon size="22">{{ stage === 'backup' ? 'mdi-file-lock-outline' : 'mdi-wallet-outline' }}</v-icon>
            <strong class="t-body-lg">{{ stage === 'backup' ? file?.name : summary }}</strong>
          </div>
          <h4 class="t-body">
            <label :for="stage + '-password'">{{ t('welcome.eternl.password.' + stage) }}</label>
          </h4>
          <input
            :id="stage + '-password'"
            ref="field"
            type="password"
            maxlength="1024"
            class="secret-field"
            :disabled="busy"
            spellcheck="false"
            autocomplete="off"
            @keydown.enter.prevent="advance"
            @input="onEntry"
          />
          <p class="hint t-body-sm">{{ t('welcome.eternl.hint.' + stage) }}</p>
          <p v-if="stage === 'spending'" class="line hint t-body-sm">
            <v-icon size="18">mdi-shield-check-outline</v-icon>
            {{ copy('verified', { count: position, total: batch.length }) }}
          </p>
        </template>
        <template v-if="stage === 'accounts'">
          <p class="t-body">
            {{ copy('names') }}
          </p>
          <div class="batch-tools line">
            <label class="line t-body"
              ><input
                id="all-wallets"
                type="checkbox"
                :checked="allSelected"
                :indeterminate="someSelected"
                @change="toggleAll"
              />{{ t('walletImport.allAvailable') }}</label
            >
            <span class="meta t-body-sm" role="status">{{
              t('walletImport.selected', {
                count: selectedCount,
                total: eligibleCount,
                skipped: choices.length - eligibleCount,
              })
            }}</span>
          </div>
          <div v-for="(item, i) in choices" :key="i" class="wallet-card glass-tier" :class="{ picked: selected[i] }">
            <label class="line wallet-toggle t-body">
              <input class="wallet-check" type="checkbox" v-model="selected[i]" :disabled="item.duplicate || busy" />
              <strong
                ><bdi>{{ item.name }}</bdi></strong
              >
              <span class="t-caption meta">{{
                item.duplicate
                  ? t('walletImport.duplicate')
                  : item.accounts.length === 1
                    ? copy('oneAccount')
                    : copy('accounts', { count: item.accounts.length })
              }}</span>
            </label>
            <v-text-field
              v-if="selected[i]"
              v-model="walletNames[i]"
              class="import-wallet-name"
              :label="copy('name')"
              :placeholder="t('welcome.walletNamePlaceholder')"
              :aria-label="copy('nameFor', { n: i + 1 })"
              variant="filled"
              density="compact"
              hide-details="auto"
              autocomplete="off"
              spellcheck="false"
              :maxlength="MAX_IMPORT_NAME"
              :disabled="busy"
              :error-messages="nameErrors[i]"
            />
            <div v-for="a in item.accounts" :key="a.index" class="account line">
              <input
                v-if="a.index !== 0"
                type="checkbox"
                v-model="indices[i]"
                :value="a.index"
                :aria-label="copy('accountFor', { n: i + 1, i: a.index })"
                :disabled="!selected[i] || !multi || busy"
              />
              <span class="account-info">
                <span class="t-body-sm"
                  >{{ t('accounts.label', { index: a.index })
                  }}{{ a.index === 0 ? ' · ' + t('welcome.eternl.required') : '' }}</span
                >
                <span class="g-mono address t-caption">{{ a.address }}</span>
              </span>
            </div>
          </div>
          <GNote v-if="choices[0]?.skipped" icon="mdi-information-outline">{{
            copy('skipped', { count: choices[0].skipped })
          }}</GNote>
          <GNote v-if="!multi && hasChildren" icon="mdi-information-outline">{{ copy('zero') }}</GNote>
          <p class="hint t-body-sm">
            {{ copy('each') }}
          </p>
        </template>
        <template v-if="stage === 'provider'">
          <p class="t-body">
            {{ copy('first') }}
          </p>
          <div class="provider-list" role="radiogroup" :aria-label="copy('provider')">
            <label
              v-for="option in providers"
              :key="option.id"
              class="account line glass-tier"
              :class="{ selected: provider === option.id }"
            >
              <input
                type="radio"
                name="provider"
                v-model="provider"
                :value="option.id"
                :disabled="busy"
                @change="error = ''"
              />
              <v-icon size="21">{{ option.icon }}</v-icon>
              <span class="account-info"
                ><strong class="t-body">{{ option.name }}</strong
                ><span class="t-body-sm">{{ option.hint }}</span></span
              >
            </label>
          </div>
          <GNote icon="mdi-shield-lock-outline">{{ copy('warning', { name: passkeyLabel }) }}</GNote>
        </template>
        <template v-if="stage === 'probe'">
          <p class="t-body">
            {{ copy('probe') }}
          </p>
          <div class="summary glass-tier line">
            <v-icon size="22">mdi-key-outline</v-icon><strong class="t-body-lg">{{ passkeyLabel }}</strong>
          </div>
          <p v-if="browserLookup" class="hint t-body-sm">
            {{ copy('lookup') }}
          </p>
          <GButton v-if="error" tier="tertiary" @click="switchProvider" :disabled="busy">{{ copy('another') }}</GButton>
        </template>
        <template v-if="stage === 'check'">
          <p class="t-body">
            {{ copy('approve', { name: passkeyLabel }) }}
          </p>
          <div class="summary glass-tier line">
            <v-icon size="22">mdi-key-outline</v-icon><strong class="t-body">{{ summary }}</strong>
          </div>
          <p class="hint t-body-sm">
            {{ t('walletImport.progress', { count: position + 1, total: batch.length }) }} · {{ copy('pending') }}
          </p>
          <GButton v-if="error" tier="tertiary" @click="switchProvider" :disabled="busy">{{ copy('another') }}</GButton>
        </template>
        <template v-if="stage === 'confirm'">
          <p class="t-body">
            {{ copy('review') }}
          </p>
          <div v-for="item in batch" :key="item.index" class="batch-row">
            <div class="line">
              <v-icon size="18">mdi-check-circle-outline</v-icon>
              <strong class="t-body"
                ><bdi>{{ item.sourceName }}</bdi></strong
              >
              <span class="meta t-body-sm">{{ accountLabel(item.indices) }}</span>
            </div>
            <v-text-field
              v-model="walletNames[item.index]"
              class="import-wallet-name"
              :label="copy('name')"
              :placeholder="t('welcome.walletNamePlaceholder')"
              :aria-label="copy('nameFor', { n: item.index + 1 })"
              variant="filled"
              density="compact"
              hide-details="auto"
              autocomplete="off"
              spellcheck="false"
              :maxlength="MAX_IMPORT_NAME"
              :disabled="busy"
              :error-messages="nameErrors[item.index]"
            />
          </div>
          <GNote icon="mdi-shield-alert-outline">{{ t('welcome.eternl.recovery') }}</GNote>
        </template>
        <template v-if="stage === 'restart'">
          <GNote tone="success" icon="mdi-check-circle-outline" role="status">{{
            copy('saved', { wallets: savedLabel })
          }}</GNote>
          <p class="hint t-body">
            {{ copy('reopen') }}
          </p>
        </template>
        <template v-if="stage === 'restart' && publicSample">
          <GNote v-if="sampleVerified" class="public-test-verified" role="status">{{ copy('sampleOk') }}</GNote>
          <GButton v-else class="public-test-sign" tier="secondary" :disabled="busy" @click="checkSample">{{
            copy('sample')
          }}</GButton>
        </template>
        <template v-if="stage === 'sign'">
          <p class="t-body">
            {{ copy('sign', { wallets: savedLabel }) }}
          </p>
          <p class="hint t-body-sm">
            {{ copy('check') }}
          </p>
        </template>
        <template v-if="stage === 'done'">
          <GNote tone="success" role="status" icon="mdi-check-circle-outline">{{
            copy('success', { wallets: savedLabel })
          }}</GNote>
          <p class="hint t-body">
            {{ copy('receipt') }}
          </p>
          <GButton tier="tertiary" @click="download">{{ copy('download') }}</GButton>
        </template>
        <GButton
          v-if="backupIds.length && (stage === 'restart' || stage === 'done')"
          class="export-wallets"
          tier="secondary"
          :disabled="busy"
          @click="exportOpen = true"
          >{{ t('walletBackup.title') }}</GButton
        >
        <WalletBackupDialog v-if="exportOpen && backupIds.length" :batch-ids="backupIds" @close="exportOpen = false" />
        <p v-if="progress" class="line hint t-body" role="status">
          <v-icon size="20">mdi-key-outline</v-icon>{{ progress }}
        </p>
        <GNote v-if="error" icon="mdi-alert-circle-outline" role="alert" tone="error">{{ error }}</GNote>
        <GButton v-if="retryBrowser" class="retry-browser" tier="secondary" :disabled="busy" @click="retryInBrowser">{{
          copy('retry')
        }}</GButton>
      </div>
    </div>
    <div class="onboarding-actions d-flex">
      <GButton v-if="canBack" tier="secondary" :disabled="busy" @click="back">{{
        t(stage === 'confirm' || position > 0 ? 'common.cancel' : 'common.back')
      }}</GButton>
      <v-spacer />
      <GButton v-if="action" class="step-next" tier="primary" :disabled="disabled" :loading="busy" @click="advance">
        {{ action }}
      </GButton>
    </div>
  </section>
</template>
<script setup lang="ts">
import { ref, shallowRef, computed, onMounted, onUnmounted, nextTick, defineAsyncComponent } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import IsoFeatureScene from '../../onboarding/IsoFeatureScene.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { NetworkInfo } from '@/utils/networks';
import { importWalletName, MAX_IMPORT_NAME } from '@/shared/utils/importWalletName';
import type { ProtectedImport } from '@/db/importCardanoWallet';
import type { PrfWalletRef } from '@/shared/utils/passkeyPrf';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { reviewBackup, ImportFailure, evaluateImportPrf } from '../../../eternl/backup';
import {
  type Provider,
  createDevice,
  storageProfile,
  confirmAndSave,
  verifyAfterRestart,
  verifyPublicSample,
} from '../../../eternl/storageCheck';

const props = defineProps<{ network: NetworkInfo }>();
const emit = defineEmits<{ (e: 'back'): void; (e: 'finish'): void }>();
const { t } = useTranslation();
const WalletBackupDialog = defineAsyncComponent(() => import('@/modules/dashboard/dialogs/WalletBackupDialog.vue'));
const exportOpen = ref(false);
const backupIds = ref<number[]>([]);

const copy = (name: string, params?: Record<string, unknown>) => t('welcome.eternl.test.' + name, params);
const phases = computed(() => [
  t('welcome.eternl.phase.passkey'),
  t('welcome.eternl.phase.backup'),
  copy('wallets'),
  t('welcome.eternl.phase.verify'),
]);
const newLabel = () => 'Gero batch test ' + crypto.randomUUID().slice(0, 6).toUpperCase();
const passkeyLabel = ref(newLabel());
const retryBrowser = ref(false);
const browserLookup = ref(false);
// The welcome route defaults to Mainnet. A restored test wallet can be on Preview.
const restoredNetwork = ref('');
const titles = computed(() => ({
  init: copy('init'),
  file: copy('file'),
  backup: t('welcome.eternl.heading.backup'),
  accounts: t('walletImport.pick'),
  provider: copy('choose'),
  probe: copy('probeTitle'),
  check: copy('protect'),
  spending: t('welcome.eternl.heading.spending'),
  confirm: copy('confirm'),
  restart: copy('restart'),
  sign: copy('signTitle'),
  done: copy('done'),
  stop: copy('stop'),
}));
type Stage = keyof typeof titles.value;
const providers = computed<{ id: Provider; name: string; hint: string; icon: string }[]>(() => [
  { id: 'any', name: copy('any'), hint: copy('anyHint'), icon: 'mdi-key-outline' },
  { id: 'platform', name: copy('platform'), hint: copy('platformHint'), icon: 'mdi-fingerprint' },
  {
    id: 'external',
    name: copy('external'),
    hint: copy('externalHint'),
    icon: 'mdi-usb',
  },
]);
const provider = ref<Provider>('platform');
const stage = ref<Stage>('init');
const phase = computed(
  () =>
    (
      ({
        provider: 0,
        probe: 0,
        file: 1,
        backup: 1,
        accounts: 2,
        check: 3,
        spending: 3,
        confirm: 3,
      }) as Partial<Record<Stage, number>>
    )[stage.value] ?? -1
);
const error = ref('');
const busy = ref(false);
const field = ref<HTMLInputElement>();
const filled = ref(false);
const heading = ref<HTMLElement>();
const scroller = ref<HTMLElement>();
const file = shallowRef<File>();
const choices = shallowRef<Awaited<ReturnType<typeof reviewBackup>>>([]);
const multi = computed(() => featureFlagsStore.isMultiAccountEnabled());

const selected = ref<boolean[]>([]);
const indices = ref<number[][]>([]);
const walletNames = ref<string[]>([]);
const names = computed(() => walletNames.value.map(importWalletName));
const nameErrors = computed(() => {
  const used = new Set<string>();
  const duplicates = new Set<string>();
  for (const [index, name] of names.value.entries()) {
    if (!name || !selected.value[index]) continue;
    if (used.has(name)) duplicates.add(name);
    used.add(name);
  }
  return names.value.map((name, index) => {
    if (!selected.value[index]) return '';
    if (!name) return copy('length');
    return duplicates.has(name) ? t('settings.walletNameTaken') : '';
  });
});
const eligibleCount = computed(() => choices.value.filter(w => !w.duplicate).length);
const selectedCount = computed(() => selected.value.filter(Boolean).length);
const allSelected = computed(() => selectedCount.value === eligibleCount.value);
const someSelected = computed(() => !allSelected.value && selectedCount.value > 0);
const hasChildren = computed(() => choices.value.some(w => w.accounts.length > 1));
type Review = Awaited<ReturnType<typeof reviewBackup>>[number];
const batch = shallowRef<{ index: number; sourceName: string; indices: number[] }[]>([]);
const position = ref(0);
const saved = ref(0);
const progress = ref('');
const current = computed(() => batch.value[position.value]);
const countLabel = (n: number) => (n === 1 ? copy('oneWallet') : copy('many', { count: n }));
const batchLabel = computed(() => countLabel(batch.value.length));
const savedLabel = computed(() => countLabel(saved.value));
const accountLabel = (ids: number[]) => ids.map(index => t('accounts.label', { index })).join(', ');
const summary = computed(() =>
  current.value ? names.value[current.value.index] + ' · ' + accountLabel(current.value.indices) : ''
);
const action = computed(
  () =>
    ({
      init: '',
      file: t('common.continue'),
      backup: t('welcome.eternl.action.backup'),
      accounts: t('common.continue'),
      provider: t('welcome.eternl.action.protect'),
      probe: copy('test'),
      check: copy('approveKey'),
      spending: t('welcome.eternl.action.spending'),
      confirm: copy('import', { wallets: batchLabel.value }),
      restart: copy('close'),
      sign: copy('validate'),
      done: copy('view'),
      stop: copy('back'),
    })[stage.value]
);
const canBack = computed(() => phase.value >= 0);
const disabled = computed(
  () =>
    busy.value ||
    (stage.value === 'file' && !file.value) ||
    (stage.value === 'accounts' && !selectedCount.value) ||
    (['accounts', 'confirm'].includes(stage.value) && nameErrors.value.some(Boolean)) ||
    (['backup', 'spending'].includes(stage.value) && !filled.value)
);
const session = new AbortController();
const publicSample = ref(false);
const sampleVerified = ref(false);
async function checkSample() {
  if (busy.value || !publicSample.value || stage.value !== 'restart') return;
  busy.value = true;
  error.value = '';
  try {
    await verifyPublicSample(session.signal);
    sampleVerified.value = true;
  } catch {
    error.value = copy('error');
  } finally {
    busy.value = false;
  }
}
let digest = '';
let prepared: ProtectedImport[] = [];
let device: PrfWalletRef | undefined;
let sealWallet: Awaited<ReturnType<Review['prepare']>> | undefined;
let receipt: Awaited<ReturnType<typeof verifyAfterRestart>> | undefined;
let timeout: ReturnType<typeof setTimeout> | undefined;

function clearInput() {
  if (field.value) field.value.value = '';
  filled.value = false;
}

function resetBatch() {
  prepared = [];
  sealWallet = undefined;
  device = undefined;
  position.value = 0;
}
function dispose() {
  exportOpen.value = false;
  backupIds.value = [];
  session.abort();
  clearTimeout(timeout);
  clearInput();
  resetBatch();
  choices.value = [];
  walletNames.value = [];
  batch.value = [];
  file.value = undefined;
}
function toggleAll() {
  const enabled = !allSelected.value;
  selected.value = choices.value.map(item => enabled && !item.duplicate);
}
function armTimeout() {
  clearTimeout(timeout);
  if (!choices.value.length && (phase.value < 1 || stage.value === 'file')) return;
  timeout = setTimeout(() => {
    dispose();
    stage.value = 'stop';
    error.value = copy('expired');
  }, 300000);
}
function change(next: Stage) {
  clearInput();
  clearTimeout(timeout);
  error.value = '';
  retryBrowser.value = false;
  stage.value = next;
  armTimeout();
  void nextTick(() => {
    if (scroller.value) scroller.value.scrollTop = 0;
    (field.value ?? heading.value)?.focus({ preventScroll: true });
  });
}
function onEntry() {
  filled.value = !!field.value?.value.length;
  error.value = '';
}
function selectFile(event: Event) {
  const selected = (event.target as HTMLInputElement).files?.[0];
  file.value = undefined;
  error.value = '';
  if (!selected || selected.size <= 130 || selected.size > 4194304) {
    error.value = t('welcome.eternl.error.format');
    return;
  }
  file.value = selected;
}

function switchProvider() {
  resetBatch();
  browserLookup.value = false;
  passkeyLabel.value = newLabel();
  change('provider');
}
function retryInBrowser() {
  if (!retryBrowser.value || busy.value) return;
  browserLookup.value = true;
  // Only transport hints change. Never broaden the credential allow-list.
  if (device) device = { ...device, webAuthnTransports: null };
  prepared = prepared.map(w => ({ ...w, webAuthnTransports: null }));
  void advance();
}
function back() {
  if (busy.value) return;
  if (stage.value === 'spending' && !position.value) {
    sealWallet = undefined;
    return change('check');
  }
  if (stage.value === 'probe') return switchProvider();
  if (stage.value === 'file') {
    file.value = undefined;
    return change('probe');
  }
  if (stage.value === 'spending' || stage.value === 'check') {
    prepared = [];
    sealWallet = undefined;
    position.value = 0;
    batch.value = [];
    return change('accounts');
  }
  if (stage.value === 'accounts') {
    choices.value = [];
    walletNames.value = [];
    return change('backup');
  }
  if (stage.value === 'backup') {
    file.value = undefined;
    return change('file');
  }
  dispose();
  emit('back');
}

function reportProgress(index: number, total: number) {
  progress.value = copy('approveKey') + ' · ' + t('walletImport.progress', { count: index, total });
}

async function advance() {
  if (disabled.value || busy.value) return;
  busy.value = true;
  retryBrowser.value = false;
  clearTimeout(timeout);
  error.value = '';
  const { signal } = session;
  try {
    switch (stage.value) {
      case 'file':
        change('backup');
        break;
      case 'backup': {
        const reviewed = await reviewBackup(file.value!, field.value!, props.network.network, digest, signal);
        signal.throwIfAborted();
        choices.value = reviewed;
        walletNames.value = reviewed.map(item => item.name);
        selected.value = reviewed.map(item => !item.duplicate);
        indices.value = reviewed.map(w => (multi.value ? w.accounts.map(a => a.index) : [0]));
        change('accounts');
        break;
      }
      case 'accounts':
        batch.value = choices.value.flatMap((item, index) =>
          !selected.value[index] || item.duplicate
            ? []
            : [
                {
                  index,
                  sourceName: item.name,
                  indices: multi.value ? [...indices.value[index]].sort((a, b) => a - b) : [0],
                },
              ]
        );
        if (!batch.value.length) throw new ImportFailure('empty');
        change('check');
        break;
      case 'provider': {
        const created = await createDevice(provider.value, signal, passkeyLabel.value);
        signal.throwIfAborted();
        device = created;
        change('probe');
        break;
      }
      case 'probe': {
        if (!device) throw new ImportFailure('lookup');
        const proof = await evaluateImportPrf(device, signal);
        new Uint8Array(proof).fill(0);
        signal.throwIfAborted();
        change(batch.value.length ? 'check' : 'file');
        break;
      }
      case 'check': {
        if (!device || !current.value) throw new ImportFailure('lookup');
        const { index, indices: accounts } = current.value;
        const protect = await choices.value[index].prepare(accounts, props.network.iconColor ?? 'cardano', {
          ...device,
          id: device.id + position.value,
        });
        signal.throwIfAborted();
        sealWallet = protect;
        change('spending');
        break;
      }
      case 'spending': {
        if (!sealWallet) throw new ImportFailure('lookup');
        const record = await sealWallet(field.value!);
        signal.throwIfAborted();
        sealWallet = undefined;
        prepared.push(record);
        position.value++;
        if (position.value < batch.value.length) {
          change('check');
        } else {
          choices.value = [];
          file.value = undefined;
          device = undefined;
          change('confirm');
        }
        break;
      }
      case 'confirm':
        if (prepared.length !== batch.value.length) throw new ImportFailure('mismatch');
        // A name can still change at review. It never participates in the
        // credential lookup, wallet ID, PRF derivation or account identity.
        await confirmAndSave(
          prepared.map((record, i) => {
            const name = names.value[batch.value[i].index];
            if (!name) throw new ImportFailure('mismatch');
            return { ...record, name };
          }),
          signal,
          reportProgress
        );
        signal.throwIfAborted();
        // A page reload on the restart screen must not grant export access.
        backupIds.value = prepared.map(record => record.id);
        saved.value = prepared.length;
        resetBatch();
        walletNames.value = [];
        batch.value = [];
        change('restart');
        break;
      case 'restart':
        window.close();
        break;
      case 'sign':
        receipt = await verifyAfterRestart(signal, reportProgress, browserLookup.value);
        signal.throwIfAborted();
        change('done');
        download();
        break;
      case 'done':
      case 'stop':
        emit('finish');
        break;
    }
  } catch (e) {
    if (signal.aborted) return;
    clearInput();
    if (e instanceof ImportFailure) {
      retryBrowser.value = e.reason === 'lookup' && !browserLookup.value;
      const messages: Partial<Record<ImportFailure['reason'], string>> = {
        schema: copy('schema'),
        format: copy('format'),
        unsupported: copy('unsupported'),
        cancelled: copy('cancelled'),
        lookup:
          (retryBrowser.value ? copy('retryHint') : copy('failed')) +
          (stage.value === 'sign' ? '' : ' ' + copy('none')),
      };
      error.value = messages[e.reason] ?? t('welcome.eternl.error.' + e.reason);
    } else if (stage.value === 'confirm') {
      dispose();
      stage.value = 'stop';
      error.value = copy('save');
    } else error.value = copy('error');
    void nextTick(() =>
      scroller.value
        ?.querySelector(retryBrowser.value ? '.retry-browser' : '[role="alert"]')
        ?.scrollIntoView({ block: 'nearest' })
    );
  } finally {
    busy.value = false;
    progress.value = '';
    if (!signal.aborted) armTimeout();
  }
}
function download() {
  if (!receipt || stage.value !== 'done') return;
  const a = document.createElement('a');
  a.download = 'gero-storage-test.json';
  a.href = URL.createObjectURL(new Blob([JSON.stringify(receipt)], { type: 'application/json' }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
onMounted(async () => {
  window.addEventListener('pagehide', dispose);
  try {
    const profile = await storageProfile();
    if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials)
      throw new ImportFailure('unsupported');
    if (session.signal.aborted) return;
    if (profile.phase !== 'provider') restoredNetwork.value = profile.networks.join(', ');
    if (profile.phase === 'sign') backupIds.value = profile.ids;
    publicSample.value = profile.phase === 'restart' && profile.publicRoundTrip;
    saved.value = profile.count;
    digest = profile.digest;
    change(profile.phase);
  } catch (e) {
    change('stop');
    error.value = e instanceof ImportFailure ? copy('browser') : copy('profile');
  }
});
onUnmounted(() => {
  window.removeEventListener('pagehide', dispose);
  dispose();
});
</script>
<style scoped lang="scss" src="./eternl.scss" />
