<template>
  <!-- Shown only when the vault's configuration on chain is no longer the one this device verified.
       One panel, one size: the body is the only part that scrolls, and Back and Continue stay in
       the footer at the same place on every step. -->
  <section v-if="model.status === 'changed'" class="glass-liquid gvm-reverify glass-actions" :aria-labelledby="titleId" data-test="gvm-reverify">
    <header class="gvm-reverify__head">
      <h2 :id="titleId" class="t-heading">{{ $t('gerovaultMidnight.vault.reverify.title') }}</h2>
      <span class="t-caption g-num gvm-reverify__step" :id="stepId" role="status" data-test="gvm-reverify-step">{{ $t('gerovaultMidnight.vault.reverify.step', { step: index + 1, total: steps.length }) }}</span>
      <div v-if="steps.length > 1" class="gvm-reverify__progress" aria-hidden="true">
        <span v-for="(item, i) in steps" :key="item" :class="{ 'gvm-reverify__progress-on': i <= index }" />
      </div>
    </header>
    <div
      ref="body"
      class="gvm-reverify__body"
      role="group"
      tabindex="-1"
      :aria-labelledby="stepId"
      :data-step="step"
      data-test="gvm-reverify-body"
    >
      <!-- 1. Every difference from what this device verified, each confirmed on its own. -->
      <template v-if="step === 'review'">
        <p class="t-body-sm">{{ $t('gerovaultMidnight.vault.reverify.intro') }}</p>
        <ul class="gvm-reverify__list glass-tier" :aria-label="$t('gerovaultMidnight.vault.reverify.listLabel')">
          <li v-for="difference in model.differences" :key="difference.id">
            <v-checkbox
              :model-value="confirmed.has(difference.id)"
              density="compact"
              hide-details
              color="primary"
              :disabled="busy"
              :data-test="`gvm-reverify-confirm-${difference.kind}`"
              @update:model-value="setConfirmed(difference.id, $event === true)"
            >
              <template #label>
                <span class="t-body-sm gvm-reverify__text">{{ differenceText(difference, $t) }}</span>
              </template>
            </v-checkbox>
          </li>
        </ul>
      </template>

      <!-- 2. The key card of every owner the change added, checked against the keys on chain. -->
      <template v-else-if="step === 'cards'">
        <p class="t-body-sm">{{ $t('gerovaultMidnight.vault.reverify.cards.intro') }}</p>
        <ul class="gvm-reverify__list glass-tier">
          <li v-for="owner in model.addedOwners" :key="owner.id" class="gvm-reverify__owner" :data-test="`gvm-reverify-owner-${owner.slot}`">
            <span class="t-body-sm gvm-reverify__text">{{ ownerName(owner, $t) }}</span>
            <span class="t-caption g-mono gvm-reverify__text">{{ fingerprint(owner.approvalKey) }}</span>
            <div class="gvm-reverify__card">
              <v-text-field
                :model-value="cardText[owner.approvalKey] ?? ''"
                :label="$t('gerovaultMidnight.vault.reverify.cards.field')"
                density="compact"
                variant="outlined"
                hide-details
                autocomplete="off"
                spellcheck="false"
                :disabled="busy"
                :data-test="`gvm-reverify-card-${owner.slot}`"
                @update:model-value="setCard(owner.approvalKey, String($event ?? ''))"
              />
              <label class="t-body-sm gvm-reverify__file">
                <v-icon size="16" aria-hidden="true">mdi-file-upload-outline</v-icon>
                <span>{{ $t('gerovaultMidnight.vault.reverify.cards.file') }}</span>
                <input
                  type="file"
                  class="g-sr-only"
                  accept=".json,application/json"
                  :disabled="busy"
                  :data-test="`gvm-reverify-file-${owner.slot}`"
                  @change="onFile(owner.approvalKey, $event)"
                />
              </label>
            </div>
            <p v-if="cardState(owner).ok" class="t-caption gvm-reverify__ok" role="status" :data-test="`gvm-reverify-card-ok-${owner.slot}`">
              {{ $t(cardState(owner).stored ? 'gerovaultMidnight.vault.reverify.cards.stored' : 'gerovaultMidnight.vault.reverify.cards.ok') }}
            </p>
            <GNote v-else-if="cardState(owner).problem" tone="error" icon="mdi-alert-circle-outline" role="alert" :data-test="`gvm-reverify-card-problem-${owner.slot}`">
              {{ $t(`gerovaultMidnight.vault.reverify.cards.problem.${cardState(owner).problem}`) }}
            </GNote>
          </li>
        </ul>
      </template>

      <!-- 3. The new verification number, compared with every new owner outside the card's channel. -->
      <template v-else>
        <p class="t-body-sm">{{ $t('gerovaultMidnight.vault.reverify.number.intro') }}</p>
        <ol class="gvm-reverify__groups" :aria-label="$t('gerovault.create.verify.groupsLabel')" data-test="gvm-reverify-number">
          <li v-for="(group, i) in model.to.number" :key="i" class="t-heading g-mono">{{ group }}</li>
        </ol>
        <GNote icon="mdi-alert-outline" role="status">{{ $t('gerovault.create.verify.notRecoveryWords') }}</GNote>
        <ul class="gvm-reverify__list glass-tier">
          <li v-for="owner in model.addedOwners" :key="owner.id">
            <v-checkbox
              :model-value="compared.has(owner.approvalKey)"
              density="compact"
              hide-details
              color="primary"
              :disabled="busy"
              :data-test="`gvm-reverify-compared-${owner.slot}`"
              @update:model-value="setCompared(owner.approvalKey, $event === true)"
            >
              <template #label>
                <span class="t-body-sm gvm-reverify__text">{{ $t('gerovaultMidnight.vault.reverify.number.compared', { name: ownerName(owner, $t) }) }}</span>
              </template>
            </v-checkbox>
          </li>
        </ul>
      </template>

      <GNote v-if="error" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="gvm-reverify-error">
        {{ $t(`gerovaultMidnight.vault.reverify.error.${error}`) }}
      </GNote>
    </div>

    <footer class="gvm-reverify__foot">
      <GButton tier="secondary" :disabled="index === 0 || busy" data-test="gvm-reverify-back" @click="back()">{{ $t('common.back') }}</GButton>
      <GButton tier="primary" :disabled="!canContinue || busy" :loading="busy" data-test="gvm-reverify-next" @click="next()">
        {{ $t(isLast ? 'gerovaultMidnight.vault.reverify.finish' : 'common.continue') }}
      </GButton>
    </footer>
  </section>
