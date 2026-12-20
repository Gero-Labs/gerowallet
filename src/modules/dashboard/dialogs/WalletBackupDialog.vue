<template>
  <BaseDialog
    :is-open="true"
    :width="640"
    min-height="min(664px, calc(100dvh - 56px))"
    height="min(664px, calc(100dvh - 56px))"
    scrollable
    :loading="busy"
    icon="mdi-shield-lock-outline"
    icon-color="var(--g-accent)"
    :title="t('walletBackup.title')"
    :subtitle="t('walletBackup.' + (step === 'pick' ? 'subtitle' : step === 'review' ? 'protect' : 'ready'))"
    @close="close"
  >
    <v-card-text ref="reviewPanel" tabindex="-1" :key="step" class="wallet-export px-1 pt-3 pb-2">
      <div v-if="step !== 'pick'" class="wallet-counts t-body" role="status">
        <strong v-if="devices === selected.length">{{ t('walletBackup.scope', { count: devices }) }}</strong>
        <strong v-else-if="devices">{{
          t('reconnect.summary', { count: selected.length, ready: restorable + waiting })
        }}</strong>
        <strong v-else>{{ t('walletBackup.counts', { count: restorable, total: selected.length }) }}</strong>
        <GNote v-if="waiting" tone="info" icon="mdi-clock-outline" class="mt-2">
          {{ t('walletBackup.later', { count: waiting }) }}
        </GNote>
        <GNote v-if="devices" tone="info" icon="mdi-usb" class="mt-2">{{
          t('reconnect.exportHint', { count: devices })
        }}</GNote>
        <GNote v-if="references" icon="mdi-alert-outline" class="mt-2">{{
          t(references === selected.length ? 'walletBackup.none' : 'walletBackup.someDetails', { count: references })
        }}</GNote>
      </div>
      <template v-if="step === 'done'">
        <GNote tone="info" icon="mdi-information-outline" role="status">{{ t('walletBackup.checked') }}</GNote>
        <p class="filename t-body"><v-icon>mdi-file-lock-outline</v-icon>{{ filename }}</p>
        <input type="file" hidden accept=".json,application/json" ref="savedFile" @change="verifyDownload" />
        <GNote
          v-if="fileCheck === 'matches'"
          class="mt-3 file-matches"
          icon="mdi-check-circle-outline"
          tone="success"
          role="status"
          >{{ t('walletBackup.matches') }}</GNote
        >
        <GNote
          v-if="fileCheck === 'different'"
          class="mt-3 file-different"
          icon="mdi-alert-circle-outline"
          tone="error"
          role="alert"
          >{{ t('walletBackup.different') }}</GNote
        >
      </template>
      <template v-else-if="step === 'pick'">
        <div v-if="choices.length" class="selection-bar">
          <label class="check t-body"
            ><input
              type="checkbox"
              class="export-all"
              :checked="selected.length === choices.length"
              :indeterminate="selected.length > 0 && selected.length < choices.length"
              @change="toggle(choices)"
            />
            {{ t('walletBackup.all') }}</label
          >
          <span class="t-caption" role="status">{{
            t('walletBackup.selected', { count: selected.length, total: choices.length })
          }}</span>
        </div>
        <p v-else-if="!busy && !error" class="t-body">{{ t('walletBackup.empty') }}</p>
        <p v-if="changed" class="t-body my-3" role="alert">{{ t('walletBackup.changed') }}</p>
        <template v-for="section in sections" :key="section.title">
          <h3 class="t-body font-weight-bold mt-4">{{ t(section.title) }}</h3>
          <section v-for="group in section.groups" :key="group.network" class="network">
            <label class="check network-label t-body-sm">
              <input
                class="export-network"
                type="checkbox"
                :checked="group.count === group.rows.length"
                :indeterminate="group.count > 0 && group.count < group.rows.length"
                @change="toggle(group.rows)"
              />
              {{ group.network }} <span class="t-caption">{{ group.count }} / {{ group.rows.length }}</span>
            </label>
            <label
              v-for="row in group.rows"
              :key="row.id"
              class="wallet-choice check"
              :class="{ chosen: ids.has(row.id) }"
            >
              <input type="checkbox" :checked="ids.has(row.id)" @change="toggle([row])" />
              <span class="identity">
                <strong class="t-body">{{ row.name }}</strong>
                <span class="t-caption">{{ row.chain }} · {{ requirement(row) }}</span>
                <span class="t-caption" v-if="row.noPhrase">{{ t('walletBackup.noPhrase') }}</span>
                <span v-if="row.accounts.length" class="t-caption">{{
                  t('walletBackup.linked', { names: row.accounts.join(', ') })
                }}</span>
              </span>
              <v-icon size="20" aria-hidden="true">{{
                canRestore(row) || row.kind === 'hardware' ? icons[row.kind] : 'mdi-information-outline'
              }}</v-icon>
            </label>
          </section>
        </template>
      </template>
      <template v-else>
        <div class="review-list" role="group" :aria-label="t('walletBackup.scope', { count: selected.length })">
          <div v-for="row in selected" :key="row.id" class="review-item">
            <v-icon size="18" aria-hidden="true">{{
              canRestore(row) || row.kind === 'hardware' ? icons[row.kind] : 'mdi-information-outline'
            }}</v-icon>
            <div class="identity">
              <strong class="t-body-sm">{{ row.name }}</strong>
              <span class="t-caption">{{ row.chain }} · {{ row.network }} · {{ requirement(row) }}</span>
              <span class="t-caption" v-if="row.noPhrase">{{ t('walletBackup.noPhrase') }}</span>
            </div>
          </div>
        </div>

        <GNote icon="mdi-shield-alert-outline">{{ t('walletBackup.warning') }}</GNote>
        <div class="password-fields">
          <!-- One switch shows or hides both boxes, so the two can be compared by eye. -->
          <label class="field t-body-sm"
            >{{ t('walletBackup.file') }}
            <span class="field-input">
              <input
                :type="showPassword ? 'text' : 'password'"
                ref="password"
                autocomplete="new-password"
                spellcheck="false"
                aria-describedby="file-password-hint"
                @input="update"
                @keydown.enter.prevent="confirm?.focus()"
              />
              <button
                type="button"
                class="reveal"
                :aria-label="t(showPassword ? 'common.hidePassword' : 'common.showPassword')"
                :aria-pressed="showPassword"
                data-test="backup-password-reveal"
                @click.prevent="showPassword = !showPassword"
              >
                <v-icon size="20" aria-hidden="true">{{ showPassword ? 'mdi-eye-off-outline' : 'mdi-eye-outline' }}</v-icon>
              </button>
            </span>
          </label>
          <label class="field t-body-sm"
            >{{ t('walletBackup.confirm') }}
            <span class="field-input">
              <input
                :type="showPassword ? 'text' : 'password'"
                ref="confirm"
                autocomplete="new-password"
                spellcheck="false"
                @input="update"
                @keydown.enter.prevent="download"
              />
              <button
                type="button"
                class="reveal"
                :aria-label="t(showPassword ? 'common.hidePassword' : 'common.showPassword')"
                :aria-pressed="showPassword"
                data-test="backup-confirm-reveal"
                @click.prevent="showPassword = !showPassword"
              >
                <v-icon size="20" aria-hidden="true">{{ showPassword ? 'mdi-eye-off-outline' : 'mdi-eye-outline' }}</v-icon>
              </button>
            </span>
          </label>
        </div>
        <p class="t-caption" id="file-password-hint">{{ t('walletBackup.hint', { min: WALLET_BACKUP_MIN_PASSWORD }) }}</p>
        <p v-if="mismatch" role="status" class="mismatch t-caption">{{ t('walletBackup.mismatch') }}</p>
      </template>
      <GButton v-if="error" tier="secondary" @click="reload">{{ t('walletBackup.retry') }}</GButton>
      <GNote v-if="error" class="mt-2" tone="error" icon="mdi-alert-circle-outline" role="alert">{{
        t('walletBackup.failed')
      }}</GNote>
    </v-card-text>
    <v-card-actions class="export-actions px-0 pb-0">
      <GButton v-if="step !== 'done'" tier="secondary" :disabled="busy" @click="step === 'pick' ? close() : back()">
        {{ t(step === 'pick' ? 'common.cancel' : 'common.back') }}
      </GButton>
      <GButton v-else tier="secondary" class="verify-file" :disabled="busy" @click="savedFile?.click()">{{
        t('walletBackup.check')
      }}</GButton>
      <v-spacer />
      <GButton
        v-if="step === 'pick'"
        tier="primary"
        class="review-wallets"
        :disabled="busy || !selected.length || error"
        @click="review"
      >
        {{ t('walletBackup.review') }}
      </GButton>
      <GButton
        v-else-if="step === 'review'"
        tier="primary"
        class="download-wallets"
        :loading="busy"
        :disabled="!ready || error"
        @click="download"
      >
        <v-icon start>mdi-download</v-icon>{{ t('walletBackup.download') }}
      </GButton>
      <GButton v-else tier="primary" class="backup-done" @click="close">{{ t('common.done') }}</GButton>
    </v-card-actions>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { sha256 } from '@noble/hashes/sha2.js';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GNote from '@/shared/components/GNote.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { getAllWallets } from '@/db/gero-db';
