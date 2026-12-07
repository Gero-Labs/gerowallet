<template>
  <!-- Hidden while the backup runs: two glass sheets stacked show through each other. -->
  <BaseDialog :is-open="isOpen && !backupOpen" size="md" :min-height="0" :persistent="busy" :title="$t('gerovault.invite.review.title')" @close="emit('close')">
    <!-- Every state has its chip, so the header (and the dialog) keeps one height from open to joined. -->
    <template #meta>
      <span class="gvc-chip t-caption" :class="stateChip.tone" data-test="invite-state-chip">{{ stateChip.text }}</span>
    </template>
    <div class="invite-review" data-test="invite-review">
      <!-- What this is: who asks, which vault, on what terms. One focus, the vault's name. -->
      <header class="invite-review__hero">
        <div class="invite-review__who">
          <span class="invite-review__avatar t-label" aria-hidden="true">{{ initial }}</span>
          <div class="invite-review__col">
            <span class="t-body-sm">{{ $t('gerovault.invite.review.invitedBy', { name: inviter }) }}</span>
            <!-- Labels and handles are the inviter's own words: never a check. -->
            <span class="t-caption" :class="invite.known ? 'gvc-muted' : 'invite-review__stranger'">
              <v-icon v-if="!invite.known" size="x-small" aria-hidden="true">mdi-account-question-outline</v-icon>
              {{ invite.known ? $t('gerovault.invite.review.known') : $t('gerovault.invite.review.unknown') }}<template v-if="invite.inviter.handle"> · {{ $t('gerovault.invite.review.handle', { handle: invite.inviter.handle }) }}</template>
            </span>
          </div>
        </div>
        <h2 class="t-title invite-review__vault">{{ vaultName }}</h2>
        <p class="t-body-sm gvc-muted invite-review__terms">
          {{ $t('gerovault.invite.review.summary', { threshold: invite.vault.threshold, owners: invite.vault.owners, network: invite.network }) }}
          <span aria-hidden="true">·</span>
          {{ $t('gerovault.invite.review.with', { names: people }) }}
        </p>
      </header>

      <!-- Joined: one step left, the number on a call. -->
      <template v-if="invite.state === 'accepted' && invite.join">
        <div class="invite-review__done glass-tier" role="status" data-test="invite-joined">
          <v-icon size="small" aria-hidden="true">mdi-check-circle-outline</v-icon>
          <span class="t-body-sm">
            <strong>{{ $t('gerovault.invite.review.joinedTitle', { vault: vaultName }) }}</strong>
            {{ $t('gerovault.invite.review.joinedText', { name: inviter }) }}
          </span>
        </div>
        <div class="invite-review__actions">
          <GButton tier="secondary" data-test="invite-later" @click="emit('close')">{{ $t('gerovault.invite.review.later') }}</GButton>
          <GButton tier="primary" data-test="invite-verify" @click="emit('verify', invite)">{{ $t('gerovault.invite.review.verifyWith', { name: inviter }) }}</GButton>
        </div>
      </template>

      <!-- Answered, expired or revoked: say which, by whom and when. -->
      <template v-else-if="invite.state !== 'open'">
        <GNote icon="mdi-information-outline" role="status" data-test="invite-ended">
          {{ endedText }}
        </GNote>
        <!-- From an address this device blocked (a link or QR opened anyway): Unblock, never Join. -->
        <div v-if="invite.state === 'blocked' && invite.inviterBlocked" class="invite-review__unblock">
          <GButton tier="secondary" compact :disabled="busy" :loading="busy" data-test="invite-unblock" @click="unblock()">
            {{ $t('gerovault.invitations.blocked.unblock') }}
          </GButton>
        </div>
      </template>

      <template v-else>
        <!-- From a device a co-owner uses in a vault held here (GV-110): decided on this device, never a claim. -->
        <GNote v-if="invite.successorOf?.length" icon="mdi-swap-horizontal" role="status" data-test="invite-successor">
          {{ $t('gerovault.changeOwners.invite.successor', { owner: successorOwner, vault: successorVault }) }}
        </GNote>
        <!-- What joining costs and means, before anything else is asked (UX rule 1). -->
        <section class="invite-review__means" :aria-label="$t('gerovault.invite.review.meansTitle')">
          <h3 class="t-label invite-review__means-title">{{ $t('gerovault.invite.review.meansTitle') }}</h3>
          <ul class="invite-review__cost">
            <li>
              <v-icon size="small" aria-hidden="true">mdi-wallet-outline</v-icon>
              <span><strong>{{ $t('gerovault.invite.review.costFunds') }}</strong> {{ $t('gerovault.invite.review.costFundsText') }}</span>
            </li>
            <li>
              <v-icon size="small" aria-hidden="true">mdi-phone-outline</v-icon>
              <span><strong>{{ $t('gerovault.invite.review.costTime') }}</strong> {{ $t('gerovault.invite.review.costTimeText', { name: inviter }) }}</span>
            </li>
            <li>
              <v-icon size="small" aria-hidden="true">mdi-account-multiple-check-outline</v-icon>
              <span><strong>{{ $t('gerovault.invite.review.costLater') }}</strong> {{ invite.vault.threshold === invite.vault.owners ? $t('gerovault.invite.review.costLaterAllText') : $t('gerovault.invite.review.costLaterText', { threshold: invite.vault.threshold, owners: invite.vault.owners }) }}</span>
            </li>
            <li v-if="invite.vault.threshold === invite.vault.owners" class="invite-review__risk" data-test="invite-all-owners">
              <v-icon size="small" aria-hidden="true">mdi-alert-outline</v-icon>
              <span>{{ $t('gerovault.invite.review.lockout') }}</span>
            </li>
          </ul>
        </section>

        <!-- Never a dead end: no wallet here for this network, or another wallet answers. -->
        <GNote v-if="!answering && invite.wallets.length === 0" icon="mdi-wallet-plus-outline" role="status" data-test="invite-no-wallet">
          {{ $t('gerovault.invite.review.noWallet', { network: invite.network }) }}
        </GNote>
        <GNote v-else-if="!answering" icon="mdi-swap-horizontal" role="status" data-test="invite-switch-wallet">
          {{ $t('gerovault.invite.review.switchWallet', { names: invite.wallets.map(w => w.name).join(', ') }) }}
        </GNote>
        <!-- Known before anything is asked: this wallet, or another one on this device, already holds a place in this vault. -->
        <GNote v-else-if="deviceClosed && !answering.joined" icon="mdi-lock-outline" role="status" data-test="invite-device-closed">
          {{ $t('gerovault.create.unavailable.device') }}
        </GNote>
        <!-- The limited release's vault count (GV-37): joining makes this device part of one more vault. -->
        <GNote v-else-if="stageRefusal && !answering.joined" icon="mdi-lock-outline" role="status" data-test="invite-stage-full">
          {{ $t(stageRefusal) }}
        </GNote>
        <GNote v-else-if="answering.joined" tone="error" icon="mdi-alert-circle-outline" role="status" data-test="invite-already-joined">
          {{ $t(inviteProblemKey(answering.joined === 'device' ? 'DEVICE_ALREADY_JOINED' : 'ALREADY_JOINED')) }}
        </GNote>
        <template v-else>
          <div v-if="!answering.backedUp" class="invite-review__backup glass-tier" role="status" data-test="invite-backup-gate">
            <v-icon size="small" aria-hidden="true">mdi-shield-alert-outline</v-icon>
            <span class="t-body-sm invite-review__backup-text">{{ $t('gerovault.invite.review.backupFirst') }}</span>
            <GButton compact tier="secondary" data-test="invite-backup-now" @click="backupOpen = true">{{ $t('gerovault.invite.review.backupNow') }}</GButton>
          </div>
          <v-text-field
            v-if="keySource === 'password'"
            v-model="password"
            type="password"
            autocomplete="current-password"
            :label="$t('wallet.spendingPassword')"
            density="compact"
            variant="outlined"
            hide-details="auto"
            :disabled="busy || !answering.backedUp"
            data-test="invite-password"
            @keyup.enter="join()"
          />
        </template>

        <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="invite-review-problem">{{ $t(inviteProblemKey(problem)) }}</GNote>

        <!-- The foot: Details and the answer, pinned to the bottom whatever appears above. -->
        <div class="invite-review__foot">
        <div class="invite-review__details-bar">
          <DetailsToggle v-model="detailsOn" :peeking="peeking" />
        </div>
        <dl v-if="detailsVisible" class="gvc-facts t-caption" data-test="invite-review-details">
          <dt>{{ $t('gerovault.invite.review.answering') }}</dt>
          <dd>{{ answering ? answering.name + (answering.addressed ? ` ${$t('gerovault.invite.review.addressedHere')}` : '') : '' }}</dd>
          <template v-if="preview">
            <dt>{{ $t('gerovault.create.own.index') }}</dt>
            <dd class="g-mono">{{ preview.index }}</dd>
            <dt>{{ $t('gerovault.create.own.paymentPath') }}</dt>
            <dd class="g-mono">{{ preview.payment }}</dd>
            <dt>{{ $t('gerovault.create.own.stakePath') }}</dt>
            <dd class="g-mono">{{ preview.stake }}</dd>
          </template>
          <dt>{{ $t('gerovault.invite.review.sent') }}</dt>
          <dd>{{ $t('gerovault.invite.review.sentText') }}</dd>
          <dt>{{ $t('gerovault.invite.review.inviterKey') }}</dt>
          <dd class="g-mono">{{ invite.inviter.payment }}</dd>
        </dl>
        <div class="invite-review__actions">
          <span class="invite-review__secondary">
            <GButton tier="tertiary" :disabled="busy" data-test="invite-decline" @click="decline()">{{ $t('gerovault.invite.review.decline') }}</GButton>
            <GButton v-if="!invite.known && invite.source === 'mailbox'" tier="tertiary" :disabled="busy" data-test="invite-block" @click="block()">{{ $t('gerovault.invite.review.block') }}</GButton>
          </span>
          <GButton tier="primary" :disabled="!canJoin" :loading="busy" data-test="invite-join" @click="join()">
            {{ $t((keySource && JOIN_KEYS[keySource]) || 'gerovault.invite.review.join') }}
          </GButton>
        </div>
        </div>
      </template>
    </div>
  </BaseDialog>
  <BackupWalletDialog v-if="isOpen && backupOpen" :is-open="backupOpen" @close="afterBackup()" />
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import DetailsToggle from '@/shared/components/DetailsToggle.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import BackupWalletDialog from '@/modules/navigation/dialogs/BackupWalletDialog.vue';
import { useDetailsLayer } from '@/shared/composables/useDetailsLayer';
import { useTranslation } from '@/shared/composables/useTranslation';
import { ROLE, displayLabel, formatVaultKeyPath } from '@/shared/gerovault';
import { allocateOwnIndex } from '@/modules/gerovault/create/createVault';
import type { KeySource } from '@/modules/gerovault/create/eligibility';
import type { VaultStore } from '@/modules/gerovault/contracts';
import { stageVaultRoom, vaultCountRefusal, type StageRoom, type VaultCountCheck } from '@/modules/gerovault/release/stageVaultCount';
import { InviteClientError, inviteErrorCode, type InviteAuth, type InviteClient, type ReceivedView } from './inviteClient';
import { timeLeft, type RelativeTime } from './inviteTime';
import { inviteProblemKey } from './messages';