</template>

<script setup lang="ts">
/**
 * The re-verification of a Midnight vault after an owner, policy or guardian change applied
 * (`vaultReverify.ts`), hosted by the vault screen. Self-contained: it takes the record and the
 * state read the screen already has, and writes through the store.
 *
 * Steps: review every difference; then, only when the change added owners, verify each new owner's
 * key card and compare the new verification number with them. Nothing is written before the last
 * step, and the action checks everything again from the stored record.
 */
import { computed, reactive, ref, useId, watch } from 'vue';
import '@/shared/styles/glass-actions.css';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { midnightVaultStore } from '@/db/midnightVaultStore';
import { displayLabel } from '@/shared/gerovault';
import { KEY_CARD_MAX_JSON_BYTES } from '@/shared/gerovault/midnight/keys';
import type { JubjubPointHex, MidnightVaultChainState, MidnightVaultRecord, MidnightVaultStore } from '../contracts';
import {
  MidnightReverifyError,
  applyMidnightReverification,
  checkNewOwnerCard,
  midnightReverifyModel,
  type MidnightAddedOwner,
  type MidnightConfigDifference,
  type MidnightOwnerCardProblem,
} from './vaultReverify';

defineOptions({ name: 'MidnightReverifyPanel' });

type Translate = (key: string, params?: Record<string, unknown>) => string;
type Step = 'review' | 'cards' | 'number';
/** `moved`: the vault changed while the user was checking; `card`, `compare`: a new owner is not verified; `unavailable`, `save`. */
type PanelError = 'moved' | 'card' | 'compare' | 'unavailable' | 'save';

