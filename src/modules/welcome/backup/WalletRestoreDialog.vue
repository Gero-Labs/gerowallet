<template>
  <BaseDialog
    :is-open="true"
    :width="640"
    min-height="min(664px, calc(100dvh - 56px))"
    height="min(664px, calc(100dvh - 56px))"
    scrollable
    :loading="busy"
    icon="mdi-file-lock-outline"
    icon-color="var(--g-accent)"
    :title="t(pending ? 'reconnect.resume' : eternl ? 'reconnect.eternl' : 'walletImport.gero')"
    :subtitle="t(subtitle)"
    @close="close"
  >
    <v-card-text ref="panel" tabindex="-1" :key="stage" class="restore-body px-1 py-3" :data-restore="stage">
      <template v-if="stage === 'file'">
        <p class="t-body">{{ t(eternl ? 'reconnect.eternlHint' : 'walletImport.local') }}</p>
        <label class="field t-body-sm"
          >{{ t(eternl ? 'reconnect.eternlFile' : 'walletImport.choose') }}
          <input class="restore-file" type="file" accept=".json,application/json" @change="chooseFile" />
        </label>
        <label class="field t-body-sm"
          >{{ t('walletImport.filePassword') }}
          <input
            type="password"
            ref="field"
            autocomplete="off"
            spellcheck="false"
            @input="input"
            @keydown.enter.prevent="advance"
          />
        </label>
        <p class="t-caption">{{ t(eternl ? 'reconnect.password' : 'walletImport.passwordHint') }}</p>
      </template>
      <template v-if="stage === 'pick' || stage === 'review'">
        <label v-if="stage === 'pick' && available.length" class="restore-row select-all t-body">
          <input
            class="restore-all"
            type="checkbox"
            :checked="selected.length === available.length"
            :indeterminate="selected.length > 0 && selected.length < available.length"
            @change="toggleAll"
          />
          {{ t('walletImport.allAvailable') }}
          <span role="status" class="ml-auto t-caption">{{
            t('walletImport.selected', {
              count: selected.length,
              total: available.length,
              skipped: choices.length - available.length,
            })
          }}</span>
        </label>
        <GNote v-if="pending && !choices.length && !busy && !error" tone="info" icon="mdi-clock-outline">{{
          t('reconnect.empty')
        }}</GNote>
        <GNote v-else-if="!available.length && !busy && !error" tone="info" role="status" icon="mdi-information-outline">
          {{ t(emptyReason) }}
        </GNote>
        <div class="rows">
          <div
            v-for="item of stage === 'pick' ? choices : selected"
            :key="item.index"
            class="restore-row"
            :class="{ chosen: !item.issue && ids.includes(item.index), blocked: !!item.issue }"
          >
            <label class="restore-label" :class="{ selectable: stage === 'pick' && !item.issue }">
              <input
                v-if="stage === 'pick'"
                type="checkbox"
                v-model="ids"
                :value="item.index"
                :disabled="!!item.issue"
                class="restore-choice"
              />
              <v-icon v-else size="20" color="var(--g-accent)">{{
                laterIds.has(item.index) ? 'mdi-clock-outline' : 'mdi-check-circle-outline'
              }}</v-icon>
              <span class="identity">
                <strong class="t-body">{{ item.name }}</strong>
                <span v-if="item.chain" class="t-caption"
                  >{{ item.chain }} · {{ item.network
                  }}<template v-if="item.accounts.length"> · {{ accountList(item) }}</template></span
                >
                <span v-if="item.noPhrase" class="t-caption">{{ t('walletBackup.noPhrase') }}</span>
                <span v-if="item.issue" class="t-caption">{{
                  t(
                    item.issue === 'repeated'
                      ? 'reconnect.duplicate'
                      : item.hardware && item.issue === 'unavailable'
                        ? 'walletImport.deviceUnavailable'
                        : 'walletImport.' + item.issue
                  )
                }}</span>
                <span v-else-if="item.hardware" class="t-caption"
                  ><v-icon size="16" aria-hidden="true">mdi-usb</v-icon>
                  {{
                    t(
                      laterIds.has(item.index)
                        ? 'reconnect.waiting'
                        : stage === 'review'
                          ? 'reconnect.matched'
                          : 'reconnect.device',
                      { device: item.hardware }
                    )
                  }}
                </span>
                <span v-else-if="stage === 'pick'" class="t-caption">{{
                  t(item.passkey ? 'walletBackup.passkey' : 'walletBackup.password')
                }}</span>
                <span v-if="item.rebind && stage === 'pick'" class="t-caption">{{ t('walletImport.rebind') }}</span>
              </span>
            </label>
            <button
              v-if="pending && stage === 'pick' && item.reminderId"
              type="button"
              class="forget t-caption"
              @click.prevent="forget(item)"
            >
              {{ t(removing === item.index ? 'reconnect.confirmForget' : 'reconnect.forget') }}
            </button>
          </div>
        </div>
        <GNote v-if="laterIds.size && stage === 'review'" tone="info" icon="mdi-clock-outline">{{
          t('reconnect.reviewLater', { count: laterIds.size })
        }}</GNote>
        <p v-if="available.length && (stage === 'pick' || ready.length)" class="t-body-sm">
          {{
            t(
              stage === 'pick'
                ? available.some(w => w.hardware)
                  ? 'walletImport.reconnectHint'
                  : 'walletImport.checkHint'
                : 'walletImport.commitHint'
            )
          }}
        </p>
        <!-- Hardware recovery ships as beta in 2.8.3: say so where a device entry can be chosen. -->
        <p v-if="stage === 'pick' && available.some(w => w.hardware)" class="t-caption" data-test="hardware-beta">
          {{ t('reconnect.beta') }}
        </p>
      </template>
      <template v-if="stage === 'verify' && current">
        <p role="status" class="t-caption">
          {{ t('walletImport.progress', { count: position + 1, total: selected.length }) }}
        </p>
        <div class="rows">
          <div class="restore-row chosen">
            <v-icon color="var(--g-accent)">{{
              current.hardware ? 'mdi-usb' : current.passkey ? 'mdi-fingerprint' : 'mdi-lock-outline'
            }}</v-icon>
            <div class="identity">
              <strong class="t-body">{{ current.name }}</strong>
              <span class="t-caption">{{ current.chain }} · {{ current.network }} · {{ accountList(current) }}</span>
            </div>
          </div>
        </div>
        <template v-if="current.hardware && deviceNetwork">
          <GNote icon="mdi-shield-check-outline" class="mb-2">{{
            t('reconnect.safety', { device: current.hardware })
          }}</GNote>
          <p class="t-caption mb-2">{{ t('reconnect.laterHint') }}</p>
          <StepConnect
            :key="current.index + '-' + attempt"
            ref="connector"
            :network="deviceNetwork"
            :wallet-type="current.hardware"
            :account-indices="current.accounts.map(a => a.index)"
            :trezor-derivation-type="current.derivation"
            :reconnect-key="current.expectedRoot"
            @connected="connected"
            @mismatch="mismatch"
            @interrupted="interrupted"
          />
        </template>
        <p v-else class="t-body">
          {{
            t(
              current.rebind
                ? 'walletImport.rebind'
                : current.passkey
                  ? 'walletImport.usePasskey'
                  : 'walletImport.usePassword'
            )
          }}
        </p>
        <label v-if="!current.passkey && !current.hardware" class="field t-body-sm"
          >{{ t('walletImport.original') }}
          <input
            type="password"
            ref="field"
            :key="current.index"
            autocomplete="off"
            spellcheck="false"
            @input="input"
            @keydown.enter.prevent="advance"
          />
        </label>
      </template>
      <template v-if="stage === 'done'">
        <GNote v-if="ready.length" icon="mdi-check-circle-outline" role="status" tone="success">{{
          t('walletImport.success', { count: ready.length })
        }}</GNote>
        <ul v-if="ready.length" class="mt-4 px-5 t-body">
          <li v-for="row in ready" :key="row.index">{{ row.name }} · {{ row.chain }} · {{ row.network }}</li>
        </ul>
        <GNote
          tone="info"
          v-if="ready.some(w => w.network !== Network.MAINNET)"
          icon="mdi-flask-outline"
          class="mt-4"
          >{{ t('walletImport.testnetHint') }}</GNote
        >
        <GNote v-if="laterIds.size" role="status" tone="info" icon="mdi-clock-outline" class="mt-3">{{
          t('reconnect.saved', { count: laterIds.size })
        }}</GNote>
        <ul v-if="laterIds.size" class="mt-3 px-5 t-body">
          <li v-for="row in selected.filter(w => laterIds.has(w.index))" :key="row.index">
            {{ row.name }} · {{ row.hardware }} · {{ row.network }}
          </li>
        </ul>
      </template>
      <GNote ref="alert" v-if="error" class="mt-3" icon="mdi-alert-circle-outline" role="alert" tone="error">{{
        t('walletImport.' + error)
      }}</GNote>
    </v-card-text>
    <v-card-actions class="restore-actions px-0 pb-0">
      <GButton v-if="stage !== 'done'" class="restore-back" tier="secondary" :disabled="busy" @click="back">{{
        t(stage === 'file' ? 'common.cancel' : 'common.back')
      }}</GButton>
      <v-spacer />
      <GButton
        v-if="stage === 'verify' && current?.hardware"
        class="restore-later"
        tier="secondary"
        :disabled="busy"
        @click="later"
        >{{ t('reconnect.later') }}</GButton
      >
      <GButton tier="primary" class="restore-next" :disabled="disabled" :loading="busy" @click="advance">{{
        action
      }}</GButton>
    </v-card-actions>
  </BaseDialog>
