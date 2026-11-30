<template>
  <div class="vault-gov" data-test="vault-governance">
    <section class="glass-panel vault-gov__panel" aria-labelledby="vault-gov-title">
      <div class="vault-gov__grid">
        <div class="glass-tier vault-gov__status">
          <h2 id="vault-gov-title" class="t-label vault-gov__eyebrow">{{ $t('gerovault.governance.title') }}</h2>

          <div v-if="accountState === 'loading'" class="vault-gov__loading" aria-busy="true">
            <div class="g-skeleton vault-gov__skeleton" />
            <div class="g-skeleton vault-gov__skeleton vault-gov__skeleton--short" />
          </div>
          <ErrorState v-else-if="accountState === 'error' || !account" :message="$t('gerovault.staking.readFailed')" retryable data-test="vault-gov-error" @retry="readAccount()" />
          <template v-else>
            <div class="vault-gov__current">
              <span class="t-label">{{ $t('gerovault.governance.current') }}</span>
              <p class="t-title vault-gov__name" data-test="vault-gov-current">{{ currentName }}</p>
              <p class="t-body-sm vault-gov__hint">{{ $t(account.drepId ? 'gerovault.governance.setHint' : 'gerovault.governance.noneHint') }}</p>
            </div>
          </template>
        </div>
        <figure class="glass-tier vault-gov__art">
          <IsoScene name="vaultVote" animated :label="$t('gerovault.governance.sceneLabel')" />
        </figure>
      </div>
    </section>

    <section v-if="account" class="glass-panel vault-gov__choose" aria-labelledby="vault-gov-choose">
      <h2 id="vault-gov-choose" class="t-heading">{{ $t('gerovault.governance.choose') }}</h2>
      <div class="vault-gov__choices" role="radiogroup" :aria-labelledby="'vault-gov-choose'">
        <button
          v-for="option in OPTIONS"
          :key="option.id"
          type="button"
          role="radio"
          class="glass-tier vault-gov__choice"
          :class="{ 'vault-gov__choice--on': choice === option.id }"
          :aria-checked="choice === option.id"
          :data-test="`vault-gov-choice-${option.id}`"
          @click="choice = option.id"
        >
          <span class="vault-gov__radio" aria-hidden="true" />
          <span class="vault-gov__choice-text">
            <span class="t-body vault-gov__choice-title">{{ $t(option.titleKey) }}</span>
            <span class="t-caption">{{ $t(option.descKey) }}</span>
          </span>
        </button>
      </div>
      <v-text-field
        v-if="choice === 'drep'"
        v-model="drepText"
        :label="$t('gerovault.governance.drepId')"
        :error-messages="drepError ? [drepError] : []"
        variant="outlined"
        density="compact"
        data-test="vault-gov-drep"
      />
      <GNote v-if="!account.registered" role="status" data-test="vault-gov-register-note">{{ $t('gerovault.governance.registerNote', { amount: depositText }) }}</GNote>
      <div class="vault-gov__foot">
        <span class="t-caption">{{ $t('gerovault.staking.signNote', { threshold, owners: ownerCount }) }}</span>
        <GButton tier="primary" :disabled="!choice || busy" :loading="busy" data-test="vault-gov-propose" @click="propose()">
          {{ $t('gerovault.governance.propose') }}
        </GButton>
      </div>
      <GNote v-if="proposeError" tone="error" role="alert" data-test="vault-gov-propose-error">{{ proposeError }}</GNote>
    </section>

    <!-- The vault as a DRep (GV-93): the owners' DRep keys, shared first; then registering, voting, retiring. -->
    <VaultDRepKeysCard :vault-id="vaultId" @changed="drepRevision++" />
    <!-- Mounted again when a key comes in, so it reads the vault with its new DRep script. -->
    <VaultDRepPanel :key="drepRevision" :vault-id="vaultId" />
  </div>
</template>

