<template>
  <!-- Delegate the vault's vote (the design canvas, "Vault: delegate the vault's vote"): who gets the
       vault's voting power, the approval sheet, and this owner's signature, in one dialog. -->
  <BaseDialog
    :is-open="isOpen"
    size="md"
    :min-height="0"
    :persistent="gov.phase.value === 'signing'"
    :title="$t('gerovault.gov.delegate.title')"
    :subtitle="$t('gerovault.gov.delegate.subtitle', { vault: vaultName })"
    @close="close()"
  >
    <div class="vote-delegate" data-test="vote-delegate">
      <p class="t-body-sm vote-delegate__intro">{{ $t('gerovault.gov.delegate.intro', { amount: stakeText }) }}</p>
      <figure class="glass-tier vote-delegate__art">
        <IsoScene name="vaultVote" animated :label="$t('gerovault.governance.sceneLabel')" />
      </figure>

      <!-- A DRep: its id, and its record from the directory once it reads. -->
      <div v-if="mode === 'drep'" class="vote-delegate__drep">
        <v-text-field
          v-model="drepText"
          :label="$t('gerovault.governance.drepId')"
          :error-messages="drepError ? [drepError] : []"
          variant="outlined"
          density="compact"
          hide-details="auto"
          data-test="vote-delegate-drep"
        />
        <router-link class="t-caption vote-delegate__find" :to="{ name: 'governanceDReps' }">{{ $t('gerovault.gov.delegate.find') }}</router-link>
        <div v-if="card" class="glass-tier vote-delegate__card" data-test="vote-delegate-card">
          <div class="vote-delegate__card-head">
            <span class="t-body-lg vote-delegate__name">{{ card.name }}</span>
            <span v-if="card.active !== null" class="vote-delegate__pill" :class="{ 'vote-delegate__pill--ok': card.active }">
              {{ $t(card.active ? 'gerovault.gov.delegate.active' : 'gerovault.gov.delegate.inactive') }}
            </span>
          </div>
          <span class="g-mono t-caption vote-delegate__mono">{{ card.id }}</span>
          <div class="vote-delegate__stats">
            <span class="vote-delegate__stat"><span class="t-label">{{ $t('gerovault.gov.delegate.participation') }}</span><span class="t-body-lg g-num">{{ card.participation }}</span></span>
            <span class="vote-delegate__stat"><span class="t-label">{{ $t('gerovault.gov.delegate.rationale') }}</span><span class="t-body-lg g-num">{{ card.rationale }}</span></span>
            <span class="vote-delegate__stat"><span class="t-label">{{ $t('governance.delegators') }}</span><span class="t-body-lg g-num">{{ card.delegators }}</span></span>
            <span class="vote-delegate__stat"><span class="t-label">{{ $t('governance.votingPower') }}</span><span class="t-body-lg g-num">{{ card.power }}</span></span>
          </div>
          <div v-if="card.pattern" class="vote-delegate__pattern">
            <div class="vote-delegate__bar" role="img" :aria-label="card.pattern.text">
              <i class="vote-delegate__bar-yes" :style="{ width: `${card.pattern.yes}%` }" />
              <i class="vote-delegate__bar-no" :style="{ width: `${card.pattern.no}%` }" />
              <i class="vote-delegate__bar-abstain" :style="{ width: `${card.pattern.abstain}%` }" />
            </div>
            <span class="t-caption">{{ card.pattern.text }}</span>
          </div>
        </div>
      </div>
      <!-- One of the two predefined options. -->
      <div v-else class="glass-tier vote-delegate__card" data-test="vote-delegate-option">
        <span class="t-body-lg vote-delegate__name">{{ optionTitle(mode) }}</span>
        <span class="t-body-sm">{{ $t(mode === 'abstain' ? 'gerovault.governance.abstainDesc' : 'gerovault.governance.noConfidenceDesc') }}</span>
      </div>

      <div class="vote-delegate__instead">
        <span class="t-body-sm">{{ $t('gerovault.gov.delegate.instead') }}</span>
        <button
          v-for="other in others"
          :key="other"
          type="button"
          class="vote-delegate__chip"
          :data-test="`vote-delegate-instead-${other}`"
          @click="choose(other)"
        >{{ other === 'drep' ? $t('gerovault.gov.delegate.anotherDRep') : optionTitle(other) }}</button>
      </div>

      <p class="glass-tier t-caption vote-delegate__note" data-test="vote-delegate-cip149">
        <v-icon size="16" aria-hidden="true">mdi-information-outline</v-icon><span>{{ $t('gerovault.gov.delegate.cip149') }}</span>
      </p>

      <VaultGovSignStep v-if="context && gov.phase.value !== 'idle'" :gov="gov" :context="context" />
      <GNote v-else-if="gov.error.value" tone="error" role="alert" data-test="vote-delegate-error">{{ gov.error.value }}</GNote>

      <div class="vote-delegate__foot">
        <GButton tier="secondary" :disabled="gov.phase.value === 'signing'" data-test="vote-delegate-cancel" @click="close()">{{ $t('common.cancel') }}</GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