/**
 * The cosigner's review of an invitation (canvas "Invitation review (extension)"), opened from the
 * bell, the Vaults overview or a pasted link. The cost first, the keys and index under Details,
 * the backup gate (a wallet whose recovery phrase is not backed up backs it up and comes back), one
 * approval to join, Decline (sends nothing about the wallet), and the joined state with "Verify
 * with <name>". Every answer is the background's; this sheet only lays it out.
 */
const props = defineProps<{
  isOpen: boolean;
  invite: ReceivedView;
  /** The logged wallet: the one that answers when the invitation names it or came by link. */
  loggedWalletId: number | null;
  keySource: KeySource | null;
  /**
   * A hardware wallet whose device type is not open to new vault keys yet (its flag is off): it
   * cannot accept. Everything after an accept (storing the vault, verifying) stays open.
   */
  deviceClosed?: boolean;
  client: Pick<InviteClient, 'accept' | 'decline' | 'block' | 'getInvite' | 'holds'> & Partial<Pick<InviteClient, 'unblock'>>;
  /** The credential of the accept from what was typed (`passKeyAuth` for a PassKey wallet). */
  auth: (password: string) => Promise<InviteAuth>;
  store: Pick<VaultStore, 'indexes'>;
  /** The release stage's vault count on this device (`stageVaultCount.ts`); a test hands in its own. */
  vaultRoom?: StageRoom;
}>();