const props = defineProps<{
  /** `secretsWalletId` of the logged Midnight wallet. */
  walletId: number;
  vaultId: string;
  /** The stored record, null while it loads. */
  record: MidnightVaultRecord | null;
  /** The latest state read of the vault, null when there is none. */
  state: MidnightVaultChainState | null;
  /** The store to write through; the wallet's own unless a host passes another. */
  store?: Pick<MidnightVaultStore, 'get' | 'reverify'>;
  /** Unix seconds; this device's clock unless a host passes another. */
  now?: () => number;
}>();
const emit = defineEmits<{ (e: 'reverified', record: MidnightVaultRecord): void }>();

const titleId = `${useId()}-reverify`;
const stepId = useId();
const body = ref<HTMLElement | null>(null);
const clock = (): number => (props.now ? props.now() : Math.floor(Date.now() / 1000));

const model = computed(() => (props.record
  ? midnightReverifyModel({ record: props.record, state: props.state, now: clock() })
  : ({ status: 'unavailable', reason: 'STATE_UNAVAILABLE' } as const)));
const changed = computed(() => (model.value.status === 'changed' ? model.value : null));

const steps = computed<readonly Step[]>(() => (changed.value && changed.value.addedOwners.length > 0 ? ['review', 'cards', 'number'] : ['review']));
const index = ref(0);
const step = computed<Step>(() => steps.value[Math.min(index.value, steps.value.length - 1)]);
const isLast = computed(() => index.value >= steps.value.length - 1);

// Each step reuses this scrolling region. Start at its instructions, including after Back.
watch(step, () => {
  if (!body.value) return;
  body.value.scrollTop = 0;
  body.value.focus({ preventScroll: true });
}, { flush: 'post' });

const confirmed = reactive(new Set<string>());
const compared = reactive(new Set<JubjubPointHex>());
const cardText = reactive<Record<JubjubPointHex, string>>({});
const busy = ref(false);
const error = ref<PanelError | null>(null);

// A different configuration on chain is a different review: nothing confirmed for the last one counts.
watch(() => changed.value?.to.pin.digest, () => {
  index.value = 0;
  confirmed.clear();
  compared.clear();
  for (const key of Object.keys(cardText)) delete cardText[key];
  error.value = null;
});

function setConfirmed(id: string, value: boolean): void {
  if (value) confirmed.add(id);
  else confirmed.delete(id);
}

function setCompared(key: JubjubPointHex, value: boolean): void {
  if (value) compared.add(key);
  else compared.delete(key);
}

function setCard(key: JubjubPointHex, text: string): void {
  cardText[key] = text;
  error.value = null;
}

async function onFile(key: JubjubPointHex, event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (input) input.value = '';
  if (!file) return;
  // A card file is small: anything larger is not one, and is shown as unreadable without being read.
  setCard(key, file.size > KEY_CARD_MAX_JSON_BYTES ? '{}' : await file.text());
}

interface CardState {
  readonly ok: boolean;
  /** The record already holds this owner's card and none was typed. */
  readonly stored: boolean;
  readonly problem: Exclude<MidnightOwnerCardProblem, 'EMPTY'> | null;
}

function cardState(owner: MidnightAddedOwner): CardState {
  const typed = cardText[owner.approvalKey] ?? '';
  if (typed.trim() === '') return { ok: owner.storedCard, stored: owner.storedCard, problem: null };
  const check = checkNewOwnerCard(typed, props.record?.network ?? 'preprod', owner);
  if (check.ok === true) return { ok: true, stored: false, problem: null };
  return { ok: false, stored: false, problem: check.problem === 'EMPTY' ? null : check.problem };
}

const canContinue = computed(() => {
  const current = changed.value;
  if (!current) return false;
  if (step.value === 'review') return current.differences.every(difference => confirmed.has(difference.id));
  if (step.value === 'cards') return current.addedOwners.every(owner => cardState(owner).ok);
  return current.addedOwners.every(owner => compared.has(owner.approvalKey));
});

function back(): void {
  if (index.value > 0 && !busy.value) index.value -= 1;
  error.value = null;
}

async function next(): Promise<void> {
  if (!canContinue.value || busy.value) return;
  if (!isLast.value) {
    index.value += 1;
    return;
  }
  await finish();
}