import type { Wallet } from '@/models/types';
import {
  listWalletBackups,
  prepareWalletRecords,
  validBackupPassword,
  WALLET_BACKUP_MIN_PASSWORD,
  type BackupChoice,
} from '@/shared/utils/walletBackup';

import { runArchiveTask } from '@/shared/utils/archiveTask';
const controller = new AbortController();
const changed = ref(false);
// The isolated import test can only review the batch it just authenticated.
// In Settings the caller unmounts us on lock, exit or wallet change.
const props = defineProps<{ batchIds?: readonly number[] }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useTranslation();
const icons: Record<BackupChoice['kind'], string> = {
  hardware: 'mdi-usb',
  google: 'mdi-google',
  passkey: 'mdi-fingerprint',
  password: 'mdi-lock-outline',
  watch: 'mdi-eye-outline',
  reference: 'mdi-information-outline',
};
const busy = ref(true);
const error = ref(false);
const step = ref<'pick' | 'review' | 'done'>('pick');
const filename = ref('');
const savedFile = ref<HTMLInputElement>();
const fileCheck = ref<'matches' | 'different'>();
let fileDigest: Uint8Array | undefined;
let fileSize = 0;
const choices = shallowRef<BackupChoice[]>([]);
const ids = ref(new Set<number>());
const selected = computed(() => choices.value.filter(w => ids.value.has(w.id)));
function category(row: BackupChoice) {
  if (row.kind === 'hardware') return 'deviceHeading';
  if (row.needsOriginalRecovery || (row.kind !== 'password' && row.kind !== 'passkey')) return 'referenceHeading';
  return row.unavailable ? 'waiting' : 'restorable';
}
const canRestore = (row: BackupChoice) => category(row) === 'restorable';
function requirement(row: BackupChoice) {
  const label = row.needsOriginalRecovery
    ? 'walletImport.extraLock'
    : category(row) === 'waiting'
      ? 'walletBackup.unavailable'
      : 'walletBackup.' + row.kind;
  return t(label);
}
const restorable = computed(() => selected.value.filter(canRestore).length);
const waiting = computed(() => selected.value.filter(row => category(row) === 'waiting').length);
const devices = computed(() => selected.value.filter(row => row.kind === 'hardware').length);
const references = computed(() => selected.value.length - restorable.value - waiting.value - devices.value);
const sections = computed(() =>
  ['restorable', 'deviceHeading', 'waiting', 'referenceHeading']
    .map(section => {
      const map = new Map<string, BackupChoice[]>();
      for (const row of choices.value) {
        if (category(row) !== section) continue;
        const key = row.chain + ' · ' + row.network;
        if (!map.has(key)) map.set(key, []);
        map.get(key)!.push(row);
      }
      return {
        title: 'walletBackup.' + section,
        groups: Array.from(map, ([network, rows]) => ({
          network,
          rows,
          count: rows.filter(r => ids.value.has(r.id)).length,
        })),
      };
    })
    .filter(s => s.groups.length)
);
const reviewPanel = ref<{ $el: HTMLElement }>();
const password = ref<HTMLInputElement>();
const confirm = ref<HTMLInputElement>();
const ready = ref(false);
const mismatch = ref(false);
/** Both password boxes show their text. Off again whenever the boxes are cleared. */
const showPassword = ref(false);
let disposed = false;

