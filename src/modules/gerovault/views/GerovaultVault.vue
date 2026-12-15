<template>
  <div class="gerovault-vault">
    <header class="gerovault-vault__header">
      <div class="gerovault-vault__title">
        <GButton tier="tertiary" compact :to="{ name: GEROVAULT_OVERVIEW_ROUTE }">
          <v-icon size="small" start aria-hidden="true">mdi-chevron-left</v-icon>{{ $t('gerovault.backToVaults') }}
        </GButton>
        <!-- Before the vault is read (or when it cannot be): the plain title. Once read, the name is in the banner below. -->
        <div v-if="!(record && facts)" class="gerovault-vault__name">
          <h1 class="t-title" data-test="vault-name">{{ record?.name ? displayLabel(record.name) : $t('gerovault.vault.title') }}</h1>
        </div>
      </div>
      <div class="gerovault-vault__actions" data-test="vault-header-actions">
        <DetailsToggle v-model="detailsOn" :peeking="peeking" />
        <!-- Deposit: the vault's address and QR, to pay in from anywhere; the open wallet's Send is one option in it. -->
        <GButton
          v-if="canDeposit && !closedOut"
          tier="secondary"
          data-test="vault-deposit"
          @click="deposit()"
        >
          <v-icon size="small" start aria-hidden="true">mdi-bank-transfer-in</v-icon>{{ $t('gerovault.detail.deposit') }}
        </GButton>
        <GButton
          v-if="record && facts && record.status === 'accepted' && !closedOut"
          tier="primary"
          :to="{ name: GEROVAULT_SPEND_ROUTE, params: { vaultId } }"
          data-test="vault-spend"
        >
          <v-icon size="small" start aria-hidden="true">mdi-plus</v-icon>{{ $t('gerovault.detail.spend') }}
        </GButton>
      </div>
    </header>

    <!-- The vault as this device shows it (its look, `look/lookRules.ts`): banner, picture, name and
         description, with the balance beside them. A look is a label: the address panel below and
         every approval sheet still show the vault's address in full. -->
    <section v-if="record && facts" class="gerovault-vault__banner" data-test="vault-look-header">
      <VaultLookBanner :look="record.look" />
      <GButton
        v-if="record.status === 'accepted'"
        tier="secondary"
        compact
        class="gerovault-vault__customize"
        data-test="vault-customize"
        @click="lookOpen = true"
      >
        {{ $t('gerovault.look.customize') }}
      </GButton>
      <div class="gerovault-vault__glass glass-liquid">
        <div class="gerovault-vault__who">
          <VaultLookAvatar class="gerovault-vault__avatar" :look="record.look" :name="record.name" size="lg" />
          <div class="gerovault-vault__identity">
            <div class="gerovault-vault__name">
              <v-chip size="small" variant="outlined" data-test="vault-kind">{{ $t('gerovault.detail.kindNative') }}</v-chip>
              <v-chip size="small" variant="outlined" class="g-num" data-test="vault-threshold-chip">
                {{ $t('gerovault.detail.thresholdChip', { threshold: facts.template.threshold, owners: facts.template.ownerCount }) }}
              </v-chip>
              <v-chip v-if="backupChip" size="small" variant="outlined" :color="backupChip.warn ? 'var(--g-warning)' : undefined" data-test="vault-backup-chip">
                {{ backupChip.text }}
              </v-chip>
              <v-chip v-if="record.status === 'candidate'" size="small" variant="outlined" color="var(--g-warning)" data-test="vault-candidate-chip">
                {{ $t('gerovault.detail.candidate.chip') }}
              </v-chip>
              <!-- "Your sync": is what this device shows of the vault fresh. One icon, the words in its tooltip. -->
              <VaultSyncIcon :state="chain.balanceState.value" :read-mark="chain.utxos.value" />
            </div>
            <h1 class="t-title" data-test="vault-name">{{ record.name ? displayLabel(record.name) : $t('gerovault.vault.title') }}</h1>
            <p v-if="lookDescription" class="t-body-sm gerovault-vault__description" data-test="vault-description">{{ lookDescription }}</p>
          </div>
        </div>
        <div v-if="record.status === 'accepted'" class="gerovault-vault__balance" data-test="vault-header-balance">
          <span class="t-label">{{ $t('gerovault.detail.balance.title') }}</span>
          <span v-if="chain.balanceState.value === 'ready' && chain.balance.value" class="t-title g-num">
            {{ $t('gerovault.detail.balance.ada', { amount: formatLovelaceAsAda(chain.balance.value.lovelace) }) }}
          </span>
          <span v-else-if="chain.balanceState.value === 'loading'" class="g-skeleton gerovault-vault__balance-skeleton" role="status" :aria-label="$t('common.loading')"></span>
          <span v-else class="t-caption">{{ $t('gerovault.detail.balance.unknown') }}</span>
          <span v-if="chain.balance.value && chain.balance.value.assets.length > 0" class="t-caption">
            {{ $t('gerovault.detail.overview.assets', { count: chain.balance.value.assets.length }) }}
          </span>
        </div>
      </div>
    </section>

    <!-- Technical layer: the vault's identifier as the route names it. Under the header, never in
         it: the title, the chips and the buttons stay exactly where they are when Details turns on. -->
    <p v-if="detailsVisible" class="t-caption gerovault-vault__id" data-test="vault-id-line">
      <i18n-t keypath="gerovault.vault.idValue">
        <template #id><span class="g-mono">{{ vaultId }}</span></template>
      </i18n-t>
    </p>

    <div v-if="state === 'loading'" class="g-skeleton gerovault-vault__skeleton" role="status" :aria-label="$t('common.loading')"></div>
    <section v-else-if="state === 'noWallet'" class="glass-panel">
      <EmptyState icon="mdi-wallet-outline" :message="$t('gerovault.detail.noWallet')" />
    </section>
    <section v-else-if="state === 'notFound'" class="glass-panel" data-test="vault-not-found">
      <EmptyState icon="mdi-shield-off-outline" :message="$t('gerovault.detail.notFound')" />
    </section>
    <section v-else-if="state === 'unavailable'" class="glass-panel" data-test="vault-unavailable">
      <ErrorState :message="$t('gerovault.detail.storeUnavailable')" retryable @retry="reload()" />
    </section>
    <section v-else-if="record && !facts" class="glass-panel" data-test="vault-unreadable">
      <ErrorState :message="$t('gerovault.detail.unreadable')" />
    </section>

    <template v-else-if="record && facts">
      <!-- A quarantined vault: shown for review, never funded from this wallet, never signed for. -->
      <section v-if="record.status === 'candidate'" class="glass-panel gerovault-vault__candidate" data-test="vault-candidate">
        <p class="t-body-sm">{{ $t(candidateTextKey) }}</p>
        <CandidateAcceptPanel v-if="record.origin !== 'created'" v-model:agreed="agreed" :busy="accepting" @accept="accept()" />
        <GNote v-if="acceptFailed" tone="error" role="alert">{{ $t('gerovault.detail.candidate.acceptFailed') }}</GNote>
        <GNote v-if="acceptRefusal" icon="mdi-lock-outline" role="status" data-test="vault-candidate-stage-full">{{ $t(acceptRefusal) }}</GNote>
      </section>

      <!-- Why deposits are off, and the next step when there is one. With every cosigner checked here the
           only gate left is the owners' linked devices, a later update: said so, with nothing to press. -->
      <div v-if="funding && funding.verified === false" class="gerovault-vault__funding" role="status" data-test="vault-funding-blocked">
        <GNote :icon="fundingNote.icon">
          <strong>{{ $t(fundingNote.title) }}</strong>
          {{ $t(fundingNote.text, fundingNote.params) }}
        </GNote>
        <GButton v-if="fundingNote.action === 'link' && linkAllowed.ok" compact tier="secondary" data-test="vault-funding-link" @click="linkOpen = true">
          {{ $t('gerovault.invite.link.action') }}
        </GButton>
        <!-- A hardware wallet whose device type is not open to new vault keys yet (its flag is off). -->
        <p v-else-if="fundingNote.action === 'link' && linkDeviceClosed" class="t-body-sm" data-test="vault-funding-link-closed">
          {{ $t('gerovault.invite.link.deviceClosed') }}
        </p>
        <GButton
          v-else-if="fundingNote.action === 'owners'"
          compact
          tier="secondary"
          :to="{ name: GEROVAULT_TAB_ROUTES.policy, params: { vaultId } }"
          data-test="vault-funding-owners"
        >
          {{ $t('gerovault.detail.funding.seeOwners') }}
        </GButton>
      </div>

      <!-- A vault key held on a Ledger (GV-105): the device checks the vault's scripts from its own keys. -->
      <LedgerScriptCheck v-if="linkKeySource === 'ledger' && walletStore.loggedWallet && !closedOut" :wallet="walletStore.loggedWallet" :record="record" />

      <!-- The release gate: this network takes no new funds from Gero builds for now (the mainnet flag is
           off, or not known yet). Only paying in is paused: the way out stays open, and is said so. -->
      <GNote v-if="releaseClosed" icon="mdi-cash-lock" role="status" data-test="vault-release-closed">
        {{ $t('gerovault.release.closedNote') }}
      </GNote>

      <!-- The recommended first test (GV-21): a suggestion until the owners have spent from the vault once. -->
      <GNote v-if="drill.suggestTest.value" icon="mdi-shield-check-outline" role="status" data-test="vault-drill">
        <strong>{{ $t('gerovault.drill.title') }}</strong>
        {{ $t('gerovault.drill.note', { threshold: facts.template.threshold }) }}
        <div class="gerovault-vault__drill-actions">
          <GButton tier="tertiary" compact data-test="vault-drill-skip" @click="drill.skipTest()">{{ $t('gerovault.drill.skip') }}</GButton>
        </div>
      </GNote>

      <div class="gerovault-vault__summary">
        <VaultBalancePanel
          :state="chain.balanceState.value"
          :balance="chain.balance.value"
          :details-visible="detailsVisible"
          :vault-id="vaultId"
          @retry="chain.refresh()"
        />
        <VaultLastActivityTile v-if="last" :vault-id="vaultId" :item="last.item" :entry="last.entry" />
        <VaultAddressPanel
          :address="facts.addresses.base"
          :receiving="canDeposit && !closedOut"
          :arrivals="arrivals"
          :threshold="{ threshold: facts.template.threshold, owners: facts.template.ownerCount }"
        >
          <!-- The same meter in the Receive dialog, where the address is handed out (GV-37). -->
          <template v-if="capMeter" #limit>
            <VaultCapMeter :network="capMeter.network" :lovelace="capMeter.lovelace" :assets="capMeter.assets" />
          </template>
        </VaultAddressPanel>
      </div>
      <!-- A close-out under way, or done (GV-91). -->
      <VaultClosedBanner
        v-if="record.closeOut"
        :record="record"
        :balance="chain.balance.value"
        :balance-known="chain.balanceState.value === 'ready'"
        :history="chain.history.value"
        :vaults="walletVaults"
      />
      <!-- The limited release's cap for this vault (GV-37), on a capped network only. -->
      <VaultCapMeter v-if="capMeter" :network="capMeter.network" :lovelace="capMeter.lovelace" :assets="capMeter.assets" />

      <!-- cNIGHT held by the vault and DUST generation for its stake credential. -->
      <VaultDustPanel v-if="record.status === 'accepted' && record.network === 'preprod'" :record="record" :utxos="chain.utxos.value" />

      <VaultTechnicalPanel v-if="detailsVisible" :record="record" :facts="facts" />
    </template>

    <template v-if="record && facts">
      <v-tabs
        :model-value="activeTab"
        :aria-label="$t('gerovault.tabs.label')"
        bg-color="transparent"
        color="primary"
        density="compact"
      >
        <v-tab
          v-for="tab in GEROVAULT_TABS"
          :key="tab"
          :value="tab"
          :to="{ name: GEROVAULT_TAB_ROUTES[tab], params: { vaultId } }"
        >
          {{ $t(TAB_LABEL_KEYS[tab]) }}
        </v-tab>
      </v-tabs>

      <!-- At least one screen tall, so a short tab never makes the page shorter than where it is
           scrolled: the browser would pull the page up for a frame on every switch. -->
      <div class="gerovault-vault__tab-area">
        <router-view />
      </div>
    </template>

    <!-- Deposit (issue 1989): mounted only while open, as the vault's other dialogs are. -->
    <VaultReceiveDialog
      v-if="depositOpen && record && facts"
      :is-open="depositOpen"
      :address="facts.addresses.base"
      :title="depositTitle"
      :intro="$t('gerovault.deposit.intro')"
      :send-from-wallet="walletCanPay"
      @send="depositFromWallet()"
      @close="depositOpen = false"
    >
      <template v-if="capMeter" #limit>
        <VaultCapMeter :network="capMeter.network" :lovelace="capMeter.lovelace" :assets="capMeter.assets" />
      </template>
    </VaultReceiveDialog>
    <VaultLookDialog
      v-if="lookOpen && record && walletId !== undefined"
      :is-open="lookOpen"
      :record="record"
      :wallet-id="walletId"
      :store="store"
      @close="lookOpen = false"
      @saved="replace"
    />
    <LinkDeviceDialog v-if="linkOpen" :is-open="linkOpen" :key-source="linkKeySource" :link="linkThisDevice" @close="linkOpen = false" />
    <LedgerPromptSheet v-if="linkKeySource === 'ledger'" />
    <KeystonePromptSheet v-if="linkKeySource === 'keystone'" />
    <TrezorPromptSheet v-if="linkKeySource === 'trezor'" />
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, inject, ref, watch } from 'vue';
import { vaultBackupStatus } from '@/modules/gerovault/backup/backupCountdown';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useRouteVaultId } from '@/modules/gerovault/detail/useRouteVaultId';
import { useRoute } from 'vue-router';
import DetailsToggle from '@/shared/components/DetailsToggle.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useDetailsLayer } from '@/shared/composables/useDetailsLayer';
import { displayLabel } from '@/shared/gerovault';
import {
  GEROVAULT_OVERVIEW_ROUTE,
  GEROVAULT_SPEND_ROUTE,
  GEROVAULT_TAB_ROUTES,
  GEROVAULT_TABS,
  gerovaultTabOf,
  type GerovaultTab,
} from '@/modules/gerovault/gerovaultRoutes';
import { walletStore } from '@/stores/walletStore';
import { useQuickActionDialogs } from '@/shared/composables/useQuickActionDialogs';
import { linkEligibility, vaultKeyEligibility } from '@/modules/gerovault/create/eligibility';
import { vaultNetworkOpenNow } from '@/modules/gerovault/release/releaseGate';
import { InviteClientError, inviteClient, keystoneAuth, ledgerAuth, passKeyAuth, trezorAuth } from '@/modules/gerovault/invites/inviteClient';
import LedgerPromptSheet from '@/modules/gerovault/ledger/LedgerPromptSheet.vue';
import KeystonePromptSheet from '@/modules/gerovault/keystone/KeystonePromptSheet.vue';
import TrezorPromptSheet from '@/modules/gerovault/trezor/TrezorPromptSheet.vue';
import { useGerovaultStore } from '@/modules/gerovault/detail/context';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { provideVaultView } from '@/modules/gerovault/detail/vaultView';
import CandidateAcceptPanel from '@/modules/gerovault/detail/components/CandidateAcceptPanel.vue';
import LinkDeviceDialog from '@/modules/gerovault/detail/components/LinkDeviceDialog.vue';
import VaultAddressPanel from '@/modules/gerovault/detail/components/VaultAddressPanel.vue';
import { recentArrivals } from '@/modules/gerovault/assets/receiveArrivals';
import { networkStore } from '@/stores/networkStore';
import VaultBalancePanel from '@/modules/gerovault/detail/components/VaultBalancePanel.vue';
import VaultLastActivityTile from '@/modules/gerovault/detail/components/VaultLastActivityTile.vue';
import VaultSyncIcon from '@/modules/gerovault/detail/components/VaultSyncIcon.vue';
import { lastActivity } from '@/modules/gerovault/history/historyDisplay';
import VaultTechnicalPanel from '@/modules/gerovault/detail/components/VaultTechnicalPanel.vue';
import VaultClosedBanner from '@/modules/gerovault/closeout/VaultClosedBanner.vue';
import VaultLookAvatar from '@/modules/gerovault/look/VaultLookAvatar.vue';
import VaultLookBanner from '@/modules/gerovault/look/VaultLookBanner.vue';
import VaultLookDialog from '@/modules/gerovault/look/VaultLookDialog.vue';
import { formatLovelaceAsAda } from '@/shared/utils/format';
import VaultCapMeter from '@/modules/gerovault/release/VaultCapMeter.vue';
import VaultReceiveDialog from '@/modules/gerovault/assets/VaultReceiveDialog.vue';
import { WalletType } from '@/models/types';
import { useVaultDrill } from '@/modules/gerovault/release/useVaultDrill';
import { GEROVAULT_DRILL_INPUTS, GEROVAULT_STAGE_RESERVATION } from '@/modules/gerovault/detail/contextKeys';
import { nativeChainFacts } from '@/modules/gerovault/recovery/chainFacts';
import { releaseVaultCount } from '@/modules/gerovault/release/releaseCaps';
import { isNeverUsed, vaultCountRefusal, withStageReservation } from '@/modules/gerovault/release/stageVaultCount';
import VaultDustPanel from '@/modules/gerovault/dust/components/VaultDustPanel.vue';