</template>
<script setup lang="ts">
import { watch, computed, ref, shallowRef, nextTick, onBeforeUnmount, onMounted, defineAsyncComponent } from 'vue';
import { Network, WalletType } from '@/models/types';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { WALLET_BACKUP_LIMIT } from '@/shared/utils/walletBackup';
import { getAllWallets } from '@/db/gero-db';
import GeroStore from '@/stores/geroStore';
import { forgetReminder, type DeviceRead } from './hardware';
import networks from '@/utils/networks';
import { beginPendingRestore, beginWalletRestore, type RestoreChoice } from './restore';

const props = defineProps<{ pending?: boolean; eternl?: boolean }>();
const StepConnect = defineAsyncComponent(() => import('../components/WalletOnboarding/steps/StepConnect.vue'));
const connector = ref<{ connect: () => Promise<void>; scanning?: boolean }>();
const removing = ref<number>();
const attempt = ref(0);
const laterIds = ref(new Set<number>());
type Stage = 'file' | 'pick' | 'verify' | 'review' | 'done';
const emit = defineEmits<{ close: []; done: [] }>();
const { t } = useTranslation();
function accountList(item: RestoreChoice) {
  return item.accounts
    .map(({ name, index }) => (name ? name + ' (#' + index + ')' : t('accounts.label', { index })))
    .join(', ');
}
const stage = ref<Stage>(props.pending ? 'pick' : 'file');
const file = shallowRef<File>();
const choices = shallowRef<RestoreChoice[]>([]);
const ids = ref<number[]>([]);
const available = computed(() => choices.value.filter(item => !item.issue));
const emptyReason = computed(() => {
  const rows = choices.value;
  if (rows.length && rows.every(item => item.issue === 'duplicate'))
    return rows.length === 1 ? 'walletImport.singleDuplicate' : 'walletImport.allDuplicates';
  if (rows.length && rows.every(item => item.issue === 'softwareOnly')) return 'walletImport.noHardware';
  return 'walletImport.none';
});
const selected = computed(() =>
  available.value
    .filter(item => ids.value.includes(item.index))
    .sort((a, b) => Number(!!a.hardware) - Number(!!b.hardware))
);
const ready = computed(() => selected.value.filter(item => !laterIds.value.has(item.index)));
const position = ref(0);
const current = computed(() => selected.value[position.value]);
const deviceNetwork = computed(() =>
  current.value?.hardware ? networks.resolveNetwork(current.value.chain, current.value.network) : undefined
);
const busy = ref(false);
const error = ref('');
const alert = ref<{ $el: HTMLElement }>();
watch(error, value => {
  if (value) void nextTick(() => alert.value?.$el?.scrollIntoView?.({ block: 'nearest' }));
});
const field = ref<HTMLInputElement>();
const panel = ref<{ $el: HTMLElement }>();
const filled = ref(false);
const controller = new AbortController();
const { signal } = controller;
let session: Awaited<ReturnType<typeof beginWalletRestore>> | undefined;
const checked = new Set<number>();
const subtitle = computed(() => {
  if (stage.value === 'done' && !ready.value.length) return 'reconnect.onlySaved';
  if (stage.value === 'review' && laterIds.value.size) return 'reconnect.review';
  return 'walletImport.' + stage.value;
});
const action = computed(() => {
  if (stage.value === 'done') return t('common.done');
  if (stage.value === 'review' && error.value) return t('walletImport.retry');
  if (stage.value === 'review' && !ready.value.length) return t('reconnect.onlyLater', { count: laterIds.value.size });
  if (stage.value === 'verify' && current.value?.hardware === WalletType.Keystone)
    return t(connector.value?.scanning ? 'reconnect.scanWaiting' : 'reconnect.scan');
  if (stage.value === 'review' && laterIds.value.size)
    return t('reconnect.save', { now: ready.value.length, later: laterIds.value.size });
  if (stage.value === 'verify' && current.value?.hardware)
    return t('reconnect.connect', { device: current.value.hardware });
  if (stage.value === 'review') return t('walletImport.save', { count: selected.value.length });
  if (stage.value === 'verify')
    return t(current.value?.passkey ? 'walletImport.passkeyButton' : 'walletImport.verifyButton');
  return t(stage.value === 'file' ? 'walletImport.unlock' : 'common.continue');
});
const disabled = computed(
  () =>
    busy.value ||
    (stage.value === 'file' && (!file.value || !filled.value)) ||
    (stage.value === 'pick' && !selected.value.length) ||
    (stage.value === 'verify' &&
      (current.value?.hardware
        ? !connector.value || !!connector.value.scanning
        : !current.value?.passkey && !filled.value))
);

