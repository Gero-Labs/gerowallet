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
    :title="t(eternl ? 'reconnect.eternl' : 'walletImport.gero')"
    :subtitle="t(subtitle)"
    @close="close"
  >
    <EternlProgress v-if="eternl" :phase="phase" />
    <v-card-text
      ref="panel"
      tabindex="-1"
      :key="stage"
      class="restore-body px-1 py-3"
      :class="{ 'restore-body--eternl': eternl, 'glass-tiers-lit': eternl }"
      :data-restore="stage"
    >
      <h3 v-if="eternl" class="stage-heading t-title">{{ t(heading) }}</h3>
      <template v-if="stage === 'file'">
        <p class="t-body">{{ t(eternl ? 'reconnect.eternlHint' : 'walletImport.local') }}</p>
        <EternlBackupCard v-if="eternl" class="mt-4" :file-name="file?.name" @choose="chooseFile" />
        <label v-else class="field t-body-sm"
          >{{ t('walletImport.choose') }}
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
        <GNote v-if="!available.length && !busy && !error" tone="info" role="status" icon="mdi-information-outline">
          {{ t(emptyReason) }}
        </GNote>
        <div class="rows">
          <div
            v-for="item of stage === 'pick' ? choices : selected"
            :key="item.index"
            class="restore-row"
            :class="{ 'glass-tier': eternl, chosen: !item.issue && ids.includes(item.index), blocked: !!item.issue }"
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
              <v-icon v-else size="20" color="var(--g-accent)">mdi-check-circle-outline</v-icon>
              <span class="identity">
                <strong class="t-body">{{ item.name }}</strong>
                <span v-if="item.chain" class="t-caption"
                  >{{ item.chain }} · {{ item.network
                  }}<template v-if="item.accounts.length"> · {{ accountList(item) }}</template></span
                >
                <span v-if="item.noPhrase" class="t-caption">{{ t('walletBackup.noPhrase') }}</span>
                <span v-if="item.issue === 'hardware' && item.hardware" class="t-caption" data-test="hardware-pair">
                  <v-icon size="16" aria-hidden="true">mdi-usb</v-icon>
                  {{ t('walletImport.hardwarePair', { device: item.hardware }) }}
                </span>
                <span v-else-if="item.issue" class="t-caption">{{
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
                  {{ t(stage === 'review' ? 'reconnect.matched' : 'reconnect.device', { device: item.hardware }) }}
                </span>
                <span v-else-if="stage === 'pick'" class="t-caption">{{
                  t(item.eternl ? 'walletImport.eternlSoftware' : item.passkey ? 'walletBackup.passkey' : 'walletBackup.password')
                }}</span>
                <span v-if="item.rebind && stage === 'pick'" class="t-caption">{{ t('walletImport.rebind') }}</span>
              </span>
            </label>
          </div>
        </div>
        <p v-if="available.length && (stage === 'pick' || ready.length)" class="t-body-sm">
          {{
            t(
              stage === 'pick'
                ? available.some(w => w.hardware)
                  ? 'walletImport.reconnectHint'
                  : 'walletImport.checkHint'
                : eternl
                  ? 'walletImport.eternlCommitHint'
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
          <div class="restore-row chosen" :class="{ 'glass-tier': eternl }">
            <v-icon color="var(--g-accent)">{{
              current.hardware
                ? 'mdi-usb'
                : current.eternl
                  ? 'mdi-wallet-outline'
                  : current.passkey
                    ? 'mdi-fingerprint'
                    : 'mdi-lock-outline'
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
          <p class="t-caption mb-2">{{ t('reconnect.backHint') }}</p>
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
        <template v-else-if="current.eternl">
          <p class="t-body">{{ t('walletImport.eternlUnlock') }}</p>
          <label class="field t-body-sm"
            >{{ t('walletImport.eternlPassword') }}
            <input
              type="password"
              ref="field"
              :key="'eternl-' + current.index"
              class="eternl-password"
              autocomplete="off"
              spellcheck="false"
              @input="input"
            />
          </label>
          <fieldset class="protect" :disabled="busy">
            <legend class="t-body-sm">{{ t('walletImport.protectWith') }}</legend>
            <label class="protect-choice glass-tier t-body-sm" :class="{ 'protect-choice--on': protectKind === 'password' }"
              ><input type="radio" value="password" v-model="protectKind" class="protect-password" />
              <v-icon size="20" aria-hidden="true">mdi-lock-outline</v-icon>
              {{ t('walletImport.protectPassword') }}</label
            >
            <label class="protect-choice glass-tier t-body-sm" :class="{ 'protect-choice--on': protectKind === 'passkey' }"
              ><input type="radio" value="passkey" v-model="protectKind" class="protect-passkey" />
              <v-icon size="20" aria-hidden="true">mdi-fingerprint</v-icon>
              {{ t('walletImport.protectPasskey') }}</label
            >
          </fieldset>
          <template v-if="protectKind === 'password'">
            <label class="field t-body-sm"
              >{{ t('walletImport.newPassword') }}
              <input
                type="password"
                ref="newField"
                :key="'new-' + current.index"
                class="eternl-new"
                autocomplete="new-password"
                spellcheck="false"
                @input="input"
              />
            </label>
            <label class="field t-body-sm"
              >{{ t('walletImport.confirmNewPassword') }}
              <input
                type="password"
                ref="confirmField"
                :key="'confirm-' + current.index"
                class="eternl-confirm"
                autocomplete="new-password"
                spellcheck="false"
                @input="input"
                @keydown.enter.prevent="advance"
              />
            </label>
            <p class="t-caption">{{ t('walletImport.passwordRule') }}</p>
          </template>
          <p v-else class="t-caption">{{ t('walletImport.passkeyHint') }}</p>
          <GNote tone="info" icon="mdi-information-outline">{{ t('walletImport.eternlNoPhrase') }}</GNote>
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
        <label v-if="!current.passkey && !current.hardware && !current.eternl" class="field t-body-sm"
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
      <GButton tier="primary" class="restore-next" :disabled="disabled" :loading="busy" @click="advance">{{
        action
      }}</GButton>
    </v-card-actions>
  </BaseDialog>
</template>
<script setup lang="ts">
import { watch, computed, ref, shallowRef, nextTick, onBeforeUnmount, defineAsyncComponent } from 'vue';
import { Network, WalletType } from '@/models/types';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { WALLET_BACKUP_LIMIT } from '@/shared/utils/walletBackup';
import { getAllWallets } from '@/db/gero-db';
import GeroStore from '@/stores/geroStore';
import type { DeviceRead } from './hardware';
import networks, { type NetworkInfo } from '@/utils/networks';
import { networkAvailable } from '@/shared/utils/walletAvailability';
import EternlBackupCard from './EternlBackupCard.vue';
import EternlProgress from './EternlProgress.vue';
import { beginWalletRestore, type EternlProtection, type RestoreChoice } from './restore';
import { EternlUnlockError } from '../eternl/softwareSeal';
import { isSetupSpendingPassword } from '@/shared/utils/spendingPasswordRule';

const props = defineProps<{ eternl?: boolean }>();
const StepConnect = defineAsyncComponent(() => import('../components/WalletOnboarding/steps/StepConnect.vue'));
const connector = ref<{ connect: () => Promise<void>; scanning?: boolean }>();
const attempt = ref(0);
type Stage = 'file' | 'pick' | 'verify' | 'review' | 'done';
const emit = defineEmits<{ close: []; done: []; pair: [network: NetworkInfo] }>();
const { t } = useTranslation();
function accountList(item: RestoreChoice) {
  return item.accounts
    .map(({ name, index }) => (name ? name + ' (#' + index + ')' : t('accounts.label', { index })))
    .join(', ');
}
const stage = ref<Stage>('file');
const file = shallowRef<File>();
const choices = shallowRef<RestoreChoice[]>([]);
const ids = ref<number[]>([]);
const available = computed(() => choices.value.filter(item => !item.issue));
// Nothing in the file can be imported, but it lists a hardware wallet Gero could not check from
// the file: the way forward is the normal pairing screen, on that wallet's network.
const pairNetwork = computed(() => {
  if (available.value.length) return undefined;
  for (const item of choices.value) {
    if (!item.hardware || (item.issue !== 'hardware' && item.issue !== 'unavailable')) continue;
    const network = networks.resolveNetwork(item.chain, item.network);
    if (network?.supportedHardware && networkAvailable(network)) return network;
  }
  return undefined;
});
const emptyReason = computed(() => {
  const rows = choices.value;
  if (rows.length && rows.every(item => item.issue === 'duplicate'))
    return rows.length === 1 ? 'walletImport.singleDuplicate' : 'walletImport.allDuplicates';
  return pairNetwork.value ? 'walletImport.pairInstead' : 'walletImport.none';
});
const selected = computed(() =>
  available.value
    .filter(item => ids.value.includes(item.index))
    .sort((a, b) => Number(!!a.hardware) - Number(!!b.hardware))
);
const ready = selected;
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
// An Eternl software wallet: how Gero protects it, and its new password fields (values are
// read from the inputs when needed, never kept in reactive state).
const protectKind = ref<EternlProtection['kind']>('password');
const newField = ref<HTMLInputElement>();
const confirmField = ref<HTMLInputElement>();
const eternlReady = ref(false);
watch(protectKind, () => input());
const panel = ref<{ $el: HTMLElement }>();
const filled = ref(false);
const controller = new AbortController();
const { signal } = controller;
let session: Awaited<ReturnType<typeof beginWalletRestore>> | undefined;
const checked = new Set<number>();
// The Eternl import names each step in the panel, so its subtitle stays the same throughout.
const heading = computed(() => 'walletImport.' + (stage.value === 'file' ? 'eternlHeading' : stage.value));
const subtitle = computed(() => 'walletImport.' + (props.eternl ? 'eternlSubtitle' : stage.value));
const PHASE: Record<Stage, number> = { file: 0, pick: 1, verify: 2, review: 3, done: 4 };
const phase = computed(() => PHASE[stage.value]);
const action = computed(() => {
  if (stage.value === 'done') return t('common.done');
  if (stage.value === 'review' && error.value) return t('walletImport.retry');
  if (stage.value === 'verify' && current.value?.eternl)
    return t(protectKind.value === 'passkey' ? 'walletImport.eternlImportPasskey' : 'walletImport.eternlImport');
  if (stage.value === 'verify' && current.value?.hardware === WalletType.Keystone)
    return t(connector.value?.scanning ? 'reconnect.scanWaiting' : 'reconnect.scan');
  if (stage.value === 'verify' && current.value?.hardware)
    return t('reconnect.connect', { device: current.value.hardware });
  if (stage.value === 'review') return t('walletImport.save', { count: selected.value.length });
  if (stage.value === 'verify')
    return t(current.value?.passkey ? 'walletImport.passkeyButton' : 'walletImport.verifyButton');
  if (stage.value === 'pick' && pairNetwork.value) return t('welcome.pairHardwareWallet');
  return t(stage.value === 'file' ? 'walletImport.unlock' : 'common.continue');
});
const disabled = computed(
  () =>
    busy.value ||
    (stage.value === 'file' && (!file.value || !filled.value)) ||
    (stage.value === 'pick' && !selected.value.length && !pairNetwork.value) ||
    (stage.value === 'verify' &&
      (current.value?.hardware
        ? !connector.value || !!connector.value.scanning
        : current.value?.eternl
          ? !eternlReady.value
          : !current.value?.passkey && !filled.value))
);

function clearField() {
  for (const box of [field.value, newField.value, confirmField.value]) if (box) box.value = '';
  filled.value = false;
  eternlReady.value = false;
}
function input() {
  filled.value = !!field.value?.value;
  const next = newField.value?.value ?? '';
  eternlReady.value =
    filled.value &&
    (protectKind.value === 'passkey' || (isSetupSpendingPassword(next) && next === confirmField.value?.value));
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
  if (stage.value === 'file') return close();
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

/** The message for an Eternl software wallet that was not imported. Never the error's own text. */
function eternlFailure(failure: unknown): string {
  if (failure instanceof EternlUnlockError) return failure.reason === 'password' ? 'eternlWrongPassword' : 'eternlMismatch';
  const name = failure instanceof Error ? failure.name : '';
  if (name === 'PrfUnsupportedError') return 'passkeyUnsupported';
  // The registration helper answers a dismissed prompt with PasskeyCancelledError.
  if (name === 'PasskeyCancelledError' || name === 'NotAllowedError' || name === 'AbortError') return 'passkeyNotCreated';
  return 'verifyFailed';
}

async function advance() {
  if (disabled.value || signal.aborted) return;
  if (stage.value === 'done') return emit('done');
  if (stage.value === 'pick' && pairNetwork.value) {
    // Leave the import (nothing from the file is kept) and open the pairing screen.
    const network = pairNetwork.value;
    dispose();
    return emit('pair', network);
  }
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
      if (current.value.eternl) {
        const index = current.value.index;
        const protection: EternlProtection =
          protectKind.value === 'passkey'
            ? { kind: 'passkey' }
            : { kind: 'password', password: newField.value?.value ?? '' };
        const importing = session.importEternl(index, field.value?.value ?? '', protection);
        clearField();
        await importing;
        signal.throwIfAborted();
        checked.add(index);
        nextCheck();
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
  } catch (failure) {
    clearField();
    if (!signal.aborted)
      error.value =
        stage.value === 'file'
          ? 'openFailed'
          : stage.value === 'verify'
            ? current.value?.hardware
              ? 'deviceCancelled'
              : current.value?.eternl
                ? eternlFailure(failure)
              : current.value?.passkey
                ? // The prompt pins this wallet's own credential, so a failure means it was not
                  // reachable from this browser (or was cancelled): say where it can be, and the way out.
                  'passkeyUnavailable'
                : 'verifyFailed'
            : 'saveFailed';
    // An Eternl attempt empties its password boxes (clearField), so the button stays off until the
    // Eternl spending password is typed again: the message says so, and the cursor waits there.
    if (!signal.aborted && stage.value === 'verify' && current.value?.eternl) void nextTick(() => field.value?.focus());
  } finally {
    busy.value = false;
  }
}
</script>
<style scoped lang="scss">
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
.protect {
  border: 0;
  margin: var(--g-s-4) 0 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--g-s-2);
}
.protect legend {
  margin-bottom: var(--g-s-2);
  font-weight: 600;
}
.protect-choice {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  padding: var(--g-s-3);
  cursor: pointer;
}
.protect-choice:hover {
  @include g-glass-tier-hover;
}
.protect-choice--on,
.protect-choice--on:hover {
  @include g-glass-tier-active;
}
.protect-choice input {
  flex: none;
  accent-color: var(--g-accent);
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
/* The Eternl import: each wallet is its own card, and each step arrives with a short rise. */
.restore-body--eternl {
  animation: arrive var(--g-dur-base) var(--g-ease);
}
@keyframes arrive {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .restore-body--eternl {
    animation: none;
  }
}
.stage-heading {
  margin: 0 0 var(--g-s-2);
  line-height: 1.25;
}
.restore-body--eternl .rows {
  display: grid;
  gap: var(--g-s-2);
  overflow: visible;
  border: 0;
  border-radius: 0;
}
.restore-body--eternl .rows .restore-row.chosen {
  @include g-glass-tier-active;
}
.restore-body--eternl .select-all {
  padding-inline: var(--g-s-3);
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
.restore-body--eternl .identity {
  gap: 0;
}
.restore-actions {
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
@media (max-width: 480px) {
  .protect {
    grid-template-columns: minmax(0, 1fr);
  }
  .restore-actions :deep(.g-btn) {
    flex: 1 1 100%;
    margin: 0;
  }
  .restore-actions :deep(.v-spacer) {
    display: none;
  }
}
</style>