defineOptions({ name: 'GerovaultVault' });

// The device code loads only for a Ledger wallet (GV-105).
const LedgerScriptCheck = defineAsyncComponent(() => import('@/modules/gerovault/ledger/LedgerScriptCheck.vue'));

const TAB_LABEL_KEYS: Readonly<Record<GerovaultTab, string>> = {
  home: 'gerovault.tabs.home',
  assets: 'gerovault.tabs.assets',
  proposals: 'gerovault.tabs.proposals',
  staking: 'gerovault.tabs.staking',
  governance: 'gerovault.tabs.governance',
  policy: 'gerovault.tabs.policy',
  history: 'gerovault.tabs.history',
  settings: 'common.settings',
};

const route = useRoute();

// Keeps its last value once the user leaves this kept-alive page (useRouteVaultId).
const vaultId = useRouteVaultId();
const activeTab = computed(() => gerovaultTabOf(typeof route.name === 'string' ? route.name : null));

const { enabled: detailsOn, peeking, visible: detailsVisible } = useDetailsLayer('gerovault.vault');

const store = useGerovaultStore();
const { state, record, facts, funding, linking, chain, ledger, reload, replace, walletId, checks } = provideVaultView(vaultId);

// The vault's look on this device: opened from the banner's Customize button, accepted vaults only.
const lookOpen = ref(false);
// Text only, and through the label display rule: isolated, with anything invisible shown as an escape.
const lookDescription = computed(() => (record.value?.look?.description ? displayLabel(record.value.look.description) : ''));

