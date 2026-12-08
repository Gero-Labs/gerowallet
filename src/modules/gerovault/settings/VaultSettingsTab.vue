<template>
  <!-- The vault's Settings tab (GV-35, phase 1), as the design canvas draws it ("Vault: Settings tab"). -->
  <div class="vault-settings" data-test="vault-settings">
    <div class="vault-settings__main">
      <!-- Names on this device. A name never replaces an address: the approval sheet shows them in full (GV-62). -->
      <section class="glass-panel vault-settings__card" aria-labelledby="vault-settings-names" data-test="vault-settings-names">
        <div class="vault-settings__head">
          <h2 id="vault-settings-names" class="t-heading">{{ $t('gerovault.settings.names.title') }}</h2>
          <p class="t-body-sm vault-settings__text">{{ $t('gerovault.settings.names.hint') }}</p>
        </div>
        <v-text-field
          v-model="vaultName"
          :label="$t('gerovault.settings.names.vault')"
          variant="outlined"
          density="compact"
          hide-details="auto"
          :maxlength="MAX_NAME"
          data-test="vault-settings-name"
        />
        <div class="vault-settings__owners">
          <span class="t-body-sm vault-settings__strong">{{ $t('gerovault.settings.names.people') }}</span>
          <div v-for="row in rows" :key="row.credential" class="glass-tier vault-settings__owner" :data-test="`vault-settings-owner-${row.credential}`">
            <span class="vault-settings__avatar" aria-hidden="true">{{ row.initial }}</span>
            <div class="vault-settings__owner-fields">
              <v-text-field
                v-model="labels[row.credential]"
                :label="row.role"
                variant="outlined"
                density="compact"
                hide-details="auto"
                :maxlength="MAX_NAME"
                :data-test="`vault-settings-label-${row.credential}`"
              />
              <span class="g-mono t-caption vault-settings__key">{{ row.key }}</span>
            </div>
            <span class="vault-settings__pill" :class="{ 'vault-settings__pill--acc': row.source === 'here' }" data-test="vault-settings-source">{{ $t(`gerovault.settings.names.source.${row.source}`) }}</span>
          </div>
        </div>
        <GNote v-if="namesError" tone="error" role="alert" data-test="vault-settings-names-error">{{ namesError }}</GNote>
        <div class="vault-settings__actions">
          <span v-if="namesSaved" class="t-caption vault-settings__saved" role="status" data-test="vault-settings-names-saved">{{ $t('gerovault.settings.names.saved') }}</span>
          <GButton tier="primary" :disabled="!namesChanged || savingNames" :loading="savingNames" data-test="vault-settings-save-names" @click="saveNames()">{{ $t('gerovault.settings.names.save') }}</GButton>
        </div>
      </section>

      <!-- The vault's look on this device: picture, banner and description (accepted vaults only). -->
      <section v-if="record.status === 'accepted'" class="glass-panel vault-settings__card" aria-labelledby="vault-settings-look" data-test="vault-settings-look">
        <div class="vault-settings__head">
          <h2 id="vault-settings-look" class="t-heading">{{ $t('gerovault.look.settings.title') }}</h2>
          <p class="t-body-sm vault-settings__text">{{ $t('gerovault.look.settings.hint') }}</p>
        </div>
        <div class="vault-settings__look">
          <div class="vault-settings__look-preview" data-test="vault-settings-look-preview">
            <VaultLookBanner :look="record.look" />
            <VaultLookAvatar class="vault-settings__look-avatar" :look="record.look" :name="record.name" size="sm" />
          </div>
          <p class="t-body-sm vault-settings__look-text" :class="{ 'vault-settings__look-text--none': !lookDescription }" data-test="vault-settings-look-description">
            {{ lookDescription || $t('gerovault.look.settings.none') }}
          </p>
          <GButton tier="secondary" data-test="vault-settings-customize" @click="lookOpen = true">{{ $t('gerovault.look.customize') }}</GButton>
        </div>
      </section>

      <!-- Notifications for this vault, per event. The worker reads them when a push arrives. -->
      <section class="glass-panel vault-settings__card" aria-labelledby="vault-settings-notify" data-test="vault-settings-notify">
        <div class="vault-settings__head">
          <h2 id="vault-settings-notify" class="t-heading">{{ $t('gerovault.settings.notify.title') }}</h2>
          <p class="t-body-sm vault-settings__text">{{ $t('gerovault.settings.notify.hint') }}</p>
        </div>
        <div class="vault-settings__toggles">
          <div v-for="group in VAULT_NOTIFY_GROUPS" :key="group" class="vault-settings__toggle">
            <span class="vault-settings__toggle-text">
              <span class="t-body vault-settings__strong">{{ $t(`gerovault.settings.notify.${group}.title`) }}</span>
              <span class="t-caption">{{ $t(`gerovault.settings.notify.${group}.hint`) }}</span>
            </span>
            <v-switch
              :model-value="notifyOn(group)"
              color="primary"
              density="compact"
              hide-details
              inset
              :disabled="savingNotify === group"
              :aria-label="$t(`gerovault.settings.notify.${group}.title`)"
              :data-test="`vault-settings-notify-${group}`"
              @update:model-value="(on: boolean | null) => setNotify(group, on === true)"
            />
          </div>
        </div>
        <GNote v-if="notifyError" tone="error" role="alert" data-test="vault-settings-notify-error">{{ notifyError }}</GNote>
      </section>

      <!-- The recovery package (GV-14): last export and whether the vault changed since. -->
      <RecoveryPackagePanel :record="record" :wallet-id="walletId" />
    </div>

    <aside class="vault-settings__aside">
      <!-- DECISION 13: settlement depth is information, not a setting. -->
      <section class="glass-panel vault-settings__card vault-settings__card--tight" aria-labelledby="vault-settings-settle" data-test="vault-settings-settle">
        <h2 id="vault-settings-settle" class="t-body-lg">{{ $t('gerovault.settings.settle.title') }}</h2>
        <dl class="vault-settings__kv">
          <dt>{{ $t('gerovault.settings.settle.received') }}</dt><dd>{{ $t('gerovault.settings.settle.receivedValue') }}</dd>
          <dt>{{ $t('gerovault.settings.settle.final') }}</dt><dd>{{ $t('gerovault.settings.settle.finalValue') }}</dd>
        </dl>
        <p class="t-caption vault-settings__text">{{ $t('gerovault.settings.settle.note') }}</p>
      </section>

      <!-- Leaving or winding down: Close out (GV-91) and Remove from this wallet (GV-90). -->
      <section class="glass-panel vault-settings__card vault-settings__card--tight" aria-labelledby="vault-settings-leave" data-test="vault-settings-leave">
        <h2 id="vault-settings-leave" class="t-body-lg">{{ $t('gerovault.settings.leave.title') }}</h2>
        <div v-if="record.status === 'accepted'" class="glass-tier vault-settings__danger">
          <span class="t-body vault-settings__danger-title">{{ $t('gerovault.closeOut.title') }}</span>
          <span class="t-caption vault-settings__text">{{ $t('gerovault.settings.leave.closeOutHint') }}</span>
          <GButton tier="secondary" compact class="vault-settings__danger-button" data-test="vault-settings-close-out" @click="openWindDown('closeOut')">
            {{ $t('gerovault.settings.leave.closeOutButton') }}
          </GButton>
        </div>
        <div v-if="record.status === 'accepted'" class="glass-tier vault-settings__danger">
          <span class="t-body vault-settings__danger-title">{{ $t('gerovault.migrate.title') }}</span>
          <span class="t-caption vault-settings__text">{{ $t('gerovault.settings.leave.migrateHint') }}</span>
          <GButton tier="secondary" compact class="vault-settings__danger-button" data-test="vault-settings-migrate" @click="openWindDown('migrate')">
            {{ $t('gerovault.settings.leave.migrateButton') }}
          </GButton>
        </div>
        <div class="glass-tier vault-settings__danger">
          <span class="t-body vault-settings__danger-title">{{ $t('gerovault.remove.confirm') }}</span>
          <span class="t-caption vault-settings__text">{{ $t('gerovault.settings.leave.removeHint') }}</span>
          <GButton tier="destructive" compact class="vault-settings__danger-button" data-test="vault-settings-remove" @click="removeOpen = true">
            {{ $t('gerovault.settings.leave.removeButton') }}
          </GButton>
        </div>
      </section>
    </aside>

    <VaultLookDialog
      v-if="lookOpen"
      :is-open="lookOpen"
      :record="record"
      :wallet-id="walletId"
      :store="store"
      @close="lookOpen = false"
      @saved="emit('saved', $event)"
    />
    <VaultCloseOutDialog
      v-if="closeOutOpen"
      :is-open="closeOutOpen"
      :vault-id="record.vaultId"
      :mode="windDownMode"
      :prefer-vault-id="preferVaultId"
      :successor-elsewhere="successorElsewhere ?? undefined"
      :successor-elsewhere-wallet-id="successorWalletId"
      @close="closeOutOpen = false"
      @changed="emit('saved', record)"
      @remove="closeOutOpen = false; removeOpen = true"
    />
    <VaultRemoveDialog
      :is-open="removeOpen"
      :record="record"
      :wallet-id="walletId"
      :balance="balance"
      @close="removeOpen = false"
      @removed="onRemoved()"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * The vault's Settings tab (GV-35, phase 1): this device's names for the vault and its people, with
 * where each name came from; which of this vault's events reach this device as notifications (the
 * worker reads them, `proposalService.forPush`); the recovery package; and when a payment counts,
 * as information. Everything here is local to this device: nothing changes on chain or for the
 * co-owners. The phase 2 parts of the issue (the viewer setting, Retire) are out of scope.
 */