function clearField() {
  if (field.value) field.value.value = '';
  filled.value = false;
}
function input() {
  filled.value = !!field.value?.value;
  if (stage.value === 'verify' || file.value) error.value = '';
}
function chooseFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const next = input.files?.[0];
  clearField();
  error.value = '';
  file.value = undefined;
  if (!next) return;
  if (!next.size || next.size > WALLET_BACKUP_LIMIT) {
    input.value = '';
    error.value = 'invalidFile';
    return;
  }
  file.value = next;
}
function toggleAll() {
  ids.value = selected.value.length === available.value.length ? [] : available.value.map(item => item.index);
}
function dispose() {
  controller.abort();
  session = undefined;
  checked.clear();
  clearField();
  file.value = undefined;
}
function close() {
  dispose();
  emit('close');
}
window.addEventListener('pagehide', close);
onBeforeUnmount(() => {
  window.removeEventListener('pagehide', close);
  dispose();
});
function move(next: Stage) {
  clearField();
  error.value = '';
  stage.value = next;
  void nextTick(() => {
    const body = panel.value?.$el as HTMLElement | undefined;
    if (body) body.scrollTop = 0;
    (field.value ?? body?.querySelector<HTMLElement>('input:not(:disabled),[role=status]') ?? body)?.focus({
      preventScroll: true,
    });
  });
}
async function loadPending() {
  busy.value = true;
  try {
    session = await beginPendingRestore(signal, t('walletImport.fallback'));
    signal.throwIfAborted();
    choices.value = session.choices;
    ids.value = available.value.map(w => w.index);
    checked.clear();
    laterIds.value.clear();
    move('pick');
  } catch {
    if (!signal.aborted) error.value = 'openFailed';
  } finally {
    busy.value = false;
  }
}
onMounted(() => {
  if (props.pending) void loadPending();
});
async function forget(item: RestoreChoice) {
  if (!item.reminderId || busy.value) return;
  if (removing.value !== item.index) {
    removing.value = item.index;
    return;
  }
  removing.value = undefined;
  busy.value = true;
  try {
    await forgetReminder(item.reminderId);
    await loadPending();
  } catch {
    error.value = 'saveFailed';
    busy.value = false;
  }
}
function later() {
  if (!session || !current.value?.hardware || busy.value) return;
  session.later(current.value.index);
  checked.add(current.value.index);
  laterIds.value.add(current.value.index);
  nextCheck();
}
function interrupted() {
  if (!signal.aborted && stage.value === 'verify') {
    error.value = 'deviceCancelled';
    attempt.value++;
  }
}
function mismatch() {
  if (!signal.aborted && stage.value === 'verify') {
    error.value = 'deviceMismatch';
    attempt.value++;
  }
}
function connected(read: DeviceRead) {
  if (signal.aborted || !session || stage.value !== 'verify' || !current.value?.hardware) return;
  try {
    session.reconnect(current.value.index, read);
    checked.add(current.value.index);
    nextCheck();
  } catch {
    mismatch();
  }
}
function back() {
  if (busy.value) return;
  if (stage.value === 'file' || (props.pending && stage.value === 'pick')) return close();
  removing.value = undefined;
  for (const index of laterIds.value) checked.delete(index);
  laterIds.value.clear();
  if (stage.value === 'pick') {
    session = undefined;
    choices.value = [];
    ids.value = [];
    checked.clear();
    move('file');
  } else move('pick');
}
function nextCheck() {
  position.value = selected.value.findIndex(item => !checked.has(item.index));
  move(position.value < 0 ? 'review' : 'verify');
}