/** The newest transaction of the vault, once this device has read what it did. Nothing is shown before that. */
const last = computed(() => lastActivity(chain.history.value, ledger.entries.value));
/** The newest incoming payments, for the Receive dialog (GV-98). */
const arrivals = computed(() => {
  const n = (networkStore.tip as { blockNo?: unknown } | null)?.blockNo;
  return recentArrivals(chain.history.value, ledger.entries.value, typeof n === 'number' && Number.isSafeInteger(n) ? n : null);
});

/** The deposit banner: the reason as this device sees it, and the step left to take. */
/**
 * Deposits are open: an accepted vault on a network open to new value. Anyone can deposit (decided
 * 8 Dec 2026): a vault this device has not verified yet still takes deposits, with the funding note
 * above and a warning to confirm on the Send screen.
 */
const canDeposit = computed(() => record.value?.status === 'accepted' && !!facts.value && !releaseClosed.value);
/**
 * The vault's network is closed to new value (`releaseGate.ts`): no Deposit and no Receive from
 * here, and the wallet's Send refuses the address. Everything else on this page stays as it is.
 */
const releaseClosed = computed(() => !!record.value && record.value.status === 'accepted' && !closedOut.value && !vaultNetworkOpenNow(record.value.network));
/** What the release cap meter reads (GV-37): an accepted vault whose balance is known. Drawn only on a capped network. */
const capMeter = computed(() => {
  const balance = chain.balanceState.value === 'ready' ? chain.balance.value : null;
  if (!record.value || record.value.status !== 'accepted' || !balance) return null;
  return { network: record.value.network, lovelace: balance.lovelace, assets: balance.assets.length };
});
// A closed-out vault is read-only here (GV-91): no Send and no Deposit; a later deposit is swept from its notice.
const closedOut = computed(() => record.value?.closeOut?.closedAt !== undefined);
const { t } = useTranslation();
// The dated backup path's countdown, always with its date beside it (GV-70).
const backupChip = computed(() => {
  const status = record.value ? vaultBackupStatus(record.value, Date.now()) : undefined;
  if (!status) return null;
  const { phase, daysLeft, opensAtMs } = status.countdown;
  const date = new Date(opensAtMs).toLocaleDateString();
  return phase === 'passed'
    ? { warn: true, text: t('gerovault.backup.chipPassed', { date }) }
    : { warn: phase === 'soon', text: t('gerovault.backup.chip', { n: daysLeft, date }) };
});
// The wallet's vaults, read once a migration needs to name the vault it moves to (GV-32).
const walletVaults = ref<readonly VaultRecord[]>([]);
watch(() => [walletId.value, record.value?.closeOut?.toVaultId] as const, async ([id, to]) => {
  if (id === undefined || !to) return;
  const own = await store.list(id).catch(() => [] as VaultRecord[]);
  // A change of owners (GV-110) whose new vault another wallet on this device holds: named from there.
  // Read from the store: the change's new vault is written on the record from Create.
  const change = own.find(v => v.vaultId === record.value?.vaultId)?.ownerChange;
  const elsewhere = change && change.walletId !== id && change.successorVaultId === to && !own.some(v => v.vaultId === to)
    ? await store.get(change.walletId, to).catch(() => undefined)
    : undefined;
  walletVaults.value = elsewhere ? [...own, elsewhere] : own;
}, { immediate: true });
/**
 * The recommended first test (GV-21), while deposits are open: until the owners have spent from the
 * vault once, an owner is shown a suggestion to try a small test. Nothing is limited or hidden.
 */