async function profile(): Promise<Wallet[]> {
  const rows: Wallet[] = Object.values(await getAllWallets());
  const batch = props.batchIds;
  return batch ? rows.filter(w => batch.includes(w.parentWalletId ?? w.id)) : rows;
}

onMounted(reload);
async function reload() {
  busy.value = true;
  error.value = false;
  ids.value.clear();
  back();
  try {
    const rows = await profile();
    if (!disposed) choices.value = listWalletBackups(rows);
  } catch {
    error.value = true;
  } finally {
    busy.value = false;
  }
}

function toggle(rows: BackupChoice[]) {
  if (busy.value || step.value !== 'pick') return;
  const remove = rows.every(r => ids.value.has(r.id));
  for (const { id } of rows) {
    if (remove) ids.value.delete(id);
    else ids.value.add(id);
  }
}

function update() {
  const first = password.value?.value ?? '';
  const second = confirm.value?.value ?? '';
  mismatch.value = !!second && first !== second;
  ready.value = validBackupPassword(first) && first === second;
}
function clearInputs() {
  if (password.value) password.value.value = '';
  if (confirm.value) confirm.value.value = '';
  ready.value = mismatch.value = false;
  showPassword.value = false;
}
function back() {
  error.value = false;
  clearInputs();
  step.value = 'pick';
}
async function review() {
  if (!selected.value.length || busy.value || error.value) return;
  changed.value = false;
  step.value = 'review';
  await nextTick();
  // Keep the review and warning visible until the user tabs to the fields.
  reviewPanel.value?.$el?.focus({ preventScroll: true });
}
function dispose() {
  controller.abort();
  disposed = true;
  fileDigest = undefined;
  clearInputs();
  ids.value.clear();
  choices.value = [];
}
function close() {
  dispose();
  emit('close');
}
onBeforeUnmount(dispose);

