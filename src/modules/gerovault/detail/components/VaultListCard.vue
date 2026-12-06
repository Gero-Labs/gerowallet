<template>
  <!-- An accepted vault: a card on its banner (its look on this device, `look/lookRules.ts`), with a
       glass panel over the lower part for everything that is read. A look is a label, never proof. -->
  <router-link
    v-if="record.status === 'accepted'"
    ref="cardLink"
    :to="{ name: GEROVAULT_TAB_ROUTES.home, params: { vaultId: record.vaultId } }"
    class="vault-card vault-card--look"
    data-test="vault-card"
  >
    <VaultLookBanner :look="record.look" />
    <!-- Every chip in one group on the right, clear of the picture that rides the panel's edge on the left. -->
    <div class="vault-card__top">
      <span v-if="otherNetwork" class="vault-card__chip">{{ record.network }}</span>
      <!-- A close-out (GV-91) or a migration (GV-32) under way, or done. -->
      <span v-if="windDownKey" class="vault-card__chip" data-test="vault-card-wind-down">{{ $t(windDownKey) }}</span>
      <!-- The dated backup path (GV-70): within 90 days, or passed. -->
      <span v-if="backupChip" class="vault-card__chip vault-card__chip--warn" data-test="vault-card-backup">{{ backupChip }}</span>
      <span v-if="facts" class="vault-card__chip g-num" data-test="vault-card-threshold">
        {{ $t('gerovault.detail.thresholdChip', { threshold: facts.template.threshold, owners: facts.template.ownerCount }) }}
      </span>
    </div>

    <div class="vault-card__glass glass-liquid">
      <div class="vault-card__head">
        <VaultLookAvatar class="vault-card__avatar" :look="record.look" :name="record.name" size="xl" />
        <div class="vault-card__titles">
          <span class="t-body-lg vault-card__title" data-test="vault-card-name">{{ record.name ? displayLabel(record.name) : $t('gerovault.detail.overview.unnamed') }}</span>
          <span class="t-caption">{{ $t('gerovault.look.kindLine', { network: record.network }) }}</span>
        </div>
      </div>
      <!-- Always two lines tall, so cards in a row line up whatever each one says. -->
      <p class="t-body-sm vault-card__description" :class="{ 'vault-card__description--prompt': !description }" data-test="vault-card-description">
        {{ description ?? (record.look ? '' : $t('gerovault.look.noDescription')) }}
      </p>
      <!-- The vault's address in full, the one thing a look must never stand in for: once its
           first-spend drill is known to be over (GV-21), and its room kept until then. -->
      <VaultCardAddress v-if="facts" :address="facts.addresses.base" :phase="addressPhase" />
      <div class="vault-card__stats">
        <div class="vault-card__balance">
          <span class="t-label">{{ $t('gerovault.detail.balance.title') }}</span>
          <!-- One fixed line, whichever of the three it holds: nothing moves when the balance arrives. -->
          <span class="vault-card__amount">
            <span v-if="chain.balanceState.value === 'ready' && chain.balance.value" class="t-heading g-num" data-test="vault-card-balance">
              {{ $t('gerovault.detail.balance.ada', { amount: formatLovelaceAsAda(chain.balance.value.lovelace) }) }}
            </span>
            <span v-else-if="chain.balanceState.value === 'loading'" class="g-skeleton vault-card__skeleton" role="status" :aria-label="$t('common.loading')"></span>
            <span v-else class="t-caption">{{ $t('gerovault.detail.balance.unknown') }}</span>
          </span>
        </div>
        <span v-if="chain.balance.value && chain.balance.value.assets.length > 0" class="t-caption vault-card__assets">
          {{ $t('gerovault.detail.overview.assets', { count: chain.balance.value.assets.length }) }}
        </span>
      </div>
    </div>
  </router-link>

  <!-- A candidate is not the user's yet: the plain row, no look. -->
  <router-link
    v-else
    ref="cardLink"
    :to="{ name: GEROVAULT_TAB_ROUTES.home, params: { vaultId: record.vaultId } }"
    class="vault-card vault-card--candidate glass-panel"
    data-test="vault-card"
  >
    <div class="vault-card__who">
      <div class="vault-card__name">
        <span class="t-body-lg" data-test="vault-card-name">{{ record.name ? displayLabel(record.name) : $t('gerovault.detail.overview.unnamed') }}</span>
        <v-chip size="x-small" variant="outlined">{{ $t('gerovault.detail.kindNative') }}</v-chip>
        <v-chip v-if="facts" size="x-small" variant="outlined" class="g-num">
          {{ $t('gerovault.detail.thresholdChip', { threshold: facts.template.threshold, owners: facts.template.ownerCount }) }}
        </v-chip>
        <v-chip size="x-small" variant="outlined" color="var(--g-warning)" data-test="vault-card-candidate">
          {{ $t('gerovault.detail.candidate.chip') }}
        </v-chip>
        <v-chip v-if="otherNetwork" size="x-small" variant="outlined">{{ record.network }}</v-chip>
        <v-chip v-if="windDownKey" size="x-small" variant="outlined" data-test="vault-card-wind-down">{{ $t(windDownKey) }}</v-chip>
        <v-chip v-if="backupChip" size="x-small" variant="outlined" color="var(--g-warning)" data-test="vault-card-backup">{{ backupChip }}</v-chip>
      </div>
      <VaultCardAddress v-if="detailsVisible && facts" :address="facts.addresses.base" :phase="addressPhase" />
      <span class="t-caption">{{ $t(originKey) }}</span>
    </div>

    <v-icon class="vault-card__chevron" aria-hidden="true">mdi-chevron-right</v-icon>
  </router-link>