const injectedDrill = inject(GEROVAULT_DRILL_INPUTS, null);
const drill = useVaultDrill(record, chain.reader, chain.history, computed(() => canDeposit.value && !closedOut.value), injectedDrill ? r => injectedDrill.state(r) : undefined);
const { openSendDialog } = useQuickActionDialogs();
/** Deposit (issue 1989): where to pay in from, any wallet or exchange, with the open wallet's Send as one option. */
const depositOpen = ref(false);
function deposit(): void {
  if (canDeposit.value && facts.value) depositOpen.value = true;
}
const depositTitle = computed(() => t('gerovault.deposit.title', { name: record.value?.name ? displayLabel(record.value.name) : t('gerovault.vault.title') }));
/**
 * Whether Deposit offers "Send from this wallet": never for a watch wallet, which cannot sign, nor for
 * one whose spendable ADA is known to be zero. An account not read yet still offers it.
 */
const walletCanPay = computed(() => {
  const logged = walletStore.loggedWallet as { type?: unknown } | null | undefined;
  if (!logged || logged.type === WalletType.Watch) return false;
  const amount = walletStore.account?.controlled_amount;
  if (amount === undefined || amount === null) return true;
  try {
    return BigInt(amount) > 0n;
  } catch {
    return true;
  }
});
function depositFromWallet(): void {
  const address = facts.value?.addresses.base;
  depositOpen.value = false;
  if (canDeposit.value && address) openSendDialog(address);
}