// Compare only to this session's encrypted download. The selected file is
// never parsed, uploaded or used to update the wallet database.
async function verifyDownload() {
  const file = savedFile.value?.files?.[0];
  if (!file || !fileDigest || busy.value || disposed) return;
  savedFile.value!.value = '';
  busy.value = true;
  try {
    const digest = file.size === fileSize ? sha256(new Uint8Array(await file.arrayBuffer())) : undefined;
    if (disposed) return;
    fileCheck.value = digest && fileDigest.every((v, i) => digest[i] === v) ? 'matches' : 'different';
  } catch {
    fileCheck.value = 'different';
  } finally {
    busy.value = false;
  }
}

async function download() {
  if (busy.value || disposed || error.value || step.value !== 'review') return;
  update();
  if (!ready.value) return;
  busy.value = true;
  try {
    const rows = await profile();
    if (disposed) return;
    update();
    if (!ready.value) return;
    let records;
    try {
      records = prepareWalletRecords(rows, selected.value);
    } catch {
      changed.value = true;
      await reload();
      return;
    }
    const saving = runArchiveTask({ action: 'seal', records, password: password.value!.value }, controller.signal);
    clearInputs();
    const contents = await saving;
    if (disposed) return;
    clearInputs();
    const data = new TextEncoder().encode(contents);
    fileDigest = sha256(data);
    fileSize = data.byteLength;
    const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    try {
      const link = document.createElement('a');
      filename.value = 'gero-wallets-' + new Date().toISOString().slice(0, 10) + '.json';
      link.download = filename.value;
      link.href = url;
      link.click();
      step.value = 'done';
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  } catch {
    error.value = true;
  } finally {
    clearInputs();
    busy.value = false;
  }
}
</script>

<style scoped>
.password-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
  column-gap: var(--g-s-3);
  align-items: end;
}
.password-fields input {
  min-width: 0;
}
.wallet-export {
  flex: 1 1 auto;
  overflow-y: auto;
  min-height: 0;
  scrollbar-gutter: stable;
}
.export-actions {
  flex: 0 0 auto;
  margin-top: auto;
}
.wallet-counts {
  margin-bottom: var(--g-s-3);
  color: var(--g-text-0);
}
@media (max-height: 480px) {
  .export-actions {
    padding-top: 0;
  }
}

