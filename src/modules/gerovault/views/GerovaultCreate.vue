<template>
  <div ref="root" class="gerovault-create" :style="{ minHeight: fillHeight }">
    <header class="gerovault-create__header">
      <div class="gerovault-create__title">
        <GButton tier="tertiary" compact :to="{ name: GEROVAULT_OVERVIEW_ROUTE }">
          <v-icon size="small" start aria-hidden="true">mdi-chevron-left</v-icon>{{ $t('common.back') }}
        </GButton>
        <h1 class="t-title">{{ $t('gerovault.createVault') }}</h1>
      </div>
      <div v-if="flow && !walletChanged && !deviceClosed && !stageRefusal && !stageLoading" class="gerovault-create__tools">
        <CreateSteps :step="flow.step.value" :saved="flow.saved.value !== null" :steps="flow.steps.value" />
        <DetailsToggle v-model="detailsOn" :peeking="peeking" />
      </div>
    </header>

    <section v-if="!flow || walletChanged || deviceClosed || stageRefusal" class="glass-panel gerovault-create__unavailable" data-test="create-unavailable">
      <EmptyState icon="mdi-shield-plus-outline" :message="$t('gerovault.createUnavailable')" />
      <p class="t-body-sm gvc-muted">{{ unavailableLine }}</p>
    </section>

    <!-- Closed until the stage's vault count is read (a capped network only). -->
    <p v-else-if="stageLoading" class="t-body-sm gvc-muted" role="status" data-test="create-stage-loading">{{ $t('common.loading') }}</p>

    <template v-else>
      <div class="gerovault-create__layout">
        <div class="gerovault-create__main">
          <!-- A renewal (GV-70): the same people, a later date, and then everything moved. -->
          <GNote v-if="flow.renewalOf.value && !flow.saved.value" icon="mdi-calendar-refresh" role="status" data-test="create-renewal">
            {{ $t('gerovault.create.renew.lead', { name: renewName }) }}
          </GNote>
          <!-- A change of owners (GV-110): the old vault's people as changed, every one with a new key. -->
          <GNote v-if="flow.successorOf.value && !flow.saved.value" icon="mdi-account-switch-outline" role="status" data-test="create-successor">
            {{ $t('gerovault.changeOwners.create.lead', { name: successorName }) }}
            <template v-if="successorNotes.length"><br>{{ successorNotes.join(' ') }}</template>
          </GNote>
          <!-- The limited release (GV-37), said before a vault is made on a capped network. -->
          <GNote v-if="flow.step.value === 'template' && releaseLimits" icon="mdi-information-outline" role="status" data-test="create-release-limits">
            <template v-if="releaseLimits.cap !== null">{{ $t('gerovault.release.createNote', { stage: $t(`gerovault.release.stage${releaseLimits.stage}`), cap: usdText(releaseLimits.cap), count: releaseLimits.count }) }}</template>
            <template v-else>{{ $t('gerovault.release.createNoteCount', { stage: $t(`gerovault.release.stage${releaseLimits.stage}`), count: releaseLimits.count }) }}</template>
          </GNote>
          <TemplateStep v-if="flow.step.value === 'template'" :flow="flow" />
          <template v-else-if="flow.step.value === 'cosigners'">
            <OwnKeysCard :flow="flow" :key-source="keySource" :details="detailsVisible" @cancel-pending="cancelPending($event)" />
            <CosignerCard
              v-for="(draft, i) in flow.drafts.value"
              :key="draft.id"
              :flow="flow"
              :draft="draft"
              :reading="flow.readings.value[i]"
              :position="i + 2"
              :details="detailsVisible"
              :invite="inviteProps"
              @show-qr="qrOpen = true"
            />
            <InviteSetupStatus
              v-if="setupStarted"
              :slots="flow.setup.value?.slots ?? []"
              :ready="flow.cosignersReady.value"
              :building="flow.building.value"
              :rate-limited="flow.busyUntil.value !== null"
              :refresh="flow.refreshSetup"
              @continue="flow.goToVerify()"
            />
            <!-- Viewers and proposers (GV-153): once the setup is on gero-sync, by QR or link. -->
            <KeylessInvitesCard
              v-if="flow.setup.value"
              :setup="flow.setup.value"
              :busy="flow.inviteBusy.value !== null"
              :make-link="(kind, role) => flow!.makeLink(kind, role)"
              :now="now"
              @show-qr="keylessQr = $event"
              @remove="flow.removeKeyless($event)"
              @admit="(deviceId, admit) => flow!.admitKeyless(deviceId, admit)"
              @finish-now="flow.finishKeylessNow()"
            />
            <GNote v-if="setupStarted" icon="mdi-information-outline" role="status" data-test="create-can-close">
              {{ $t('gerovault.invite.setup.canClose', { name: displayLabel(flow.setup.value?.name ?? '') }) }}
            </GNote>
            <InviteBusyNote v-if="flow.busyUntil.value !== null" :until="flow.busyUntil.value" />
            <GNote v-for="(d, i) in flow.setup.value?.duplicates ?? []" :key="`dup-${i}`" icon="mdi-account-multiple-remove-outline" role="status" data-test="create-duplicate-join">
              {{ $t('gerovault.invite.setup.duplicate', { name: displayLabel(d.label) }) }}
            </GNote>
            <GNote v-if="flow.inviteProblem.value && flow.inviteProblem.value.n === undefined && !flow.unlockProblem.value" tone="error" icon="mdi-alert-circle-outline" role="alert">
              {{ inviteProblemLine ? $t(inviteProblemLine.key, inviteProblemLine.params ?? {}) : '' }}
            </GNote>
            <GNote v-if="flow.buildProblem.value" tone="error" icon="mdi-alert-circle-outline" role="alert">
              {{ $t('gerovault.create.buildProblem', { code: flow.buildProblem.value }) }}
            </GNote>
          </template>
          <template v-else-if="flow.step.value === 'backup'">
            <BackupStep :flow="flow" :details="detailsVisible" />
            <GNote v-if="flow.buildProblem.value" tone="error" icon="mdi-alert-circle-outline" role="alert">
              {{ $t('gerovault.create.buildProblem', { code: flow.buildProblem.value }) }}
            </GNote>
          </template>
          <VerifyStep v-else :flow="flow" :details="detailsVisible" />
          <section v-if="flow.successorOf.value && flow.saved.value" class="glass-panel gerovault-create__renewed" data-test="create-successor-move">
            <p class="t-body-sm">{{ $t('gerovault.changeOwners.create.saved', { name: successorName }) }}</p>
            <GButton v-if="successorFromOther" tier="primary" compact :loading="switching" data-test="create-successor-switch" @click="switchAndMove()">
              {{ $t('gerovault.changeOwners.create.switchAndMove', { wallet: fromWalletName }) }}
            </GButton>
            <GButton v-else tier="primary" compact :to="successorMoveTo" data-test="create-successor-move-button">{{ $t('gerovault.create.renew.move', { name: successorName }) }}</GButton>
          </section>
          <section v-if="flow.renewalOf.value && flow.saved.value" class="glass-panel gerovault-create__renewed" data-test="create-renewal-move">
            <p class="t-body-sm">{{ $t('gerovault.create.renew.saved', { name: renewName }) }}</p>
            <GButton tier="primary" compact :to="renewMoveTo" data-test="create-renewal-move-button">{{ $t('gerovault.create.renew.move', { name: renewName }) }}</GButton>
          </section>
        </div>
        <aside class="gerovault-create__aside">
          <VaultSummary :flow="flow" :network-name="networkName" :details="detailsVisible" />
        </aside>
      </div>

      <GNote v-if="flow.saveProblem.value" tone="error" icon="mdi-alert-circle-outline" role="alert">
        {{ $t(saveProblemKey(flow.saveProblem.value), { code: flow.saveProblem.value }) }}
        <!-- Nothing was saved: a new start gives the vault another index. -->
        <div v-if="RESTART_SAVE_PROBLEMS.includes(flow.saveProblem.value)">
          <GButton tier="tertiary" compact data-test="create-start-again" @click="emit('restart')">
            {{ $t('gerovault.create.saveProblem.startAgain') }}
          </GButton>
        </div>
      </GNote>
      <!-- Pinned to the foot of the window on every step: content changing above never moves Back or Continue. -->
      <footer class="gerovault-create__footer glass-chrome">
        <GButton v-if="flow.step.value !== 'template'" :disabled="flow.saved.value !== null || flow.building.value" data-test="create-back" @click="flow.back()">
          {{ $t('common.back') }}
        </GButton>
        <span v-else />
        <span class="gerovault-create__next">
        <GButton v-if="flow.step.value === 'cosigners' && setupStarted && !flow.cosignersReady.value" tier="secondary" :to="{ name: GEROVAULT_OVERVIEW_ROUTE }" data-test="create-done-for-now">
          {{ $t('gerovault.invite.setup.doneForNow') }}
        </GButton>
        <GButton
          v-if="flow.step.value === 'template'"
          tier="primary"
          :disabled="flow.templateIssue.value !== undefined"
          data-test="create-continue"
          @click="flow.goToCosigners()"
        >
          {{ $t('common.continue') }}
        </GButton>
        <GButton
          v-else-if="flow.step.value === 'cosigners'"
          tier="primary"
          :disabled="!flow.cosignersReady.value"
          :loading="flow.building.value"
          data-test="create-continue"
          @click="flow.goToVerify()"
        >
          {{ $t('common.continue') }}
        </GButton>
        <GButton
          v-else-if="flow.step.value === 'backup'"
          tier="primary"
          :disabled="!flow.backupReady.value"
          :loading="flow.building.value"
          data-test="create-continue"
          @click="flow.goToVerify()"
        >
          {{ $t('common.continue') }}
        </GButton>
        <GButton v-else-if="flow.saved.value" tier="primary" :to="vaultRoute" data-test="create-open">
          {{ $t('gerovault.create.openVault') }}
        </GButton>
        <GButton v-else tier="primary" :loading="flow.saving.value" data-test="create-save" @click="flow.save()">
          {{ $t('gerovault.create.save') }}
        </GButton>
        </span>
      </footer>
      <InviteQrDialog v-if="qrOpen" :is-open="qrOpen" :flow="flow" :network="networkName" @close="qrOpen = false" />
      <KeylessQrDialog
        v-if="keylessQr"
        :is-open="keylessQr !== null"
        :role="keylessQr"
        :make-link="(kind, role) => flow!.makeLink(kind, role)"
        :problem-of="() => flow?.inviteProblem.value?.code ?? null"
        :setup="flow.setup.value"
        :withdraw="(hash) => flow!.withdrawLink(hash)"
        @close="keylessQr = null"
      />
    </template>
    <LedgerPromptSheet v-if="keySource === 'ledger'" />
    <KeystonePromptSheet v-if="keySource === 'keystone'" />
    <TrezorPromptSheet v-if="keySource === 'trezor'" />
  </div>