const emit = defineEmits<{ (e: 'close'): void; (e: 'changed', view: ReceivedView): void; (e: 'verify', view: ReceivedView): void }>();
const { t } = useTranslation();
const JOIN_KEYS: Readonly<Partial<Record<KeySource, string>>> = {
  passkey: 'gerovault.invite.review.joinPassKey',
  ledger: 'gerovault.ledger.join',
  keystone: 'gerovault.keystone.join',
  trezor: 'gerovault.trezor.join',
};
const { enabled: detailsOn, peeking, visible: detailsVisible } = useDetailsLayer('gerovault.invite');

const now = ref(Date.now());
const rel = (time: RelativeTime) => t(time.key, { n: time.n });
const inviter = computed(() => displayLabel(props.invite.inviter.label));
const vaultName = computed(() => displayLabel(props.invite.vault.name));
// The vault this invitation may succeed (GV-110), and the co-owner whose device sent it, as named here.
const successorVault = computed(() => (props.invite.successorOf ?? []).map(v => (v.name ? displayLabel(v.name) : t('gerovault.vault.title'))).join(', '));
const successorOwner = computed(() => {
  const label = props.invite.successorOf?.[0]?.ownerLabel;
  return label ? displayLabel(label) : inviter.value;
});
const initial = computed(() => [...props.invite.inviter.label][0]?.toUpperCase() ?? '?');
/** The other owners, by their own labels; the line says "you and …". */
const people = computed(() => [props.invite.inviter.label, ...props.invite.participants.map(p => p.label)].map(displayLabel).join(', '));
const answering = computed(() => props.invite.wallets.find(w => w.walletId === props.loggedWalletId) ?? null);

