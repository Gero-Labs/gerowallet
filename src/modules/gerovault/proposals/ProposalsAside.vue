<template>
  <!-- Beside the inbox, as the design canvas draws it: who the owners are and where each stands on
       the newest open proposal, the vault's policy in two lines, and the recovery package. -->
  <aside class="proposals-aside" :aria-label="$t('gerovault.proposals.aside.label')">
    <section class="glass-panel proposals-aside__card" data-test="owners-card">
      <header class="proposals-aside__head">
        <h2 class="t-heading proposals-aside__title">{{ $t('gerovault.proposals.owners.title') }}</h2>
        <InfoTooltip :label="$t('gerovault.proposals.owners.aboutLabel')" :text="$t('gerovault.proposals.owners.about')" />
      </header>
      <ul class="proposals-aside__owners">
        <li v-for="owner in owners" :key="owner.credential" class="proposals-aside__owner" data-test="owner-row">
          <span class="t-label proposals-aside__avatar" aria-hidden="true">{{ owner.initial }}</span>
          <span class="proposals-aside__who">
            <span class="t-body proposals-aside__name">{{ owner.self ? $t('gerovault.spend.signers.you', { name: owner.name }) : owner.name }}</span>
            <span v-if="owner.kindKey" class="t-caption proposals-aside__kind" data-test="owner-kind">{{ $t(owner.kindKey) }}</span>
          </span>
          <StateChip v-if="owner.status" :tone="STATUS_TONES[owner.status]" data-test="owner-status">{{ $t(STATUS_KEYS[owner.status]) }}</StateChip>
        </li>
      </ul>
      <!-- Change owners (GV-110): a new vault and a move, since a native vault's owners can't change. -->
      <ChangeOwnersEntry :record="record" :wallet-id="walletId" />
    </section>

    <section class="glass-panel proposals-aside__card" data-test="policy-card">
      <h2 class="t-heading proposals-aside__title">{{ $t('gerovault.proposals.policy.title') }}</h2>
      <dl class="proposals-aside__rows">
        <div class="proposals-aside__row">
          <dt class="t-body">{{ $t('gerovault.proposals.policy.signatures') }}</dt>
          <dd class="t-body g-num" data-test="policy-signatures">{{ $t('gerovault.proposals.policy.of', { threshold: context.threshold, owners: context.owners.length }) }}</dd>
        </div>
        <div class="proposals-aside__row">
          <dt class="t-body">{{ $t('gerovault.proposals.owners.title') }}</dt>
          <dd class="t-body g-num" data-test="policy-owners">{{ context.owners.length }}</dd>
        </div>
      </dl>
      <router-link class="t-body proposals-aside__link" :to="{ name: GEROVAULT_TAB_ROUTES.policy, params: { vaultId: record.vaultId } }" data-test="policy-link">
        {{ $t('gerovault.tabs.policy') }}
      </router-link>
    </section>

    <section class="glass-panel proposals-aside__card proposals-aside__card--row" data-test="recovery-card">
      <div class="proposals-aside__who">
        <h2 class="t-body proposals-aside__title">{{ $t('gerovault.detail.recovery.title') }}</h2>
        <span class="t-caption proposals-aside__kind" data-test="recovery-card-status">{{ $t(recovery.key, { date: recovery.date }) }}</span>
      </div>
      <GButton tier="secondary" compact data-test="recovery-card-export" @click="exportOpen = true">{{ $t('gerovault.detail.recovery.export') }}</GButton>
      <RecoveryExportDialog v-if="exportOpen" :is-open="exportOpen" :record="record" @close="exportOpen = false" @exported="exported++" />
    </section>
  </aside>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { WalletType, type Wallet } from '@/models/types';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import RecoveryExportDialog from '@/modules/gerovault/recovery/RecoveryExportDialog.vue';
