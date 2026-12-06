<template>
  <!-- Remove from this wallet (GV-90): what the vault holds, what removing does, then the confirmation. -->
  <BaseDialog
    :is-open="isOpen"
    size="md"
    :min-height="0"
    :persistent="removing"
    :title="$t('gerovault.remove.title')"
    @close="close()"
  >
    <div class="vault-remove" data-test="vault-remove">
      <p class="t-body-sm vault-remove__text">{{ $t('gerovault.remove.lead') }}</p>

      <!-- What the vault holds right now. -->
      <div class="glass-tier vault-remove__facts" data-test="vault-remove-facts">
        <div class="vault-remove__row">
          <span class="vault-remove__key">{{ $t('gerovault.remove.balance') }}</span>
          <span class="vault-remove__value g-num" data-test="vault-remove-balance">{{ balanceText }}</span>
        </div>
        <div class="vault-remove__row">
          <span class="vault-remove__key">
            {{ $t('gerovault.remove.staking') }}
            <small v-if="stakeHint">{{ stakeHint }}</small>
          </span>
          <span class="vault-remove__value" data-test="vault-remove-stake">{{ stakeText }}</span>
        </div>
        <div class="vault-remove__row">
          <span class="vault-remove__key">
            {{ $t('gerovault.remove.proposals') }}
            <small v-if="facts.proposals.known && facts.proposals.value.mine > 0">{{ $t('gerovault.remove.proposalsMine', { n: facts.proposals.value.mine }) }}</small>
          </span>
          <span class="vault-remove__value g-num" data-test="vault-remove-proposals">{{ proposalsText }}</span>
        </div>
        <div v-if="facts.drep && (!facts.drep.known || facts.drep.value)" class="vault-remove__row">
          <span class="vault-remove__key">
            {{ $t('gerovault.remove.drep') }}
            <small>{{ $t('gerovault.remove.drepHint') }}</small>
          </span>
          <span class="vault-remove__value" data-test="vault-remove-drep">{{ facts.drep.known ? $t('gerovault.remove.drepRegistered') : $t('gerovault.remove.unknown') }}</span>
        </div>
      </div>

      <template v-if="holds">
        <GNote tone="warning" role="status" data-test="vault-remove-holds">{{ $t('gerovault.remove.holds') }}</GNote>
        <GButton v-if="canMoveFunds" tier="secondary" compact class="vault-remove__move" data-test="vault-remove-move" @click="moveFunds()">
          {{ $t('gerovault.remove.moveFunds') }}
        </GButton>
      </template>

      <!-- What removing does, and what it keeps. -->
      <div class="glass-tier vault-remove__what">
        <span class="t-body vault-remove__what-title">{{ $t('gerovault.remove.what.title') }}</span>
        <ul class="vault-remove__list">
          <li v-if="facts.proposals.known && facts.proposals.value.mine > 0" data-test="vault-remove-cancels">
            <v-icon icon="mdi-cancel" size="18" />
            <span>{{ $t('gerovault.remove.what.cancel', { n: facts.proposals.value.mine }) }}</span>
          </li>
          <li v-if="record.status === 'accepted'">
            <v-icon icon="mdi-logout" size="18" />
            <span>{{ $t('gerovault.remove.what.room') }}</span>
          </li>
          <li>
            <v-icon icon="mdi-shield-check-outline" size="18" class="vault-remove__ok" />
            <span>{{ $t('gerovault.remove.what.keys') }}</span>
          </li>
          <li>
            <v-icon icon="mdi-restore" size="18" />
            <span>{{ $t('gerovault.remove.what.restore') }}</span>
          </li>
        </ul>
      </div>

      <!-- The vault's request records (GV-112): removed with it unless the owner keeps them on this device. -->
      <v-checkbox
        v-if="record.status === 'accepted'"
        v-model="keepRecords"
        density="compact"
        hide-details="auto"
        color="primary"
        :disabled="removing"
        :label="$t('gerovault.remove.keepRecords')"
        :hint="$t('gerovault.remove.keepRecordsHint')"
        persistent-hint
        data-test="vault-remove-keep-records"
      />

      <v-text-field
        v-if="holds"
        v-model="typed"
        :label="$t('gerovault.remove.typeLabel', { name: phrase })"
        variant="outlined"
        density="compact"
        hide-details="auto"
        autocomplete="off"
        spellcheck="false"
        :disabled="removing"
        data-test="vault-remove-typed"
      />

      <GNote v-if="problem" tone="error" role="alert" data-test="vault-remove-problem">{{ problem }}</GNote>

      <div class="vault-remove__foot">
        <GButton tier="secondary" :disabled="removing" data-test="vault-remove-keep" @click="close()">{{ $t('gerovault.remove.keep') }}</GButton>
        <GButton tier="destructive" :disabled="!canRemove" :loading="removing" data-test="vault-remove-confirm" @click="remove()">
          {{ $t('gerovault.remove.confirm') }}
        </GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