const fundingNote = computed(() => {
  const state = funding.value;
  const reason = state && state.verified === false ? state.reason : undefined;
  if (reason !== 'NOT_VERIFIED') return { icon: 'mdi-cash-lock', title: 'gerovault.detail.funding.title', text: `gerovault.detail.funding.${reason ?? 'NOT_VERIFIED'}`, params: {}, action: false };
  // Restored from a recovery package: this device kept nothing to check the other owners with, and
  // checking a restored vault again is not built yet. Said plainly, with no button that leads nowhere.
  if (record.value?.origin === 'restored' && linking.value === 'none') {
    return { icon: 'mdi-cash-lock', title: 'gerovault.detail.funding.laterTitle', text: 'gerovault.detail.funding.RESTORED', params: {}, action: false };
  }
  // This wallet started the vault and its key closed before this device was linked: one approval, here.
  if (linking.value === 'locked') {
    return { icon: 'mdi-lock-outline', title: 'gerovault.detail.funding.laterTitle', text: 'gerovault.detail.funding.LINK_THIS_DEVICE', params: {}, action: 'link' };
  }
  const all = checks.value;
  const checked = all.filter(c => c.state === 'checked').length;
  if (all.length > 0 && checked === all.length) {
    // Set up by invitation: the owners' devices link by themselves; this one waits for the others.
    if (linking.value === 'waiting') {
      return { icon: 'mdi-timer-sand', title: 'gerovault.detail.funding.laterTitle', text: 'gerovault.detail.funding.WAITING_DEVICES', params: {}, action: false };
    }
    return { icon: 'mdi-timer-sand', title: 'gerovault.detail.funding.laterTitle', text: 'gerovault.detail.funding.LINK_DEVICES', params: {}, action: false };
  }
  return { icon: 'mdi-cash-lock', title: 'gerovault.detail.funding.verifyTitle', text: 'gerovault.detail.funding.VERIFY_COSIGNERS', params: { checked, total: all.length }, action: 'owners' };
});