import { readRecoveryExport, recoveryExportStaleness } from '@/modules/gerovault/recovery/exportRecord';
import { nameInitial, ownLabelOf, participantName } from '@/modules/gerovault/spend/display';
import { participantByCredential, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import StateChip from './StateChip.vue';
import ChangeOwnersEntry from '@/modules/gerovault/changeOwners/ChangeOwnersEntry.vue';
import { ownerStatuses, type OwnerStatus } from './proposalDisplay';
import type { ProposalRow } from './proposalModel';

defineOptions({ name: 'ProposalsAside' });

const props = withDefaults(defineProps<{
  record: VaultRecord;
  walletId: number;
  context: VaultSpendContext;
  rows: readonly ProposalRow[];
  /** The open wallet, for the kind of key this owner signs with. */
  wallet?: Pick<Wallet, 'type' | 'encryptionMethod'> | null;
  /** This wallet can sign for a vault here (a recovery-phrase or PassKey wallet): otherwise it is never "your turn". */
  canSignHere?: boolean;
}>(), { wallet: null, canSignHere: true });

/** The same words as the signers list of a transaction. */
const STATUS_KEYS: Readonly<Record<OwnerStatus, string>> = {
  toSign: 'gerovault.spend.signers.yourTurn',
  signed: 'gerovault.spend.signers.signed',
  waiting: 'gerovault.spend.signers.waiting',
};
const STATUS_TONES: Readonly<Record<OwnerStatus, 'neutral' | 'warning' | 'success'>> = { toSign: 'warning', signed: 'success', waiting: 'neutral' };

const { t } = useTranslation();

/** The kind of wallet behind this device's own key. Another owner's is theirs to know: nothing is shown for them. */
function ownKindKey(wallet: Pick<Wallet, 'type' | 'encryptionMethod'> | null | undefined): string | undefined {
  if (!wallet) return undefined;
  if (wallet.type === WalletType.Ledger) return 'gerovault.proposals.owners.kind.ledger';
  if (wallet.type === WalletType.Trezor) return 'gerovault.proposals.owners.kind.trezor';
  if (wallet.type === WalletType.Keystone) return 'gerovault.proposals.owners.kind.keystone';
  if (wallet.type !== WalletType.Normal) return undefined;
  if (wallet.encryptionMethod === 'prf') return 'gerovault.proposals.owners.kind.passkey';
  if (wallet.encryptionMethod === 'mpc') return 'gerovault.proposals.owners.kind.google';
  return 'gerovault.proposals.owners.kind.phrase';
}

interface OwnerLine { credential: string; name: string; initial: string; self: boolean; kindKey?: string; status?: OwnerStatus }

const selfLabel = computed(() => ownLabelOf(props.record));
const owners = computed<OwnerLine[]>(() => {
  const statuses = ownerStatuses(props.rows, props.context, props.canSignHere);
  return props.context.owners.map((credential, i) => {
    const participant = participantByCredential(props.context, credential);
    const fallback = t('gerovault.spend.signers.owner', { n: i + 1 });
    const self = participant?.self === true;
    const named = participant && self && participant.label === undefined && selfLabel.value !== undefined ? { label: selfLabel.value } : participant;
    const name = named ? participantName(named, fallback) : fallback;
    const initial = nameInitial(name);
    const kindKey = self ? ownKindKey(props.wallet) : undefined;
    const status = statuses.get(credential);
    return { credential, name, initial, self, ...(kindKey ? { kindKey } : {}), ...(status ? { status } : {}) };
  });
});

// The recovery package: when this device last exported it, and whether the vault changed since.
const exportOpen = ref(false);
const exported = ref(0);
const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const recovery = computed<{ key: string; date: string }>(() => {
  void exported.value;
  const s = recoveryExportStaleness(readRecoveryExport(props.walletId, props.record.vaultId), props.record);
  if (s.stale === false) return { key: 'gerovault.detail.recovery.exportedOn', date: dateFormatter.format(new Date(s.exportedAt)) };
  if (s.reason === 'NEVER_EXPORTED') return { key: 'gerovault.detail.recovery.neverExported', date: '' };
  return { key: 'gerovault.detail.recovery.stale', date: dateFormatter.format(new Date(s.exportedAt)) };
});
</script>

<style scoped>
.proposals-aside {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  min-width: 0;
}
.proposals-aside__card {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
}
.proposals-aside__card--row {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
}
.proposals-aside__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-2);
}
.proposals-aside__title {
  margin: 0;
}
.proposals-aside__owners,
.proposals-aside__rows {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  margin: 0;
  padding: 0;
  list-style: none;
}
.proposals-aside__owner {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  min-width: 0;
}
.proposals-aside__avatar {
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
.proposals-aside__who {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
.proposals-aside__name {
  color: var(--g-text-1);
  overflow-wrap: anywhere;
}
.proposals-aside__kind {
  color: var(--g-text-2);
}
.proposals-aside__row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--g-s-3);
}
.proposals-aside__row dt {
  color: var(--g-text-2);
}
.proposals-aside__row dd {
  margin: 0;
  color: var(--g-text-1);
}
.proposals-aside__link {
  align-self: flex-start;
  color: var(--g-accent);
  text-decoration: none;
}
.proposals-aside__link:hover {
  text-decoration: underline;
}
</style>
