<template>
  <!-- The vault's home (the design canvas, "Vault home"): small widgets, each opening its tab. -->
  <div class="vault-home" data-test="vault-home">
    <div class="vault-home__three">
      <!-- What waits for this owner. -->
      <section class="glass-panel vault-home__widget" :aria-labelledby="ids.needs" data-test="vault-home-needs">
        <div class="vault-home__head">
          <h2 :id="ids.needs" class="t-label">{{ $t('gerovault.home.needs.title') }}</h2>
          <router-link class="t-body-sm" :to="tabTo('proposals')">{{ $t('gerovault.tabs.proposals') }}</router-link>
        </div>
        <div v-if="proposals.state.value === 'loading'" class="g-skeleton vault-home__skeleton" role="status" :aria-label="$t('common.loading')"></div>
        <template v-else>
          <span class="vault-home__big g-num" data-test="vault-home-needs-count">{{ needs.length }}</span>
          <span class="t-body-sm vault-home__muted">{{ $t(needs.length > 0 ? 'gerovault.home.needs.some' : 'gerovault.home.needs.none') }}</span>
          <router-link
            v-for="row in needs.slice(0, 2)"
            :key="row.view.proposalId"
            class="vault-home__row vault-home__link"
            :to="{ name: GEROVAULT_PROPOSAL_ROUTE, params: { vaultId: record.vaultId, proposalId: row.view.proposalId } }"
            data-test="vault-home-need"
          >
            <span class="t-body-sm vault-home__strong vault-home__ellipsis">{{ row.view.memo ? displayLabel(row.view.memo) : $t('gerovault.home.needs.untitled') }}</span>
            <StateChip tone="warning">{{ $t('gerovault.home.needs.signed', { signed: row.signed, threshold: row.threshold }) }}</StateChip>
          </router-link>
        </template>
      </section>

      <!-- Who signs. -->
      <section class="glass-panel vault-home__widget" :aria-labelledby="ids.sign" data-test="vault-home-signatures">
        <div class="vault-home__head">
          <h2 :id="ids.sign" class="t-label">{{ $t('gerovault.home.signatures.title') }}</h2>
          <router-link class="t-body-sm" :to="tabTo('policy')">{{ $t('gerovault.tabs.policy') }}</router-link>
        </div>
        <span class="vault-home__big g-num">{{ $t('gerovault.home.signatures.value', { threshold: facts.template.threshold, owners: facts.template.ownerCount }) }}</span>
        <div v-for="owner in owners" :key="owner.credential" class="vault-home__row" data-test="vault-home-owner">
          <span class="t-body-sm vault-home__strong vault-home__who">
            <span class="vault-home__avatar" aria-hidden="true">{{ owner.initial }}</span>
            <span class="vault-home__ellipsis">{{ owner.name }}</span>
          </span>
          <StateChip v-if="owner.self" tone="neutral">{{ $t('gerovault.home.signatures.you') }}</StateChip>
          <StateChip v-else :tone="owner.verified ? 'success' : 'warning'">{{ $t(owner.verified ? 'gerovault.home.signatures.verified' : 'gerovault.home.signatures.unverified') }}</StateChip>
        </div>
      </section>

      <!-- How the vault recovers. -->
      <section class="glass-panel vault-home__widget" :aria-labelledby="ids.recovery" data-test="vault-home-recovery">
        <div class="vault-home__head">
          <h2 :id="ids.recovery" class="t-label">{{ $t('gerovault.home.recovery.title') }}</h2>
          <router-link class="t-body-sm" :to="tabTo('settings')">{{ $t('common.settings') }}</router-link>
        </div>
        <span class="t-body vault-home__strong">{{ $t('gerovault.home.recovery.package') }}</span>
        <StateChip :tone="packageState.tone" data-test="vault-home-package">{{ $t(packageState.key) }}</StateChip>
        <div class="vault-home__row">
          <span class="t-body-sm vault-home__muted">{{ $t('gerovault.detail.policy.backupPath') }}</span>
          <span class="t-body-sm vault-home__strong" data-test="vault-home-backup">{{ backupText }}</span>
        </div>
      </section>
    </div>

    <!-- What the vault holds, valued (GV-97). -->
    <VaultHoldingsWidget :vault-id="record.vaultId" :balance="balance" />

    <div class="vault-home__two">
      <!-- Staking, beside its scene. -->
      <section class="glass-panel vault-home__widget" :aria-labelledby="ids.stake" data-test="vault-home-staking">
        <div class="vault-home__head">
          <h2 :id="ids.stake" class="t-label">{{ $t('gerovault.tabs.staking') }}</h2>
          <router-link class="t-body-sm" :to="tabTo('staking')">{{ $t('gerovault.home.open') }}</router-link>
        </div>
        <div class="vault-home__split">
          <IsoScene name="vaultStake" animated :label="$t('gerovault.staking.sceneLabel')" class="vault-home__scene" />
          <div class="vault-home__facts-col">
            <span class="t-body-lg vault-home__strong vault-home__ellipsis" data-test="vault-home-pool">{{ poolText }}</span>
            <dl class="vault-home__facts">
              <div><dt class="t-label">{{ $t('staking.rewards') }}</dt><dd class="t-body g-num vault-home__accent">{{ $t('gerovault.spend.ada', { amount: adaText(account?.rewardsLovelace ?? 0n) }) }}</dd></div>
              <div><dt class="t-label">{{ $t('gerovault.home.staking.next') }}</dt><dd class="t-body g-num vault-home__strong" data-test="vault-home-next">{{ estimate ? $t('gerovault.home.staking.about', { amount: adaText(estimate.lovelace) }) : '—' }}</dd></div>
            </dl>
            <div v-if="miniBars.length > 0" class="vault-home__bars" role="img" :aria-label="$t('gerovault.home.staking.barsLabel', { n: miniBars.length })">
              <i v-for="bar in miniBars" :key="bar.epoch" :class="{ 'vault-home__bar--projected': bar.projected }" :style="{ height: `${bar.pct}%` }"></i>
            </div>
          </div>
        </div>
      </section>

      <!-- Governance, beside its scene. -->
      <section class="glass-panel vault-home__widget" :aria-labelledby="ids.gov" data-test="vault-home-governance">
        <div class="vault-home__head">
          <h2 :id="ids.gov" class="t-label">{{ $t('gerovault.tabs.governance') }}</h2>
          <router-link class="t-body-sm" :to="tabTo('governance')">{{ $t('gerovault.home.open') }}</router-link>
        </div>
        <div class="vault-home__split">
          <IsoScene name="vaultVote" animated :label="$t('gerovault.governance.sceneLabel')" class="vault-home__scene" />
          <div class="vault-home__facts-col">
            <span class="t-body-lg vault-home__strong vault-home__ellipsis" data-test="vault-home-vote">{{ voteText }}</span>
            <dl class="vault-home__facts">
              <div><dt class="t-label">{{ $t('gerovault.home.governance.asDRep') }}</dt><dd class="t-body-sm vault-home__strong" data-test="vault-home-drep">{{ $t(drepKey) }}</dd></div>
              <div><dt class="t-label">{{ $t('governance.votingPower') }}</dt><dd class="t-body g-num vault-home__strong">{{ balanceLovelace === undefined ? '—' : $t('gerovault.spend.ada', { amount: adaText(balanceLovelace) }) }}</dd></div>
            </dl>
          </div>
        </div>
      </section>
    </div>

    <!-- The latest of the ledger. -->
    <section class="glass-panel vault-home__widget" :aria-labelledby="ids.activity" data-test="vault-home-activity">
      <div class="vault-home__head">
        <h2 :id="ids.activity" class="t-label">{{ $t('gerovault.home.activity.title') }}</h2>
        <router-link class="t-body-sm" :to="tabTo('history')">{{ $t('gerovault.home.activity.all') }}</router-link>
      </div>
      <p v-if="recent.length === 0" class="t-body-sm vault-home__muted">{{ $t('gerovault.tabEmpty.history') }}</p>
      <router-link
        v-for="row in recent"
        :key="row.txHash"
        class="vault-home__activity vault-home__link"
        :to="{ ...tabTo('history'), query: { tx: row.txHash } }"
        data-test="vault-home-activity-row"
      >
        <span class="t-caption g-mono vault-home__muted">{{ row.time }}</span>
        <span class="t-body-sm vault-home__strong vault-home__ellipsis">{{ row.view.title }}</span>
        <StateChip v-if="row.view.kindText" :tone="row.view.tone">{{ row.view.kindText }}</StateChip>
        <span v-else></span>
        <span class="t-body-sm g-mono vault-home__end">{{ row.view.amountText }}</span>
      </router-link>
    </section>
  </div>