// "Link this device" (the vault key closed before this device's binding was made) ----------------
const linkOpen = ref(false);
// The wallet's vault keys: what the Ledger script check needs, whatever the device flags say.
const eligibility = computed(() => vaultKeyEligibility(walletStore.loggedWallet));
const linkKeySource = computed(() => (eligibility.value.ok ? eligibility.value.keySource : null));
// Link this device puts a binding into the vault: a hardware wallet needs its device flag on too.
const linkAllowed = computed(() => linkEligibility(walletStore.loggedWallet));
const linkDeviceClosed = computed(() => { const e = linkAllowed.value; return 'reason' in e && e.reason === 'DEVICE_NOT_OPEN'; });

/** Opens the vault key in the background for the one attestation; throws an `InviteClientError`. */
async function linkThisDevice(password: string): Promise<void> {
  const e = linkAllowed.value;
  const logged = walletStore.loggedWallet;
  if (!e.ok || !logged || walletId.value !== e.walletId) throw new InviteClientError('NOT_SUPPORTED');
  const auth = e.keySource === 'passkey' ? await passKeyAuth(logged)
    : e.keySource === 'ledger' ? await ledgerAuth(logged)
      : e.keySource === 'keystone' ? await keystoneAuth(logged)
      : e.keySource === 'trezor' ? await trezorAuth(logged)
        : e.keySource === 'password' ? { password } : {};
  // Throws while the binding is still not made (a refusal on the device, too): the dialog stays.
  await inviteClient.unlockVaultLink(e.walletId, vaultId.value, auth);
  linkOpen.value = false;
  await reload();
}

