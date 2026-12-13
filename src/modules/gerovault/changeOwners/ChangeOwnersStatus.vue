<template>
  <!-- Where a change of owners stands (GV-110), one line on the old vault's Owners card. The move
       itself shows on the vault's close-out notice, as any migration does. -->
  <div v-if="stage && stage.kind !== 'moving'" class="glass-tier change-status" data-test="change-owners-status">
    <span class="t-body-sm change-status__title">{{ $t('gerovault.changeOwners.status.title') }}</span>
    <span class="t-caption change-status__text" role="status" data-test="change-owners-stage">{{ stageText }}</span>
    <div class="change-status__actions">
      <GButton v-if="stage.kind === 'ready'" tier="primary" compact :to="moveTo" data-test="change-owners-move">{{ $t('gerovault.changeOwners.status.move') }}</GButton>
      <GButton
        v-else-if="stage.kind === 'building' || stage.kind === 'waiting'"
        tier="secondary"
        compact
        :loading="busy"
        data-test="change-owners-continue-create"
        @click="continueCreate()"
      >{{ creatorElsewhere ? $t('gerovault.changeOwners.status.continueIn', { wallet: creatorName }) : $t('gerovault.changeOwners.status.continue') }}</GButton>
      <GButton v-if="abandonable" tier="tertiary" compact :disabled="busy" data-test="change-owners-stop" @click="stop()">{{ $t('gerovault.changeOwners.status.stop') }}</GButton>
    </div>
    <GNote v-if="problem" tone="error" role="alert" data-test="change-owners-status-error">{{ problem }}</GNote>
  </div>
</template>

<script setup lang="ts">
/**
 * The change of owners this device started on a vault (`VaultRecord.ownerChange`): building the new
 * vault, k of N co-owners joined, ready to move, or ended. Stop is offered until the move into the
 * new vault starts: the vault itself was never touched, so stopping forgets the change on this
 * device and cancels its open invitations; a new vault already saved stays, and can be removed
 * from its own page.
 *
 * The Create page writes the setup and the new vault on the old vault's record from another
 * route, so this card reads the record again from the store, and the setup from the background,
 * whenever it is shown or shown again (the routes are kept alive), never from its props alone.
 */