<script setup lang="ts">
/**
 * The vault's Governance tab (GV-92): its vote delegate, and a proposal that sets one. Staking with a
 * pool and delegating the vote are separate actions; withdrawing the vault's rewards waits on this
 * one. The proposal is built here, put in the spend session and reviewed, signed and sent on the spend
 * page, as any vault proposal.
 */
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import IsoScene from '@/shared/components/iso/IsoScene.vue';
import VaultDRepKeysCard from '@/modules/gerovault/governance/VaultDRepKeysCard.vue';
import VaultDRepPanel from '@/modules/gerovault/governance/VaultDRepPanel.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { GEROVAULT_SPEND_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { vaultUtxos } from '@/modules/gerovault/spend/buildSpend';
import { buildVaultStake, readDRep, vaultRewardAccount } from '@/modules/gerovault/spend/buildStake';
import { createUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import { adaText, errorText } from '@/modules/gerovault/spend/display';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { spendSessionKey, startSpendSession } from '@/modules/gerovault/spend/spendSession';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';
import { voteActionFor } from '@/modules/gerovault/staking/stakingModel';
import { readVaultStakeAccount, walletStakeAccountSource, type StakeAccountSource, type VaultStakeAccount } from '@/modules/gerovault/staking/vaultStakeAccount';

defineOptions({ name: 'VaultGovernancePanel' });

const props = defineProps<{
  vaultId: string;
  /** A test or host passes its own account reader. */
  accountSource?: StakeAccountSource;
}>();

type Choice = 'abstain' | 'noConfidence' | 'drep';
const OPTIONS: ReadonlyArray<{ id: Choice; titleKey: string; descKey: string }> = [
  { id: 'abstain', titleKey: 'governance.status.abstaining.title', descKey: 'gerovault.governance.abstainDesc' },
  { id: 'noConfidence', titleKey: 'governance.status.noConfidence.title', descKey: 'gerovault.governance.noConfidenceDesc' },
  { id: 'drep', titleKey: 'gerovault.governance.drep', descKey: 'gerovault.governance.drepDesc' },
];
const KEYWORD: Readonly<Record<Exclude<Choice, 'drep'>, string>> = { abstain: 'drep_always_abstain', noConfidence: 'drep_always_no_confidence' };

const router = useRouter();
const { t } = useTranslation();
const vaultId = computed(() => props.vaultId);
const { load, wallet, walletId, currentSlot, protocolParameters } = useVaultSpend(vaultId);
const ready = computed(() => (load.value.status === 'ready' ? load.value : null));
const threshold = computed(() => ready.value?.context.threshold ?? 0);
const ownerCount = computed(() => ready.value?.context.owners.length ?? 0);

const drepRevision = ref(0);

const account = ref<VaultStakeAccount | null>(null);
const accountState = ref<'loading' | 'ready' | 'error'>('loading');
async function readAccount(): Promise<void> {
  const current = ready.value;
  if (!current) return;
  accountState.value = 'loading';
  try {
    const source = props.accountSource ?? walletStakeAccountSource(wallet.value);
    account.value = await readVaultStakeAccount(vaultRewardAccount(current.context), source);
    accountState.value = 'ready';
  } catch {
    account.value = null;
    accountState.value = 'error';
  }
}
watch(ready, current => { if (current) void readAccount(); }, { immediate: true });

const shortId = (id: string): string => `${id.slice(0, 10)}…${id.slice(-6)}`;
const currentName = computed(() => {
  const drep = account.value?.drepId;
  if (!drep) return t('gerovault.governance.none');
  if (drep === KEYWORD.abstain) return t('governance.status.abstaining.title');
  if (drep === KEYWORD.noConfidence) return t('governance.status.noConfidence.title');
  return shortId(drep);
});

const deposit = computed(() => BigInt((protocolParameters.value as { stakeKeyDeposit?: number | string | bigint } | null)?.stakeKeyDeposit ?? 0));
const depositText = computed(() => adaText(deposit.value));

const choice = ref<Choice | null>(null);
const drepText = ref('');
const drepError = ref('');
watch(drepText, () => { drepError.value = ''; });

const busy = ref(false);
const proposeError = ref<string | null>(null);

/** The vote delegate as the builder reads it, and its name for the proposal's note. */
function chosenDRep(): { drep: string; name: string } | null {
  if (choice.value === 'abstain' || choice.value === 'noConfidence') {
    return { drep: KEYWORD[choice.value], name: t(choice.value === 'abstain' ? 'governance.status.abstaining.title' : 'governance.status.noConfidence.title') };
  }
  const text = drepText.value.trim();
  try {
    readDRep(text);
  } catch {
    drepError.value = t('gerovault.governance.drepInvalid');
    return null;
  }
  return { drep: text, name: shortId(text) };
}

async function propose(): Promise<void> {
  const current = ready.value;
  const a = account.value;
  const id = walletId.value;
  if (!current || !a || id === null || busy.value) return;
  const chosen = chosenDRep();
  if (!chosen) return;
  busy.value = true;
  proposeError.value = null;
  try {
    const params = protocolParameters.value;
    if (!params || currentSlot.value === null) throw new VaultSpendError('PARAMS_UNAVAILABLE', 'Not synced');
    const action = voteActionFor(a, chosen.drep, deposit.value);
    const utxos = vaultUtxos(await current.reader.utxos(current.context.baseAddress), current.context);
    const built = await buildVaultStake({ context: current.context, utxos, action, protocolParameters: params, currentSlot: currentSlot.value });
    const bundle = await createUnsignedBundle(current.context, built, current.reader.txCbor);
    startSpendSession(spendSessionKey(id, current.context.vaultId), bundle);
    await router.push({ name: GEROVAULT_SPEND_ROUTE, params: { vaultId: current.context.vaultId }, query: { stake: action.kind, pool: chosen.name } });
  } catch (error) {
    proposeError.value = errorText(error, t);
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped lang="scss">
.vault-gov { display: flex; flex-direction: column; gap: var(--g-s-4); }
.vault-gov__panel { padding: var(--g-s-3); }
.vault-gov__grid { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: var(--g-s-4); }
.vault-gov__status { padding: var(--g-s-5); display: flex; flex-direction: column; gap: var(--g-s-4); min-width: 0; }
.vault-gov__eyebrow, .vault-gov__name, .vault-gov__hint { margin: 0; }
.vault-gov__current { display: flex; flex-direction: column; gap: var(--g-s-1); }
.vault-gov__loading { display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-gov__skeleton { height: 20px; border-radius: var(--g-r-control); }
.vault-gov__skeleton--short { width: 60%; }
.vault-gov__art { margin: 0; padding: var(--g-s-4) var(--g-s-5); display: flex; align-items: center; }
.vault-gov__choose { padding: var(--g-s-5); display: flex; flex-direction: column; gap: var(--g-s-4); }
.vault-gov__choose h2 { margin: 0; }
.vault-gov__choices { display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-gov__choice {
  display: flex; gap: var(--g-s-3); align-items: flex-start; padding: var(--g-s-3) var(--g-s-4);
  width: 100%; text-align: left; color: inherit; font: inherit; cursor: pointer;
  transition: border-color var(--g-dur-fast) var(--g-ease);
}
.vault-gov__choice:hover { border-color: var(--g-hairline-3); }
.vault-gov__choice--on { border-color: var(--g-accent); }
.vault-gov__radio { flex: none; width: 18px; height: 18px; margin-top: 2px; border-radius: var(--g-r-pill); border: 2px solid var(--g-hairline-3); box-sizing: border-box; display: grid; place-items: center; }
.vault-gov__choice--on .vault-gov__radio { border-color: var(--g-accent); }
.vault-gov__choice--on .vault-gov__radio::after { content: ""; width: 8px; height: 8px; border-radius: var(--g-r-pill); background: var(--g-accent); }
.vault-gov__choice-text { display: flex; flex-direction: column; gap: var(--g-s-1); }
.vault-gov__choice-title { color: var(--g-text-1); font-weight: 500; }
.vault-gov__foot { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
@media (max-width: 900px) { .vault-gov__grid { grid-template-columns: minmax(0, 1fr); } }
</style>