const candidateTextKey = computed(() => {
  switch (record.value?.origin) {
    case 'restored':
      return 'gerovault.detail.candidate.restored';
    case 'imported':
      return 'gerovault.detail.candidate.imported';
    default:
      return 'gerovault.detail.candidate.created';
  }
});

// Accepting needs the user's explicit statement that they agreed to join this vault.
const agreed = ref(false);
const accepting = ref(false);
const acceptFailed = ref(false);
/** The release stage's vault count refused the accept (GV-37): its i18n key. */
const acceptRefusal = ref<string | null>(null);
const injectedStageReservation = inject(GEROVAULT_STAGE_RESERVATION, null);
watch(vaultId, () => {
  agreed.value = false;
  acceptFailed.value = false;
  acceptRefusal.value = null;
});

/**
 * Whether accepting this candidate makes a NEW vault for the stage's count (GV-37): only one the chain
 * shows never used; one in use, or whose chain cannot be read here, is a recovery and is never counted.
 */
async function candidateIsNew(row: VaultRecord): Promise<boolean> {
  if (releaseVaultCount(row.network) === null) return false;
  const address = facts.value?.addresses.base;
  const reader = chain.reader.value;
  return isNeverUsed(address && reader ? await nativeChainFacts(reader, row.network, address).catch(() => ({})) : {});
}