/**
 * The vault's vote delegate, proposed and signed in place (GV-92 on the design canvas). The vote
 * delegation is built for the vault as it stands (with its stake registration when it is not
 * registered yet, `voteActionFor`), reviewed on this device, and signed by this owner; the proposal
 * then goes to the co-owners. The DRep's record is the directory's (gero-backend), a display only:
 * the certificate names the id typed here.
 */
import { computed, ref, watch } from 'vue';
import debounce from 'lodash/debounce';
import blockchainApi from '@/api/blockchain-api';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import IsoScene from '@/shared/components/iso/IsoScene.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { drepStats } from '@/shared/utils/drepStats';
import { drepDisplayName } from '@/shared/utils/drepView';
import { readDRep } from '@/modules/gerovault/spend/buildStake';
import { adaText } from '@/modules/gerovault/spend/display';
import { voteActionFor } from '@/modules/gerovault/staking/stakingModel';
import type { VaultStakeAccount } from '@/modules/gerovault/staking/vaultStakeAccount';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import type { DelegateMode } from './drepModel';
import { useVaultGovProposal, type GovProposalSpend } from './useVaultGovProposal';
import VaultGovSignStep from './VaultGovSignStep.vue';

defineOptions({ name: 'VaultVoteDelegateDialog' });

const props = defineProps<{
  isOpen: boolean;
  initialMode: DelegateMode;
  account: VaultStakeAccount;
  spend: GovProposalSpend;
  vaultName: string;
  /** The vault's ADA, as the Governance tab counts it. */
  stakeLovelace: bigint;
  /** The vault's vote delegate now, when it is one of the options: not offered again. */
  current?: DelegateMode | 'none' | null;
  /** A test passes its own directory reader. */
  drepRecord?: (drepId: string) => Promise<unknown>;
}>();
const emit = defineEmits<{ close: [] }>();

const KEYWORD: Readonly<Record<Exclude<DelegateMode, 'drep'>, string>> = { abstain: 'drep_always_abstain', noConfidence: 'drep_always_no_confidence' };

const { t } = useTranslation();
const gov = useVaultGovProposal(props.spend);
const context = computed<VaultSpendContext | null>(() => (props.spend.load.value.status === 'ready' ? props.spend.load.value.context : null));
const stakeText = computed(() => adaText(props.stakeLovelace));

const mode = ref<DelegateMode>(props.initialMode);
const drepText = ref('');
const drepError = ref('');
const record = ref<unknown>(null);

const optionTitle = (m: DelegateMode): string => t(m === 'abstain' ? 'governance.status.abstaining.title' : m === 'noConfidence' ? 'governance.status.noConfidence.title' : 'gerovault.governance.drep');
// Never the option on screen, nor the vote delegate the vault already has (a DRep can always be another one).
const others = computed(() => (['abstain', 'noConfidence', 'drep'] as const).filter(m => m !== mode.value && (m === 'drep' || m !== props.current)));
const shortId = (id: string): string => `${id.slice(0, 10)}…${id.slice(-6)}`;

const card = computed(() => {
  const text = drepText.value.trim();
  if (!text || drepError.value) return null;
  const stats = drepStats(record.value);
  const pct = (value: number | null | undefined): string => (typeof value === 'number' ? `${Math.round(value)}%` : '—');
  const pattern = stats?.votePattern && stats.votePattern.total > 0
    ? {
        yes: stats.votePattern.yesPct ?? 0,
        no: stats.votePattern.noPct ?? 0,
        abstain: stats.votePattern.abstainPct ?? 0,
        text: t('gerovault.gov.delegate.pattern', { yes: pct(stats.votePattern.yesPct), no: pct(stats.votePattern.noPct), abstain: pct(stats.votePattern.abstainPct), n: stats.votePattern.total }),
      }
    : null;
  const active = (record.value as { active?: unknown } | null)?.active;
  return {
    id: text,
    name: drepDisplayName(record.value) ?? shortId(text),
    active: typeof active === 'boolean' ? active : null,
    participation: pct(stats?.participation.pct),
    rationale: pct(stats?.rationaleRate.pct),
    delegators: stats?.delegatorCount ?? '—',
    power: stats ? `${adaText(stats.votingPower)} ADA` : '—',
    pattern,
  };
});