async function finish(): Promise<void> {
  const current = changed.value;
  if (!current) return;
  busy.value = true;
  error.value = null;
  try {
    const cards: Record<JubjubPointHex, string> = {};
    for (const owner of current.addedOwners) {
      const typed = (cardText[owner.approvalKey] ?? '').trim();
      if (typed !== '') cards[owner.approvalKey] = typed;
    }
    const record = await applyMidnightReverification({
      store: props.store ?? midnightVaultStore,
      walletId: props.walletId,
      vaultId: props.vaultId,
      state: props.state,
      expected: current.to.pin.digest,
      confirmed: [...confirmed],
      cards,
      compared: [...compared],
      now: clock(),
    });
    emit('reverified', record);
  } catch (e) {
    error.value = errorOf(e);
  } finally {
    busy.value = false;
  }
}

function errorOf(e: unknown): PanelError {
  if (!(e instanceof MidnightReverifyError)) return 'save';
  if (e.code === 'STATE_MOVED' || e.code === 'NOT_CONFIRMED') return 'moved';
  if (e.code === 'OWNER_CARD') return 'card';
  if (e.code === 'NOT_COMPARED') return 'compare';
  return 'unavailable';
}

// -------------------------------------------------------------------------------------------------
// Text

const fingerprint = (key: string): string => `${key.slice(0, 8)}…${key.slice(-8)}`;

/** A label the record or a card claims, shown as a claim, or the key's fingerprint. */
function nameOf(label: string | undefined, key: string, t: Translate): string {
  return label !== undefined ? displayLabel(label) : t('gerovaultMidnight.vault.reverify.unnamed', { key: fingerprint(key) });
}

function ownerName(owner: MidnightAddedOwner, t: Translate): string {
  const typed = cardText[owner.approvalKey] ?? '';
  const stored = props.record?.participants.owners.find(o => o !== null && o.approvalKey === owner.approvalKey && o.upgradeKey === owner.upgradeKey) ?? null;
  const check = checkNewOwnerCard(typed.trim() === '' ? stored?.card : typed, props.record?.network ?? 'preprod', owner);
  return nameOf(check.ok === true ? check.label ?? stored?.label : stored?.label, owner.approvalKey, t);
}

/** Seconds as its two largest units: "2 d 3 h", "90 s". */
function duration(seconds: number, t: Translate): string {
  const units: readonly [string, number][] = [['days', 86_400], ['hours', 3600], ['minutes', 60], ['seconds', 1]];
  const parts: string[] = [];
  let rest = Math.max(0, Math.floor(seconds));
  for (const [unit, size] of units) {
    const n = Math.floor(rest / size);
    rest -= n * size;
    if (n > 0 && parts.length < 2) parts.push(t(`gerovaultMidnight.vault.reverify.duration.${unit}`, { n }));
  }
  return parts.length > 0 ? parts.join(' ') : t('gerovaultMidnight.vault.reverify.duration.seconds', { n: 0 });
}

function differenceText(difference: MidnightConfigDifference, t: Translate): string {
  const key = `gerovaultMidnight.vault.reverify.difference.${difference.kind}`;
  const scope = (value: string) => t(`gerovaultMidnight.vault.reverify.scope.${value}`);
  switch (difference.kind) {
    case 'owner-added':
      return t(key, { name: ownerName(difference, t) });
    case 'owner-removed':
      return t(key, { name: nameOf(difference.label, difference.approvalKey, t) });
    case 'threshold':
    case 'guardian-threshold':
      return t(key, { from: difference.from, to: difference.to });
    case 'change-delay':
    case 'recovery-delay':
    case 'cooldown':
    case 'expiry-window':
      return t(key, { from: duration(difference.from, t), to: duration(difference.to, t) });
    case 'whitelist-enabled':
      return t(`${key}.${difference.to ? 'on' : 'off'}`);
    case 'whitelist-added':
    case 'whitelist-removed':
      return t(key, { address: difference.recipient, scope: scope(difference.scope) });
    case 'whitelist-scope':
      return t(key, { address: difference.recipient, scope: scope(difference.to) });
    case 'guardians':
      return t(key, { added: difference.added, removed: difference.removed, total: difference.total });
    case 'owner-order':
    case 'whitelist-order':
    case 'guardian-order':
      return t(key);
  }
}
</script>

