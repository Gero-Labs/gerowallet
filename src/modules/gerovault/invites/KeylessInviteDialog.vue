<template>
  <!-- One height from review to joined to verified: the dialog never jumps or moves its buttons. -->
  <BaseDialog :is-open="isOpen" size="md" :min-height="520" :persistent="busy" :title="$t('gerovault.invite.review.title')" @close="emit('close')">
    <div class="keyless-invite" data-test="keyless-invite">
      <header class="keyless-invite__hero">
        <span class="t-label">{{ $t('gerovault.keyless.review.from', { name: inviter }) }}</span>
        <h2 class="t-title">{{ $t(`gerovault.keyless.review.${role}Title`, { vault: vaultName }) }}</h2>
        <p class="t-body-sm gvc-muted">{{ $t('gerovault.keyless.review.terms', { owners: invite.vault.owners, threshold: invite.vault.threshold, name: inviter }) }}</p>
      </header>

      <!-- Before joining: what this device will and will not do, in plain words. -->
      <template v-if="invite.state === 'open'">
        <section class="glass-tier keyless-invite__means" :aria-label="$t('gerovault.keyless.review.will')">
          <span class="t-label">{{ $t('gerovault.keyless.review.will') }}</span>
          <p v-for="line in willLines" :key="line" class="keyless-invite__line keyless-invite__line--yes t-body-sm">
            <v-icon size="small" aria-hidden="true">mdi-check</v-icon><span>{{ line }}</span>
          </p>
          <span class="t-label">{{ $t('gerovault.keyless.review.wont') }}</span>
          <p v-for="line in wontLines" :key="line" class="keyless-invite__line t-body-sm gvc-muted">
            <v-icon size="small" aria-hidden="true">mdi-close</v-icon><span>{{ line }}</span>
          </p>
        </section>
        <p class="t-body-sm gvc-muted">
          <strong>{{ $t('gerovault.keyless.review.noKey') }}</strong>
          {{ $t(`gerovault.keyless.review.${role}Enforced`) }}
        </p>
        <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert">{{ $t(inviteProblemKey(problem)) }}</GNote>
        <p v-if="walletId === null" class="t-caption gvc-muted" data-test="keyless-no-wallet">{{ $t('gerovault.keyless.review.noWallet') }}</p>
        <div class="keyless-invite__actions">
          <GButton tier="secondary" :disabled="busy" data-test="keyless-decline" @click="decline()">{{ $t('gerovault.keyless.review.decline') }}</GButton>
          <GButton tier="primary" :loading="busy" :disabled="walletId === null" data-test="keyless-join" @click="join()">{{ $t(`gerovault.keyless.review.${role}Join`) }}</GButton>
        </div>
      </template>

      <!-- Joined: where it stands, and the number once the vault is here. -->
      <template v-else-if="invite.keylessJoin && (invite.state === 'accepted' || invite.state === 'completed')">
        <GNote :icon="statusIcon" role="status" data-test="keyless-status">{{ $t(`gerovault.keyless.join.${invite.keylessJoin.status}`, { name: inviter }) }}</GNote>
        <template v-if="invite.keylessJoin.status === 'done' && invite.keylessJoin.vaultId">
          <section v-if="number" class="keyless-invite__number" :aria-label="$t('gerovault.keyless.number.title', { name: inviter })">
            <span class="t-label">{{ $t('gerovault.keyless.number.title', { name: inviter }) }}</span>
            <template v-if="!number.verified">
              <p class="t-body-sm gvc-muted">{{ $t('gerovault.keyless.number.lead', { name: inviter }) }}</p>
              <p class="keyless-invite__digits g-mono" data-test="keyless-number">{{ number.groups.join(' ') }}</p>
              <div class="keyless-invite__actions">
                <GButton tier="secondary" :disabled="busy" @click="emit('close')">{{ $t('gerovault.invite.review.later') }}</GButton>
                <GButton tier="primary" :loading="busy" data-test="keyless-number-matches" @click="confirm()">{{ $t('gerovault.keyless.number.matches') }}</GButton>
              </div>
            </template>
            <GNote v-else icon="mdi-check-circle-outline" role="status" data-test="keyless-verified">{{ $t('gerovault.keyless.number.verified', { name: inviter }) }}</GNote>
          </section>
          <div v-else class="g-skeleton keyless-invite__skeleton" role="status" :aria-label="$t('common.loading')"></div>
        </template>
        <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert">{{ $t(inviteProblemKey(problem)) }}</GNote>
        <div v-if="!(invite.keylessJoin.status === 'done' && number && !number.verified)" class="keyless-invite__actions keyless-invite__actions--end">
          <GButton tier="primary" data-test="keyless-close" @click="emit('close')">{{ $t('common.done') }}</GButton>
        </div>
      </template>

      <template v-else>
        <GNote icon="mdi-information-outline" role="status" data-test="keyless-ended">{{ $t(invite.revokedByInviter ? 'gerovault.keyless.review.cancelled' : 'gerovault.keyless.review.ended', { name: inviter }) }}</GNote>
        <div class="keyless-invite__actions keyless-invite__actions--end">
          <GButton tier="primary" data-test="keyless-close" @click="emit('close')">{{ $t('common.done') }}</GButton>
        </div>
      </template>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { displayLabel } from '@/shared/gerovault';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { InviteClient, ReceivedView } from './inviteClient';