const password = ref('');
const busy = ref(false);
const problem = ref<string | null>(null);
const backupOpen = ref(false);

// Read as the dialog opens to say so before anything is typed; Join stays closed until it is read.
// The decision is the worker's: it counts again as it joins, in the same step that takes the place,
// so two windows cannot both take the last one (`STAGE_FULL` comes back from `accept` then). An
// invitation that may succeed a vault (`successorOf`) frees no place: that is a hint, not proof.
const stageRoom = ref<VaultCountCheck | null>(null);
const stageAnswer = ref<string | null>(null);
void (props.vaultRoom ?? stageVaultRoom)(props.invite.network, {}).then(room => { stageRoom.value = room; });
const stageRefusal = computed(() => stageAnswer.value ?? (stageRoom.value ? vaultCountRefusal(stageRoom.value) : null));
const STAGE_CODES: Readonly<Record<string, string>> = { STAGE_FULL: 'gerovault.release.countFull', COUNT_UNKNOWN: 'gerovault.release.countUnknown' };

const canJoin = computed(() => !busy.value && !props.deviceClosed && stageRoom.value?.ok === true && !stageAnswer.value && !!answering.value?.backedUp && !answering.value.joined && props.keySource !== null && (props.keySource !== 'password' || password.value !== ''));

/** The header chip: time left while open, else the invitation's state. */
const stateChip = computed(() => {
  const state = props.invite.state;
  if (state === 'open') return { text: t('gerovault.invite.review.expires', { when: rel(timeLeft(props.invite.expiresAt, now.value)) }), tone: 'gvc-chip--wait' };
  if (state === 'accepted' || state === 'completed' || state === 'answeredElsewhere') return { text: t('gerovault.invite.status.accepted'), tone: 'gvc-chip--ok' };
  if (state === 'expired') return { text: t('gerovault.invite.status.expired'), tone: '' };
  if (state === 'revoked' || state === 'cancelled') return { text: t('gerovault.invite.status.revoked'), tone: '' };
  return { text: t('gerovault.invite.status.declined'), tone: '' };
});

const endedText = computed(() => {
  const i = props.invite;
  const when = i.endedAt ? new Date(i.endedAt).toLocaleDateString() : '';
  switch (i.state) {
    case 'expired': return t('gerovault.invite.review.ended.expired', { name: inviter.value });
    case 'revoked': return i.revokedByInviter ? t('gerovault.invite.review.ended.revokedBy', { name: inviter.value, when }) : t('gerovault.invite.review.ended.unavailable');
    case 'declined': return t('gerovault.invite.review.ended.declined');
    case 'answeredElsewhere': return t('gerovault.invite.review.ended.elsewhere');
    case 'blocked': return t(i.inviterBlocked === false || i.inviterBlocked === undefined ? 'gerovault.invite.review.ended.unblocked' : 'gerovault.invite.review.ended.blocked');
    case 'cancelled': return t('gerovault.invite.review.ended.cancelled', { name: inviter.value });
    default: return t('gerovault.invite.review.ended.done');
  }
});