<style scoped lang="scss">
/* One size on every step: the panel never grows or shrinks when the step changes, so the footer
   and its two buttons stay where they are. Only the body scrolls, and only when its content is
   taller than the room it has. */
.gvm-reverify {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  block-size: 34rem;
  max-block-size: max(26rem, calc(100dvh - var(--g-s-6)));
  padding: clamp(var(--g-s-3), 3vw, var(--g-s-5));
  min-inline-size: 0;
  overflow-wrap: anywhere;
  container-type: inline-size;
}

.gvm-reverify__head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--g-s-3);
  flex: none;
}

.gvm-reverify__head h2, .gvm-reverify__body p { margin: 0; }
.gvm-reverify__step {
  padding: var(--g-s-1) var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
  color: var(--g-text-1);
  font-weight: 600;
}

.gvm-reverify__progress {
  flex-basis: 100%;
  display: flex;
  gap: var(--g-s-1);
}

.gvm-reverify__progress span {
  flex: 1;
  block-size: var(--g-s-1);
  border-radius: var(--g-r-pill);
  background: var(--g-hairline-2);
}

.gvm-reverify__progress .gvm-reverify__progress-on { background: var(--g-accent); }
.gvm-reverify__body:focus-visible { outline: 2px solid var(--g-accent); outline-offset: var(--g-s-1); }
.gvm-reverify__body > * { flex: none; }
.gvm-reverify__body {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  flex: 1 1 auto;
  min-block-size: 0;
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding-inline: var(--g-s-1);
}

.gvm-reverify__foot {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-3);
  flex: none;
  padding-block-start: var(--g-s-3);
  border-block-start: 1px solid var(--g-hairline-1);
}

.gvm-reverify__list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0 var(--g-s-3);
  list-style: none;
  border-radius: var(--g-r-control);
}

.gvm-reverify__list > li { padding-block: var(--g-s-2); }
.gvm-reverify__list > li + li { border-top: 1px solid var(--g-hairline-1); }
.gvm-reverify__list :deep(.v-label) { opacity: 1; min-inline-size: 0; }
.gvm-reverify__list :deep(.v-input) { color: var(--g-text-1); }
.gvm-reverify__text {
  color: var(--g-text-1);
  overflow-wrap: anywhere;
}

.gvm-reverify__owner {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}

.gvm-reverify__card {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}

.gvm-reverify__card > :first-child {
  flex: 1 1 auto;
  min-inline-size: 0;
}

.gvm-reverify__file {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  flex: none;
  max-inline-size: 100%;
  padding: var(--g-s-2) var(--g-s-3);
  border: 1px solid var(--g-hairline-3);
  border-radius: var(--g-r-pill);
  cursor: pointer;
}

.gvm-reverify__file:focus-within { outline: 2px solid var(--g-accent); outline-offset: 2px; }
.gvm-reverify__file:focus-within,
.gvm-reverify__file:hover {
  border-color: var(--g-accent);
}

.gvm-reverify__ok {
  margin: 0;
  color: var(--g-success);
}

/* The number is read out digit by digit: a solid block keeps it legible over any backdrop. */
.gvm-reverify__groups {
  display: grid;
  grid-template-columns: repeat(4, max-content);
  justify-content: center;
  gap: var(--g-s-2) var(--g-s-5);
  margin: 0;
  padding: var(--g-s-4);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  background: var(--g-raised);
  list-style: none;
  color: var(--g-text-1);
}

.gvm-reverify__groups li {
  font-size: 18px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.05em;
  color: var(--g-text-1);
}

@container (max-width: 520px) {
  .gvm-reverify__head { gap: var(--g-s-2); }
  .gvm-reverify__card { flex-direction: column; align-items: stretch; }
  .gvm-reverify__file { justify-content: center; }
  .gvm-reverify__foot .g-btn { flex: 1 1 0; min-width: 0; }
  .gvm-reverify__groups {
    grid-template-columns: repeat(2, max-content);
  }
}
</style>
