<template>
  <!-- Change owners (GV-110): what changes, then what carries over, then Create with the new vault prefilled. -->
  <BaseDialog
    :is-open="isOpen"
    size="md"
    :min-height="0"
    :persistent="starting"
    :title="$t('gerovault.changeOwners.title')"
    :subtitle="vaultName"
    @close="emit('close')"
  >
    <template #meta>
      <span class="gvc-chip t-caption" data-test="change-owners-step">{{ $t('gerovault.changeOwners.stepOf', { n: step === 'change' ? 1 : 2, of: 2 }) }}</span>
    </template>
    <div v-if="plan && owners" class="change-owners" data-test="change-owners">
      <!-- Both steps share one grid cell, so the dialog keeps the height of the taller one throughout. -->
      <div class="change-owners__steps">
        <section class="change-owners__step" :class="{ 'change-owners__step--away': step !== 'change' }" :aria-hidden="step !== 'change'" :inert="step !== 'change'" data-test="change-owners-choose">
          <p class="t-body-sm change-owners__text">{{ $t('gerovault.changeOwners.lead', { name: vaultName }) }}</p>
          <ul class="change-owners__owners">
            <li v-for="(owner, i) in owners" :key="owner.credential" class="glass-tier change-owners__owner" :data-test="`change-owner-${i}`">
              <span class="t-label change-owners__avatar" aria-hidden="true">{{ initialOf(i) }}</span>
              <span class="t-body change-owners__name">{{ owner.self ? $t('gerovault.spend.signers.you', { name: nameOf(i) }) : nameOf(i) }}</span>
              <span class="change-owners__actions" role="radiogroup" :aria-label="$t('gerovault.changeOwners.actionFor', { name: nameOf(i) })">
                <button
                  v-for="action in actionsFor(owner)"
                  :key="action"
                  type="button"
                  role="radio"
                  class="t-caption change-owners__action"
                  :class="{ 'change-owners__action--on': plan.actions[i] === action }"
                  :aria-checked="plan.actions[i] === action"
                  :data-test="`change-owner-${i}-${action}`"
                  @click="setAction(i, action)"
                >{{ $t(`gerovault.changeOwners.action.${action}`) }}</button>
              </span>
            </li>
          </ul>

          <!-- "Replace my key": the wallet on this device that takes it creates the new vault. Always
               laid out, and hidden until chosen, so choosing it moves nothing below. -->
          <div class="change-owners__field" :class="{ 'change-owners__field--away': !selfReplaced }" :aria-hidden="!selfReplaced" :inert="!selfReplaced" data-test="change-owners-wallets">
            <span class="t-body-sm change-owners__strong">{{ $t('gerovault.changeOwners.newKeyWallet') }}</span>
            <div class="change-owners__wallets" role="radiogroup" :aria-label="$t('gerovault.changeOwners.newKeyWallet')">
              <button
                v-for="w in replacementWallets"
                :key="w.id"
                type="button"
                role="radio"
                class="change-owners__wallet"
                :class="{ 'change-owners__wallet--on': replacementId === w.id }"
                :aria-checked="replacementId === w.id"
                data-test="change-owners-wallet"
                @click="replacementId = w.id"
              >
                <span class="change-owners__radio" aria-hidden="true"></span>
                <span class="t-body change-owners__strong">{{ displayLabel(w.name) }}</span>
              </button>
            </div>
            <GNote v-if="replacementWallets.length === 0" role="status" data-test="change-owners-no-wallet">{{ $t('gerovault.changeOwners.noOtherWallet') }}</GNote>
          </div>

          <div class="change-owners__counts">
            <CountStepper
              :label="$t('gerovault.changeOwners.added')"
              :value="plan.added"
              :min="0"
              :max="maxAdded"
              :decrease-label="$t('gerovault.changeOwners.addedLess')"
              :increase-label="$t('gerovault.changeOwners.addedMore')"
              data-test="change-owners-added"
              @update="setAdded($event)"
            />
            <CountStepper
              :label="$t('gerovault.changeOwners.threshold')"
              :value="plan.threshold"
              :min="MIN_THRESHOLD"
              :max="Math.max(MIN_THRESHOLD, newCount)"
              :display="$t('gerovault.changeOwners.thresholdOf', { threshold: plan.threshold, owners: newCount })"
              :decrease-label="$t('gerovault.changeOwners.thresholdLess')"
              :increase-label="$t('gerovault.changeOwners.thresholdMore')"
              data-test="change-owners-threshold"
              @update="setThreshold($event)"
            />
          </div>
        </section>

        <section class="change-owners__step" :class="{ 'change-owners__step--away': step !== 'review' }" :aria-hidden="step !== 'review'" :inert="step !== 'review'" data-test="change-owners-review">
          <p class="t-body-sm change-owners__text">{{ $t('gerovault.changeOwners.reviewLead', { threshold: plan.threshold, owners: newCount }) }}</p>
          <ul class="change-owners__carry" data-test="change-owners-carry">
            <li v-for="item in carry" :key="item.id" class="change-owners__carry-row" :data-test="`carry-${item.id}`">
              <span class="t-caption change-owners__outcome" :class="`change-owners__outcome--${item.outcome}`">{{ $t(`gerovault.changeOwners.outcome.${item.outcome}`) }}</span>
              <span class="change-owners__carry-text">
                <span class="t-body-sm change-owners__strong">{{ $t(`gerovault.changeOwners.carry.title.${item.id}`) }}</span>
                <span class="t-caption change-owners__text">{{ $t(`gerovault.changeOwners.carry.text.${item.key}`, item.params ?? {}) }}</span>
              </span>
            </li>
          </ul>
          <GNote v-if="selfReplaced && replacementWallet" role="status" data-test="change-owners-switch">
            {{ $t('gerovault.changeOwners.switchNote', { wallet: displayLabel(replacementWallet.name), name: vaultName }) }}
          </GNote>
        </section>
      </div>

      <!-- One reserved line for the rule a choice breaks, or why Start failed: nothing below moves when it appears. -->
      <p class="t-caption change-owners__problem" :class="{ 'change-owners__problem--error': step === 'review' && startError }" role="status" data-test="change-owners-problem">
        {{ step === 'change' ? problemText : startError }}
      </p>
      <div class="change-owners__footer">
        <GButton v-if="step === 'review'" :disabled="starting" data-test="change-owners-back" @click="step = 'change'">{{ $t('common.back') }}</GButton>
        <GButton v-else data-test="change-owners-cancel" @click="emit('close')">{{ $t('common.cancel') }}</GButton>
        <GButton v-if="step === 'change'" tier="primary" :disabled="!canContinue" data-test="change-owners-continue" @click="step = 'review'">{{ $t('common.continue') }}</GButton>
        <GButton v-else tier="primary" :loading="starting" :disabled="!canContinue" data-test="change-owners-start" @click="start()">{{ $t('gerovault.changeOwners.start') }}</GButton>
      </div>
    </div>
    <GNote v-else tone="error" role="alert" data-test="change-owners-unreadable">{{ $t('gerovault.changeOwners.unreadable') }}</GNote>
  </BaseDialog>
