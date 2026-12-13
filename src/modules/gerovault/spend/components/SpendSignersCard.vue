<template>
  <section class="signers-card" :class="nested ? 'glass-tier signers-card--nested' : 'glass-panel'" :aria-labelledby="headingId" data-test="signers-card">
    <header class="signers-card__header">
      <h2 :id="headingId" class="t-label signers-card__title">{{ $t('gerovault.spend.signers.title') }}</h2>
      <!-- Inside a dialog, as the design canvas draws it: one bar per signature needed, and the count in figures. -->
      <span v-if="nested" class="signers-card__meter" role="img" :aria-label="$t('gerovault.spend.signers.progress', { collected: progress.collected, threshold: progress.threshold })">
        <span class="signers-card__bars" aria-hidden="true">
          <span v-for="n in progress.threshold" :key="n" class="signers-card__bar" :class="{ 'signers-card__bar--on': n <= progress.collected }"></span>
        </span>
        <span class="t-caption g-mono" aria-hidden="true" data-test="signers-progress">{{ Math.min(progress.collected, progress.threshold) }}/{{ progress.threshold }}</span>
      </span>
      <span v-else class="t-body-sm g-num signers-card__count" data-test="signers-progress">{{ $t('gerovault.spend.signers.progress', { collected: progress.collected, threshold: progress.threshold }) }}</span>
    </header>
    <v-progress-linear
      v-if="!nested"
      :model-value="Math.min(progress.collected, progress.threshold)"
      :max="progress.threshold"
      color="primary"
      bg-color="surface"
      rounded
      height="4"
      :aria-label="$t('gerovault.spend.signers.progress', { collected: progress.collected, threshold: progress.threshold })"
    />
    <ul class="signers-card__list">
      <li v-for="(owner, i) in progress.owners" :key="owner.participant.credential" class="signers-card__row" data-test="signer-row">
        <span v-if="nested" class="t-label signers-card__avatar" aria-hidden="true">{{ nameInitial(name(owner.participant, i)) }}</span>
        <span class="t-body signers-card__name">
          {{ owner.participant.self
            ? $t('gerovault.spend.signers.you', { name: name(owner.participant, i) })
            : name(owner.participant, i) }}
        </span>
        <span v-if="details" class="g-mono t-caption signers-card__key">{{ owner.participant.credential }}</span>
        <span
          class="t-caption signers-card__status"
          :class="owner.signed ? 'signers-card__status--signed' : owner.participant.self && selfCanSign ? 'signers-card__status--turn' : ''"
        >
          {{ owner.signed
            ? $t('gerovault.spend.signers.signed')
            : owner.participant.self && selfCanSign
              ? $t('gerovault.spend.signers.yourTurn')
              : $t('gerovault.spend.signers.waiting') }}
        </span>
      </li>
      <li v-if="progress.collateralSigned !== null" class="signers-card__row" data-test="signer-collateral">
        <span class="t-body signers-card__name">{{ $t('gerovault.dust.signers.collateral') }}</span>
        <span class="t-caption signers-card__status" :class="progress.collateralSigned ? 'signers-card__status--signed' : ''">
          {{ progress.collateralSigned ? $t('gerovault.spend.signers.signed') : $t('gerovault.spend.signers.waiting') }}
        </span>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { useId } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { SigningProgress } from '../witnesses';
import type { VaultSpendParticipant } from '../vaultSpendContext';
import { nameInitial, participantName } from '../display';

const props = withDefaults(defineProps<{
  progress: SigningProgress;
  /** The Details layer is on: show each owner's key hash. */
  details?: boolean;
  /** How this wallet named itself in the vault (`ownLabelOf`), when the record gives no label for it. */
  selfLabel?: string;
  /** Inside another glass surface (the Sign proposal dialog): the nested material, initials, and a segmented meter. */
  nested?: boolean;
  /** This wallet can sign for a vault here. When it cannot (hardware, Google, watch) its own row waits like the others. */
  selfCanSign?: boolean;
}>(), { details: false, selfLabel: undefined, nested: false, selfCanSign: true });

const { t } = useTranslation();
const headingId = useId();
const name = (participant: VaultSpendParticipant, i: number) => participantName(
  participant.self && participant.label === undefined && props.selfLabel !== undefined ? { label: props.selfLabel } : participant,
  t('gerovault.spend.signers.owner', { n: i + 1 }),
);
</script>

<style scoped>
.signers-card {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
}
.signers-card--nested {
  border-radius: var(--g-r-card);
}
.signers-card__header {
  flex-wrap: wrap;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--g-s-3);
}
.signers-card__title {
  margin: 0;
}
.signers-card__count {
  color: var(--g-text-2);
}
.signers-card__meter {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-2);
  color: var(--g-text-2);
}
.signers-card__bars {
  display: inline-flex;
  gap: var(--g-s-1);
}
.signers-card__bar {
  width: var(--g-s-4);
  height: var(--g-s-1);
  background: var(--g-hairline-3);
  border-radius: var(--g-r-pill);
}
.signers-card__bar--on {
  background: var(--g-success);
}
.signers-card__list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.signers-card__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-2) var(--g-s-3);
  padding: var(--g-s-2) 0;
}
.signers-card__row + .signers-card__row {
  border-top: 1px solid var(--g-hairline-1);
}
.signers-card__avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--g-s-6);
  height: var(--g-s-6);
  color: var(--g-text-1);
  background: var(--g-raised);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
}
.signers-card__name {
  flex: 1 1 10rem;
  min-width: 0;
  color: var(--g-text-1);
  overflow-wrap: anywhere;
}
.signers-card__key {
  flex-basis: 100%;
  order: 3;
  overflow-wrap: anywhere;
}
.signers-card__status {
  overflow-wrap: anywhere;
  max-width: 100%;
  padding: 0 var(--g-s-2);
  color: var(--g-text-2);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
}
.signers-card__status--signed {
  color: var(--g-success);
  background: var(--g-success-fill);
  border-color: var(--g-success-line);
}
.signers-card__status--turn {
  color: var(--g-warning);
  background: var(--g-warning-fill);
  border-color: var(--g-warning-line);
}
</style>
