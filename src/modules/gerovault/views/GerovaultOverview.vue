<template>
  <div class="gerovault-page">
    <header class="gerovault-page__header">
      <div class="gerovault-page__title">
        <h1 class="t-title">{{ $t('gerovault.title') }}</h1>
        <InfoTooltip :label="$t('gerovault.about.label')" :text="$t('gerovault.about.text')" />
      </div>
      <div class="gerovault-page__actions">
        <DetailsToggle v-model="detailsOn" :peeking="peeking" />
        <GButton tier="secondary" :disabled="state === 'noWallet'" data-test="overview-import" @click="importOpen = true">
          {{ $t('gerovault.importPackage') }}
        </GButton>
        <GButton tier="primary" :to="{ name: GEROVAULT_CREATE_ROUTE }" data-test="overview-create">{{ $t('gerovault.createVault') }}</GButton>
      </div>
    </header>

    <VaultInvitationsPanel
      v-if="state !== 'noWallet'"
      :wallet-id="eligibility.ok ? eligibility.walletId : null"
      :key-source="eligibility.ok ? eligibility.keySource : null"
      :device-closed="deviceClosed"
      :client="inviteClient"
      :auth="inviteAuth"
      :unlock-account-key="unlockAccountKey"
      :store="vaultStore"
      @vault-saved="reload({ quiet: true })"
    />

    <!-- Vault invitations work with alerts off: this device's readiness and the wallet's directory entry. -->
    <VaultInvitationsSettings v-if="state !== 'noWallet'" card />

    <div v-if="state === 'loading' || (state === 'ready' && vaults.length === 0 && followingState === 'loading')" class="g-skeleton gerovault-page__skeleton" role="status" :aria-label="$t('common.loading')"></div>
    <section v-else-if="state === 'unavailable'" class="glass-panel" data-test="overview-unavailable">
      <ErrorState :message="$t('gerovault.detail.storeUnavailable')" retryable @retry="reload()" />
    </section>
    <section v-else-if="state === 'noWallet'" class="glass-panel">
      <EmptyState icon="mdi-wallet-outline" :message="$t('gerovault.detail.noWallet')" />
    </section>
    <section v-else-if="vaults.length === 0 && following.length === 0 && followingState === 'ready'" class="glass-panel" data-test="overview-empty">
      <EmptyState icon="mdi-shield-lock-outline" :message="$t('gerovault.detail.overview.empty')" />
    </section>

    <template v-else>
      <!-- Accepted vaults: a card each, on its banner (the vault's look on this device). -->
      <ul v-if="accepted.length > 0" class="gerovault-page__list gerovault-page__list--cards" data-test="overview-accepted">
        <li v-for="vault in accepted" :key="vault.vaultId">
          <VaultListCard :record="vault" :wallet-network="walletNetwork" :details-visible="detailsVisible" />
        </li>
      </ul>

      <!-- Quarantined vaults: shown for review, never funded from this wallet, never signed for. -->
      <section v-if="candidates.length > 0" class="gerovault-page__candidates" data-test="overview-candidates">
        <div class="gerovault-page__section-title">
          <h2 class="t-label">{{ $t('gerovault.detail.overview.candidates') }}</h2>
          <InfoTooltip :label="$t('gerovault.detail.candidate.aboutLabel')" :text="$t('gerovault.detail.candidate.about')" />
        </div>
        <ul class="gerovault-page__list">
          <li v-for="vault in candidates" :key="vault.vaultId">
            <VaultListCard :record="vault" :wallet-network="walletNetwork" :details-visible="detailsVisible" />
          </li>
        </ul>
      </section>
    </template>

    <!-- Vaults this wallet follows or prepares requests for, holding no key (GV-153). An unreadable list says so. -->
    <section v-if="state !== 'loading' && state !== 'noWallet' && followingState === 'error'" class="glass-panel" data-test="overview-following-error">
      <ErrorState :message="$t('gerovault.keyless.overview.error')" retryable @retry="reloadFollowing()" />
    </section>
    <section v-if="state !== 'loading' && following.length > 0" class="gerovault-page__candidates" data-test="overview-following">
      <div class="gerovault-page__section-title">
        <h2 class="t-label">{{ $t('gerovault.keyless.overview.title') }}</h2>
      </div>
      <ul class="gerovault-page__list">
        <li v-for="k in following" :key="k.vaultId">
          <RouterLink class="glass-panel gerovault-following" :to="{ name: GEROVAULT_KEYLESS_ROUTE, params: { vaultId: k.vaultId } }" :data-test="`overview-following-${k.vaultId}`">
            <span class="t-body">{{ k.name ? displayLabel(k.name) : $t('gerovault.keyless.page.untitledVault') }}</span>
            <span class="gvc-chip t-caption">{{ $t(`gerovault.keyless.page.role.${k.role}`) }}</span>
          </RouterLink>
        </li>
      </ul>
    </section>

    <RecoveryImportDialog v-if="importOpen" :is-open="importOpen" @close="importOpen = false" @saved="onSaved" />
    <!-- Hosted by the wallet's vault keys, not the release gate: recovery import reads them on a closed network too. -->
    <LedgerPromptSheet v-if="deviceKeySource === 'ledger'" />
    <KeystonePromptSheet v-if="deviceKeySource === 'keystone'" />
    <TrezorPromptSheet v-if="deviceKeySource === 'trezor'" />
  </div>
</template>

<script setup lang="ts">
import { computed, onActivated, onDeactivated, ref } from 'vue';
import DetailsToggle from '@/shared/components/DetailsToggle.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useDetailsLayer } from '@/shared/composables/useDetailsLayer';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_KEYLESS_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { useKeylessVaultList } from '@/modules/gerovault/keyless/useKeylessVault';
import { displayLabel } from '@/shared/gerovault';
import { useGerovaultWallet } from '@/modules/gerovault/detail/context';
import { useVaultList } from '@/modules/gerovault/detail/useVaults';
import VaultListCard from '@/modules/gerovault/detail/components/VaultListCard.vue';
import RecoveryImportDialog from '@/modules/gerovault/recovery/RecoveryImportDialog.vue';
import VaultInvitationsSettings from '@/modules/gerovault/invites/VaultInvitationsSettings.vue';
import VaultInvitationsPanel from '@/modules/gerovault/invites/VaultInvitationsPanel.vue';
import { inviteClient, keystoneAuth, ledgerAuth, passKeyAuth, trezorAuth, type InviteAuth } from '@/modules/gerovault/invites/inviteClient';
import LedgerPromptSheet from '@/modules/gerovault/ledger/LedgerPromptSheet.vue';
import KeystonePromptSheet from '@/modules/gerovault/keystone/KeystonePromptSheet.vue';
import TrezorPromptSheet from '@/modules/gerovault/trezor/TrezorPromptSheet.vue';
import { useVaultPush } from '@/modules/gerovault/invites/useVaultPush';
import { createEligibility, vaultKeyEligibility } from '@/modules/gerovault/create/eligibility';
import { vaultNetworkOpenNow } from '@/modules/gerovault/release/releaseGate';
import { passKeyMultisigAccountKey, requestMultisigAccountKey } from '@/modules/gerovault/create/ownAccountKey';
import { OwnAccountKeyError } from '@/modules/gerovault/create/ownAccountKeyFlow';
import { vaultStore } from '@/db/vaultStore';
import { walletStore } from '@/stores/walletStore';
import type { MultisigAccountPublicKey } from '@/shared/gerovault';

defineOptions({ name: 'GerovaultOverview' });

const { enabled: detailsOn, peeking, visible: detailsVisible } = useDetailsLayer('gerovault.overview');

const wallet = useGerovaultWallet();
const walletNetwork = computed(() => wallet()?.network);
const { state, vaults, accepted, candidates, reload: reloadOwned } = useVaultList();
const { vaults: following, state: followingState, reload: reloadFollowing } = useKeylessVaultList();
/** Both lists: the vaults this wallet holds keys of, and those it follows without one. */
async function reload(options?: { quiet?: boolean }): Promise<void> {
  await Promise.all([reloadOwned(options), reloadFollowing()]);
}
void reloadFollowing();

// The route lives inside <keep-alive>: a vault saved on the create screen, or joined from an
// invitation, shows when this page is come back to, and when a vault push arrives while it is open.
let shown = true;
onActivated(() => {
  shown = true;
  void reload({ quiet: true });
});
onDeactivated(() => { shown = false; });
useVaultPush(() => { if (shown) void reload({ quiet: true }); });

const importOpen = ref(false);

// Invitations answer with the logged wallet, behind its own credential (as the create flow).
// The panel and what follows an accept (storing a joined vault, verifying) read the network gate
// only: a hardware owner whose key is already in a vault never waits on the device flag. Accepting
// a new invitation also needs the device open (`deviceClosed`).
const eligibility = computed(() => createEligibility(walletStore.loggedWallet, vaultNetworkOpenNow, () => true));
const deviceClosed = computed(() => { const e = createEligibility(walletStore.loggedWallet); return 'reason' in e && e.reason === 'DEVICE_NOT_OPEN'; });
// The device's QR or prompt sheet: every screen that reads the vault keys needs it, release flags aside.
const deviceKeySource = computed(() => {
  const keys = vaultKeyEligibility(walletStore.loggedWallet);
  return keys.ok ? keys.keySource : null;
});

async function inviteAuth(password: string): Promise<InviteAuth> {
  const e = eligibility.value;
  const logged = walletStore.loggedWallet;
  if (!e.ok || !logged) throw new OwnAccountKeyError('not-found');
  if (e.keySource === 'passkey') return passKeyAuth(logged);
  if (e.keySource === 'ledger') return ledgerAuth(logged);
  if (e.keySource === 'keystone') return keystoneAuth(logged);
  if (e.keySource === 'trezor') return trezorAuth(logged);
  return e.keySource === 'password' ? { password } : {};
}

async function unlockAccountKey(password: string): Promise<MultisigAccountPublicKey> {
  const e = eligibility.value;
  const logged = walletStore.loggedWallet;
  if (!e.ok || !logged) throw new OwnAccountKeyError('not-found');
  if (e.keySource === 'passkey') return passKeyMultisigAccountKey(logged);
  if (e.keySource === 'ledger') return (await import('@/modules/gerovault/ledger/ledgerAttester')).ledgerMultisigAccountKey(logged);
  if (e.keySource === 'keystone') return (await import('@/modules/gerovault/keystone/keystoneAttester')).keystoneMultisigAccountKey(logged);
  if (e.keySource === 'trezor') return (await import('@/modules/gerovault/trezor/trezorAttester')).trezorMultisigAccountKey(logged);
  return requestMultisigAccountKey(e.walletId, e.keySource === 'password' ? password : undefined);
}

/** A restored vault was kept or accepted: show it in the list. */
function onSaved(): void {
  void reload();
}
</script>

<style scoped>
.gerovault-following {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-2);
  padding: var(--g-s-3) var(--g-s-4);
  border-radius: var(--g-r-card);
  color: inherit;
  text-decoration: none;
}
.gerovault-page {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
}
.gerovault-page__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--g-s-4);
}
.gerovault-page__title {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  min-width: 0;
}
.gerovault-page__title h1 {
  margin: 0;
}
.gerovault-page__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
}
.gerovault-page__skeleton {
  height: calc(var(--g-row-h-panel) * 2);
}
.gerovault-page__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.gerovault-page__list--cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--g-s-4);
}
@media (max-width: 900px) {
  .gerovault-page__list--cards {
    grid-template-columns: minmax(0, 1fr);
  }
}
.gerovault-page__candidates {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.gerovault-page__section-title {
  display: flex;
  align-items: center;
  gap: var(--g-s-1);
}
.gerovault-page__section-title h2 {
  margin: 0;
}
</style>