import { computed, reactive, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel, writeLabel } from '@/shared/gerovault';
import { vaultStore as defaultVaultStore } from '@/db/vaultStore';
import { VAULT_NOTIFY_GROUPS, type VaultNotifyGroup, type VaultRecord, type VaultStore } from '@/modules/gerovault/contracts';
import { ownLabelOf } from '@/modules/gerovault/spend/display';
import RecoveryPackagePanel from '@/modules/gerovault/recovery/RecoveryPackagePanel.vue';
import type { VaultBalance } from '@/modules/gerovault/detail/balance';
import { GEROVAULT_OVERVIEW_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import VaultRemoveDialog from './VaultRemoveDialog.vue';
import VaultCloseOutDialog from '@/modules/gerovault/closeout/VaultCloseOutDialog.vue';
import VaultLookAvatar from '@/modules/gerovault/look/VaultLookAvatar.vue';
import VaultLookBanner from '@/modules/gerovault/look/VaultLookBanner.vue';
import VaultLookDialog from '@/modules/gerovault/look/VaultLookDialog.vue';

defineOptions({ name: 'VaultSettingsTab' });

const props = defineProps<{
  record: VaultRecord;
  walletId: number;
  /** A test passes its own store. */
  store?: VaultStore;
  /** The vault's balance as the vault page read it, for the Remove dialog; undefined while unknown. */
  balance?: Pick<VaultBalance, 'lovelace' | 'assets'>;
}>();
const emit = defineEmits<{ saved: [record: VaultRecord] }>();

// Remove from this wallet (GV-90): once removed, the vault has no page here any more.
const router = useRouter();
const route = useRoute();
const removeOpen = ref(false);
// Close out (GV-91); the vault page's notice opens either dialog through the query.
const closeOutOpen = ref(false);
// A close-out (GV-91) or a migration (GV-32): the same flow, to any address or to another vault.
const windDownMode = ref<'closeOut' | 'migrate'>('closeOut');
const preferVaultId = ref<string | undefined>(undefined);
function openWindDown(mode: 'closeOut' | 'migrate'): void {
  windDownMode.value = mode;
  closeOutOpen.value = true;
}
watch(() => route?.query, query => {
  // A sweep resumes what the vault started: a migration stays one.
  if (query?.['closeOut'] === '1' && props.record.status === 'accepted') openWindDown(props.record.closeOut?.toVaultId ? 'migrate' : 'closeOut');
  if (query?.['migrate'] === '1' && props.record.status === 'accepted') {
    // A renewal (GV-70) names the new vault it made; the dialog checks it is one of the accepted vaults.
    const to = query?.['to'];
    preferVaultId.value = typeof to === 'string' && /^[0-9a-f]{64}$/.test(to) ? to : undefined;
    openWindDown('migrate');
  }
  if (query?.['remove'] === '1') removeOpen.value = true;
}, { immediate: true });
function onRemoved(): void {
  removeOpen.value = false;
  void router?.push({ name: GEROVAULT_OVERVIEW_ROUTE });
}

/** A name is at most this many characters, as the vault list shows it. */
const MAX_NAME = 64;

const { t } = useTranslation();
const store = props.store ?? defaultVaultStore;

/**
 * A change of owners (GV-110) whose new vault another wallet on this device created ("Replace my
 * key"): read from that wallet, accepted and on this network, so the migration can move there.
 */
const successorElsewhere = shallowRef<VaultRecord | null>(null);
/** The wallet that holds `successorElsewhere`. */
const successorWalletId = shallowRef<number | undefined>(undefined);
/** Read from the store, not the page's record: the change's new vault is written there from Create. */
async function readSuccessorElsewhere(): Promise<void> {
  // A store that cannot be read offers no such vault: only this wallet's own are destinations then.
  try {
    const current = await store.get(props.walletId, props.record.vaultId);
    const change = current?.ownerChange;
    if (!change?.successorVaultId || change.walletId === props.walletId) {
      successorElsewhere.value = null;
      return;
    }
    const found = await store.get(change.walletId, change.successorVaultId);
    successorElsewhere.value = found && found.status === 'accepted' && found.network === props.record.network ? found : null;
    successorWalletId.value = successorElsewhere.value ? change.walletId : undefined;
  } catch {
    successorElsewhere.value = null;
  }
}
watch(() => [props.record, route?.query?.['migrate']] as const, () => { void readSuccessorElsewhere(); }, { immediate: true });

// The vault's look (picture, banner, description): edited in its own dialog, shown here in small.
const lookOpen = ref(false);
const lookDescription = computed(() => (props.record.look?.description ? displayLabel(props.record.look.description) : ''));

type Source = 'you' | 'here' | 'setup' | 'none';
const shortKey = (credential: string): string => `${credential.slice(0, 8)}…${credential.slice(-6)}`;

/** Each participant's name as this device holds it now. */
function currentLabel(record: VaultRecord, credential: string): string {
  const participant = record.participants.find(p => p.credential === credential);
  if (participant?.label !== undefined) return participant.label;
  if (participant?.self) return ownLabelOf(record) ?? '';
  return '';
}

const vaultName = ref('');
const labels = reactive<Record<string, string>>({});
function fill(record: VaultRecord): void {
  vaultName.value = record.name ?? '';
  for (const p of record.participants) labels[p.credential] = currentLabel(record, p.credential);
}
watch(() => props.record, record => fill(record), { immediate: true });

const rows = computed(() => props.record.participants.map((p, i) => {
  const named = labels[p.credential] || currentLabel(props.record, p.credential);
  const source: Source = p.self ? 'you'
    : (props.record.labelsNamedHere ?? []).includes(p.credential) ? 'here'
      : p.label !== undefined ? 'setup' : 'none';
  return {
    credential: p.credential,
    initial: (named.trim()[0] ?? String(i + 1)).toUpperCase(),
    role: t(p.role === 'owner' ? 'gerovault.settings.names.owner' : 'gerovault.settings.names.backup', { n: i + 1 }),
    key: shortKey(p.credential),
    source,
  };
}));

const namesChanged = computed(() => (vaultName.value.trim() !== (props.record.name ?? '')
  || props.record.participants.some(p => (labels[p.credential] ?? '').trim() !== currentLabel(props.record, p.credential))));
const savingNames = ref(false);
const namesError = ref<string | null>(null);
const namesSaved = ref(false);
watch([vaultName, labels], () => { namesSaved.value = false; });

async function saveNames(): Promise<void> {
  if (savingNames.value || !namesChanged.value) return;
  savingNames.value = true;
  namesError.value = null;
  try {
    const name = vaultName.value.trim();
    const changed: Record<string, string | null> = {};
    for (const p of props.record.participants) {
      const typed = (labels[p.credential] ?? '').trim();
      if (typed === currentLabel(props.record, p.credential)) continue;
      changed[p.credential] = typed ? writeLabel(typed) : null;
    }
    const next = await store.update(props.walletId, props.record.vaultId, {
      ...(name !== (props.record.name ?? '') ? { name: name ? writeLabel(name) : null } : {}),
      ...(Object.keys(changed).length > 0 ? { labels: changed } : {}),
    });
    namesSaved.value = true;
    emit('saved', next);
  } catch {
    namesError.value = t('gerovault.settings.names.failed');
  } finally {
    savingNames.value = false;
  }
}

const notifyOn = (group: VaultNotifyGroup): boolean => props.record.notifications?.[group] !== false;
const savingNotify = ref<VaultNotifyGroup | null>(null);
const notifyError = ref<string | null>(null);
async function setNotify(group: VaultNotifyGroup, on: boolean): Promise<void> {
  if (savingNotify.value) return;
  savingNotify.value = group;
  notifyError.value = null;
  try {
    emit('saved', await store.update(props.walletId, props.record.vaultId, { notifications: { [group]: on } }));
  } catch {
    notifyError.value = t('gerovault.settings.notify.failed');
  } finally {
    savingNotify.value = null;
  }
}
</script>

<style scoped lang="scss">
.vault-settings { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: var(--g-s-4); align-items: start; }
.vault-settings__main, .vault-settings__aside { display: flex; flex-direction: column; gap: var(--g-s-4); min-width: 0; }
.vault-settings__card { padding: var(--g-s-5); display: flex; flex-direction: column; gap: var(--g-s-4); min-width: 0; }
.vault-settings__card--tight { padding: var(--g-s-4); gap: var(--g-s-3); }
.vault-settings__card h2 { margin: 0; }
.vault-settings__head { display: flex; flex-direction: column; gap: 2px; }
.vault-settings__text { margin: 0; color: var(--g-text-2); }
.vault-settings__danger { display: flex; flex-direction: column; gap: var(--g-s-2); padding: var(--g-s-4); }
.vault-settings__danger-title { color: var(--g-text-1); }
.vault-settings__danger-button { align-self: flex-start; }
.vault-settings__strong { color: var(--g-text-1); }
.vault-settings__owners { display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-settings__owner { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--g-s-3); align-items: center; padding: var(--g-s-2) var(--g-s-4); }
.vault-settings__avatar { width: 32px; height: 32px; border-radius: var(--g-r-pill); display: grid; place-items: center; background: var(--g-raised); color: var(--g-text-1); font-weight: 600; }
.vault-settings__owner-fields { display: flex; flex-direction: column; gap: var(--g-s-1); min-width: 0; }
.vault-settings__key { color: var(--g-text-3); }
.vault-settings__pill { display: inline-flex; align-items: center; height: 22px; padding: 0 var(--g-s-3); border-radius: var(--g-r-pill); font-size: 12px; border: 1px solid var(--g-hairline-2); color: var(--g-text-2); white-space: nowrap; }
.vault-settings__pill--acc { border-color: var(--g-accent); color: var(--g-text-1); }
.vault-settings__look { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--g-s-4); align-items: center; }
.vault-settings__look-preview { position: relative; width: 168px; height: 56px; display: flex; align-items: center; padding: 0 var(--g-s-2); border-radius: var(--g-r-control); border: 1px solid var(--g-hairline-2); overflow: hidden; }
.vault-settings__look-avatar { position: relative; }
.vault-settings__look-text { margin: 0; color: var(--g-text-2); overflow-wrap: anywhere; }
.vault-settings__look-text--none { color: var(--g-text-3); }
@media (max-width: 600px) { .vault-settings__look { grid-template-columns: minmax(0, 1fr); justify-items: start; } }
.vault-settings__actions { display: flex; justify-content: flex-end; align-items: center; gap: var(--g-s-3); }
.vault-settings__saved { color: var(--g-success); }
.vault-settings__toggles { display: flex; flex-direction: column; }
.vault-settings__toggle { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-4); min-height: 48px; border-bottom: 1px solid var(--g-hairline-1); }
.vault-settings__toggle:last-child { border-bottom: 0; }
.vault-settings__toggle-text { display: flex; flex-direction: column; gap: 2px; }
.vault-settings__kv { display: grid; grid-template-columns: auto 1fr; gap: var(--g-s-1) var(--g-s-3); margin: 0; font-size: 13px; }
.vault-settings__kv dt { color: var(--g-text-3); }
.vault-settings__kv dd { margin: 0; text-align: right; color: var(--g-text-1); }
@media (max-width: 960px) { .vault-settings { grid-template-columns: minmax(0, 1fr); } }
</style>