import { inviteErrorCode } from './inviteClient';
import { inviteProblemKey } from './messages';

/**
 * A viewer's or proposer's invitation on the invitee's device (GV-153, approved canvas "Invitation
 * review"): who asks, which vault, what this device will and will not do, and that joining creates
 * no vault key and signs nothing. After joining it says where the setup stands; once the vault is
 * on this device, the 40-digit number is read with the inviter before the device follows it.
 */
const props = defineProps<{
  isOpen: boolean;
  invite: ReceivedView;
  /** The wallet that keeps the vault (any wallet of its network: no key is needed). */
  walletId: number | null;
  client: Pick<InviteClient, 'joinKeyless' | 'decline' | 'keylessNumber' | 'confirmKeylessNumber'>;
}>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'changed', view: ReceivedView): void }>();
const { t } = useTranslation();

const role = computed(() => props.invite.role ?? props.invite.keylessJoin?.role ?? 'viewer');
const inviter = computed(() => displayLabel(props.invite.inviter.label));
const vaultName = computed(() => displayLabel(props.invite.vault.name));
const willLines = computed(() => (role.value === 'viewer'
  ? [t('gerovault.keyless.review.viewerWill1')]
  : [t('gerovault.keyless.review.proposerWill1'), t('gerovault.keyless.review.proposerWill2')]));
const wontLines = computed(() => [t('gerovault.keyless.review.wont1'), t(`gerovault.keyless.review.${role.value}Wont2`)]);
const statusIcon = computed(() => (props.invite.keylessJoin?.status === 'leftOut' ? 'mdi-account-remove-outline' : props.invite.keylessJoin?.status === 'done' ? 'mdi-check-circle-outline' : 'mdi-timer-sand'));

const busy = ref(false);
const problem = ref<string | null>(null);
const number = ref<{ groups: readonly string[]; verified: boolean } | null>(null);

async function run(work: () => Promise<void>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = null;
  try {
    await work();
  } catch (error) {
    problem.value = inviteErrorCode(error);
  } finally {
    busy.value = false;
  }
}

const join = () => run(async () => {
  if (props.walletId === null) return;
  emit('changed', await props.client.joinKeyless({ ref: props.invite.ref, walletId: props.walletId }));
});
const decline = () => run(async () => {
  emit('changed', await props.client.decline(props.invite.ref));
  emit('close');
});

async function loadNumber(): Promise<void> {
  const k = props.invite.keylessJoin;
  if (k?.status !== 'done' || !k.vaultId) return;
  try {
    const answer = await props.client.keylessNumber(k.walletId, k.vaultId);
    number.value = { groups: answer.groups, verified: answer.verified };
  } catch (error) {
    problem.value = inviteErrorCode(error);
  }
}

const confirm = () => run(async () => {
  const k = props.invite.keylessJoin;
  if (!k?.vaultId) return;
  const { verified } = await props.client.confirmKeylessNumber(k.walletId, k.vaultId);
  if (number.value) number.value = { ...number.value, verified };
  // The list behind the dialog stops asking for the number.
  emit('changed', { ...props.invite, keylessJoin: { ...k, verified } });
});

onMounted(() => { void loadNumber(); });
// Another invitation in the same dialog (the host also keys it by ref): nothing of the last one stays.
watch(() => [props.invite.ref, props.invite.keylessJoin?.vaultId, props.invite.keylessJoin?.status], () => {
  number.value = null;
  problem.value = null;
  void loadNumber();
});
</script>

<style scoped>
.keyless-invite {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.keyless-invite p,
.keyless-invite h2 {
  margin: 0;
}
.keyless-invite__hero,
.keyless-invite__number {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}
.keyless-invite__means {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-3);
  border-radius: var(--g-r-card);
}
.keyless-invite__line {
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: start;
  gap: var(--g-s-2);
}
.keyless-invite__line--yes .v-icon {
  color: var(--g-success);
}
.keyless-invite__digits {
  padding: var(--g-s-2) var(--g-s-3);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  background: var(--g-raised); /* A control-like box: solid for legibility of the digits (glass rule). */
  letter-spacing: 0.04em;
  overflow-wrap: anywhere;
}
.keyless-invite__skeleton {
  height: 96px;
  border-radius: var(--g-r-card);
}
.keyless-invite__actions {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-2);
  margin-top: auto;
}
.keyless-invite__actions--end {
  justify-content: flex-end;
}
.keyless-invite {
  min-height: 100%;
}
</style>