</template>

<script setup lang="ts">
/**
 * The vault's Overview tab: what waits for this owner (its proposals, through the same
 * `useVaultProposals` as the Proposals tab), who signs, how it recovers, its staking and its vote
 * (the same readers and rewards maths as their tabs), and the latest ledger rows. Each widget opens
 * its own tab. Kept alive between tabs like the others (GerovaultTabPanel).
 */
import { computed, ref, toRef, useId, watch, onActivated } from 'vue';
import type { Cardano } from '@cardano-sdk/core';
import blockchainApi from '@/api/blockchain-api';
import IsoScene from '@/shared/components/iso/IsoScene.vue';
import VaultHoldingsWidget from '@/modules/gerovault/assets/VaultHoldingsWidget.vue';
import type { VaultBalance } from '@/modules/gerovault/detail/balance';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import type { VaultHistoryEntry, VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_TAB_ROUTES, type GerovaultTab } from '@/modules/gerovault/gerovaultRoutes';
import type { VaultFacts } from '@/modules/gerovault/detail/vaultFacts';
import type { CosignerCheck } from '@/modules/gerovault/detail/verification';
import type { VaultBackupStatus } from '@/modules/gerovault/backup/backupCountdown';
import { historyRow, type HistoryNames, type HistoryProposal } from '@/modules/gerovault/history/historyDisplay';
import type { LedgerEntry } from '@/modules/gerovault/history/ledger';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import { useVaultProposals } from '@/modules/gerovault/proposals/useVaultProposals';
import { readRecoveryExport, recoveryExportStaleness } from '@/modules/gerovault/recovery/exportRecord';
import { vaultRewardAccount } from '@/modules/gerovault/spend/buildStake';
import { adaText } from '@/modules/gerovault/spend/display';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';
import { koiosDRepSource } from '@/modules/gerovault/governance/vaultDRepSource';
import { vaultDRepStatusOf } from '@/modules/gerovault/governance/drepModel';
import { currentEpoch, lastEpochsSeries, nextRewardEstimate, parseRewardRows, type RewardRow } from '@/modules/gerovault/staking/rewardMath';
import { readVaultStakeAccount, walletRewardHistorySource, walletStakeAccountSource, type VaultStakeAccount } from '@/modules/gerovault/staking/vaultStakeAccount';