/**
 * Removing a vault from this wallet, or dismissing a candidate (GV-90). Local only: the other owners,
 * the vault on chain and its funds are unaffected. Before removing it reads what the vault holds;
 * with funds, tokens or stake left (or any of them unknown) it warns, offers to move the funds out,
 * and asks for the vault's name typed. The worker does the rest (`proposalService.leave`): this
 * owner's open proposals cancelled for everyone, a tombstone that keeps the signing guard and the
 * key index, the room left, and the vault's request records removed unless the owner keeps them.
 */
import { computed, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Cardano } from '@cardano-sdk/core';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { walletStore } from '@/stores/walletStore';
import type { VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';
import type { VaultBalance } from '@/modules/gerovault/detail/balance';
import { GEROVAULT_SPEND_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { useProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import { vaultRewardAccount } from '@/modules/gerovault/spend/buildStake';
import { adaText } from '@/modules/gerovault/spend/display';
import { readVaultStakeAccount, walletStakeAccountSource, type StakeAccountSource } from '@/modules/gerovault/staking/vaultStakeAccount';
import { spendContextOf } from '@/modules/gerovault/spend/vaultSpendContext';
import { vaultDRepStatusOf } from '@/modules/gerovault/governance/drepModel';
import { koiosDRepSource, type DRepSource } from '@/modules/gerovault/governance/vaultDRepSource';
import { historyDRepVault, vaultDRepFromHistory } from '@/modules/gerovault/governance/drepFromHistory';
import { createVaultChainReader } from '@/modules/gerovault/chain/vaultChainReader';
import { UNKNOWN, confirmPhrase, holdsSomething, openProposals, typedMatches, type RemoveFacts } from './removeModel';

defineOptions({ name: 'VaultRemoveDialog' });

const props = defineProps<{
  isOpen: boolean;
  record: VaultRecord;
  walletId: number;
  /** The vault's balance as the vault page read it; undefined while unknown. */
  balance?: Pick<VaultBalance, 'lovelace' | 'assets'>;
  /** A test passes its own account reader. */
  stakeSource?: StakeAccountSource;
  /** A test passes its own DRep record reader. */
  drepSource?: DRepSource;
  /** A test passes its own history reader; otherwise the vault network's chain reader. */
  historyReader?: Pick<VaultChainReader, 'history' | 'txCbor'>;
}>();
const emit = defineEmits<{ close: []; removed: [] }>();

const { t } = useTranslation();
const router = useRouter();
const client = useProposalClient();

const facts = shallowRef<RemoveFacts>({ balance: UNKNOWN, stake: UNKNOWN, proposals: UNKNOWN });
const typed = ref('');
const keepRecords = ref(false);
const removing = ref(false);
const problem = ref<string | null>(null);

const holds = computed(() => holdsSomething(facts.value));
const phrase = computed(() => confirmPhrase(props.record.name, t('gerovault.remove.confirmWord')));
const canRemove = computed(() => !removing.value && (!holds.value || typedMatches(typed.value, phrase.value)));
// Funds move out through the vault's own Send: a candidate is never spent from.
const canMoveFunds = computed(() => props.record.status === 'accepted');

const balanceText = computed(() => {
  const b = facts.value.balance;
  if (!b.known) return t('gerovault.remove.unknown');
  const ada = `${adaText(b.value.lovelace)} ADA`;
  return b.value.assets.length > 0 ? t('gerovault.remove.balanceTokens', { ada, n: b.value.assets.length }) : ada;
});
const stakeText = computed(() => {
  const s = facts.value.stake;
  if (!s.known) return t('gerovault.remove.unknown');
  return t(s.value.registered ? 'gerovault.remove.stakeRegistered' : 'gerovault.remove.stakeNone');
});
const stakeHint = computed(() => {
  const s = facts.value.stake;
  return s.known && s.value.rewardsLovelace > 0n ? t('gerovault.remove.rewards', { amount: `${adaText(s.value.rewardsLovelace)} ADA` }) : '';
});
const proposalsText = computed(() => {
  const p = facts.value.proposals;
  if (!p.known) return t('gerovault.remove.unknown');
  return p.value.open === 0 ? t('gerovault.remove.proposalsNone') : String(p.value.open);
});

async function readStake(): Promise<RemoveFacts['stake']> {
  try {
    const source = props.stakeSource ?? walletStakeAccountSource(walletStore.loggedWallet as { chain: string; network: string });
    const networkId = props.record.network === 'mainnet' ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet;
    const account = await readVaultStakeAccount(vaultRewardAccount({ stakeScriptHash: props.record.stakeScriptHash, networkId }), source);
    return { known: true, value: account };
  } catch {
    return UNKNOWN;
  }
}

/**
 * Whether the vault is a registered DRep. Only owners can retire it; anyone else has nothing to
 * retire. Without a DRep script on this device (a restored vault) the registration is looked for in
 * the vault's history; a history longer than is read, or unreadable, is unknown.
 */
async function readDRep(): Promise<NonNullable<RemoveFacts['drep']>> {
  let context: Awaited<ReturnType<typeof spendContextOf>>;
  try {
    context = await spendContextOf(props.record);
  } catch {
    return { known: true, value: false };
  }
  try {
    let drepId = context.drep?.drepId;
    if (!drepId) {
      const found = await vaultDRepFromHistory(props.historyReader ?? createVaultChainReader(props.record.network), context.baseAddress, historyDRepVault(context));
      if (found.kind === 'none') return { known: true, value: false };
      if (found.kind === 'unchecked') return UNKNOWN;
      drepId = found.drepId;
    }
    const network = (walletStore.loggedWallet as { network?: string } | null | undefined)?.network ?? '';
    const registered = vaultDRepStatusOf(await (props.drepSource ?? koiosDRepSource(network))(drepId)).registered;
    // A DRep found in the history is only a candidate (the owners may have signed another DRep's
    // registration): registered, it is held; retired, the vault's own may still be, so unknown.
    if (!context.drep && !registered) return UNKNOWN;
    return { known: true, value: registered };
  } catch {
    return UNKNOWN;
  }
}

async function readProposals(): Promise<RemoveFacts['proposals']> {
  // A candidate has no room, so no proposals.
  if (props.record.status !== 'accepted') return { known: true, value: { open: 0, mine: 0 } };
  try {
    return { known: true, value: openProposals(await client.list(props.walletId, props.record.vaultId), Date.now()) };
  } catch {
    return UNKNOWN;
  }
}

let generation = 0;
async function load(): Promise<void> {
  const mine = ++generation;
  const balance: RemoveFacts['balance'] = props.balance ? { known: true, value: props.balance } : UNKNOWN;
  facts.value = { balance, stake: UNKNOWN, proposals: UNKNOWN, drep: UNKNOWN };
  const [stake, proposals, drep] = await Promise.all([readStake(), readProposals(), readDRep()]);
  if (mine === generation) facts.value = { balance, stake, proposals, drep };
}

watch(() => props.isOpen, open => {
  if (!open) return;
  typed.value = '';
  keepRecords.value = false;
  problem.value = null;
  void load();
}, { immediate: true });

async function remove(): Promise<void> {
  if (!canRemove.value) return;
  removing.value = true;
  problem.value = null;
  try {
    await client.leave(props.walletId, props.record.vaultId, props.record.status === 'accepted' && keepRecords.value);
    emit('removed');
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    problem.value = t(code === 'UNSENT' ? 'gerovault.remove.error.unsent' : 'gerovault.remove.error.failed');
  } finally {
    removing.value = false;
  }
}

function moveFunds(): void {
  emit('close');
  void router?.push({ name: GEROVAULT_SPEND_ROUTE, params: { vaultId: props.record.vaultId } });
}

function close(): void {
  if (removing.value) return;
  emit('close');
}
</script>

<style scoped lang="scss">
.vault-remove { display: flex; flex-direction: column; gap: var(--g-s-4); }
.vault-remove__text { margin: 0; color: var(--g-text-2); }
.vault-remove__facts { display: flex; flex-direction: column; padding: var(--g-s-2) var(--g-s-4); }
.vault-remove__row { display: flex; justify-content: space-between; align-items: baseline; gap: var(--g-s-4); padding: var(--g-s-2) 0; border-bottom: 1px solid var(--g-hairline-1); }
.vault-remove__row:last-child { border-bottom: 0; }
.vault-remove__key { display: flex; flex-direction: column; gap: 2px; color: var(--g-text-2); font-size: 13px; }
.vault-remove__key small { color: var(--g-text-3); font-size: 12px; }
.vault-remove__value { color: var(--g-text-1); text-align: right; }
.vault-remove__move { align-self: flex-start; }
.vault-remove__what { display: flex; flex-direction: column; gap: var(--g-s-3); padding: var(--g-s-4); }
.vault-remove__what-title { color: var(--g-text-1); }
.vault-remove__list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--g-s-3); }
.vault-remove__list li { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: var(--g-s-3); align-items: start; font-size: 13px; line-height: 1.45; color: var(--g-text-2); }
.vault-remove__ok { color: var(--g-success); }
.vault-remove__foot { display: flex; justify-content: flex-end; gap: var(--g-s-3); flex-wrap: wrap; }
</style>
