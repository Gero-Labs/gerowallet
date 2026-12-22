<template>
  <div v-if="registered" class="own-drep glass-panel" data-test="own-drep-card">
    <!-- This wallet's own DRep, where My governance used to invite a registered DRep to register.
       Shown on the wallet's own evidence (its history, then the directory): see ownDRep.ts. -->
    <div class="own-drep__heading">
      <v-icon size="20" color="var(--g-accent)">mdi-shield-account-outline</v-icon>
      <span class="t-body-lg">{{ $t('governance.drepRegisteredTitle') }}</span>
    </div>

    <div class="own-drep__ident">
      <span v-if="name" class="t-body own-drep__name" data-test="own-drep-name">{{ name }}</span>
      <span class="t-caption g-mono own-drep__id">
        {{ truncate(own.drepId.value) }}<CopyButton x-small :value="own.drepId.value" />
      </span>
    </div>

    <!-- Only what the directory row carries: a missing figure is left out, never shown as zero. -->
    <dl v-if="showStats && (votingPower || delegators)" class="own-drep__facts">
      <div v-if="votingPower" class="own-drep__fact" data-test="own-drep-power">
        <dt class="t-label">{{ $t('governance.votingPower') }}</dt>
        <dd class="t-body-sm g-num">{{ votingPower }}</dd>
      </div>
      <div v-if="delegators" class="own-drep__fact" data-test="own-drep-delegators">
        <dt class="t-label">{{ $t('governance.delegators') }}</dt>
        <dd class="t-body-sm g-num">{{ delegators }}</dd>
      </div>
    </dl>
    <p v-if="showStats && activity" class="t-caption own-drep__note" data-test="own-drep-activity">{{ activity }}</p>

    <!-- The wallet knows of a certificate the directory has not caught up with. -->
    <p v-if="own.standing.value.directoryBehind" class="t-caption own-drep__note" role="status" data-test="own-drep-lag">
      {{ $t('governance.drepDirectoryLag') }}
    </p>

    <!-- Being a DRep and delegating to it are two things: this wallet's stake can follow anyone. -->
    <template v-if="stake !== 'own'">
      <p class="t-body-sm own-drep__note" data-test="own-drep-stake">
        {{ stake === 'other' ? $t('governance.ownDRepStakeElsewhere', { name: stakeFollows }) : $t('governance.ownDRepStakeUndelegated') }}
      </p>
      <GButton tier="secondary" block data-test="own-drep-delegate" @click="delegate()">
        {{ $t('governance.ownDRepDelegate') }}
      </GButton>
    </template>

    <!-- Both lead to the page that builds the certificate; nothing is signed from this card. -->
    <div v-if="manageable" class="own-drep__actions">
      <GButton tier="secondary" compact data-test="own-drep-update" @click="emit('update')">
        {{ $t('governance.drepUpdateProfile') }}
      </GButton>
      <GButton tier="tertiary" compact data-test="own-drep-retire" @click="emit('manage')">
        {{ $t('governance.drepRetire') }}
      </GButton>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import NetworkStore, { networkStore } from '@/stores/networkStore';
import { delegationHealth } from '@/shared/composables/useDelegationHealth';
import { useOwnDRep } from '@/modules/governance/composables/useOwnDRep';
import { useTranslation } from '@/shared/composables/useTranslation';
import { drepDisplayName } from '@/shared/utils/drepView';
import { formatInt } from '@/shared/utils/format';
import { toLovelace } from '@/shared/utils/lovelace';
import filters from '@/shared/utils/filters';
import CopyButton from '@/shared/components/CopyButton.vue';
import GButton from '@/shared/components/GButton/GButton.vue';

withDefaults(defineProps<{
  /** The main status panel already shows these figures when this wallet represents itself. */
  showStats?: boolean;
  /** Whether this wallet's own stake follows its own DRep, another choice, or none. */
  stake: 'own' | 'other' | 'none';
  /** The name of what the stake follows, when it is `other`. */
  stakeFollows?: string;
  /** Whether the registration page can be reached (the voting sub-flag): without it the card only informs. */
  manageable: boolean;
}>(), { showStats: true });

const emit = defineEmits<{
  (event: 'update'): void;
  (event: 'manage'): void;
  (event: 'delegate', drep: { id: string; name: string; hex: string; has_script: boolean }): void;
}>();

const { t } = useTranslation();
const { toCurrency, truncate } = filters;
const own = useOwnDRep();

/** A label, not a gate: the remembered answer stands in while this page's own lookup is on its way. */
const registered = computed(() => own.registeredHint.value === true);

const name = computed(() => drepDisplayName(own.record.value) ?? '');

const votingPower = computed(() => {
  const amount = own.record.value?.amount;
  if (amount === null || amount === undefined || amount === '') return '';
  return toCurrency(toLovelace(amount).toString());
});

const delegators = computed(() => {
  const rows = own.record.value?.delegators;
  return Array.isArray(rows) ? formatInt(rows.length) : '';
});

/**
 * How long this DRep stays active, by the same arithmetic and the same trust rules as the health
 * of a DRep one delegates to: a countdown the record contradicts is dropped, not shown as zero.
 */
const activity = computed(() => {
  if (!own.record.value) return '';
  const health = delegationHealth(own.record.value, {
    currentEpoch: NetworkStore.getCurrentEpoch(),
    activityWindow: networkStore.epochParams?.dRepInactivityPeriod ?? null,
  });
  return health.epochsLeft === null || health.epochsLeft <= 0 ? '' : String(t('governance.activeForEpochs', { n: health.epochsLeft }));
});

function delegate(): void {
  emit('delegate', {
    id: own.drepId.value,
    name: name.value || truncate(own.drepId.value),
    hex: own.credentialHex.value,
    has_script: false,
  });
}
</script>

<style scoped lang="scss">
.own-drep {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
}

.own-drep__heading {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}

.own-drep__ident {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-1) var(--g-s-3);
  min-width: 0;
}

/* The DRep's own text: any length. */
.own-drep__name {
  overflow-wrap: anywhere;
}

.own-drep__id {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  color: var(--g-text-2);
}

.own-drep__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--g-s-3);
  margin: 0;
}

.own-drep__fact {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}

.own-drep__fact dt,
.own-drep__fact dd,
.own-drep__note {
  margin: 0;
}

.own-drep__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
</style>