defineOptions({ name: 'VaultHomePanel' });

const props = defineProps<{
  record: VaultRecord;
  facts: VaultFacts;
  checks: readonly CosignerCheck[];
  walletId: number;
  utxos: readonly Cardano.Utxo[];
  utxosKnown: boolean;
  balanceLovelace?: bigint;
  /** The whole chain read, for the Holdings widget; undefined until read. */
  balance?: VaultBalance;
  history: readonly VaultHistoryEntry[];
  ledger: ReadonlyMap<string, LedgerEntry>;
  reading: ReadonlySet<string>;
  proposalsByTx: ReadonlyMap<string, HistoryProposal>;
  names: HistoryNames;
  backupStatus?: VaultBackupStatus;
}>();

const { t } = useTranslation();
const tabTo = (tab: GerovaultTab) => ({ name: GEROVAULT_TAB_ROUTES[tab], params: { vaultId: props.record.vaultId } });

// Needs you: the proposals waiting for this owner.
const proposals = useVaultProposals({
  walletId: computed(() => props.walletId),
  record: toRef(props, 'record'),
  utxos: toRef(props, 'utxos'),
  utxosKnown: toRef(props, 'utxosKnown'),
});
const needs = computed(() => proposals.rows.value.filter(row => row.needsMe && !row.closed));

// Signatures: each owner and whether this device verified them.
const owners = computed(() => props.facts.participants.filter(p => p.role === 'owner').map((p, i) => {
  const name = p.label ? displayLabel(p.label) : t('gerovault.detail.participants.owner', { n: i + 1 });
  const check = props.checks.find(c => c.credential === p.credential);
  return { credential: p.credential, name, initial: (p.label ?? '?').trim().charAt(0).toUpperCase() || '?', self: p.self === true, verified: check?.state === 'checked' || check?.state === 'recorded' };
}));

