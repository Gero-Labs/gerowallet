<template>
  <div v-if="inv.state.value !== 'unavailable'" class="vault-invitations" data-test="overview-invitations">
    <div class="vault-invitations__bar">
      <GButton tier="tertiary" compact data-test="overview-have-invite" @click="openOpen = true">
        <v-icon size="small" start aria-hidden="true">mdi-email-open-outline</v-icon>{{ $t('gerovault.invite.overview.haveInvite') }}
      </GButton>
    </div>

    <!-- Invitations for this device: Needs you first, then joined ones waiting for the number. -->
    <ul v-if="inv.forYou.value.length || inv.toVerify.value.length || inv.keylessJoins.value.length" class="vault-invitations__list table-frost">
      <li v-for="i in inv.forYou.value" :key="i.ref" class="glass-panel vault-invitations__row" :data-test="`overview-invite-${i.ref}`">
        <div class="vault-invitations__text">
          <span class="t-body">{{ $t(i.role ? `gerovault.keyless.row.invited.${i.role}` : 'gerovault.invite.review.headline', { name: displayLabel(i.inviter.label), vault: displayLabel(i.vault.name) }) }}</span>
          <span class="t-caption gvc-muted">{{ $t('gerovault.invite.overview.terms', { threshold: i.vault.threshold, owners: i.vault.owners, left: rel(timeLeft(i.expiresAt, now)) }) }}</span>
          <span v-if="i.successorOf?.length" class="t-caption gvc-muted" data-test="overview-successor">{{ $t('gerovault.changeOwners.invite.successorShort', { vault: successorName(i) }) }}</span>
        </div>
        <GButton tier="primary" compact data-test="overview-review" @click="review(i)">{{ $t('gerovault.invite.overview.review') }}</GButton>
      </li>
      <li v-for="i in inv.toVerify.value" :key="i.ref" class="glass-panel vault-invitations__row" :data-test="`overview-joined-${i.ref}`">
        <div class="vault-invitations__text">
          <span class="t-body">{{ $t('gerovault.invite.overview.joined', { vault: displayLabel(i.vault.name) }) }}</span>
          <span class="t-caption gvc-muted">{{ $t(joinedStep(i).text, { name: displayLabel(i.inviter.label) }) }}</span>
        </div>
        <span class="gvc-chip gvc-chip--wait t-caption">{{ $t(joinedStep(i).chip) }}</span>
        <GButton tier="secondary" compact data-test="overview-verify" @click="verifying = i">{{ $t(joinedStep(i).action, { name: displayLabel(i.inviter.label) }) }}</GButton>
      </li>
      <!-- Joined as a viewer or proposer (GV-153): waiting for the owners, then the number. -->
      <li v-for="i in inv.keylessJoins.value" :key="i.ref" class="glass-panel vault-invitations__row" :data-test="`overview-keyless-${i.ref}`">
        <div class="vault-invitations__text">
          <span class="t-body">{{ $t(`gerovault.keyless.row.${i.keylessJoin!.role}`, { vault: displayLabel(i.vault.name) }) }}</span>
          <span class="t-caption gvc-muted">{{ $t(`gerovault.keyless.join.${i.keylessJoin!.status}`, { name: displayLabel(i.inviter.label) }) }}</span>
        </div>
        <GButton tier="secondary" compact data-test="overview-keyless-open" @click="review(i)">
          {{ $t(i.keylessJoin!.status === 'done' ? 'gerovault.keyless.row.check' : 'gerovault.keyless.row.open') }}
        </GButton>
      </li>
    </ul>

    <!-- Setups in progress (UX rule 3). -->
    <section v-if="inv.openSetups.value.length" class="vault-invitations__section">
      <h2 class="t-label">{{ $t('gerovault.invite.overview.settingUp') }}</h2>
      <SetupCard
        v-for="s in inv.openSetups.value"
        :key="s.setupId"
        :setup="s"
        :now="now"
        :reminded="inv.reminded.value?.setupId === s.setupId"
        @remind="inv.remind(s.setupId, $event)"
        @cancel="inv.cancelSetup(s.setupId)"
      />
    </section>

    <!-- From someone with no contact or shared vault here: never straight to Needs you. -->
    <section v-if="inv.requests.value.length" class="vault-invitations__section" data-test="overview-requests">
      <h2 class="t-label">{{ $t('gerovault.invite.overview.requests') }}</h2>
      <ul class="vault-invitations__list table-frost">
        <li v-for="i in inv.requests.value" :key="i.ref" class="glass-panel vault-invitations__row">
          <div class="vault-invitations__text">
            <span class="t-body">{{ $t(i.role ? `gerovault.keyless.row.invited.${i.role}` : 'gerovault.invite.review.headline', { name: displayLabel(i.inviter.label), vault: displayLabel(i.vault.name) }) }}</span>
            <span class="t-caption gvc-muted">{{ $t('gerovault.invite.review.unknown') }}</span>
          </div>
          <GButton tier="secondary" compact @click="review(i)">{{ $t('gerovault.invite.overview.review') }}</GButton>
        </li>
      </ul>
    </section>

    <InviteBusyNote v-if="inv.busyUntil.value !== null" :until="inv.busyUntil.value" />
    <GNote v-if="inv.problem.value" tone="error" icon="mdi-alert-circle-outline" role="alert">{{ $t(inviteProblemKey(inv.problem.value)) }}</GNote>
    <p v-if="inv.refused.value > 0" class="t-caption gvc-faint" role="status">{{ $t('gerovault.invite.overview.refused', { count: inv.refused.value }) }}</p>

    <OpenInviteDialog v-if="openOpen" :is-open="openOpen" :open="inv.openLink" :problem="() => inv.problem.value" @close="openOpen = false" @opened="opened($event)" />
    <KeylessInviteDialog
      v-if="reviewing && (reviewing.role || reviewing.keylessJoin)"
      :key="reviewing.ref"
      :is-open="reviewing !== null"
      :invite="reviewing"
      :wallet-id="walletId ?? null"
      :client="client"
      @close="reviewing = null"
      @changed="changed($event)"
    />
    <InviteReviewDialog
      v-else-if="reviewing"
      :is-open="reviewing !== null"
      :invite="reviewing"
      :logged-wallet-id="walletId"
      :key-source="keySource"
      :device-closed="deviceClosed"
      :client="client"
      :auth="auth"
      :store="store"
      @close="reviewing = null"
      @changed="changed($event)"
      @verify="startVerify($event)"
    />
    <JoinedVerifyDialog
      v-if="verifying"
      :is-open="verifying !== null"
      :invite="verifying"
      :key-source="keySource"
      :unlock-account-key="unlockAccountKey"
      :auth="auth"
      :device-closed="deviceClosed"
      :store="store"
      :client="client"
      @close="closeVerify()"
      @changed="verifyChanged($event)"
      @saved="emit('vault-saved', $event)"
    />
  </div>