</template>

<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useFillScroller } from '@/shared/composables/useFillScroller';
import { useRoute, useRouter } from 'vue-router';
import DetailsToggle from '@/shared/components/DetailsToggle.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import { useDetailsLayer } from '@/shared/composables/useDetailsLayer';
import { getAllWallets } from '@/db/gero-db';
import { vaultStore } from '@/db/vaultStore';
import { walletStore } from '@/stores/walletStore';
import { geroStore } from '@/stores/geroStore';
import { GEROVAULT_OVERVIEW_ROUTE, GEROVAULT_TAB_ROUTES, GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { renewalFrom } from '@/modules/gerovault/backup/backupCountdown';
import { decodeOwnerChange, successorTerms } from '@/modules/gerovault/changeOwners/changeOwnersModel';
import { successorQuery } from '@/modules/gerovault/create/createEntry';
import { findChangeBySetup, switchToWallet } from '@/modules/gerovault/changeOwners/ownerChangeLinks';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import BackupStep from '@/modules/gerovault/create/BackupStep.vue';
import CosignerCard from '@/modules/gerovault/create/CosignerCard.vue';
import CreateSteps from '@/modules/gerovault/create/CreateSteps.vue';
import OwnKeysCard from '@/modules/gerovault/create/OwnKeysCard.vue';
import TemplateStep from '@/modules/gerovault/create/TemplateStep.vue';
import VaultSummary from '@/modules/gerovault/create/VaultSummary.vue';
import VerifyStep from '@/modules/gerovault/create/VerifyStep.vue';
import { createEligibility, type KeySource } from '@/modules/gerovault/create/eligibility';
import { vaultNetworkOpenNow } from '@/modules/gerovault/release/releaseGate';
import { releaseCapUsd, releaseStage, releaseVaultCount, usdText } from '@/modules/gerovault/release/releaseCaps';
import { stageVaultRoom, vaultCountRefusal, workerStageReservation, type ReplacementClaim, type StageRoomRequest, type VaultCountCheck } from '@/modules/gerovault/release/stageVaultCount';
import { RESTART_SAVE_PROBLEMS, UNAVAILABLE_KEYS, saveProblemKey } from '@/modules/gerovault/create/messages';
import { passKeyMultisigAccountKey, requestMultisigAccountKey } from '@/modules/gerovault/create/ownAccountKey';
import { OwnAccountKeyError } from '@/modules/gerovault/create/ownAccountKeyFlow';
import { useCreateVault } from '@/modules/gerovault/create/useCreateVault';
import { trackUsage } from '@/services/usageCounters/trackUsage';
import { countWhenSet } from '@/services/usageCounters/countWhenSet';
import type { CreateEntryState } from '@/modules/gerovault/create/createEntry';
import { sameVaultKeyWalletIds } from '@/modules/gerovault/create/vaultKeyGroup';
import { createVaultChainReader } from '@/modules/gerovault/chain/vaultChainReader';
import { walletRegisteredKeyHashes } from '@/modules/gerovault/chain/registrationScan';
import InviteBusyNote from '@/modules/gerovault/invites/InviteBusyNote.vue';
import InviteSetupStatus from '@/modules/gerovault/invites/InviteSetupStatus.vue';
import InviteQrDialog from '@/modules/gerovault/invites/InviteQrDialog.vue';
import KeylessInvitesCard from '@/modules/gerovault/invites/KeylessInvitesCard.vue';
import KeylessQrDialog from '@/modules/gerovault/invites/KeylessQrDialog.vue';
import { inviteClient, keystoneAuth, ledgerAuth, passKeyAuth, trezorAuth, type InviteAuth } from '@/modules/gerovault/invites/inviteClient';
import LedgerPromptSheet from '@/modules/gerovault/ledger/LedgerPromptSheet.vue';
import KeystonePromptSheet from '@/modules/gerovault/keystone/KeystonePromptSheet.vue';
import TrezorPromptSheet from '@/modules/gerovault/trezor/TrezorPromptSheet.vue';
import { inviteProblemMessage } from '@/modules/gerovault/invites/messages';
import { useVaultPush } from '@/modules/gerovault/invites/useVaultPush';
import { displayLabel } from '@/shared/gerovault';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { Contact, Wallet } from '@/models/types';
import '@/modules/gerovault/create/createCard.css';

defineOptions({ name: 'GerovaultCreate' });

/** The page reaches the bottom of the window, so its footer (Back, Continue) is always there. */
const root = ref<HTMLElement | null>(null);
const fillHeight = useFillScroller(root);

/**
 * Create a phase 1 vault (standard template) on preprod: name and threshold, this wallet's keys
 * and each cosigner's, the vault every cosigner builds from the same keys, the verification
 * ceremony, and the save. The logic is in `create/`; this page only lays the steps out.
 */
// The flow is the wallet's; a hardware wallet's flag arrives with the flags, after this page may
// have opened, so it holds the page back reactively (`deviceClosed`), as on the Vaults overview.
const eligibility = createEligibility(walletStore.loggedWallet, vaultNetworkOpenNow, () => true);
const deviceClosed = computed(() => { const e = createEligibility(walletStore.loggedWallet); return 'reason' in e && e.reason === 'DEVICE_NOT_OPEN'; });
const keySource: KeySource = eligibility.ok ? eligibility.keySource : 'password';
const { t } = useTranslation();
const route = useRoute();
// "Renew the date" from a vault with a dated backup path (GV-70): the vault this page renews.
const renewId = typeof route.query['renew'] === 'string' && /^[0-9a-f]{64}$/.test(route.query['renew']) ? route.query['renew'] : undefined;
// "Continue setup" from the Vaults overview: the setup this page reopens.
const resumeSetupId = typeof route.query['setup'] === 'string' && /^[0-9a-f]{32}$/.test(route.query['setup']) ? route.query['setup'] : undefined;

/** The credential of one invitation request: a password, the PassKey's root key bytes, or a Google session. */
async function inviteAuth(password: string): Promise<InviteAuth> {
  const wallet = walletStore.loggedWallet;
  if (!wallet || !eligibility.ok || wallet.id !== eligibility.walletId) throw new OwnAccountKeyError('not-found');
  if (keySource === 'passkey') return passKeyAuth(wallet);
  if (keySource === 'ledger') return ledgerAuth(wallet);
  if (keySource === 'keystone') return keystoneAuth(wallet);
  if (keySource === 'trezor') return trezorAuth(wallet);
  return keySource === 'password' ? { password } : {};
}

const flow = eligibility.ok
  ? useCreateVault({
    store: vaultStore,
    walletId: eligibility.walletId,
    network: eligibility.network,
    reader: createVaultChainReader(eligibility.network),
    // Read from the wallet database each time, not the page's copy: a record restored meanwhile counts.
    sameKeyWalletIds: async () => sameVaultKeyWalletIds(eligibility.walletId, await getAllWallets()),
    unlockAccountKey: async (password: string) => {
      const wallet = walletStore.loggedWallet;
      if (!wallet || wallet.id !== eligibility.walletId) throw new OwnAccountKeyError('not-found');
      if (keySource === 'passkey') return passKeyMultisigAccountKey(wallet);
      if (keySource === 'ledger') return (await import('@/modules/gerovault/ledger/ledgerAttester')).ledgerMultisigAccountKey(wallet);
      if (keySource === 'keystone') return (await import('@/modules/gerovault/keystone/keystoneAttester')).keystoneMultisigAccountKey(wallet);
      if (keySource === 'trezor') return (await import('@/modules/gerovault/trezor/trezorAttester')).trezorMultisigAccountKey(wallet);
      return requestMultisigAccountKey(eligibility.walletId, keySource === 'password' ? password : undefined);
    },
    registeredKeyHashes: walletRegisteredKeyHashes,
    stage: {
      check: async adding => {
        const room = await stageVaultRoom(eligibility.network, stageRequest(adding));
        return 'reason' in room ? room.reason : null;
      },
      reserve: async adding => {
        const { check, token } = await workerStageReservation.reserve(eligibility.network, stageRequest(adding));
        return {
          problem: 'reason' in check ? check.reason : null,
          release: async () => { if (token) await workerStageReservation.release(token); },
        };
      },
      replacing: () => replacementClaim(),
    },
    invites: {
      client: inviteClient,
      auth: inviteAuth,
      ...(resumeSetupId ? { resumeSetupId } : {}),
      untitledName: t('gerovault.invite.untitled'),
      // A cosigner answered: the push refreshes the cards at once (the poll is only a slow fallback).
      push: useVaultPush,
    },
  })
  : null;

// A renewal starts from the old vault as this wallet stored it; anything else (another wallet's, no
// backup path, unreadable) leaves an ordinary create.
if (flow && renewId && eligibility.ok && !resumeSetupId) {
  void vaultStore.get(eligibility.walletId, renewId).then(record => {
    const terms = record && record.status === 'accepted' ? renewalFrom(record) : undefined;
    if (!terms) return;
    flow.prefillRenewal(terms, t('gerovault.create.renew.name', { name: terms.name ?? t('gerovault.vault.title') }).slice(0, 64));
  }).catch(() => undefined);
}
// "Change owners" (GV-110): the vault this page builds a successor for, read from the wallet that
// holds it (this one, or the wallet whose key this one takes). The change must be the one that wallet
// stored on the old vault for this wallet to create: a link alone starts nothing. "Continue setup"
// names the setup only, so a resumed setup is matched to the change that stored its id.
const successorId = typeof route.query['successor'] === 'string' && /^[0-9a-f]{64}$/.test(route.query['successor']) ? route.query['successor'] : undefined;
const fromWalletId = typeof route.query['from'] === 'string' && /^[1-9]\d{0,15}$/.test(route.query['from']) ? Number(route.query['from']) : undefined;
const successorChange = typeof route.query['change'] === 'string' ? route.query['change'] : undefined;
const successorKey = successorQuery(route.query);
/** The wallet that holds the old vault, once the change is found. */
const oldWalletId = ref<number | undefined>(undefined);
const successorFromOther = computed(() => !!flow?.successorOf.value && oldWalletId.value !== undefined && eligibility.ok && oldWalletId.value !== eligibility.walletId);
const oldRecord = shallowRef<VaultRecord | null>(null);

/** Takes the old vault's change for this page, or nothing when it is not one this wallet may carry out. */
function takeChange(record: VaultRecord | undefined, holder: number): void {
  if (!flow || !eligibility.ok || !record || record.status !== 'accepted' || record.network !== eligibility.network || record.closeOut) return;
  const change = record.ownerChange;
  if (!change || change.walletId !== eligibility.walletId || change.successorVaultId) return;
  const plan = decodeOwnerChange(change.change, record);
  const terms = plan ? successorTerms(record, plan) : undefined;
  // This wallet keeps its key and holds the old vault, or takes the key of the wallet that does.
  if (!terms || terms.replacesSelf !== (holder !== eligibility.walletId)) return;
  oldRecord.value = record;
  oldWalletId.value = holder;
  // A resumed setup holds the terms itself: this only links the two, and only its own setup.
  if (resumeSetupId) {
    if (change.setupId === resumeSetupId) flow.markSuccessor(terms);
    return;
  }
  flow.prefillSuccessor(terms, t('gerovault.changeOwners.create.name', { name: terms.fromName ?? t('gerovault.vault.title') }).slice(0, 64));
}
if (flow && eligibility.ok && !renewId) {
  const creator = eligibility.walletId;
  if (successorId) {
    const holder = fromWalletId ?? creator;
    void vaultStore.get(holder, successorId)
      .then(record => (record?.ownerChange?.change === successorChange ? takeChange(record, holder) : undefined))
      .catch(() => undefined);
  } else if (resumeSetupId) {
    // This wallet first (the usual case), then every other wallet of the device ("Replace my key").
    void getAllWallets()
      .catch(() => ({}))
      .then(wallets => findChangeBySetup(vaultStore, [...new Set([creator, ...Object.values(wallets as Record<number, Wallet>).map(w => w.id)])], resumeSetupId, creator))
      .then(found => (found ? takeChange(found.record, found.walletId) : undefined))
      .catch(() => undefined);
  }
}
const successorName = computed(() => {
  const name = flow?.successorOf.value?.name;
  return name ? displayLabel(name) : t('gerovault.vault.title');
});
/** Who is replaced or added, in one line each kind. */
const successorNotes = computed(() => {
  const of = flow?.successorOf.value;
  if (!of) return [];
  const replaced = of.cosigners.filter(c => c.from === 'replaced').map(c => (c.label ? displayLabel(c.label) : t('gerovault.changeOwners.unnamed')));
  const added = of.cosigners.filter(c => c.from === 'added').length;
  return [
    ...(of.replacesSelf ? [t('gerovault.changeOwners.create.selfReplaced')] : []),
    ...(replaced.length ? [t('gerovault.changeOwners.create.replaced', { names: replaced.join(', ') })] : []),
    ...(added ? [t('gerovault.changeOwners.create.added', { n: added })] : []),
  ];
});
const fromWalletName = computed(() => {
  const wallet = oldWalletId.value === undefined ? undefined : geroStore.wallets[oldWalletId.value];
  return wallet ? displayLabel(wallet.name) : t('gerovault.changeOwners.otherWallet');
});
const successorMoveTo = computed(() => ({
  name: GEROVAULT_TAB_ROUTES.settings,
  params: { vaultId: flow?.successorOf.value?.vaultId ?? '' },
  query: { migrate: '1', ...(flow?.saved.value ? { to: flow.saved.value.vaultId } : {}) },
}));

/** Writes where the change stands on the old vault's record, in the wallet that holds it. Never throws. */
async function noteOnOldVault(patch: { setupId?: string; successorVaultId?: string }): Promise<void> {
  const old = oldRecord.value;
  const holder = oldWalletId.value;
  if (!old?.ownerChange || holder === undefined) return;
  try {
    const current = await vaultStore.get(holder, old.vaultId);
    const change = current?.ownerChange;
    // Only the change this page builds: one left or replaced meanwhile is not written over.
    if (!current || !change || change.change !== old.ownerChange.change || change.startedAt !== old.ownerChange.startedAt) return;
    oldRecord.value = await vaultStore.update(holder, old.vaultId, { ownerChange: { ...change, ...patch } });
  } catch {
    // Not written: the old vault's status reads the setup again, and a completed setup names its vault.
  }
}
if (flow) {
  // Once per vault: the setup sets `saved` again for the final manifest and each verified cosigner.
  countWhenSet(flow.saved, () => trackUsage({ type: 'feature_done', subject: 'vault_create' }));
  watch(() => flow.setup.value?.setupId, setupId => {
    if (setupId && flow.successorOf.value && oldRecord.value?.ownerChange?.setupId !== setupId) void noteOnOldVault({ setupId });
  });
  watch(flow.saved, async saved => {
    if (!saved || !flow.successorOf.value || !eligibility.ok) return;
    await noteOnOldVault({ successorVaultId: saved.vaultId });
    // The look carries over on this device (it is device-local, like the name).
    const look = oldRecord.value?.look;
    if (look && !saved.look) await vaultStore.update(eligibility.walletId, saved.vaultId, { look }).catch(() => undefined);
  });
}

/** "Replace my key": the move is proposed from the wallet that holds the old vault, so this switches to it. */
const router = useRouter();
const switching = ref(false);
async function switchAndMove(): Promise<void> {
  const wallet = oldWalletId.value === undefined ? undefined : geroStore.wallets[oldWalletId.value];
  if (!wallet || switching.value) return;
  switching.value = true;
  try {
    if (await switchToWallet(wallet)) await router.push(successorMoveTo.value).catch(() => undefined);
  } catch {
    // Still on this wallet: the button stays.
  } finally {
    switching.value = false;
  }
}

const renewName = computed(() => {
  const name = flow?.renewalOf.value?.name;
  return name ? displayLabel(name) : t('gerovault.vault.title');
});
const renewMoveTo = computed(() => ({
  name: GEROVAULT_TAB_ROUTES.settings,
  params: { vaultId: flow?.renewalOf.value?.vaultId ?? '' },
  query: { migrate: '1', ...(flow?.saved.value ? { to: flow.saved.value.vaultId } : {}) },
}));

// The setup-level problem line: a long rate limit says when it lifts (messages.ts).
const inviteProblemLine = computed(() => (flow?.inviteProblem.value ? inviteProblemMessage(flow.inviteProblem.value, Date.now()) : null));

// A clock for "expires in 6 d", ticking with the page.
const now = ref(Date.now());
const clock = setInterval(() => { now.value = Date.now(); }, 30_000);
onBeforeUnmount(() => clearInterval(clock));

const contacts = computed(() => Object.values((walletStore.contacts ?? {}) as Record<string, Contact>)
  .filter(c => typeof c?.name === 'string' && typeof c.address === 'string')
  .map(c => ({ name: c.name, address: c.address, ...(c.handle ? { handle: c.handle } : {}) })));

const inviteProps = computed(() => (eligibility.ok
  ? { walletId: eligibility.walletId, contacts: contacts.value, resolve: inviteClient.resolve, now: now.value }
  : undefined));

/** Someone was invited or joined: the setup waits in Vaults, and this screen can close. */
const setupStarted = computed(() => !!flow?.setup.value?.slots.some(s => s.status !== 'empty'));
const qrOpen = ref(false);
/** The keyless role whose QR is on screen (GV-153). */
const keylessQr = ref<'viewer' | 'proposer' | null>(null);

/** For `GerovaultCreatePage`, which decides whether entering the route again rebuilds this page. */
const emit = defineEmits<{ (e: 'entry', state: CreateEntryState): void; (e: 'restart'): void }>();
watch(
  () => ({
    setupId: setupStarted.value ? flow?.setup.value?.setupId : resumeSetupId,
    saved: !!flow?.saved.value,
    ...(successorKey ? { successor: successorKey } : {}),
  }),
  state => emit('entry', state),
  { immediate: true },
);

/** TOO_MANY_PENDING: cancel one of this device's open setups, then try again. */
async function cancelPending(setupId: string): Promise<void> {
  await inviteClient.cancelSetup(setupId).catch(() => undefined);
  if (flow) flow.inviteProblem.value = null;
  if (flow) flow.unlockProblem.value = null;
}

// The limited release's vault count (GV-37). The page reads it as it opens, each time it is shown
// again (it is kept alive, and a vault may have been joined meanwhile) and when what it replaces or
// reserves changes; the flow reads it again at unlock and at save. Closed until read.
//
// Only a replacement the page found frees a place, and the worker checks it against the stored record
// every time, by its kind: the renewal the flow took from a vault this wallet holds (`renewalOf`), or
// the change of owners stored on the old vault (`successorOf`, set only by `takeChange`), named by its
// start time, so a change stopped or started again in another window frees nothing. A `?renew=` or
// `?successor=` link alone frees nothing.
function replacementClaim(): ReplacementClaim | undefined {
  if (!eligibility.ok) return undefined;
  const renewal = flow?.renewalOf.value?.vaultId;
  if (renewal) return { kind: 'renewal', walletId: eligibility.walletId, vaultId: renewal };
  const successor = flow?.successorOf.value?.vaultId;
  const change = oldRecord.value?.vaultId === successor ? oldRecord.value?.ownerChange : undefined;
  return successor && change && oldWalletId.value !== undefined
    ? { kind: 'ownerChange', walletId: oldWalletId.value, vaultId: successor, startedAt: change.startedAt }
    : undefined;
}
function stageRequest(adding: readonly string[] = []): StageRoomRequest {
  const replacing = replacementClaim();
  const ownSetup = flow?.setup.value?.setupId;
  return { adding: [...adding, ...(ownSetup ? [`setup:${ownSetup}`] : [])], ...(replacing ? { replacing } : {}) };
}
const stageRoom = ref<VaultCountCheck | null>(null);
let stageReads = 0;
function readStageRoom(): void {
  if (!flow || !eligibility.ok) return;
  const read = ++stageReads;
  void stageVaultRoom(eligibility.network, stageRequest()).then(room => { if (read === stageReads) stageRoom.value = room; });
}
readStageRoom();
onActivated(readStageRoom);
watch(() => [flow?.renewalOf.value?.vaultId, flow?.successorOf.value?.vaultId, flow?.setup.value?.setupId], readStageRoom);
const stageRefusal = computed(() => (stageRoom.value && !flow?.saved.value ? vaultCountRefusal(stageRoom.value) : null));
const stageLoading = computed(() => !!flow && eligibility.ok && releaseVaultCount(eligibility.network) !== null && stageRoom.value === null);

/** The stage, vault count and dollar cap (null: none) of a network in the release, for the note on the first step. */
const releaseLimits = computed(() => {
  if (!eligibility.ok) return null;
  const stage = releaseStage(eligibility.network);
  const count = releaseVaultCount(eligibility.network);
  return stage === null || count === null ? null : { stage, count, cap: releaseCapUsd(eligibility.network) };
});

// The flow belongs to the wallet it started with; switching wallets mid-flow ends it.
const walletChanged = computed(() => eligibility.ok && walletStore.loggedWallet?.id !== eligibility.walletId);

const unavailableKey = computed(() => {
  if (walletChanged.value) return 'gerovault.create.unavailable.walletChanged';
  if (deviceClosed.value) return UNAVAILABLE_KEYS.DEVICE_NOT_OPEN;
  return eligibility.ok === false ? UNAVAILABLE_KEYS[eligibility.reason] : UNAVAILABLE_KEYS.NO_WALLET;
});

// The other reasons come first: the count is read only for a flow that could otherwise go on.
const unavailableLine = computed(() => {
  const refusal = stageRefusal.value;
  return refusal && flow && !walletChanged.value && !deviceClosed.value ? t(refusal) : t(unavailableKey.value);
});

const networkName = computed(() => walletStore.loggedWallet?.network ?? '');

const vaultRoute = computed(() => {
  const saved = flow?.saved.value;
  return saved ? { name: GEROVAULT_VAULT_ROUTE, params: { vaultId: saved.vaultId } } : { name: GEROVAULT_OVERVIEW_ROUTE };
});

const { enabled: detailsOn, peeking, visible: detailsVisible } = useDetailsLayer('gerovault.create');
</script>

<style scoped>
.gerovault-create {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  box-sizing: border-box;
  padding: var(--g-s-4);
}
.gerovault-create__header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--g-s-4);
}
.gerovault-create__title {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-2);
}
.gerovault-create__title h1 {
  margin: 0;
}
.gerovault-create__tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-4);
}
.gerovault-create__renewed {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
}
.gerovault-create__renewed p {
  margin: 0;
}
.gerovault-create__unavailable {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--g-s-2);
  padding-bottom: var(--g-s-5);
}
.gerovault-create__layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(260px, 340px);
  align-items: start;
  gap: var(--g-s-4);
}
.gerovault-create__main,
.gerovault-create__aside {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  min-width: 0;
}
.gerovault-create__next {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-2);
}
.gerovault-create__footer {
  position: sticky;
  bottom: 0;
  z-index: var(--g-z-sticky);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
  margin-top: auto;
  padding: var(--g-s-3) var(--g-s-4);
  border-radius: var(--g-r-card);
}
@media (max-width: 960px) {
  .gerovault-create__layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .gerovault-create__aside {
    order: -1;
  }
}
</style>