.wallet-export {
  text-align: start;
  color: var(--g-text-0);
  overflow-wrap: anywhere;
}
.selection-bar,
.check,
.filename,
.review-item {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
}
.selection-bar {
  flex-wrap: wrap;
  justify-content: space-between;
  padding: var(--g-s-2) var(--g-s-3);
}
.check {
  cursor: pointer;
}
.check input {
  width: 18px;
  height: 18px;
  flex: none;
  accent-color: var(--g-accent);
  cursor: pointer;
}
.wallet-export input:focus-visible {
  outline: 2px solid var(--g-accent);
  outline-offset: 2px;
}
.network,
.review-list {
  margin-block: var(--g-s-2);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-card);
  overflow: hidden;
}
.network-label,
.wallet-choice,
.review-item {
  padding: var(--g-s-3);
}
.network-label {
  background: var(--g-raised);
  font-weight: 600;
}
.network-label span {
  margin-inline-start: auto;
}
.wallet-choice,
.review-item + .review-item {
  border-top: 1px solid var(--g-hairline-1);
}
.wallet-choice:hover {
  background: var(--g-hairline-1);
}
.wallet-choice.chosen {
  background: color-mix(in srgb, var(--g-accent) 9%, transparent);
}
.identity {
  display: grid;
  gap: var(--g-s-1);
  min-width: 0;
  flex: 1;
}
.identity strong {
  color: var(--g-text-0);
  font-weight: 600;
}
.wallet-export .identity .t-caption,
.wallet-choice > .v-icon {
  color: var(--g-text-1);
}
.wallet-choice.chosen > .v-icon,
.filename .v-icon,
.review-item .v-icon {
  color: var(--g-accent);
}
.review-item {
  padding-block: var(--g-s-2);
}
.field,
.filename {
  margin-top: var(--g-s-4);
}
.field {
  display: block;
  font-weight: 600;
}
.field input {
  display: block;
  width: 100%;
  background: var(--g-hairline-1);
  border: 1px solid var(--g-hairline-3);
  border-radius: var(--g-r-control);
  padding: var(--g-s-3);
  margin-block: var(--g-s-2);
  color: var(--g-text-0);
}
/* The box with its show/hide button inside the right edge. */
.field-input {
  position: relative;
  display: block;
}
.field-input input {
  padding-right: var(--g-s-6);
}
.field-input .reveal {
  position: absolute;
  top: 50%;
  right: var(--g-s-2);
  transform: translateY(-50%);
  display: inline-flex;
  padding: var(--g-s-1);
  background: none;
  border: 0;
  border-radius: var(--g-r-chip);
  color: var(--g-text-2);
  cursor: pointer;
}
.field-input .reveal:hover {
  color: var(--g-text-0);
}
.wallet-export .mismatch {
  color: var(--g-error);
}
.export-actions {
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
@media (max-width: 480px) {
  .export-actions :deep(.g-btn) {
    flex: 1 1 100%;
    margin: 0;
  }
  .export-actions :deep(.v-spacer) {
    display: none;
  }
}
</style>