</template>

<script setup lang="ts">
import { computed, useTemplateRef, watch, type ComponentPublicInstance } from 'vue';
import { displayLabel } from '@/shared/gerovault';
import { formatLovelaceAsAda } from '@/shared/utils/format';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { useVaultChain, type VaultChainTarget } from '@/modules/gerovault/detail/useVaultChain';
import { vaultFacts } from '@/modules/gerovault/detail/vaultFacts';
import VaultCardAddress from './VaultCardAddress.vue';
import { useCardDrill } from '@/modules/gerovault/release/useCardDrill';
import { vaultBackupStatus } from '@/modules/gerovault/backup/backupCountdown';
import VaultLookAvatar from '@/modules/gerovault/look/VaultLookAvatar.vue';
import VaultLookBanner from '@/modules/gerovault/look/VaultLookBanner.vue';
import { useTranslation } from '@/shared/composables/useTranslation';

defineOptions({ name: 'VaultListCard' });

const props = defineProps<{ record: VaultRecord; walletNetwork: string | undefined; detailsVisible: boolean }>();
const { t } = useTranslation();
const backupChip = computed(() => {
  const status = vaultBackupStatus(props.record, Date.now());
  if (!status || status.windingDown || status.countdown.phase === 'far') return '';
  return status.countdown.phase === 'passed' ? t('gerovault.backup.pillPassed') : t('gerovault.backup.pillSoon', { n: status.countdown.daysLeft });
});
const windDownKey = computed(() => {
  const c = props.record.closeOut;
  if (!c) return '';
  if (c.toVaultId) return c.closedAt !== undefined ? 'gerovault.migrated.chip' : 'gerovault.migrated.chipMigrating';
  return c.closedAt !== undefined ? 'gerovault.closed.chip' : 'gerovault.closed.chipClosing';
});

const facts = computed(() => vaultFacts(props.record));
const otherNetwork = computed(() => props.walletNetwork !== undefined && props.walletNetwork !== props.record.network);
// Text only, and through the label display rule: isolated, with anything invisible shown as an escape.
const description = computed(() => (props.record.look?.description ? displayLabel(props.record.look.description) : undefined));
// A candidate's balance is not read: nothing about it is the user's until accepted.
const target = computed<VaultChainTarget | undefined>(() =>
  props.record.status === 'accepted' && facts.value ? { network: props.record.network, address: facts.value.addresses.base } : undefined);
