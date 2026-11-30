<template>
  <!-- The vault as a DRep (GV-93): shown once every owner's DRep key is in, so the vault has a DRep ID. -->
  <div v-if="drepId" class="vault-drep" data-test="vault-drep">
    <section class="glass-panel vault-drep__panel" aria-labelledby="vault-drep-title">
      <div class="vault-drep__head">
        <h2 id="vault-drep-title" class="t-heading">{{ $t('gerovault.drep.title') }}</h2>
        <span
          v-if="statusState === 'ready' && status"
          class="vault-drep__chip"
          :class="{ 'vault-drep__chip--on': status.registered }"
          data-test="vault-drep-status"
        >{{ $t(status.registered ? 'gerovault.drep.registered' : 'gerovault.drep.notRegistered') }}</span>
      </div>
      <div class="glass-tier vault-drep__id">
        <span class="t-label">{{ $t('gerovault.drepKeys.drepId') }}</span>
        <span class="g-mono vault-drep__mono" data-test="vault-drep-id">{{ drepId }}</span>
        <CopyButton :value="drepId" x-small />
      </div>

      <div v-if="statusState === 'loading'" class="vault-drep__loading" aria-busy="true">
        <div class="g-skeleton vault-drep__skeleton" />
      </div>
      <ErrorState v-else-if="statusState === 'error' || !status" :message="$t('gerovault.drep.readFailed')" retryable data-test="vault-drep-error" @retry="readStatus()" />
      <template v-else>
        <p class="t-body-sm vault-drep__hint">{{ $t(status.registered ? 'gerovault.drep.registeredHint' : 'gerovault.drep.registerHint', { amount: status.registered ? refundText : depositText }) }}</p>

        <!-- The anchor: where the vault's DRep document lives, and the hash of its bytes. Optional. -->
        <fieldset class="vault-drep__anchor">
          <legend class="t-label">{{ $t('gerovault.drep.anchor') }}</legend>
          <v-text-field
            v-model="anchorUrl"
            :label="$t('governance.drepAnchorUrl')"
            variant="outlined"
            density="compact"
            hide-details="auto"
            :error-messages="anchorProblem === 'url' ? [$t('gerovault.drep.anchorUrlInvalid')] : []"
            data-test="vault-drep-anchor-url"
          />
          <v-text-field
            v-model="anchorHash"
            :label="$t('gerovault.drep.anchorHash')"
            variant="outlined"
            density="compact"
            hide-details="auto"
            class="g-mono"
            :error-messages="anchorProblem === 'hash' ? [$t('gerovault.drep.anchorHashInvalid')] : anchorProblem === 'incomplete' ? [$t('gerovault.drep.anchorIncomplete')] : []"
            data-test="vault-drep-anchor-hash"
          />
          <div class="vault-drep__file">
            <input ref="fileInput" type="file" class="vault-drep__file-input" data-test="vault-drep-anchor-file" @change="hashFile($event)">
            <GButton tier="tertiary" compact data-test="vault-drep-anchor-pick" @click="fileInput?.click()">{{ $t('gerovault.drep.anchorFromFile') }}</GButton>
            <span class="t-caption">{{ $t('gerovault.drep.anchorHint') }}</span>
          </div>
        </fieldset>

        <div class="vault-drep__foot">
          <span class="t-caption">{{ $t('gerovault.staking.signNote', { threshold, owners: ownerCount }) }}</span>
          <GButton
            v-if="!status.registered"
            tier="primary"
            :disabled="busy !== null || deposit === 0n"
            :loading="busy === 'drep_register'"
            data-test="vault-drep-register"
            @click="proposeAnchored('drep_register')"
          >{{ $t('gerovault.drep.register') }}</GButton>
          <GButton
            v-else
            tier="primary"
            :disabled="busy !== null"
            :loading="busy === 'drep_update'"
            data-test="vault-drep-update"
            @click="proposeAnchored('drep_update')"
          >{{ $t('gerovault.drep.update') }}</GButton>
        </div>

        <div v-if="status.registered" class="glass-tier vault-drep__retire">
          <div class="vault-drep__retire-text">
            <span class="t-body vault-drep__strong">{{ $t('gerovault.drep.retireTitle') }}</span>
            <span class="t-caption">{{ $t('gerovault.drep.retireHint', { amount: refundText }) }}</span>
          </div>
          <GButton tier="secondary" :disabled="busy !== null || refund === 0n" :loading="busy === 'drep_retire'" data-test="vault-drep-retire" @click="proposeRetire()">
            {{ $t('gerovault.drep.retire') }}
          </GButton>
        </div>
      </template>
      <GNote v-if="proposeError" tone="error" role="alert" data-test="vault-drep-error-note">{{ proposeError }}</GNote>
    </section>

    <!-- Open governance actions the registered vault can vote on, as its DRep. -->
    <section v-if="status?.registered" class="glass-panel vault-drep__panel" aria-labelledby="vault-drep-actions-title" data-test="vault-drep-actions">
      <h2 id="vault-drep-actions-title" class="t-heading">{{ $t('gerovault.drep.actionsTitle') }}</h2>
      <div v-if="actionsState === 'loading'" class="vault-drep__loading" aria-busy="true">
        <div class="g-skeleton vault-drep__skeleton" />
        <div class="g-skeleton vault-drep__skeleton" />
      </div>
      <ErrorState v-else-if="actionsState === 'error'" :message="$t('gerovault.drep.actionsFailed')" retryable data-test="vault-drep-actions-error" @retry="readActions()" />
      <p v-else-if="actions.length === 0" class="t-body-sm vault-drep__hint" data-test="vault-drep-actions-empty">{{ $t('gerovault.drep.actionsEmpty') }}</p>
      <ul v-else class="vault-drep__list">
        <li v-for="action in actions" :key="action.govActionId" class="glass-tier vault-drep__action" :data-test="`vault-drep-action-${action.govActionId}`">
          <div class="vault-drep__action-head">
            <span class="t-body vault-drep__strong">{{ titleOf(action) }}</span>
            <span class="t-caption">
              {{ typeLabel(action.type) }}<template v-if="action.expiresEpoch !== null"> · {{ $t('governance.expiresEpochLabel', { n: action.expiresEpoch }) }}</template>
            </span>
            <span v-if="votedOn(action)" class="vault-drep__chip vault-drep__chip--on" data-test="vault-drep-voted">
              {{ $t('gerovault.drep.voted', { vote: voteLabel(votedOn(action) as VaultVote) }) }}
            </span>
          </div>
          <div class="vault-drep__votes" role="radiogroup" :aria-label="titleOf(action)">
            <button
              v-for="vote in VOTES"
              :key="vote"
              type="button"
              role="radio"
              class="vault-drep__vote"
              :class="{ 'vault-drep__vote--on': chosen[action.govActionId] === vote }"
              :aria-checked="chosen[action.govActionId] === vote"
              :data-test="`vault-drep-vote-${vote}`"
              @click="chosen[action.govActionId] = vote"
            >{{ voteLabel(vote) }}</button>
            <GButton
              v-if="chosen[action.govActionId]"
              tier="primary"
              compact
              :disabled="busy !== null"
              :loading="busy === `vote:${action.govActionId}`"
              data-test="vault-drep-propose-vote"
              @click="proposeVote(action)"
            >{{ $t('gerovault.drep.proposeVote') }}</GButton>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>