async function accept(): Promise<void> {
  const row = record.value;
  const wallet = walletId.value;
  if (!row || wallet === undefined || !agreed.value || accepting.value) return;
  accepting.value = true;
  acceptFailed.value = false;
  acceptRefusal.value = null;
  try {
    const accept = () => store.accept(wallet, row.vaultId);
    if (await candidateIsNew(row)) {
      // The place is taken in the worker for the accept, and given back once the row holds it.
      const held = await withStageReservation(row.network, { adding: [row.vaultId] }, accept, injectedStageReservation ?? undefined);
      if ('check' in held) {
        acceptRefusal.value = vaultCountRefusal(held.check);
        return;
      }
      replace(held.value);
    } else {
      replace(await accept());
    }
    agreed.value = false;
  } catch {
    acceptFailed.value = true;
  } finally {
    accepting.value = false;
  }
}
</script>

<style scoped>
.gerovault-vault__funding {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
}
.gerovault-vault__funding :deep(.g-note) {
  flex: 1 1 320px;
}
.gerovault-vault {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
}
.gerovault-vault__header {
  display: flex;
  align-items: flex-end;
  /* Nothing in this row changes size with the Details layer, so nothing in it ever moves. */
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--g-s-4);
}
.gerovault-vault__title {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-2);
  min-width: 0;
}
.gerovault-vault__name {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  min-width: 0;
}
.gerovault-vault__name h1,
.gerovault-vault__identity h1 {
  margin: 0;
  overflow-wrap: anywhere;
}
/* The banner band. Its layer comes first in the markup, so the button and the panel paint over it. */
.gerovault-vault__banner {
  position: relative;
  display: flex;
  flex-direction: column;
  padding: calc(var(--g-s-6) + var(--g-s-5)) var(--g-s-4) var(--g-s-4);
  border-radius: var(--g-r-sheet);
  border: 1px solid var(--g-hairline-2);
  overflow: hidden;
}
.gerovault-vault__customize {
  position: absolute;
  top: var(--g-s-3);
  right: var(--g-s-3);
}
.gerovault-vault__glass {
  position: relative;
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: var(--g-s-4);
  padding: var(--g-s-4) var(--g-s-5);
  min-width: 0;
}
.gerovault-vault__who {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-4);
  flex: 1 1 420px;
  min-width: 0;
}
/* The picture rides the panel's top edge. */
.gerovault-vault__avatar {
  margin-top: calc(-1 * var(--g-s-6) - var(--g-s-4));
}
.gerovault-vault__identity {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
.gerovault-vault__description {
  margin: 0;
  max-width: 60ch;
  overflow-wrap: anywhere;
}
.gerovault-vault__balance {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  text-align: right;
  min-width: 0;
}
.gerovault-vault__balance-skeleton {
  display: block;
  width: 140px;
  height: var(--g-s-6);
}
.gerovault-vault__id {
  margin: 0;
  color: var(--g-text-3);
  overflow-wrap: anywhere;
}
.gerovault-vault__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
}
.gerovault-vault__skeleton {
  height: calc(var(--g-row-h-panel) * 3);
}
.gerovault-vault__candidate {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
}
.gerovault-vault__candidate p {
  margin: 0;
}
.gerovault-vault__drill-actions {
  margin-top: var(--g-s-2);
}
.gerovault-vault__tab-area {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  min-height: 100vh;
}
.gerovault-vault__summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  /* Every card takes the row's height, so the row reads as one band. */
  align-items: stretch;
  gap: var(--g-s-4);
}
</style>
