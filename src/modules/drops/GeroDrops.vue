<template>
  <section class="drops" data-test="drops">
    <header class="drops__head">
      <div class="drops__logo"><img :src="logo" alt="" /></div>
      <div>
        <h2 class="t-title drops__title">Gero Drops</h2>
        <p class="t-body drops__muted">{{ t('earn.drops.subtitle') }}</p>
      </div>
    </header>

    <div v-if="loading && !balances" class="drops__panel drops__center" data-test="drops-loading">
      <v-progress-circular indeterminate size="28" width="3" :aria-label="t('earn.drops.loading')" />
    </div>

    <div v-else-if="loadFailed" class="drops__panel drops__center" data-test="drops-load-error">
      <p class="t-body">{{ loadErrorText }}</p>
      <GButton tier="secondary" compact data-test="drops-retry" @click="load()">{{ t('common.tryAgain') }}</GButton>
    </div>

    <div v-else class="drops__panel">
      <p v-if="projects.length === 0" class="t-body drops__muted drops__center" data-test="drops-empty">
        {{ t('earn.drops.empty') }}
      </p>

      <template v-else>
        <ul class="drops__list">
          <!-- OX Agent: [javascript-xss-prevention] a project's name is the server's text: rendered through text interpolation only (escaped), never v-html -->
          <li v-for="p in projects" :key="p.id" class="drops__row" :data-test="`drops-project-${p.id}`">
            <div class="drops__name">
              <span class="t-body">{{ p.name }}</span>
              <span class="t-caption drops__muted">{{ t('earn.drops.epochs', { count: p.epochs }) }}</span>
              <span v-if="p.expires !== null" class="t-caption drops__muted">{{ t('earn.drops.expires', { epoch: p.expires }) }}</span>
            </div>
            <span class="t-body g-num drops__qty">{{ p.amount }}</span>
          </li>
        </ul>

        <p v-if="projects.length > DROPS_MAX_PROJECTS" class="t-caption drops__muted" data-test="drops-per-claim">
          {{ t('earn.drops.perClaim', { max: DROPS_MAX_PROJECTS }) }}
        </p>

        <dl class="drops__facts">
          <div data-test="drops-gero-fee">
            <dt>{{ t('earn.drops.geroFee') }}</dt>
            <dd class="g-num">{{ formatAda(balances?.claimFeeLovelace ?? 0) }}</dd>
          </div>
        </dl>

        <p v-if="blockReason" class="t-caption drops__warn" data-test="drops-blocked">{{ t(`earn.drops.blocked.${blockReason}`) }}</p>

        <GButton tier="primary" block :disabled="!canClaim" data-test="drops-claim" @click="openSheet()">
          {{ t('earn.drops.claim') }}
        </GButton>
      </template>
    </div>

    <BaseDialog
      :is-open="sheetOpen"
      :title="t('earn.drops.sheet.title')"
      size="md"
      :min-height="0"
      :persistent="busy"
      @close="closeSheet()"
    >
      <v-card-text class="drops-sheet pt-2 px-5 pb-5" data-test="drops-sheet">
        <div v-if="view === 'preparing'" class="drops-sheet__wait">
          <v-progress-circular indeterminate :size="28" :width="3" color="var(--g-accent)" role="status" :aria-label="t('common.loading')" />
        </div>

        <!-- What the worker verified the claim does: the tokens and both fees come from it, never a constant. -->
        <template v-else-if="view === 'review' && summary">
          <p class="t-label drops-sheet__heading">{{ t('earn.drops.sheet.receive') }}</p>
          <ul class="drops-sheet__tokens">
            <!-- OX Agent: [javascript-xss-prevention] token names come from the server: text interpolation only (escaped), never v-html -->
            <li v-for="token in received" :key="token.unit" class="t-body g-num">{{ t('earn.drops.amount', { amount: token.amount, name: token.name }) }}</li>
          </ul>
          <dl class="drops__facts drops-sheet__fees">
            <div>
              <dt>{{ t('earn.drops.geroFee') }}</dt>
              <dd class="g-num">{{ adaOf(summary.claimFeeLovelace) }}</dd>
            </div>
            <div>
              <dt>{{ t('legacyListings.networkFee') }}</dt>
              <dd class="g-num">{{ adaOf(summary.networkFee) }}</dd>
            </div>
          </dl>

          <v-alert v-if="failureText" type="error" variant="tonal" density="compact" class="mt-3" data-testid="drops-claim-error">
            {{ failureText }}
          </v-alert>

          <PreparedTxCredentials :credentials="credentials" testid="drops-claim" :tx-id="summary.txId" />
          <div class="drops-sheet__actions">
            <GButton tier="secondary" :disabled="busy" @click="closeSheet()">{{ t('common.cancel') }}</GButton>
            <PassKeyAuthButton
              v-if="credentials.isPrfWallet.value"
              :block="false"
              :disabled="busy"
              :text="t('common.confirm')"
              @success="credentials.sendWithPassKey"
              @error="credentials.onPassKeyError"
            />
            <GButton
              v-else
              tier="primary"
              :loading="busy"
              :disabled="busy || (credentials.usesPassword.value && !credentials.password.value)"
              data-testid="drops-claim-confirm"
              @click="credentials.send()"
            >
              {{ t('common.confirm') }}
            </GButton>
          </div>
        </template>

        <template v-else-if="view === 'done'">
          <div class="text-center py-2" data-test="drops-done">
            <v-icon size="48" color="var(--g-success)">mdi-check-circle-outline</v-icon>
            <p class="t-heading mt-2">{{ t('earn.drops.done') }}</p>
            <template v-if="doneTxId">
              <p class="t-caption mt-2">{{ t('transactions.transactionId') }}</p>
              <p class="t-caption g-mono drops__mono">
                {{ doneTxId }}
                <CopyButton x-small :value="doneTxId" class="ml-1" />
              </p>
            </template>
            <GButton
              v-if="txExplorerUrl"
              tier="tertiary"
              compact
              :href="txExplorerUrl"
              target="_blank"
              rel="noopener noreferrer"
              data-test="drops-explorer"
            >
              {{ t('market.viewOnExplorer') }}
            </GButton>
          </div>
          <div class="drops-sheet__actions">
            <GButton tier="primary" block @click="closeSheet()">{{ t('common.done') }}</GButton>
          </div>
        </template>

        <template v-else>
          <v-alert type="error" variant="tonal" density="compact" data-testid="drops-claim-error">{{ failureText }}</v-alert>
          <div class="drops-sheet__actions">
            <GButton tier="secondary" @click="closeSheet()">{{ t('common.close') }}</GButton>
            <GButton v-if="canRetry" tier="primary" data-test="drops-sheet-retry" @click="void startClaim()">{{ t('common.tryAgain') }}</GButton>
          </div>
        </template>
      </v-card-text>

      <KeystoneSignDialog
        v-if="flow.keystone.keystoneShow.value"
        :is-open="flow.keystone.keystoneShow.value"
        :keystone-type="flow.keystone.keystoneType.value"
        :keystone-cbor="flow.keystone.keystoneCbor.value"
        @scan="flow.keystone.onKeystoneScan"
        @error="flow.keystone.failKeystone"
        @close="flow.keystone.cancelKeystone"
      />
    </BaseDialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import KeystoneSignDialog from '@/shared/dialogs/KeystoneSignDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import PreparedTxCredentials from '@/shared/components/PreparedTxCredentials.vue';