async function advance() {
  if (disabled.value || signal.aborted) return;
  if (stage.value === 'done') return emit('done');
  removing.value = undefined;
  busy.value = true;
  error.value = '';
  try {
    if (stage.value === 'file' && file.value) {
      const text = await file.value.text();
      signal.throwIfAborted();
      if (!!props.eternl !== text.startsWith('ETERNL_V2:')) throw new Error('Expected Eternl backup');
      const opening = beginWalletRestore(text, field.value?.value ?? '', signal, t('walletImport.fallback'));
      clearField();
      session = await opening;
      signal.throwIfAborted();
      file.value = undefined;
      choices.value = session.choices;
      ids.value = available.value.map(w => w.index);
      move('pick');
    } else if (stage.value === 'pick') nextCheck();
    else if (stage.value === 'verify' && current.value && session) {
      if (current.value.hardware) {
        await connector.value?.connect();
        return;
      }
      const index = current.value.index;
      const verification = session.verify(index, field.value?.value ?? '');
      clearField();
      await verification;
      signal.throwIfAborted();
      checked.add(index);
      nextCheck();
    } else if (stage.value === 'review' && session) {
      await session.save(selected.value.map(w => w.index));
      session = undefined;
      signal.throwIfAborted();
      move('done');
      // A refresh failure must not suggest that the committed batch failed.
      try {
        GeroStore.setWallets(await getAllWallets());
      } catch {
        error.value = 'refresh';
      }
    }
  } catch {
    clearField();
    if (!signal.aborted)
      error.value =
        stage.value === 'file'
          ? 'openFailed'
          : stage.value === 'verify'
            ? current.value?.hardware
              ? 'deviceCancelled'
              : current.value?.passkey
                ? // The prompt pins this wallet's own credential, so a failure means it was not
                  // reachable from this browser (or was cancelled): say where it can be, and the way out.
                  'passkeyUnavailable'
                : 'verifyFailed'
            : 'saveFailed';
  } finally {
    busy.value = false;
  }
}
</script>
<style scoped>
.forget {
  color: var(--g-accent);
  text-decoration: underline;
  margin-inline-start: auto;
}
.restore-body {
  flex: 1 1 auto;
  overflow-y: auto;
  min-height: 0;
  scrollbar-gutter: stable;
}
.restore-actions {
  flex: 0 0 auto;
  margin-top: auto;
}
@media (max-height: 480px) {
  .restore-actions {
    padding-top: 0;
  }
}