// The index this wallet would take, for the Details layer. The background allocates again on Join.
const preview = ref<{ index: number; payment: string; stake: string } | null>(null);
watch([detailsVisible, answering], async ([visible, wallet]) => {
  if (!visible || !wallet || preview.value) return;
  try {
    const [records, holds] = await Promise.all([props.store.indexes(wallet.walletId), props.client.holds(wallet.walletId)]);
    const allocation = allocateOwnIndex(records, holds);
    if (allocation.ok) preview.value = { index: allocation.index, payment: formatVaultKeyPath(ROLE.PAYMENT, allocation.index), stake: formatVaultKeyPath(ROLE.STAKE, allocation.index) };
  } catch {
    preview.value = null;
  }
}, { immediate: true });

async function run(action: () => Promise<ReceivedView>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = null;
  try {
    emit('changed', await action());
  } catch (error) {
    problem.value = inviteErrorCode(error);
    // The invitation may have ended meanwhile: show its state as the background has it now.
    const fresh = await props.client.getInvite(props.invite.ref).catch(() => null);
    if (fresh && fresh.state !== props.invite.state) emit('changed', fresh);
  } finally {
    busy.value = false;
  }
}

async function join(): Promise<void> {
  const wallet = answering.value;
  if (!canJoin.value || !wallet) return;
  const typed = password.value;
  password.value = '';
  await run(async () => props.client.accept({ ref: props.invite.ref, walletId: wallet.walletId }, await props.auth(typed)));
  // The worker's count refused: said where the stage is said, not as an error.
  const stageKey = problem.value ? STAGE_CODES[problem.value] : undefined;
  if (stageKey) {
    stageAnswer.value = stageKey;
    problem.value = null;
  }
}

const decline = () => run(() => props.client.decline(props.invite.ref));
const block = () => run(() => props.client.block(props.invite.ref));
/** Lifts the block of the inviter's address; the sheet then says how to get the invitation again. */
const unblock = () => run(async () => {
  const answer = await props.client.unblock?.(props.invite.network, props.invite.inviter.credential);
  if (answer && answer.pending > 0) throw new InviteClientError('NETWORK');
  return props.client.getInvite(props.invite.ref);
});

/** Back from the backup: read the invitation again, which re-reads the wallet's backup flag. */
async function afterBackup(): Promise<void> {
  backupOpen.value = false;
  const fresh = await props.client.getInvite(props.invite.ref).catch(() => null);
  if (fresh) emit('changed', fresh);
}
</script>

<style scoped>
.invite-review {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  /* Open with a backup to do is the tallest state: the others take its height, so nothing jumps. */
  min-height: 600px;
  padding-top: var(--g-s-2);
}
.invite-review__foot {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  margin-top: auto;
}
.invite-review > .invite-review__actions {
  margin-top: auto; /* the joined state's answer, at the same foot */
}
/* One focus: the vault's name, with who asks above it and the terms under it. */
.invite-review__hero {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.invite-review__who {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
}
.invite-review__avatar {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
  color: var(--g-text-2);
}
.invite-review__col {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.invite-review__stranger {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  color: var(--g-warning);
}
.invite-review__vault {
  margin: var(--g-s-2) 0 0;
  overflow-wrap: anywhere;
}
.invite-review__terms {
  margin: 0;
}
.invite-review__means {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.invite-review__means-title {
  margin: 0;
  color: var(--g-text-3);
}
.invite-review__cost {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  margin: 0;
  padding: 0;
  list-style: none;
  color: var(--g-text-2);
}
.invite-review__cost li {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-3);
}
.invite-review__cost .v-icon {
  flex: 0 0 auto;
  margin-top: 2px;
  color: var(--g-text-3);
}
.invite-review__cost strong {
  color: var(--g-text-1);
}
.invite-review__risk,
.invite-review__risk .v-icon {
  color: var(--g-warning);
}
.invite-review__unblock {
  display: flex;
  justify-content: flex-start;
}
.invite-review__backup {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
  padding: var(--g-s-3);
  border-radius: var(--g-r-card);
}
.invite-review__backup > .v-icon {
  flex: 0 0 auto;
  color: var(--g-warning);
}
.invite-review__backup-text {
  flex: 1 1 200px;
  min-width: 0;
  color: var(--g-text-1);
}
.invite-review__done {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-3);
  padding: var(--g-s-3);
  border-radius: var(--g-r-card);
  color: var(--g-text-2);
}
.invite-review__done > .v-icon {
  flex: 0 0 auto;
  margin-top: 2px;
  color: var(--g-success);
}
.invite-review__done strong {
  color: var(--g-text-1);
}
.invite-review__details-bar {
  display: flex;
  justify-content: flex-end;
}
.invite-review__actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
.invite-review__secondary {
  display: inline-flex;
  gap: var(--g-s-1);
}
</style>