const chain = useVaultChain(target, { history: false });
// The first-spend drill (GV-21): read only while the card would show the address (an accepted
// vault's always, a candidate's in the Details layer), once the card comes near the screen. A
// closed-out vault is read-only, as on its page: the drill does not apply and its address shows.
const closedOut = computed(() => props.record.closeOut?.closedAt !== undefined);
const cardLink = useTemplateRef<ComponentPublicInstance>('cardLink');
const drill = useCardDrill(
  computed(() => props.record),
  computed(() => !!facts.value && !closedOut.value && (props.record.status === 'accepted' || props.detailsVisible)),
  computed(() => cardLink.value?.$el as Element | undefined),
);
const addressPhase = computed(() => {
  if (closedOut.value || drill.addressShown.value) return 'shown';
  return drill.state.value === null ? 'reading' : 'drill';
});
// The balance moved while the overview is open: the drill spend may just have confirmed.
watch(
  () => (chain.balance.value ? `${chain.balance.value.lovelace}:${chain.balance.value.assets.length}` : undefined),
  (now, before) => {
    if (before !== undefined && now !== undefined && now !== before) drill.refresh();
  },
);

const originKey = computed(() => {
  switch (props.record.origin) {
    case 'restored':
      return 'gerovault.detail.overview.originRestored';
    case 'imported':
      return 'gerovault.detail.overview.originImported';
    default:
      return 'gerovault.detail.overview.originCreated';
  }
});
</script>

<style scoped>
.vault-card {
  display: flex;
  align-items: center;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
  border: 1px solid var(--g-hairline-1);
  color: inherit;
  text-decoration: none;
}
.vault-card:hover {
  border-color: var(--g-hairline-3);
}
.vault-card--candidate {
  border-style: dashed;
  border-color: var(--g-hairline-2);
}

/* The banner card. The banner layer comes first in the markup, so everything after it paints over it. */
.vault-card--look {
  position: relative;
  box-sizing: border-box;
  flex-direction: column;
  align-items: stretch;
  justify-content: flex-end;
  gap: 0;
  height: 100%;
  padding: var(--g-s-3);
  border-radius: var(--g-r-sheet);
  border-color: var(--g-hairline-2);
  overflow: hidden;
}
/* The banner strip: just the chips and the half of the picture that sticks up, so the panel's top
   is 64px under the card's (the card's own padding and this). In a row with a taller card the
   spare height goes here (the auto margin), never inside the panel. */
.vault-card__top {
  position: relative;
  display: flex;
  justify-content: flex-end;
  align-content: flex-start;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  min-height: 52px;
  /* Room for the picture on the left, whatever the chips wrap to. */
  margin-left: calc(80px + var(--g-s-5));
  margin-bottom: auto;
  padding-bottom: var(--g-s-1);
}
/* A solid chip, not glass: it sits straight on the banner and must read on any of them. */
.vault-card__chip {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 var(--g-s-3);
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-iso-tape);
  background: color-mix(in srgb, var(--g-canvas) 55%, transparent);
  color: var(--g-text-1);
  font-size: 12px;
  font-weight: 550;
  white-space: nowrap;
}
.vault-card__chip--warn {
  border-color: var(--g-warning);
}
.vault-card__glass {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  min-width: 0;
}
.vault-card__head {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-3);
  min-width: 0;
}
/* The picture rides the panel's top edge, half above it: its top is 40px over the panel's
   (the panel's own padding and this). */
.vault-card__avatar {
  margin-top: calc(-1 * var(--g-s-6) - var(--g-s-5));
}
.vault-card__titles {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.vault-card__title {
  overflow-wrap: anywhere;
}
.vault-card__description {
  margin: 0;
  line-height: 1.45;
  min-height: calc(2 * 1.45em);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.vault-card__description--prompt {
  color: var(--g-text-3);
}
.vault-card__stats {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: var(--g-s-3);
  padding-top: var(--g-s-3);
  border-top: 1px solid var(--g-hairline-2);
}

.vault-card__who {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  flex: 1 1 auto;
  min-width: 0;
}
.vault-card__name {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  min-width: 0;
}
.vault-card__amount {
  display: flex;
  align-items: center;
  height: var(--g-s-6);
}
.vault-card__assets {
  flex: none;
  text-align: right;
}
.vault-card__balance {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
.vault-card__skeleton {
  display: block;
  width: 120px;
  height: var(--g-s-5);
}
.vault-card__chevron {
  color: var(--g-text-3);
  flex: none;
}
@media (max-width: 600px) {
  .vault-card--candidate {
    flex-wrap: wrap;
  }
}
</style>
