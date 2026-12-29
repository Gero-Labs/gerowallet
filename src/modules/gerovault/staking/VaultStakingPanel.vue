<template>
  <div class="vault-staking" data-test="vault-staking">
    <section class="glass-panel vault-staking__panel" aria-labelledby="vault-staking-title">
      <div class="vault-staking__grid">
        <div class="glass-tier vault-staking__status">
          <h2 id="vault-staking-title" class="t-label vault-staking__eyebrow">{{ $t('gerovault.staking.title') }}</h2>

          <div v-if="accountState === 'loading'" class="vault-staking__loading" aria-busy="true">
            <div class="g-skeleton vault-staking__skeleton" />
            <div class="g-skeleton vault-staking__skeleton vault-staking__skeleton--short" />
          </div>

          <ErrorState
            v-else-if="accountState === 'error' || !account"
            :message="$t('gerovault.staking.readFailed')"
            retryable
            data-test="vault-staking-error"
            @retry="readAccount()"
          />

          <template v-else>
            <div class="vault-staking__head">
              <div class="vault-staking__head-text">
                <p class="t-body-lg vault-staking__name" data-test="vault-staking-state">{{ headline }}</p>
                <p v-if="account.registered && account.poolId" class="g-mono vault-staking__id">{{ shortId(account.poolId) }}</p>
              </div>
              <span v-if="account.registered && account.poolId" class="vault-staking__pill vault-staking__pill--ok">{{ $t('gerovault.staking.delegated') }}</span>
            </div>

            <dl class="vault-staking__tiles">
              <div class="glass-tier vault-staking__tile">
                <dt class="t-label">{{ $t(account.registered ? 'gerovault.staking.staked' : 'gerovault.staking.wouldStake') }}</dt>
                <dd class="g-num">{{ balanceText }}</dd>
              </div>
              <div class="glass-tier vault-staking__tile">
                <dt class="t-label">{{ $t('staking.rewards') }}</dt>
                <dd class="g-num vault-staking__accent" data-test="vault-staking-rewards">{{ $t('gerovault.spend.ada', { amount: adaText(account.rewardsLovelace) }) }}</dd>
              </div>
              <div class="glass-tier vault-staking__tile">
                <dt class="t-label">{{ $t('gerovault.staking.signers') }}</dt>
                <dd class="g-num">{{ $t('gerovault.staking.signersValue', { threshold, owners: ownerCount }) }}</dd>
              </div>
            </dl>

            <!-- Status only: the vault's vote delegate is a separate proposal (GV-92). Withdrawing depends on it. -->
            <div v-if="account.registered" class="glass-tier vault-staking__vote" data-test="vault-staking-vote">
              <span class="t-body vault-staking__vote-title">{{ voteText }}</span>
              <span class="t-caption">{{ $t(account.drepId ? 'gerovault.staking.voteSeparate' : 'gerovault.staking.voteMissing') }}</span>
              <router-link class="vault-staking__vote-link" :to="{ name: GEROVAULT_TAB_ROUTES.governance, params: { vaultId } }" data-test="vault-staking-set-vote">
                {{ $t(account.drepId ? 'gerovault.staking.changeVote' : 'gerovault.staking.setVote') }}
              </router-link>
            </div>

            <div class="vault-staking__actions">
              <GButton v-if="options?.canStake" :tier="picking ? 'secondary' : 'primary'" data-test="vault-staking-choose" @click="openPicker('register_delegate')">
                {{ $t('gerovault.staking.choosePool') }}
              </GButton>
              <template v-else-if="options">
                <GButton
                  :tier="picking ? 'secondary' : 'primary'"
                  :disabled="options.withdrawBlock !== null || !!busy"
                  :loading="busy === 'withdraw'"
                  data-test="vault-staking-withdraw"
                  @click="propose('withdraw')"
                >
                  {{ $t('gerovault.staking.proposeWithdraw', { amount: adaText(account.rewardsLovelace) }) }}
                </GButton>
                <GButton tier="secondary" :disabled="!!busy" data-test="vault-staking-change" @click="openPicker('delegate')">
                  {{ $t(account.poolId ? 'gerovault.staking.proposeOtherPool' : 'gerovault.staking.choosePool') }}
                </GButton>
                <GButton
                  tier="tertiary"
                  class="vault-staking__stop"
                  :disabled="options.stopBlock !== null || !!busy"
                  :loading="busy === 'deregister'"
                  data-test="vault-staking-stop"
                  @click="propose('deregister')"
                >
                  {{ $t('gerovault.staking.proposeStop') }}
                </GButton>
              </template>
            </div>
            <p v-if="blockNote" class="t-caption vault-staking__block" data-test="vault-staking-block">{{ blockNote }}</p>
          </template>
        </div>

        <!-- Rewards per epoch and the payouts expected next (the iOS Staking tab's maths). -->
        <VaultRewardsChart
          :rows="rewardRows"
          :state="rewardsState"
          :network="ready?.context.network ?? 'preprod'"
          :registered="!!account?.registered"
          @retry="readRewards()"
        />
      </div>

      <GNote v-if="proposeError" tone="error" role="alert" data-test="vault-staking-propose-error">{{ proposeError }}</GNote>
    </section>

    <!-- Choosing a pool: the wallet's own pool search. Choosing opens a proposal; nothing changes until the owners sign. -->
    <section v-if="picking" class="glass-panel vault-staking__picker" aria-labelledby="vault-staking-pools" data-test="vault-staking-picker">
      <div class="vault-staking__picker-head">
        <div>
          <h2 id="vault-staking-pools" class="t-heading">{{ $t('gerovault.staking.poolsTitle') }}</h2>
          <p class="t-body-sm">{{ $t('gerovault.staking.poolsHint') }}</p>
        </div>
        <GButton tier="tertiary" compact @click="closePicker()">{{ $t('common.cancel') }}</GButton>
      </div>
      <v-text-field
        v-model="search"
        :label="$t('gerovault.staking.poolSearch')"
        prepend-inner-icon="mdi-magnify"
        variant="outlined"
        density="compact"
        hide-details
        clearable
        data-test="vault-staking-search"
      />
      <ErrorState v-if="poolsState === 'error'" :message="$t('gerovault.staking.poolsFailed')" retryable @retry="loadPools()" />
      <p v-else-if="poolsState === 'ready' && pools.length === 0" class="t-body-sm">{{ $t('gerovault.staking.poolsNone') }}</p>
      <div v-else class="vault-staking__pools" :aria-busy="poolsState === 'loading'">
        <button
          v-for="pool in pools"
          :key="pool.pool_id_bech32"
          type="button"
          class="glass-tier vault-staking__pool"
          :class="{ 'vault-staking__pool--on': chosen?.pool_id_bech32 === pool.pool_id_bech32 }"
          :aria-pressed="chosen?.pool_id_bech32 === pool.pool_id_bech32"
          data-test="vault-staking-pool"
          @click="chosen = pool"
        >
          <span class="t-body-lg">{{ poolName(pool) }}</span>
          <span class="t-caption g-num">{{ $t('gerovault.staking.poolFacts', poolFacts(pool)) }}</span>
        </button>
      </div>
      <div class="vault-staking__picker-foot">
        <span class="t-caption">{{ $t('gerovault.staking.signNote', { threshold, owners: ownerCount }) }}</span>
        <GButton
          tier="primary"
          :disabled="!chosen || !!busy"
          :loading="busy === pickingFor"
          data-test="vault-staking-propose"
          @click="chosen && propose(pickingFor, chosen)"
        >
          {{ chosen ? $t(pickingFor === 'register_delegate' ? 'gerovault.staking.proposeStake' : 'gerovault.staking.proposeMove', { pool: poolName(chosen) }) : $t('gerovault.staking.choosePool') }}
        </GButton>
      </div>
    </section>

    <!-- Each staking action is reviewed and signed in a dialog, as the vault's vote delegate is. -->
    <VaultStakeProposeDialog
      v-if="proposal"
      :is-open="proposal !== null"
      :action="proposal.action"
      :memo="proposal.memo"
      :vault-name="vaultName"
      :spend="dialogSpend"
      @close="proposal = null"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * The vault's Staking tab (GV-31): its stake account, the actions it allows, and a pool search.
 * Each action opens `VaultStakeProposeDialog`, where the owner reviews the approval sheet, signs and
 * sends it to the co-owners, as the vault's vote delegate is proposed (GV-92). A wallet that signs
 * on a device continues on the spend page from there.
 */
import { computed, onActivated, ref, watch } from 'vue';
import debounce from 'lodash/debounce';
import blockchainApi from '@/api/blockchain-api';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { vaultRewardAccount, type VaultStakeAction } from '@/modules/gerovault/spend/buildStake';
import { adaText, errorText } from '@/modules/gerovault/spend/display';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';
import { displayLabel } from '@/shared/gerovault';
import { poolMarginPercent } from '@/shared/utils/poolMargin';
import VaultStakeProposeDialog from './VaultStakeProposeDialog.vue';
import type { GovProposalSpend } from '@/modules/gerovault/governance/useVaultGovProposal';
import { stakeActionFor, stakingOptions } from './stakingModel';
import { readVaultStakeAccount, walletRewardHistorySource, walletStakeAccountSource, type RewardHistorySource, type StakeAccountSource, type VaultStakeAccount } from './vaultStakeAccount';
import { parseRewardRows, type RewardRow } from './rewardMath';
import VaultRewardsChart from './VaultRewardsChart.vue';

defineOptions({ name: 'VaultStakingPanel' });

/** A pool row of the wallet's pool search (gero-backend `/api/pools`). */
interface PoolRow {
  pool_id_bech32: string;
  ticker?: string | null;
  name?: string | null;
  ros?: number | null;
  margin?: number | string | null;
  live_saturation?: number | string | null;
}

const props = defineProps<{
  vaultId: string;
  /** The vault's spendable lovelace, from the vault screen's own read. */
  balanceLovelace?: bigint;
  /** A test or host passes its own account reader. */
  accountSource?: StakeAccountSource;
  /** A test or host passes its own reward history reader. */
  rewardSource?: RewardHistorySource;
}>();

const { t } = useTranslation();
const vaultId = computed(() => props.vaultId);
const { load, wallet, walletId, currentSlot, protocolParameters } = useVaultSpend(vaultId);
const ready = computed(() => (load.value.status === 'ready' ? load.value : null));
const threshold = computed(() => ready.value?.context.threshold ?? 0);
const ownerCount = computed(() => ready.value?.context.owners.length ?? 0);

// The stake account.
const account = ref<VaultStakeAccount | null>(null);
const accountState = ref<'loading' | 'ready' | 'error'>('loading');
const options = computed(() => (account.value ? stakingOptions(account.value) : null));
const currentPool = ref<PoolRow | null>(null);

/** When the stake account was last read (ms): a kept-alive tab reads it again once it is a minute old. */
let accountReadAt = 0;
/** `quiet`: keep showing what was read while it is read again (no skeleton). */
async function readAccount(quiet = false): Promise<void> {
  const current = ready.value;
  if (!current) return;
  accountReadAt = Date.now();
  if (!quiet || !account.value) accountState.value = 'loading';
  try {
    const source = props.accountSource ?? walletStakeAccountSource(wallet.value);
    account.value = await readVaultStakeAccount(vaultRewardAccount(current.context), source);
    accountState.value = 'ready';
  } catch {
    account.value = null;
    accountState.value = 'error';
  }
  void readCurrentPool();
  void readRewards(quiet);
}

// The reward history, for the chart.
const rewardRows = ref<readonly RewardRow[]>([]);
const rewardsState = ref<'loading' | 'ready' | 'error'>('loading');
async function readRewards(quiet = false): Promise<void> {
  const current = ready.value;
  if (!current || !wallet.value) return;
  if (!quiet || rewardsState.value !== 'ready') rewardsState.value = 'loading';
  try {
    const source = props.rewardSource ?? walletRewardHistorySource(wallet.value);
    rewardRows.value = parseRewardRows(await source(vaultRewardAccount(current.context)));
    rewardsState.value = 'ready';
  } catch {
    if (!quiet || rewardsState.value !== 'ready') rewardsState.value = 'error';
  }
}

async function readCurrentPool(): Promise<void> {
  const poolId = account.value?.poolId;
  currentPool.value = null;
  if (!poolId || !wallet.value) return;
  try {
    currentPool.value = (await blockchainApi.getPoolById(poolId, wallet.value.chain, wallet.value.network)) as PoolRow | null;
  } catch {
    // The pool id is still shown; its name is a nicety.
  }
}

watch(ready, current => { if (current) void readAccount(); }, { immediate: true });

const shortId = (id: string): string => `${id.slice(0, 10)}…${id.slice(-6)}`;
function poolName(pool: PoolRow): string {
  const ticker = pool.ticker ? `[${pool.ticker}]` : '';
  const name = [ticker, pool.name ?? ''].filter(Boolean).join(' ').trim();
  return name || shortId(pool.pool_id_bech32);
}
const percent = (value: unknown): string => {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '—';
};
const poolFacts = (pool: PoolRow) => ({ ros: percent(pool.ros), margin: poolMarginPercent(pool.margin), saturation: percent(pool.live_saturation) });

const headline = computed(() => {
  const a = account.value;
  if (!a?.registered) return t('gerovault.staking.notStaking');
  if (!a.poolId) return t('gerovault.staking.registeredNoPool');
  return currentPool.value ? poolName(currentPool.value) : shortId(a.poolId);
});
const balanceText = computed(() => (props.balanceLovelace === undefined ? '—' : t('gerovault.spend.ada', { amount: adaText(props.balanceLovelace) })));
const voteText = computed(() => {
  const drep = account.value?.drepId;
  if (!drep) return t('gerovault.staking.voteNone');
  if (drep === 'drep_always_abstain') return t('gerovault.staking.voteIs', { name: t('gerovault.staking.voteAbstain') });
  if (drep === 'drep_always_no_confidence') return t('gerovault.staking.voteIs', { name: t('gerovault.staking.voteNoConfidence') });
  return t('gerovault.staking.voteIs', { name: shortId(drep) });
});
const blockNote = computed(() => {
  const o = options.value;
  if (!o || o.canStake) return '';
  if (o.withdrawBlock === 'no_vote_delegate' || o.stopBlock === 'no_vote_delegate') return t('gerovault.staking.blockedNoVote');
  return '';
});

// The pool search.
const picking = ref(false);
const pickingFor = ref<'register_delegate' | 'delegate'>('register_delegate');
const search = ref('');
const pools = ref<PoolRow[]>([]);
const poolsState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle');
const chosen = ref<PoolRow | null>(null);
let poolGeneration = 0;

async function loadPools(): Promise<void> {
  if (!wallet.value) return;
  const current = ++poolGeneration;
  poolsState.value = 'loading';
  try {
    const page = await blockchainApi.getPoolsPaginated(
      { page: 1, per_page: 9, search: search.value?.trim() || undefined, hide_saturated: true },
      wallet.value.chain,
      wallet.value.network,
    );
    if (current !== poolGeneration) return;
    const items = (page as { items?: unknown })?.items;
    pools.value = (Array.isArray(items) ? items : []).filter((row): row is PoolRow => typeof (row as PoolRow)?.pool_id_bech32 === 'string');
    poolsState.value = 'ready';
  } catch {
    if (current === poolGeneration) poolsState.value = 'error';
  }
}
const searchLater = debounce(() => { void loadPools(); }, 350);
watch(search, () => { if (picking.value) searchLater(); });

function openPicker(kind: 'register_delegate' | 'delegate'): void {
  pickingFor.value = kind;
  chosen.value = null;
  picking.value = true;
  void loadPools();
}
function closePicker(): void {
  picking.value = false;
  chosen.value = null;
}

// Proposing: the action, its note, and the dialog that builds, shows and signs it.
const busy = ref<VaultStakeAction['kind'] | null>(null);
const proposeError = ref<string | null>(null);
const proposal = ref<{ action: VaultStakeAction; memo: string } | null>(null);
/** The dialog shares this tab's one load of the vault. */
const dialogSpend: GovProposalSpend = { load, wallet, walletId, currentSlot, protocolParameters };
const vaultName = computed(() => (ready.value?.context.name ? displayLabel(ready.value.context.name) : t('gerovault.vault.title')));

/** The kinds this tab proposes. */
type StakeTabKind = 'register_delegate' | 'delegate' | 'withdraw' | 'deregister';
const MEMO_KEYS: Readonly<Record<StakeTabKind, string>> = {
  register_delegate: 'gerovault.staking.memo.registerDelegate',
  delegate: 'gerovault.staking.memo.delegate',
  withdraw: 'gerovault.staking.memo.withdraw',
  deregister: 'gerovault.staking.memo.deregister',
};

function propose(kind: StakeTabKind, pool?: PoolRow): void {
  const a = account.value;
  if (!ready.value || !a || busy.value) return;
  proposeError.value = null;
  try {
    const params = protocolParameters.value as { stakeKeyDeposit?: number | string | bigint } | null;
    const deposit = BigInt(params?.stakeKeyDeposit ?? 0);
    const action = stakeActionFor(kind, a, { poolId: pool?.pool_id_bech32, depositLovelace: deposit });
    const memo = t(MEMO_KEYS[kind], { pool: pool ? poolName(pool) : '' });
    proposal.value = { action, memo };
    if (pool) closePicker();
  } catch (error) {
    proposeError.value = errorText(error, t);
  }
}

// Kept alive between tabs (GerovaultTabPanel): shown again after a minute, the account is read again quietly.
onActivated(() => {
  if (accountReadAt && Date.now() - accountReadAt >= 60_000) void readAccount(true);
});
</script>

<style scoped lang="scss">
.vault-staking { display: flex; flex-direction: column; gap: var(--g-s-4); }
.vault-staking__panel { padding: var(--g-s-3); display: flex; flex-direction: column; gap: var(--g-s-3); }
.vault-staking__grid { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: var(--g-s-4); }
.vault-staking__status { padding: var(--g-s-5); display: flex; flex-direction: column; gap: var(--g-s-4); min-width: 0; }
.vault-staking__eyebrow { margin: 0; }
.vault-staking__loading { display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-staking__skeleton { height: 20px; border-radius: var(--g-r-control); }
.vault-staking__skeleton--short { width: 60%; }
.vault-staking__head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--g-s-3); flex-wrap: wrap; }
.vault-staking__head-text { display: flex; flex-direction: column; gap: var(--g-s-1); min-width: 0; }
.vault-staking__name, .vault-staking__id { margin: 0; }
.vault-staking__id { color: var(--g-text-3); }
.vault-staking__pill { display: inline-flex; align-items: center; height: 24px; padding: 0 var(--g-s-3); border-radius: var(--g-r-pill); font-size: 12px; font-weight: 550; }
.vault-staking__pill--ok { background: var(--g-success-fill); border: 1px solid var(--g-success-line); color: var(--g-success); }
.vault-staking__tiles { margin: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--g-s-3); }
.vault-staking__tile { padding: var(--g-s-3) var(--g-s-4); display: flex; flex-direction: column; gap: var(--g-s-1); }
.vault-staking__tile dd { margin: 0; font-size: 16px; font-weight: 600; color: var(--g-text-1); }
.vault-staking__tile dd.vault-staking__accent { color: var(--g-accent); }
.vault-staking__vote { padding: var(--g-s-3) var(--g-s-4); display: flex; flex-direction: column; gap: var(--g-s-1); }
.vault-staking__vote-title { color: var(--g-text-1); }
.vault-staking__vote-link { align-self: flex-start; font-size: 13px; font-weight: 600; color: var(--g-accent); text-decoration: underline; }
.vault-staking__actions { display: flex; flex-wrap: wrap; gap: var(--g-s-3); }
.vault-staking__stop { --g-btn-fg: var(--g-error); }
.vault-staking__block { margin: 0; }
.vault-staking__picker { padding: var(--g-s-5); display: flex; flex-direction: column; gap: var(--g-s-4); }
.vault-staking__picker-head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--g-s-3); }
.vault-staking__picker-head p, .vault-staking__picker-head h2 { margin: 0; }
.vault-staking__pools { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: var(--g-s-3); }
.vault-staking__pool {
  display: flex; flex-direction: column; gap: var(--g-s-1); padding: var(--g-s-3) var(--g-s-4);
  text-align: left; color: inherit; font: inherit; cursor: pointer;
  transition: border-color var(--g-dur-fast) var(--g-ease), background-color var(--g-dur-fast) var(--g-ease);
}
.vault-staking__pool:hover { border-color: var(--g-hairline-3); }
.vault-staking__pool--on { border-color: var(--g-accent); }
.vault-staking__picker-foot { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
@media (max-width: 900px) {
  .vault-staking__grid { grid-template-columns: minmax(0, 1fr); }
  .vault-staking__tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