.restore-body {
  color: var(--g-text-0);
  text-align: start;
  overflow-wrap: anywhere;
}
.field {
  display: block;
  font-weight: 600;
  margin-top: var(--g-s-4);
}
.field input {
  display: block;
  width: 100%;
  padding: var(--g-s-3);
  margin-block: var(--g-s-2);
  color: var(--g-text-0);
  background: var(--g-hairline-1);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-3);
}
.restore-file::file-selector-button {
  cursor: pointer;
  padding: var(--g-s-2) var(--g-s-3);
  margin-inline-end: var(--g-s-3);
  border: 1px solid var(--g-hairline-3);
  border-radius: var(--g-r-pill);
  color: var(--g-text-0);
  background: var(--g-raised);
}
input:focus-visible {
  outline: 2px solid var(--g-accent);
  outline-offset: 2px;
}
.rows {
  margin-block: var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-card);
  overflow: hidden;
}
.restore-row {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  padding: var(--g-s-3);
}
.restore-row + .restore-row {
  border-top: 1px solid var(--g-hairline-1);
}
.restore-label {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: var(--g-s-3);
}
.selectable,
label.restore-row:not(.blocked) {
  cursor: pointer;
}
.restore-row input {
  width: 18px;
  height: 18px;
  flex: none;
  accent-color: var(--g-accent);
}
.chosen {
  background: color-mix(in srgb, var(--g-accent) 9%, transparent);
}
.identity {
  display: grid;
  gap: var(--g-s-1);
  min-width: 0;
}
.identity strong {
  font-weight: 600;
  color: var(--g-text-0);
}
.identity .t-caption {
  color: var(--g-text-1);
}
.restore-actions {
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
@media (max-width: 480px) {
  .restore-actions :deep(.g-btn) {
    flex: 1 1 100%;
    margin: 0;
  }
  .restore-actions :deep(.v-spacer) {
    display: none;
  }
}
</style>