// Recovery: the package on this device, and the dated backup path.
const packageState = computed<{ key: string; tone: 'success' | 'warning' }>(() => {
  const s = recoveryExportStaleness(readRecoveryExport(props.walletId, props.record.vaultId), props.record);
  if (s.stale === false) return { key: 'gerovault.home.recovery.current', tone: 'success' };
  return { key: s.reason === 'NEVER_EXPORTED' ? 'gerovault.home.recovery.never' : 'gerovault.home.recovery.stale', tone: 'warning' };
});
const backupText = computed(() => {
  const s = props.backupStatus;
  if (!s) return t('gerovault.home.recovery.noBackup');
  if (s.countdown.phase === 'passed') return t('gerovault.backup.pillPassed');
  return t('gerovault.backup.days', { n: s.countdown.daysLeft });
});

// Staking and governance: the stake account, its rewards, its pool and the vault as a DRep.
const { load, wallet } = useVaultSpend(computed(() => props.record.vaultId));
const ready = computed(() => (load.value.status === 'ready' ? load.value : null));
const account = ref<VaultStakeAccount | null>(null);
const rewardRows = ref<readonly RewardRow[]>([]);
const poolName = ref<string | null>(null);
const drepRegistered = ref<boolean | null>(null);
let readAt = 0;

async function readStaking(): Promise<void> {
  const current = ready.value;
  const w = wallet.value as { chain: string; network: string } | null;
  if (!current || !w) return;
  readAt = Date.now();
  const reward = vaultRewardAccount(current.context);
  try {
    account.value = await readVaultStakeAccount(reward, walletStakeAccountSource(w));
  } catch {
    account.value = null;
  }
  void walletRewardHistorySource(w)(reward).then(raw => { rewardRows.value = parseRewardRows(raw); }).catch(() => undefined);
  const poolId = account.value?.poolId;
  poolName.value = null;
  if (poolId) {
    void blockchainApi.getPoolById(poolId, w.chain, w.network).then(pool => {
      const row = pool as { ticker?: string | null; name?: string | null } | null;
      const name = [row?.ticker ? `[${row.ticker}]` : '', row?.name ?? ''].filter(Boolean).join(' ').trim();
      poolName.value = name || null;
    }).catch(() => undefined);
  }
  const drepId = current.context.drep?.drepId;
  drepRegistered.value = null;
  if (drepId) {
    void koiosDRepSource(w.network)(drepId).then(raw => { drepRegistered.value = vaultDRepStatusOf(raw).registered; }).catch(() => undefined);
  }
}
watch(ready, current => { if (current) void readStaking(); }, { immediate: true });
onActivated(() => { if (readAt && Date.now() - readAt >= 60_000) void readStaking(); });

const shortId = (id: string): string => `${id.slice(0, 10)}…${id.slice(-6)}`;
const poolText = computed(() => {
  const a = account.value;
  if (!a?.registered) return t('gerovault.staking.notStaking');
  if (!a.poolId) return t('gerovault.staking.registeredNoPool');
  return poolName.value ?? shortId(a.poolId);
});
const estimate = computed(() => nextRewardEstimate(rewardRows.value));
/** The last ten epochs and the next two expected, as the Staking tab's chart draws them, small. */
const miniBars = computed(() => {
  const e = estimate.value;
  if (!e) return [];
  const series = lastEpochsSeries(rewardRows.value, currentEpoch(props.record.network, Date.now()), 10);
  const last = series.at(-1)?.epoch ?? 0;
  const all = [...series.map(r => ({ ...r, projected: false })), { epoch: last + 1, lovelace: e.lovelace, projected: true }, { epoch: last + 2, lovelace: e.lovelace, projected: true }];
  const max = all.reduce((m, r) => (r.lovelace > m ? r.lovelace : m), 0n);
  return all.map(r => ({ epoch: r.epoch, projected: r.projected, pct: max > 0n ? Math.max(r.lovelace > 0n ? 6 : 0, Math.round((Number(r.lovelace) / Number(max)) * 100)) : 0 }));
});
const voteText = computed(() => {
  const drep = account.value?.drepId;
  if (!drep) return t('gerovault.staking.voteNone');
  if (drep === 'drep_always_abstain') return t('gerovault.staking.voteIs', { name: t('gerovault.staking.voteAbstain') });
  if (drep === 'drep_always_no_confidence') return t('gerovault.staking.voteIs', { name: t('gerovault.staking.voteNoConfidence') });
  return t('gerovault.staking.voteIs', { name: shortId(drep) });
});
const drepKey = computed(() => (drepRegistered.value === true ? 'gerovault.home.governance.registered' : ready.value?.context.drep ? 'gerovault.home.governance.notRegistered' : 'gerovault.home.governance.notSetUp'));