import { computed, onActivated, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import type { Wallet } from '@/models/types';
import { vaultStore as defaultVaultStore } from '@/db/vaultStore';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { inviteClient as defaultInviteClient, type InviteClient } from '@/modules/gerovault/invites/inviteClient';
import { canAbandon, ownerChangeStage, type OwnerChangeStage, type SuccessorSetupFacts } from './changeOwnersModel';
import { switchToWallet } from './ownerChangeLinks';

defineOptions({ name: 'ChangeOwnersStatus' });

const props = defineProps<{
  record: VaultRecord;
  walletId: number;
  wallets: Readonly<Record<number, Wallet>>;
  store?: Pick<VaultStore, 'get' | 'update'>;
  client?: Pick<InviteClient, 'getSetup' | 'cancelSetup'>;
  /** Logs in to another wallet of this device and resolves once the page has it (a test passes its own). */
  login?: (wallet: Wallet) => Promise<boolean>;
}>();
/** `changed`: the record as stored now, once it holds no change any more (stopped here or elsewhere). */
const emit = defineEmits<{ changed: [record: VaultRecord] }>();

const { t } = useTranslation();
const router = useRouter();
const store = props.store ?? defaultVaultStore;
const client = props.client ?? defaultInviteClient;

/** The old vault's record as last read from the store. */
const live = shallowRef<VaultRecord>(props.record);
const change = computed(() => live.value.ownerChange);
const setup = shallowRef<SuccessorSetupFacts | null>(null);
const successor = shallowRef<VaultRecord | null>(null);
/** The setup or the new vault could not be read now: nothing is guessed from that. */
const unreadable = ref(false);
const busy = ref(false);
const problem = ref('');
const ENDED_STATES = ['cancelled', 'expired'];

let readSeq = 0;
/** Reads the record, then the setup and the new vault its change names. */
async function read(): Promise<void> {
  const seq = ++readSeq;
  let record = live.value;
  try {
    record = (await store.get(props.walletId, props.record.vaultId)) ?? record;
  } catch {
    // The props' copy stays.
  }
  let nextSetup: SuccessorSetupFacts | null = null;
  let nextSuccessor: VaultRecord | null = null;
  let failed = false;
  const c = record.ownerChange;
  try {
    let successorId = c?.successorVaultId;
    if (c && !successorId && c.setupId) {
      const s = await client.getSetup(c.setupId);
      nextSetup = { state: s.state, accepted: s.slots.filter(slot => slot.accept).length, of: s.slots.length };
      // Saved, but the link back never landed (Create was left right after Save): the setup names the vault.
      if (s.state === 'completed' && s.vaultId) successorId = s.vaultId;
    }
    if (c && successorId) {
      nextSuccessor = (await store.get(c.walletId, successorId)) ?? null;
      if (nextSuccessor && nextSuccessor.network !== record.network) nextSuccessor = null;
      if (nextSuccessor && !c.successorVaultId && nextSuccessor.status === 'accepted') {
        record = await store.update(props.walletId, record.vaultId, { ownerChange: { ...c, successorVaultId: successorId } });
      }
    }
  } catch {
    failed = true;
  }
  if (seq !== readSeq) return;
  live.value = record;
  setup.value = nextSetup;
  successor.value = nextSuccessor;
  unreadable.value = failed;
  if (!record.ownerChange && props.record.ownerChange) emit('changed', record);
}
watch(() => props.record, record => { live.value = record; void read(); }, { immediate: true });
onActivated(() => { void read(); });

const stage = computed<OwnerChangeStage | { readonly kind: 'unreadable' } | undefined>(() => (unreadable.value ? { kind: 'unreadable' } : ownerChangeStage(live.value, setup.value, successor.value)));
const abandonable = computed(() => canAbandon(live.value));
const successorName = computed(() => {
  const s = successor.value;
  return s?.name ? displayLabel(s.name) : t('gerovault.vault.title');
});
const stageText = computed(() => {
  const s = stage.value;
  if (!s) return '';
  switch (s.kind) {
    case 'waiting': return t('gerovault.changeOwners.status.waiting', { accepted: s.accepted, of: s.of });
    case 'ready': return t('gerovault.changeOwners.status.ready', { name: successorName.value });
    case 'ended': return t('gerovault.changeOwners.status.ended');
    case 'superseded': return t('gerovault.changeOwners.status.superseded');
    case 'lost': return t('gerovault.changeOwners.status.lost');
    case 'unreadable': return t('gerovault.changeOwners.status.unreadable');
    default: return t('gerovault.changeOwners.status.building');
  }
});

const creator = computed(() => (change.value ? props.wallets[change.value.walletId] : undefined));
const creatorElsewhere = computed(() => !!change.value && change.value.walletId !== props.walletId);
const creatorName = computed(() => (creator.value ? displayLabel(creator.value.name) : t('gerovault.changeOwners.otherWallet')));
const moveTo = computed(() => ({
  name: GEROVAULT_TAB_ROUTES.settings,
  params: { vaultId: props.record.vaultId },
  query: { migrate: '1', ...(successor.value ? { to: successor.value.vaultId } : {}) },
}));

/** A setup that may still be open: resumed, never replaced by a second draft. */
const setupOpen = computed(() => !!change.value?.setupId && !ENDED_STATES.includes(setup.value?.state ?? ''));

/** Back to Create for the new vault, in the wallet that creates it. */
async function continueCreate(): Promise<void> {
  const c = change.value;
  if (!c || busy.value) return;
  busy.value = true;
  problem.value = '';
  try {
    if (creatorElsewhere.value) {
      const wallet = creator.value;
      if (!wallet || !(await (props.login ?? switchToWallet)(wallet))) {
        problem.value = t('gerovault.changeOwners.switchFailed', { wallet: creatorName.value });
        return;
      }
    }
    await router.push({
      name: GEROVAULT_CREATE_ROUTE,
      query: {
        successor: props.record.vaultId,
        change: c.change,
        ...(creatorElsewhere.value ? { from: String(props.walletId) } : {}),
        ...(setupOpen.value && c.setupId ? { setup: c.setupId } : {}),
      },
    });
  } finally {
    busy.value = false;
  }
}

/** Leaves the change: forgotten on this device, its invitations cancelled. The vault is as it was. */
async function stop(): Promise<void> {
  const c = change.value;
  if (!c || busy.value || !abandonable.value) return;
  busy.value = true;
  problem.value = '';
  try {
    // Cancelled unless known to be over: an unread state is not taken for a closed one.
    if (c.setupId && setup.value?.state !== 'completed' && setupOpen.value) await client.cancelSetup(c.setupId).catch(() => undefined);
    const next = await store.update(props.walletId, props.record.vaultId, { ownerChange: null });
    live.value = next;
    emit('changed', next);
  } catch {
    problem.value = t('gerovault.changeOwners.status.stopFailed');
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.change-status {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
}
.change-status__title {
  color: var(--g-text-1);
}
.change-status__text {
  color: var(--g-text-2);
}
.change-status__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
</style>
