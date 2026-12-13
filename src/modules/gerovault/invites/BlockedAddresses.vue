<template>
  <div class="blocked-addresses" data-test="blocked-addresses">
    <div class="blocked-addresses__head">
      <h4 class="t-body blocked-addresses__title">{{ $t('gerovault.invitations.blocked.title') }}</h4>
      <p class="t-caption gvc-muted">{{ $t('gerovault.invitations.blocked.hint') }}</p>
    </div>

    <!-- One bounded area: a long list scrolls inside it, the page and the form below never move. -->
    <ul v-if="rows.length" class="blocked-addresses__list" data-test="blocked-list">
      <li v-for="row in rows" :key="row.key" class="glass-tier blocked-addresses__row" :data-test="`blocked-row-${row.entry.stakeCredential}`">
        <div class="blocked-addresses__who">
          <span v-if="row.name" class="t-body-sm blocked-addresses__name">{{ displayLabel(row.name) }}</span>
          <span class="t-caption gvc-muted g-mono">{{ row.address }}</span>
        </div>
        <span class="t-caption gvc-muted blocked-addresses__when">{{ new Date(row.blockedAt).toLocaleDateString() }}</span>
        <GButton tier="tertiary" compact :disabled="busy !== null" :loading="busy === row.key" :data-test="`blocked-unblock-${row.entry.stakeCredential}`" @click="unblock(row)">
          {{ $t('gerovault.invitations.blocked.unblock') }}
        </GButton>
      </li>
    </ul>
    <p v-else class="t-caption gvc-muted blocked-addresses__empty" data-test="blocked-empty">{{ $t(loaded ? 'gerovault.invitations.blocked.empty' : 'common.loading') }}</p>

    <form class="blocked-addresses__form" @submit.prevent="block()">
      <v-text-field
        v-model="entry"
        :label="$t('gerovault.invitations.blocked.entryLabel')"
        density="compact"
        variant="outlined"
        hide-details
        spellcheck="false"
        :disabled="busy !== null || walletId === null"
        data-test="blocked-entry"
      />
      <GButton tier="secondary" type="submit" :disabled="!entry.trim() || busy !== null || walletId === null" :loading="busy === 'block'" data-test="blocked-block">
        {{ $t('gerovault.invitations.blocked.block') }}
      </GButton>
    </form>
    <!-- The line is always there, so a problem or a note never pushes anything down. -->
    <p class="t-caption blocked-addresses__note" :class="{ 'blocked-addresses__note--problem': problem !== null }" role="status" data-test="blocked-note">
      {{ problem ? $t(problem) : note ? $t(note) : '' }}
    </p>
  </div>
</template>

<script setup lang="ts">
/**
 * "Blocked addresses" of the vault invitations settings: the addresses this device refuses invitations
 * from, with Unblock on each, and a field to block one by hand ("Name, $handle or address"). The list
 * lives in the background's private store; this component only shows it and asks.
 */
import { computed, onMounted, ref, shallowRef } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { displayLabel } from '@/shared/gerovault';
import { blockedRows, type BlockedRow } from './blockedDisplay';
import { inviteClient, inviteErrorCode, type BlockedInviter, type InviteClient } from './inviteClient';
import { RESOLVE_PROBLEM_KEYS, inviteProblemKey } from './messages';

const props = withDefaults(defineProps<{
  /** The open wallet: its network is the one an address typed here is read on. Null: nothing can be added. */
  walletId: number | null;
  client?: Pick<InviteClient, 'listBlocked' | 'blockAddress' | 'unblock'>;
}>(), { client: () => inviteClient });

const list = shallowRef<readonly BlockedInviter[]>([]);
const loaded = ref(false);
const rows = computed<BlockedRow[]>(() => blockedRows(list.value));
const entry = ref('');
const busy = ref<string | null>(null);
const problem = ref<string | null>(null);
const note = ref<string | null>(null);

async function load(): Promise<void> {
  try {
    list.value = await props.client.listBlocked();
  } catch {
    // An older background: the list reads as empty, and blocking says why it failed.
    list.value = [];
  }
  loaded.value = true;
}

async function block(): Promise<void> {
  const text = entry.value.trim();
  if (!text || busy.value !== null || props.walletId === null) return;
  busy.value = 'block';
  problem.value = null;
  note.value = null;
  try {
    const answer = await props.client.blockAddress(props.walletId, text);
    if (answer.ok === false) {
      problem.value = RESOLVE_PROBLEM_KEYS[answer.problem] ?? 'gerovault.invitations.blocked.failed';
      return;
    }
    list.value = answer.blocked;
    entry.value = '';
    note.value = 'gerovault.invitations.blocked.done';
  } catch (error) {
    problem.value = inviteProblemKey(inviteErrorCode(error));
  } finally {
    busy.value = null;
  }
}

async function unblock(row: BlockedRow): Promise<void> {
  if (busy.value !== null) return;
  busy.value = row.key;
  problem.value = null;
  note.value = null;
  try {
    const answer = await props.client.unblock(row.entry.network, row.entry.stakeCredential);
    list.value = answer.blocked;
    // gero-sync could not lift a block now: the address stays listed, and Unblock tries again.
    if (answer.pending > 0) problem.value = 'gerovault.invitations.blocked.unblockPending';
    else note.value = 'gerovault.invitations.blocked.unblocked';
  } catch (error) {
    problem.value = inviteProblemKey(inviteErrorCode(error));
  } finally {
    busy.value = null;
  }
}

onMounted(load);
defineExpose({ load });
</script>

<style scoped>
.blocked-addresses {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding-top: var(--g-s-3);
  border-top: 1px solid var(--g-hairline-1);
}
.blocked-addresses p,
.blocked-addresses__title {
  margin: 0;
}
.blocked-addresses__title {
  font-weight: 600;
  color: var(--g-text-1);
}
.blocked-addresses__list {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  /* About four rows; more scroll here, and only here. */
  max-height: 232px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}
.blocked-addresses__row {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  padding: var(--g-s-2) var(--g-s-3);
  border-radius: var(--g-r-control);
}
.blocked-addresses__who {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
}
.blocked-addresses__name,
.blocked-addresses__who .g-mono {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.blocked-addresses__name {
  color: var(--g-text-1);
}
.blocked-addresses__when {
  flex: 0 0 auto;
}
.blocked-addresses__form {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}
.blocked-addresses__form :deep(.v-input) {
  flex: 1 1 auto;
  min-width: 0;
}
.blocked-addresses__note {
  min-height: 1.4em;
  color: var(--g-text-2);
}
.blocked-addresses__note--problem {
  color: var(--g-error);
}
</style>