import { usePreparedTxCredentials } from '@/shared/composables/usePreparedTxCredentials';
import { useExplorer } from '@/shared/composables/useExplorer';
import { useTranslation } from '@/shared/composables/useTranslation';
import { formatAda, formatTokenQuantity } from '@/shared/utils/format';
import { baseUnitsToDecimalString } from '@/shared/utils/amount';
import { WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { DROPS_MAX_PROJECTS, DROPS_SOFTWARE_WALLET_TYPES, isGeroDropsHardware } from '@/utils/geroDrops';
import logo from '@/assets/svg/gero-notext.svg';
import { useDropClaim, type DropClaimErrorKind } from './useDropClaim';

/**
 * Gero Drops on the Earn page: what the logged wallet can claim (each project's total, its epochs
 * and the soonest expiry), the Gero fee from the quote, and one Claim button that opens the claim
 * sheet. The sheet has the worker build and verify the claim (useDropClaim), shows what it does
 * (tokens, Gero fee, network fee: all from the verified summary), then signs, has the treasury
 * co-sign and submits.
 *
 * Hardware wallets stay out until a device has signed a real claim (DROPS_HARDWARE_WALLET_TYPES),
 * and a watch wallet has no key: both see Claim disabled with the reason.
 */

defineOptions({ name: 'GeroDrops' });

const { t } = useTranslation();
// Ledger only: Bluetooth when the user picks it for this signature, USB otherwise.
const isBT = ref(false);
const flow = useDropClaim({ getIsBT: () => isBT.value });
const { balances, loading, loadError, errorKind, load } = flow;
const { explorerUrl } = useExplorer();

const sheetOpen = ref(false);

interface ProjectRow {
  id: number;
  name: string;
  amount: string;
  epochs: number;
  /** The soonest epoch after which part of this project's balance can no longer be claimed. */
  expires: number | null;
}

/** A base-unit quantity as the token's own decimals, for display. */
function tokenAmount(quantity: bigint, decimals: number): string {
  return formatTokenQuantity(Number(quantity) / 10 ** decimals, decimals);
}

const projects = computed<ProjectRow[]>(() =>
  (balances.value?.projects ?? [])
    .filter((p) => p.total > 0n)
    .map((p) => ({
      id: p.projectId,
      name: p.name,
      amount: tokenAmount(p.total, p.decimals),
      epochs: p.epochs.length,
      expires: p.epochs.length > 0 ? Math.min(...p.epochs.map((e) => e.expiresAfterEpoch)) : null,
    })),
);

/** One claim takes at most DROPS_MAX_PROJECTS projects; the rest wait for the next one. */
const claimIds = computed(() => projects.value.slice(0, DROPS_MAX_PROJECTS).map((p) => p.id));

const blockReason = computed<'hardware' | 'watch' | 'unsupported' | null>(() => {
  const wallet = walletStore.loggedWallet;
  // No wallet yet (the store is still loading): no reason to show, and Claim stays disabled.
  if (!wallet) return null;
  const type = wallet.type;
  if (typeof type === 'string' && (DROPS_SOFTWARE_WALLET_TYPES.has(type) || isGeroDropsHardware(type))) return null;
  if (type === WalletType.Ledger || type === WalletType.Trezor || type === WalletType.Keystone) return 'hardware';
  if (type === WalletType.Watch) return 'watch';
  return 'unsupported';
});

const canClaim = computed(() => !!walletStore.loggedWallet && !blockReason.value && claimIds.value.length > 0 && !loading.value);

const loadFailed = computed(() => loadError.value !== null && loadError.value !== 'nothingToClaim');
const loadErrorText = computed(() =>
  loadError.value === 'tryLater' || loadError.value === 'unsupported' ? t(`earn.drops.error.${loadError.value}`) : t('earn.drops.state.error'),
);

const stage = computed(() => flow.stage.value);
const summary = computed(() => flow.prepared.value?.summary ?? null);

const view = computed<'preparing' | 'review' | 'done' | 'failed'>(() => {
  if (stage.value === 'done') return 'done';
  if (summary.value && (stage.value === 'review' || stage.value === 'signing' || stage.value === 'submitting')) return 'review';
  if (stage.value === 'idle' && flow.failure.value) return 'failed';
  return 'preparing';
});

const credentials = usePreparedTxCredentials(flow, {
  isBT,
  screen: () => view.value,
  allowsDevice: isGeroDropsHardware,
  isActive: () => sheetOpen.value,
  // Another wallet closes a sheet that shows a claim: it was built for the last one.
  onWalletSwitch: () => { sheetOpen.value = false; },
});
const busy = credentials.busy;

/** Every error kind has its own line; a wrong password reuses the wallet-wide one. */
function errorText(kind: DropClaimErrorKind): string {
  return kind === 'wrongPassword' ? t('errors.wrongPassword') : t(`earn.drops.error.${kind}`);
}
const failureText = computed(() => (errorKind.value ? errorText(errorKind.value) : ''));

/** Only a failure that building again can fix offers a retry; one that may have gone out never does. */
const RETRY_KINDS: ReadonlySet<DropClaimErrorKind> = new Set<DropClaimErrorKind>(['buildAgain', 'tryLater', 'syncing', 'signFailed', 'failed']);
const canRetry = computed(() => errorKind.value !== null && RETRY_KINDS.has(errorKind.value));
/** The claim went out, or may have: the balances catch up when the sheet closes. */
const mayHaveGoneOut = computed(() => stage.value === 'done' || errorKind.value === 'cosignUnsure' || errorKind.value === 'mayHaveBeenSent');

const received = computed(() => {
  const byUnit = new Map((balances.value?.projects ?? []).map((p) => [p.policyId + p.assetNameHex, p]));
  return (summary.value?.tokensReceived ?? []).map((token) => {
    const project = byUnit.get(token.unit);
    const quantity = BigInt(token.amount);
    return {
      unit: token.unit,
      // Exact, in bigint: what is about to be signed for is never rounded.
      amount: baseUnitsToDecimalString(quantity, project ? project.decimals : 0),
      name: project ? project.name : `${token.unit.slice(0, 8)}…${token.unit.slice(-6)}`,
    };
  });
});

function adaOf(lovelace: string): string {
  return formatAda(BigInt(lovelace));
}

const TX_ID = /^[0-9a-f]{64}$/i;
/**
 * The id shown and linked once the claim is sent: the id of the CBOR the worker verified and the
 * wallet signed, never the submit reply's text (unchecked, it could carry a path, a query or
 * another transaction's id into the explorer URL). Not a transaction id: nothing is shown.
 */
const doneTxId = computed(() => {
  const id = flow.prepared.value?.txId ?? '';
  return TX_ID.test(id) ? id.toLowerCase() : '';
});
const txExplorerUrl = computed(() => (doneTxId.value ? explorerUrl('tx', doneTxId.value) : ''));

/** A prepare is in flight: set before the request, so a second click cannot start another. */
let claiming = false;

async function startClaim(): Promise<void> {
  if (claiming || busy.value || !canClaim.value) return;
  claiming = true;
  credentials.begin();
  flow.reset();
  try {
    await flow.claim([...claimIds.value]);
  } finally {
    claiming = false;
  }
}

function openSheet(): void {
  if (sheetOpen.value || busy.value || claiming || !canClaim.value) return;
  sheetOpen.value = true;
  void startClaim();
}

// A claim being built, signed or submitted holds the page: the sheet is persistent then, and
// leaving would drop a request that may still reach the chain.
const holdPage = () => !(sheetOpen.value && busy.value);
onBeforeRouteLeave(holdPage);
onBeforeRouteUpdate(holdPage);

function closeSheet(): void {
  if (busy.value) return;
  const sent = mayHaveGoneOut.value;
  credentials.clearPassword();
  sheetOpen.value = false;
  if (sent) void load();
}

const stakeAddress = computed(() => walletStore.loggedWallet?.stakeAddress);

onMounted(() => { void load(); });
// Another wallet (or account) logged in: its rewards, not the last one's.
watch(stakeAddress, () => { void load(); });
</script>

<style lang="scss" scoped>
.drops {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
}
.drops__head {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
}
/* Same control-sized solid tile as the hub's logos. */
.drops__logo {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  padding: var(--g-s-2);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
}
.drops__logo img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.drops__title {
  margin: 0;
}
.drops__muted {
  color: var(--g-text-2);
}
.drops__panel {
  @include g-glass-panel(false);
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-5);
  border-radius: var(--g-r-card);
}
.drops__center {
  align-items: center;
  text-align: center;
}
.drops__list {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  margin: 0;
  padding: 0;
  list-style: none;
}
.drops__row {
  @include g-glass-tier(false);
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  padding: var(--g-s-2) var(--g-s-3);
  border-radius: var(--g-r-control);
}
.drops__name {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  overflow-wrap: anywhere;
}
.drops__qty {
  flex: none;
}
.drops__warn {
  margin: 0;
  color: var(--g-warning);
}
.drops__facts {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
}
.drops__facts > div {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-3);
}
.drops__facts dt {
  color: var(--g-text-2);
}
.drops__facts dd {
  margin: 0;
  text-align: right;
}
.drops__mono {
  overflow-wrap: anywhere;
}
.drops-sheet__wait {
  display: flex;
  justify-content: center;
  padding: var(--g-s-6) 0;
}
.drops-sheet__heading {
  margin: 0 0 var(--g-s-2);
}
.drops-sheet__tokens {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-wrap: anywhere;
}
.drops-sheet__fees {
  @include g-glass-tier(false);
  margin-top: var(--g-s-3);
  padding: var(--g-s-3);
  border-radius: var(--g-r-card);
}
.drops-sheet__actions {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-3);
  margin-top: var(--g-s-4);
}
</style>