// Recent activity: the newest ledger rows, worded as History words them.
const timeFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const recent = computed(() => props.history.slice(0, 3).map(item => ({
  txHash: item.txHash,
  time: item.blockTime !== null ? timeFormat.format(new Date(item.blockTime * 1000)) : t('gerovault.detail.history.pending'),
  view: historyRow(item, props.ledger.get(item.txHash), props.reading.has(item.txHash), props.proposalsByTx.get(item.txHash), props.names, t),
})));

const base = `vault-home-${useId()}`;
const ids = { needs: `${base}-needs`, sign: `${base}-sign`, recovery: `${base}-recovery`, stake: `${base}-stake`, gov: `${base}-gov`, activity: `${base}-activity` };
</script>

<style scoped>
.vault-home { display: flex; flex-direction: column; gap: var(--g-s-4); }
.vault-home__three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--g-s-4); }
.vault-home__two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--g-s-4); }
.vault-home__widget { display: flex; flex-direction: column; gap: var(--g-s-3); padding: var(--g-s-4); border-radius: var(--g-r-card); min-width: 0; }
.vault-home__head { display: flex; align-items: center; justify-content: space-between; gap: var(--g-s-2); }
.vault-home__head h2 { margin: 0; }
.vault-home__big { font-size: 28px; line-height: 1.1; font-weight: 600; color: var(--g-text-1); }
.vault-home__muted { margin: 0; color: var(--g-text-2); }
.vault-home__strong { color: var(--g-text-1); }
.vault-home__accent { color: var(--g-accent); }
.vault-home__ellipsis { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vault-home__skeleton { height: 56px; border-radius: var(--g-r-control); }
.vault-home__row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--g-s-2); align-items: center; padding: var(--g-s-2) 0; border-top: 1px solid var(--g-hairline-1); }
.vault-home__link { text-decoration: none; color: inherit; }
.vault-home__who { display: flex; align-items: center; gap: var(--g-s-2); min-width: 0; }
.vault-home__avatar { flex: none; width: 28px; height: 28px; border-radius: var(--g-r-pill); display: inline-grid; place-items: center; background: var(--g-hairline-2); color: var(--g-text-1); }
.vault-home__split { display: grid; grid-template-columns: minmax(140px, 200px) minmax(0, 1fr); gap: var(--g-s-4); align-items: center; }
.vault-home__scene { width: 100%; }
.vault-home__facts-col { display: flex; flex-direction: column; gap: var(--g-s-2); min-width: 0; }
.vault-home__facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--g-s-2); margin: 0; }
.vault-home__facts div { display: flex; flex-direction: column; gap: 2px; }
.vault-home__facts dd { margin: 0; }
.vault-home__bars { display: flex; align-items: flex-end; gap: 3px; height: 36px; }
.vault-home__bars i { flex: 1; background: var(--g-accent); border-radius: 2px; }
.vault-home__bars i.vault-home__bar--projected { background: transparent; border: 1px dashed var(--g-accent); }
.vault-home__activity { display: grid; grid-template-columns: 120px minmax(0, 1fr) auto 140px; gap: var(--g-s-3); align-items: center; padding: var(--g-s-2) 0; border-top: 1px solid var(--g-hairline-1); }
.vault-home__end { text-align: right; color: var(--g-text-1); }
@media (max-width: 960px) {
  .vault-home__three, .vault-home__two { grid-template-columns: minmax(0, 1fr); }
  .vault-home__activity { grid-template-columns: minmax(0, 1fr) auto; }
  .vault-home__activity > :first-child, .vault-home__activity > :nth-child(3) { display: none; }
}
</style>