</template>

<script setup lang="ts">
import { onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { displayLabel, type MultisigAccountPublicKey } from '@/shared/gerovault';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { VaultStore } from '@/modules/gerovault/contracts';
import type { KeySource } from '@/modules/gerovault/create/eligibility';
import type { InviteAuth, InviteClient, ReceivedView } from './inviteClient';
import { timeLeft, type RelativeTime } from './inviteTime';
import { inviteProblemKey } from './messages';
import { useVaultInvitations } from './useVaultInvitations';
import { useVaultPush } from './useVaultPush';
import InviteBusyNote from './InviteBusyNote.vue';
import InviteReviewDialog from './InviteReviewDialog.vue';
import KeylessInviteDialog from './KeylessInviteDialog.vue';
import JoinedVerifyDialog from './JoinedVerifyDialog.vue';
import OpenInviteDialog from './OpenInviteDialog.vue';
import SetupCard from './SetupCard.vue';

/**
 * Invitations on the Vaults overview (canvas "Vaults overview: Setting up"): invitations for this
 * device, joined vaults waiting for the number, setups in progress, requests from strangers, and
 * "Have an invite?" for a pasted link or a scanned QR. `?invite=<ref>` (from the bell or a push)
 * opens that invitation's review.
 */
const props = defineProps<{
  walletId: number | null;
  keySource: KeySource | null;
  /** The wallet's device type is not open to new vault keys yet: accepting is held back, nothing else. */
  deviceClosed?: boolean;
  client: InviteClient;
  auth: (password: string) => Promise<InviteAuth>;
  unlockAccountKey: (password: string) => Promise<MultisigAccountPublicKey>;
  store: VaultStore;
}>();
/** `vault-saved`: a joined vault was just stored here, for the page's vault list to read again. */
const emit = defineEmits<{ (e: 'vault-saved', vaultId: string): void }>();

const { t } = useTranslation();
const route = useRoute();
const router = useRouter();
const inv = useVaultInvitations({ client: props.client, walletId: () => props.walletId ?? undefined });

const now = ref(Date.now());
const clock = setInterval(() => { now.value = Date.now(); }, 30_000);
const rel = (time: RelativeTime) => t(time.key, { n: time.n });

const openOpen = ref(false);
const reviewing = shallowRef<ReceivedView | null>(null);
const verifying = shallowRef<ReceivedView | null>(null);

/** The vault held here that an invitation may succeed (GV-110), by its name on this device. */
const successorName = (i: ReceivedView): string => (i.successorOf ?? []).map(v => (v.name ? displayLabel(v.name) : t('gerovault.vault.title'))).join(', ');

function review(i: ReceivedView): void {
  reviewing.value = i;
}

function opened(view: ReceivedView): void {
  openOpen.value = false;
  reviewing.value = view;
}

function changed(view: ReceivedView): void {
  inv.replaceInvite(view);
  reviewing.value = view;
}

/** The line, chip and button of a joined vault: link this device, wait for the others, or verify. */
function joinedStep(i: ReceivedView): { text: string; chip: string; action: string } {
  const link = i.join?.link;
  // Two owners and proposers to admit (GV-153): only that is asked, no device link.
  if (link === 'needsApproval' && i.vault.owners === 2 && i.join?.proposersToAdmit?.length) return { text: 'gerovault.keyless.admit.row', chip: 'gerovault.invite.link.chipApprove', action: 'gerovault.keyless.admit.action' };
  if (link === 'needsApproval') return { text: 'gerovault.invite.link.rowApprove', chip: 'gerovault.invite.link.chipApprove', action: 'gerovault.invite.link.action' };
  if (i.vault.owners > 2 && !i.join?.vaultId) return { text: link === 'sent' ? 'gerovault.invite.link.waitingOwners' : 'gerovault.invite.link.waitingInviter', chip: 'gerovault.invite.status.waiting', action: 'gerovault.invite.link.details' };
  if (i.vault.owners > 2) return { text: 'gerovault.invite.overview.verifyOwners', chip: 'gerovault.invite.status.unverified', action: 'gerovault.invite.overview.verifyOwnersAction' };
  return { text: 'gerovault.invite.overview.verifyNext', chip: 'gerovault.invite.status.unverified', action: 'gerovault.invite.review.verifyWith' };
}

/** The dialog follows the invitation as it moves on (linked, stored, verified). */
function verifyChanged(view: ReceivedView): void {
  inv.replaceInvite(view);
  if (verifying.value?.ref === view.ref) verifying.value = view;
}

function closeVerify(): void {
  verifying.value = null;
  void inv.reload();
}

function startVerify(view: ReceivedView): void {
  reviewing.value = null;
  verifying.value = view;
}

async function openFromRoute(): Promise<void> {
  const ref = route.query['invite'];
  if (typeof ref !== 'string' || !/^(?:[0-9a-f]{32}|l[0-9a-f]{64})$/.test(ref)) return;
  const view = await inv.get(ref);
  if (view) reviewing.value = view;
  // The query is consumed: closing the sheet does not reopen it.
  void router.replace({ query: { ...route.query, invite: undefined } }).catch(() => undefined);
}

onMounted(async () => {
  await inv.reload();
  await openFromRoute();
});
watch(() => route.query['invite'], () => { void openFromRoute(); });
watch(() => props.walletId, () => { void inv.reload(); });

// The route lives inside <keep-alive>: coming back to the page is an activation, not a mount, so
// the lists are read again then, and when a vault push arrives while the page is open. Both keep
// what is on screen while they read.
let shown = true;
onActivated(() => {
  shown = true;
  void inv.reload({ quiet: true });
});
onDeactivated(() => { shown = false; });
useVaultPush(() => { if (shown) void inv.reload({ quiet: true }); });

// gero-sync was busy: read again once the wait is over, while the page is on screen.
let retry: ReturnType<typeof setTimeout> | undefined;
watch(inv.busyUntil, until => {
  clearTimeout(retry);
  if (until === null) return;
  retry = setTimeout(() => {
    if (shown && !document.hidden) void inv.reload({ quiet: true });
  }, Math.max(0, until - Date.now()) + 500);
});

onBeforeUnmount(() => {
  clearInterval(clock);
  clearTimeout(retry);
});
</script>

<style scoped>
.vault-invitations {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.vault-invitations__bar {
  display: flex;
  justify-content: flex-end;
}
.vault-invitations__section {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.vault-invitations__section h2 {
  margin: 0;
}
.vault-invitations__list {
  border-radius: var(--g-r-card);
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.vault-invitations__row {
  background: transparent;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
  padding: var(--g-s-3) var(--g-s-4);
  border-radius: var(--g-r-card);
}
.vault-invitations__text {
  display: flex;
  flex: 1 1 220px;
  flex-direction: column;
  min-width: 0;
}
</style>