</template>

<script setup lang="ts">
/**
 * "Change owners" from the vault's Owners card (GV-110). The user says what changes: an owner's key
 * replaced (the same person, another wallet or device), an owner removed, owners added, another
 * threshold. The review lists what carries over to the new vault and what has to be done again.
 * Start records the change on this vault (device-local) and opens Create with the new vault
 * prefilled. Nothing is signed here and the vault itself is not touched: leaving at any point
 * before the move starts leaves it as it was.
 */
import { computed, ref, shallowRef } from 'vue';
import { useRouter } from 'vue-router';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { MAX_OWNERS, MIN_THRESHOLD, displayLabel } from '@/shared/gerovault';
import type { Wallet } from '@/models/types';
import { vaultStore as defaultVaultStore } from '@/db/vaultStore';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import { GEROVAULT_CREATE_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import CountStepper from '@/modules/gerovault/create/CountStepper.vue';
import { createEligibility } from '@/modules/gerovault/create/eligibility';
import { sameVaultKeyWalletIds } from '@/modules/gerovault/create/vaultKeyGroup';
import { switchToWallet } from './ownerChangeLinks';
import { nameInitial, ownLabelOf, participantName } from '@/modules/gerovault/spend/display';
import {
  carryOver,
  currentOwners,
  currentThreshold,
  encodeOwnerChange,
  initialPlan,
  planProblem,
  replacesSelf,
  successorOwnerCount,
  type CarryFacts,
  type CurrentOwner,
  type OwnerAction,
  type OwnerChangePlan,
} from './changeOwnersModel';

defineOptions({ name: 'ChangeOwnersDialog' });

const props = defineProps<{
  isOpen: boolean;
  record: VaultRecord;
  walletId: number;
  /** The wallets on this device, for "Replace my key". */
  wallets: Readonly<Record<number, Wallet>>;
  /** What the review reads beyond the vault (contacts naming it). */
  facts?: CarryFacts;
  store?: Pick<VaultStore, 'get' | 'update'>;
  /** Logs in to another wallet of this device and resolves once the page has it (a test passes its own). */
  login?: (wallet: Wallet) => Promise<boolean>;
  now?: () => number;
}>();
const emit = defineEmits<{ close: []; started: [record: VaultRecord] }>();

const { t } = useTranslation();
const router = useRouter();
const store = props.store ?? defaultVaultStore;

const owners = computed<readonly CurrentOwner[] | undefined>(() => currentOwners(props.record));
const threshold = computed(() => currentThreshold(props.record));
const plan = shallowRef<OwnerChangePlan | undefined>(initialPlan(props.record));
const step = ref<'change' | 'review'>('change');
const replacementId = ref<number | null>(null);
const starting = ref(false);
const startError = ref('');

const vaultName = computed(() => (props.record.name ? displayLabel(props.record.name) : t('gerovault.vault.title')));
const selfLabel = computed(() => ownLabelOf(props.record));
function nameOf(i: number): string {
  const owner = owners.value?.[i];
  const fallback = t('gerovault.spend.signers.owner', { n: i + 1 });
  if (!owner) return fallback;
  const label = owner.label ?? (owner.self ? selfLabel.value : undefined);
  return participantName(label !== undefined ? { label } : {}, fallback);
}
const initialOf = (i: number): string => nameInitial(nameOf(i));

/** This wallet stays or moves its key; removing itself is a change a co-owner starts. */
function actionsFor(owner: CurrentOwner): readonly OwnerAction[] {
  return owner.self ? ['keep', 'replace'] : ['keep', 'replace', 'remove'];
}

const newCount = computed(() => (plan.value ? successorOwnerCount(plan.value) : 0));
const maxAdded = computed(() => {
  const p = plan.value;
  return p ? Math.max(0, MAX_OWNERS - (newCount.value - p.added)) : 0;
});

function update(next: OwnerChangePlan): void {
  // The threshold follows the owner count down, never past the template's minimum.
  const count = successorOwnerCount(next);
  plan.value = { ...next, threshold: Math.max(MIN_THRESHOLD, Math.min(next.threshold, count)) };
}
function setAction(i: number, action: OwnerAction): void {
  const p = plan.value;
  if (!p) return;
  update({ ...p, actions: p.actions.map((a, n) => (n === i ? action : a)) });
}
const setAdded = (added: number): void => { if (plan.value) update({ ...plan.value, added: Math.max(0, Math.min(maxAdded.value, added)) }); };
const setThreshold = (value: number): void => { if (plan.value) plan.value = { ...plan.value, threshold: value }; };

const selfReplaced = computed(() => !!plan.value && !!owners.value && replacesSelf(plan.value, owners.value));
/**
 * Wallets on this device that hold other vault keys than this one: never this wallet, another record
 * of its recovery phrase (the same keys), or a wallet that already holds this vault (a co-owner here).
 */
const holdersHere = shallowRef<ReadonlySet<number>>(new Set());
const sameKeys = computed<ReadonlySet<number>>(() => {
  try {
    return new Set(sameVaultKeyWalletIds(props.walletId, props.wallets));
  } catch {
    return new Set(Object.values(props.wallets ?? {}).map(w => w.id));
  }
});
async function readHolders(): Promise<void> {
  const held = new Set<number>();
  await Promise.all(Object.values(props.wallets ?? {}).filter(w => w.id !== props.walletId).map(async w => {
    // A wallet whose vaults cannot be read is left out: it may hold this vault.
    const found = await store.get(w.id, props.record.vaultId).catch(() => 'unreadable' as const);
    if (found) held.add(w.id);
  }));
  holdersHere.value = held;
}
void readHolders();
const replacementWallets = computed(() => Object.values(props.wallets ?? {})
  .filter(w => w.id !== props.walletId && !sameKeys.value.has(w.id) && !holdersHere.value.has(w.id))
  .filter(w => {
    const e = createEligibility(w);
    return e.ok && e.network === props.record.network;
  }));
const replacementWallet = computed(() => replacementWallets.value.find(w => w.id === replacementId.value));

const problem = computed(() => {
  const p = plan.value;
  if (!p || !owners.value || threshold.value === undefined) return 'NO_CHANGE';
  return planProblem(p, owners.value, threshold.value);
});
const problemText = computed(() => {
  if (problem.value) return t(`gerovault.changeOwners.problem.${problem.value}`);
  if (selfReplaced.value && !replacementWallet.value) return t('gerovault.changeOwners.problem.NO_WALLET');
  return '';
});
const canContinue = computed(() => !problem.value && (!selfReplaced.value || !!replacementWallet.value) && !starting.value);

const carry = computed(() => carryOver(props.record, props.facts));

/**
 * Records the change on this vault, then opens Create: here for a change this wallet makes, or, for
 * "Replace my key", after logging in to the wallet that takes the key (its Create reads this vault
 * from this wallet and checks the change is the one recorded here).
 */
async function start(): Promise<void> {
  const p = plan.value;
  if (!p || !canContinue.value) return;
  const creator = selfReplaced.value ? replacementWallet.value : undefined;
  if (selfReplaced.value && !creator) return;
  starting.value = true;
  startError.value = '';
  try {
    const change = encodeOwnerChange(p);
    const saved = await store.update(props.walletId, props.record.vaultId, {
      ownerChange: { startedAt: (props.now ?? Date.now)(), change, walletId: creator?.id ?? props.walletId },
    });
    emit('started', saved);
    if (creator && !(await (props.login ?? switchToWallet)(creator))) {
      startError.value = t('gerovault.changeOwners.switchFailed', { wallet: displayLabel(creator.name) });
      return;
    }
    await router.push({
      name: GEROVAULT_CREATE_ROUTE,
      query: { successor: props.record.vaultId, change, ...(creator ? { from: String(props.walletId) } : {}) },
    });
    emit('close');
  } catch {
    startError.value = t('gerovault.changeOwners.startFailed');
  } finally {
    starting.value = false;
  }
}
</script>

<style scoped>
.change-owners {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
}
.change-owners__steps {
  display: grid;
}
/* Both steps in one cell: the cell is as tall as the taller step, so switching never resizes. */
.change-owners__step {
  grid-area: 1 / 1;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  min-width: 0;
}
.change-owners__step--away {
  visibility: hidden;
}
.change-owners__text {
  margin: 0;
  color: var(--g-text-2);
}
.change-owners__strong {
  color: var(--g-text-1);
}
.change-owners__owners,
.change-owners__carry {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.change-owners__owner {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--g-s-3);
  padding: var(--g-s-2) var(--g-s-3);
  border-radius: var(--g-r-control);
}
.change-owners__avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--g-s-6);
  height: var(--g-s-6);
  color: var(--g-text-1);
  background: var(--g-raised);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
}
.change-owners__name {
  color: var(--g-text-1);
  overflow-wrap: anywhere;
}
.change-owners__actions {
  display: inline-flex;
  gap: var(--g-s-1);
}
.change-owners__action {
  padding: var(--g-s-1) var(--g-s-2);
  color: var(--g-text-2);
  background: transparent;
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
  cursor: pointer;
}
.change-owners__action--on {
  color: var(--g-text-1);
  border-color: var(--g-accent);
}
.change-owners__field {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.change-owners__wallets {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.change-owners__wallet {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--g-s-3);
  align-items: center;
  padding: var(--g-s-2) var(--g-s-3);
  text-align: left;
  background: transparent;
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
  cursor: pointer;
}
.change-owners__wallet--on {
  border-color: var(--g-accent);
}
.change-owners__radio {
  width: var(--g-s-4);
  height: var(--g-s-4);
  border: 1px solid var(--g-hairline-3);
  border-radius: var(--g-r-pill);
}
.change-owners__wallet--on .change-owners__radio {
  border: 5px solid var(--g-accent);
}
.change-owners__counts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--g-s-3);
}
.change-owners__field--away {
  visibility: hidden;
}
/* Two lines kept whether empty or not, so Back, Continue and Start never move. */
.change-owners__problem {
  min-height: 2lh;
  margin: 0;
  color: var(--g-text-2);
}
.change-owners__problem--error {
  color: var(--g-error);
}
.change-owners__carry-row {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  gap: var(--g-s-3);
  align-items: start;
  padding: var(--g-s-2) 0;
  border-bottom: 1px solid var(--g-hairline-1);
}
.change-owners__carry-row:last-child {
  border-bottom: 0;
}
.change-owners__carry-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.change-owners__outcome {
  justify-self: start;
  padding: 0 var(--g-s-2);
  color: var(--g-text-2);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
}
.change-owners__outcome--moves,
.change-owners__outcome--copied {
  color: var(--g-success);
  border-color: var(--g-success-line);
}
.change-owners__outcome--redo,
.change-owners__outcome--new {
  color: var(--g-accent);
  border-color: var(--g-accent);
}
.change-owners__footer {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-3);
}
@media (max-width: 560px) {
  .change-owners__owner {
    grid-template-columns: auto minmax(0, 1fr);
  }
  .change-owners__actions {
    grid-column: 1 / -1;
  }
  .change-owners__counts {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