<script setup lang="ts">
/**
 * The vault as a DRep (GV-93, slice 3): register it (with an optional anchor), point its
 * registration at a new anchor, retire it, and vote on open governance actions as its DRep. Each is
 * a proposal built here, put in the spend session and reviewed, signed and sent on the spend page,
 * as any vault proposal; the approval sheet shows the DRep certificate or the vote from the body.
 * The rules are in `drepModel.ts`.
 */
import { computed, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import governanceApi from '@/api/governance-api';
import type { GovProposal } from '@/api/governance.types';
import CopyButton from '@/shared/components/CopyButton.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { anchorHashOfBytes } from '@/shared/utils/cip119';
import { isOpen } from '@/shared/utils/govLifecycle';
import { GEROVAULT_SPEND_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { vaultUtxos } from '@/modules/gerovault/spend/buildSpend';
import { buildVaultStake, type VaultStakeAction } from '@/modules/gerovault/spend/buildStake';
import { createUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import { adaText, errorText } from '@/modules/gerovault/spend/display';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { spendSessionKey, startSpendSession } from '@/modules/gerovault/spend/spendSession';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';
import { drepDepositOf, readAnchorInput, vaultDRepStatusOf, vaultVoteOn, type VaultDRepStatus, type VaultVote } from './drepModel';
import { koiosDRepSource, type DRepSource } from './vaultDRepSource';

defineOptions({ name: 'VaultDRepPanel' });

const props = defineProps<{
  vaultId: string;
  /** A test or host passes its own readers: the DRep record of an id, and the open governance actions. */
  drepSource?: DRepSource;
  actionsSource?: () => Promise<readonly GovProposal[]>;
}>();

const VOTES: readonly VaultVote[] = ['yes', 'no', 'abstain'];
/** At most this many open actions are listed (one page). */
const ACTIONS_PAGE = 50;

const router = useRouter();
const { t } = useTranslation();
const vaultId = computed(() => props.vaultId);
const { load, wallet, walletId, currentSlot, protocolParameters } = useVaultSpend(vaultId);
const ready = computed(() => (load.value.status === 'ready' ? load.value : null));
const drepId = computed(() => ready.value?.context.drep?.drepId ?? null);
const threshold = computed(() => ready.value?.context.threshold ?? 0);
const ownerCount = computed(() => ready.value?.context.owners.length ?? 0);
const deposit = computed(() => drepDepositOf(protocolParameters.value));
const depositText = computed(() => adaText(deposit.value));

const status = ref<VaultDRepStatus | null>(null);
/** What retiring refunds: the deposit the registration paid, as the chain's record says. */
const refund = computed(() => status.value?.depositLovelace ?? deposit.value);
const refundText = computed(() => adaText(refund.value));

const statusState = ref<'loading' | 'ready' | 'error'>('loading');
async function readStatus(): Promise<void> {
  const id = drepId.value;
  if (!id) return;
  statusState.value = 'loading';
  try {
    const source = props.drepSource ?? koiosDRepSource(wallet.value.network);
    status.value = vaultDRepStatusOf(await source(id));
    statusState.value = 'ready';
  } catch {
    status.value = null;
    statusState.value = 'error';
  }
}

const actions = ref<readonly GovProposal[]>([]);
const actionsState = ref<'loading' | 'ready' | 'error'>('loading');
async function readActions(): Promise<void> {
  actionsState.value = 'loading';
  try {
    const source = props.actionsSource
      ?? (async () => (await governanceApi.listProposals({ network: wallet.value.network, status: 'active', page: 1, pageSize: ACTIONS_PAGE })).items);
    actions.value = (await source()).filter(a => isOpen(a.status) && /^[0-9a-f]{64}$/.test(a.txHash) && Number.isSafeInteger(a.index) && a.index >= 0);
    actionsState.value = 'ready';
  } catch {
    actions.value = [];
    actionsState.value = 'error';
  }
}

watch(drepId, id => { if (id) void readStatus(); }, { immediate: true });
watch(() => status.value?.registered, registered => { if (registered) void readActions(); });

const anchorUrl = ref('');
const anchorHash = ref('');
const anchorProblem = ref<'incomplete' | 'url' | 'hash' | null>(null);
watch([anchorUrl, anchorHash], () => { anchorProblem.value = null; });
const fileInput = ref<HTMLInputElement | null>(null);

/** The document's blake2b-256, computed here from the file the user picked: nothing is uploaded. */
async function hashFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (!file) return;
  anchorHash.value = anchorHashOfBytes(new Uint8Array(await file.arrayBuffer()));
  if (input) input.value = '';
}

const chosen = reactive<Record<string, VaultVote | undefined>>({});
const busy = ref<string | null>(null);
const proposeError = ref<string | null>(null);

const typeLabel = (type: string): string => {
  const key = `governance.actionType.${String(type ?? '').toLowerCase()}`;
  const text = t(key);
  return text === key ? String(type ?? '') : text;
};
const shortId = (action: GovProposal): string => `${action.txHash.slice(0, 8)}…#${action.index}`;
const titleOf = (action: GovProposal): string => action.title?.trim() || t('governance.untitledActionTitle', { type: typeLabel(action.type), id: shortId(action) });
const voteLabel = (vote: VaultVote): string => t(vote === 'yes' ? 'common.yes' : vote === 'no' ? 'common.no' : 'governance.abstain');
const votedOn = (action: GovProposal): VaultVote | null => (status.value ? vaultVoteOn(status.value, action) : null);

/** Builds the action into the spend session and opens the spend page, where the owners review and sign it. */
async function propose(action: VaultStakeAction, busyKey: string, memoName: string): Promise<void> {
  const current = ready.value;
  const id = walletId.value;
  if (!current || id === null || busy.value !== null) return;
  busy.value = busyKey;
  proposeError.value = null;
  try {
    const params = protocolParameters.value;
    if (!params || currentSlot.value === null) throw new VaultSpendError('PARAMS_UNAVAILABLE', 'Not synced');
    const utxos = vaultUtxos(await current.reader.utxos(current.context.baseAddress), current.context);
    const built = await buildVaultStake({ context: current.context, utxos, action, protocolParameters: params, currentSlot: currentSlot.value });
    const bundle = await createUnsignedBundle(current.context, built, current.reader.txCbor);
    startSpendSession(spendSessionKey(id, current.context.vaultId), bundle);
    await router.push({ name: GEROVAULT_SPEND_ROUTE, params: { vaultId: current.context.vaultId }, query: { stake: action.kind, pool: memoName } });
  } catch (error) {
    proposeError.value = errorText(error, t);
  } finally {
    busy.value = null;
  }
}

function proposeAnchored(kind: 'drep_register' | 'drep_update'): void {
  const read = readAnchorInput(anchorUrl.value, anchorHash.value);
  if (read.ok === false) {
    anchorProblem.value = read.problem;
    return;
  }
  const anchor = read.anchor ? { anchor: read.anchor } : {};
  void propose(kind === 'drep_register' ? { kind, depositLovelace: deposit.value, ...anchor } : { kind, ...anchor }, kind, '');
}

function proposeRetire(): void {
  void propose({ kind: 'drep_retire', depositLovelace: refund.value }, 'drep_retire', '');
}

function proposeVote(action: GovProposal): void {
  const vote = chosen[action.govActionId];
  if (!vote) return;
  void propose(
    { kind: 'vote', actionTxId: action.txHash, actionIndex: action.index, vote },
    `vote:${action.govActionId}`,
    `${voteLabel(vote)} · ${titleOf(action)}`.slice(0, 60),
  );
}
</script>

<style scoped lang="scss">
.vault-drep { display: flex; flex-direction: column; gap: var(--g-s-4); }
.vault-drep__panel { padding: var(--g-s-5); display: flex; flex-direction: column; gap: var(--g-s-4); }
.vault-drep__panel h2 { margin: 0; }
.vault-drep__head { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
.vault-drep__chip { display: inline-flex; align-items: center; height: 24px; padding: 0 var(--g-s-3); border-radius: var(--g-r-pill); font-size: 12px; font-weight: 550; border: 1px solid var(--g-hairline-2); color: var(--g-text-2); }
.vault-drep__chip--on { background: var(--g-success-fill); border-color: var(--g-success-line); color: var(--g-success); }
.vault-drep__id { display: flex; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; padding: var(--g-s-3) var(--g-s-4); }
.vault-drep__mono { overflow-wrap: anywhere; color: var(--g-text-2); min-width: 0; }
.vault-drep__loading { display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-drep__skeleton { height: 20px; border-radius: var(--g-r-control); }
.vault-drep__hint { margin: 0; color: var(--g-text-2); }
.vault-drep__anchor { border: 0; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--g-s-2); min-width: 0; }
.vault-drep__file { display: flex; align-items: center; gap: var(--g-s-2); flex-wrap: wrap; }
.vault-drep__file-input { display: none; }
.vault-drep__foot { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
.vault-drep__retire { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; padding: var(--g-s-3) var(--g-s-4); }
.vault-drep__retire-text { display: flex; flex-direction: column; gap: var(--g-s-1); min-width: 0; }
.vault-drep__strong { color: var(--g-text-1); font-weight: 500; }
.vault-drep__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-drep__action { display: flex; flex-direction: column; gap: var(--g-s-3); padding: var(--g-s-3) var(--g-s-4); }
.vault-drep__action-head { display: flex; flex-direction: column; gap: var(--g-s-1); align-items: flex-start; min-width: 0; }
.vault-drep__votes { display: flex; gap: var(--g-s-2); align-items: center; flex-wrap: wrap; }
.vault-drep__vote {
  height: 32px; padding: 0 var(--g-s-4); border-radius: var(--g-r-pill); border: 1px solid var(--g-hairline-2);
  background: none; color: var(--g-text-2); font: inherit; cursor: pointer;
  transition: border-color var(--g-dur-fast) var(--g-ease), color var(--g-dur-fast) var(--g-ease);
}
.vault-drep__vote:hover { border-color: var(--g-hairline-3); }
.vault-drep__vote--on { border-color: var(--g-accent); color: var(--g-text-1); }
</style>