/** Builds the vote delegation for the choice on screen. A DRep id that does not read builds nothing. */
async function build(): Promise<void> {
  gov.reset();
  let drep: string;
  let name: string;
  if (mode.value === 'drep') {
    const text = drepText.value.trim();
    if (!text) return;
    try {
      readDRep(text);
    } catch {
      drepError.value = t('gerovault.governance.drepInvalid');
      return;
    }
    drep = text;
    name = card.value?.name ?? shortId(text);
  } else {
    drep = KEYWORD[mode.value];
    name = optionTitle(mode.value);
  }
  const deposit = BigInt((props.spend.protocolParameters.value as { stakeKeyDeposit?: number | string | bigint } | null)?.stakeKeyDeposit ?? 0);
  await gov.prepare(voteActionFor(props.account, drep, deposit), t('gerovault.staking.memo.vote', { pool: name }));
}

const readRecord = debounce(async (id: string) => {
  try {
    const reader = props.drepRecord ?? (async (drepId: string) => {
      const wallet = props.spend.wallet.value as { chain: string; network: string } | null;
      return wallet ? blockchainApi.getDRepById(drepId, wallet.chain, wallet.network) : null;
    });
    const found = await reader(id);
    if (drepText.value.trim() === id) record.value = found;
  } catch {
    if (drepText.value.trim() === id) record.value = null;
  }
  if (drepText.value.trim() === id) void build();
}, 400);

watch(drepText, text => {
  drepError.value = '';
  record.value = null;
  gov.reset();
  const id = text.trim();
  if (!id) return;
  try {
    readDRep(id);
  } catch {
    drepError.value = t('gerovault.governance.drepInvalid');
    return;
  }
  void readRecord(id);
});

function choose(next: DelegateMode): void {
  mode.value = next;
  if (next !== 'drep') void build();
  else gov.reset();
}

watch(() => props.isOpen, open => {
  if (!open) return;
  mode.value = props.initialMode;
  drepText.value = '';
  record.value = null;
  if (mode.value !== 'drep') void build();
  else gov.reset();
}, { immediate: true });

// Once proposed, the proposal's own page shows its signers and how to share it.
watch(() => gov.phase.value, phase => {
  if (phase === 'proposed') void gov.openProposal().then(() => emit('close'));
});

function close(): void {
  if (gov.phase.value === 'signing') return;
  gov.reset();
  emit('close');
}
</script>

<style scoped lang="scss">
.vote-delegate { display: flex; flex-direction: column; gap: var(--g-s-4); }
.vote-delegate__intro { margin: 0; color: var(--g-text-2); }
.vote-delegate__art { margin: 0; padding: var(--g-s-2) var(--g-s-5); display: flex; justify-content: center; max-height: 200px; }
.vote-delegate__art :deep(svg) { max-height: 184px; width: auto; }
.vote-delegate__note { display: flex; gap: var(--g-s-2); align-items: flex-start; margin: 0; padding: var(--g-s-3) var(--g-s-4); color: var(--g-text-2); }
.vote-delegate__drep { display: flex; flex-direction: column; gap: var(--g-s-2); }
.vote-delegate__find { align-self: flex-start; }
.vote-delegate__card { display: flex; flex-direction: column; gap: var(--g-s-3); padding: var(--g-s-4); min-width: 0; }
.vote-delegate__card-head { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
.vote-delegate__name { color: var(--g-text-1); }
.vote-delegate__mono { overflow-wrap: anywhere; color: var(--g-text-3); }
.vote-delegate__pill { display: inline-flex; align-items: center; height: 20px; padding: 0 var(--g-s-2); border-radius: var(--g-r-pill); font-size: 12px; border: 1px solid var(--g-hairline-2); color: var(--g-text-2); }
.vote-delegate__pill--ok { background: var(--g-success-fill); border-color: var(--g-success-line); color: var(--g-success); }
.vote-delegate__stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--g-s-3); }
.vote-delegate__stat { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.vote-delegate__pattern { display: flex; flex-direction: column; gap: var(--g-s-1); }
.vote-delegate__bar { display: flex; height: 6px; border-radius: var(--g-r-pill); overflow: hidden; background: var(--g-hairline-2); }
.vote-delegate__bar i { display: block; height: 100%; }
.vote-delegate__bar-yes { background: var(--g-success); }
.vote-delegate__bar-no { background: var(--g-error); }
.vote-delegate__bar-abstain { background: var(--g-text-3); }
.vote-delegate__instead { display: flex; align-items: center; gap: var(--g-s-2); flex-wrap: wrap; }
.vote-delegate__chip {
  height: 32px; padding: 0 var(--g-s-3); border-radius: var(--g-r-pill); border: 1px solid var(--g-hairline-2);
  background: none; color: var(--g-text-1); font: inherit; cursor: pointer;
  transition: border-color var(--g-dur-fast) var(--g-ease);
}
.vote-delegate__chip:hover { border-color: var(--g-hairline-3); }
.vote-delegate__foot { display: flex; justify-content: flex-end; gap: var(--g-s-2); }
@media (max-width: 600px) { .vote-delegate__stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
