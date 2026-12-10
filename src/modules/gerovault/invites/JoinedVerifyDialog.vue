<template>
  <BaseDialog :is-open="isOpen" size="md" :min-height="0" :persistent="busy" :title="$t(title, { name: inviter, vault: vaultName })" @close="emit('close')">
    <!-- One size for every state (link, wait, unlock, pick an owner, read in turns, done), and the main action always at the foot. -->
    <div class="joined-verify" data-test="joined-verify">
      <!-- Three or more owners: the manifest arrived, and this device needs one approval to be linked. -->
      <template v-if="mode === 'admit'">
        <p class="t-body-sm gvc-muted">{{ $t('gerovault.keyless.admit.twoOwners', { name: inviter, vault: vaultName }) }}</p>
        <section class="glass-tier joined-verify__admit" data-test="joined-admit">
          <span class="t-label">{{ $t('gerovault.keyless.admit.title') }}</span>
          <p class="t-body-sm gvc-muted">{{ $t('gerovault.keyless.admit.lead', { threshold: invite.vault.threshold }) }}</p>
          <v-checkbox
            v-for="p in proposers"
            :key="p.deviceId"
            v-model="admit"
            :value="p.deviceId"
            :label="$t('gerovault.keyless.admit.one', { name: displayLabel(p.label) })"
            density="compact"
            hide-details
            :disabled="busy"
            :data-test="`joined-admit-${p.deviceId}`"
          />
        </section>
        <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="joined-verify-problem">{{ $t(problem) }}</GNote>
        <div class="joined-verify__actions">
          <GButton tier="primary" :loading="busy" data-test="joined-admit-send" @click="sendAdmissions()">
            {{ $t('gerovault.keyless.admit.send') }}
          </GButton>
        </div>
      </template>

      <template v-else-if="mode === 'approve'">
        <p class="t-body-sm gvc-muted">{{ $t('gerovault.invite.link.text', { name: inviter, vault: vaultName }) }}</p>
        <!-- Proposers asking to join (GV-153): admitted only when this owner ticks them; none by default. -->
        <section v-if="proposers.length" class="glass-tier joined-verify__admit" :aria-label="$t('gerovault.keyless.admit.title')" data-test="joined-admit">
          <span class="t-label">{{ $t('gerovault.keyless.admit.title') }}</span>
          <p class="t-body-sm gvc-muted">{{ $t('gerovault.keyless.admit.lead', { threshold: invite.vault.threshold }) }}</p>
          <v-checkbox
            v-for="p in proposers"
            :key="p.deviceId"
            v-model="admit"
            :value="p.deviceId"
            :label="$t('gerovault.keyless.admit.one', { name: displayLabel(p.label) })"
            density="compact"
            hide-details
            :disabled="busy"
            :data-test="`joined-admit-${p.deviceId}`"
          />
        </section>
        <div class="joined-verify__unlock">
          <v-text-field
            v-if="keySource === 'password'"
            v-model="password"
            type="password"
            autocomplete="current-password"
            :label="$t('wallet.spendingPassword')"
            density="compact"
            variant="outlined"
            hide-details="auto"
            :disabled="busy"
            data-test="joined-link-password"
            @keyup.enter="link()"
          />
        </div>
        <!-- Linking puts this wallet's key into the vault: held back, before the device is asked, while vaults are not open to it. -->
        <GNote v-if="deviceClosed" icon="mdi-lock-outline" role="status" data-test="joined-link-device-closed">{{ $t('gerovault.invite.link.deviceClosed') }}</GNote>
        <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="joined-verify-problem">{{ $t(problem) }}</GNote>
        <div class="joined-verify__actions">
          <GButton tier="primary" :loading="busy" :disabled="deviceClosed || (keySource === 'password' && !password)" data-test="joined-link" @click="link()">
            {{ $t('gerovault.invite.link.action') }}
          </GButton>
        </div>
      </template>

      <!-- Three or more owners, and the vault is not on this device yet: nothing to do but wait. -->
      <GNote v-else-if="mode === 'waiting'" icon="mdi-timer-sand" role="status" data-test="joined-verify-waiting">
        {{ $t(invite.join?.link === 'sent' ? 'gerovault.invite.link.waitingOwners' : 'gerovault.invite.link.waitingInviter', { name: inviter }) }}
      </GNote>

      <!-- The vault is stored here with every owner's keys: each other owner is verified by the number. -->
      <template v-else-if="mode === 'record'">
        <template v-if="selected && recordGroups">
          <VerifySteps :role="selected.role" :peer="selected.name ?? $t('gerovault.invite.verify.ownerN', { n: selected.n })" />
          <VerifyTogether
            :groups="recordGroups"
            :role="selected.role"
            :peer="selected.name ?? $t('gerovault.invite.verify.ownerN', { n: selected.n })"
            :busy="busy"
            :intro="false"
            @confirm="confirmOwner()"
          />
        </template>
        <template v-else>
          <p class="t-body-sm gvc-muted">{{ $t(allChecked ? 'gerovault.invite.verify.allVerified' : 'gerovault.invite.verify.ownersIntro', { vault: vaultName }) }}</p>
          <ul class="joined-verify__owners" data-test="joined-verify-owners">
            <li v-for="o in others" :key="o.credential" class="glass-tier joined-verify__owner" :data-test="`joined-owner-${o.credential}`">
              <span class="t-body joined-verify__owner-name">{{ o.name ? displayLabel(o.name) : $t('gerovault.invite.verify.ownerN', { n: o.n }) }}</span>
              <span v-if="o.checked" class="gvc-chip gvc-chip--ok t-caption">{{ $t(o.byQr ? 'gerovault.create.holders.state.byQr' : 'gerovault.invite.status.verified') }}</span>
              <template v-else>
                <span class="gvc-chip gvc-chip--wait t-caption">{{ $t('gerovault.invite.status.unverified') }}</span>
                <GButton tier="secondary" compact :data-test="`joined-owner-verify-${o.credential}`" @click="selected = o">{{ $t('gerovault.invite.review.verifyWith', { name: o.name ? displayLabel(o.name) : $t('gerovault.invite.verify.ownerN', { n: o.n }) }) }}</GButton>
              </template>
            </li>
          </ul>
        </template>
        <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="joined-verify-problem">{{ $t(problem) }}</GNote>
        <div v-if="!selected" class="joined-verify__actions">
          <GButton tier="primary" data-test="joined-verify-open" @click="openVault()">{{ $t('gerovault.create.openVault') }}</GButton>
        </div>
        <div v-else class="joined-verify__actions joined-verify__actions--start">
          <GButton tier="tertiary" :disabled="busy" data-test="joined-verify-back" @click="selected = null">{{ $t('common.back') }}</GButton>
        </div>
      </template>

      <!-- Two owners, before the final manifest arrived: both key sets are known, so the number is too. -->
      <template v-else>
        <p class="t-body-sm gvc-muted">{{ $t('gerovault.invite.verify.intro', { name: inviter, vault: vaultName }) }}</p>
        <VerifySteps v-if="!saved" role="cosigner" :peer="invite.inviter.label" />

        <div v-if="saved" class="joined-verify__done glass-tier" role="status" data-test="joined-verify-done">
          <v-icon size="small" aria-hidden="true">mdi-check-circle-outline</v-icon>
          <span class="t-body-sm">
            <strong>{{ $t('gerovault.invite.verify.doneTitle', { name: inviter }) }}</strong>
            {{ $t('gerovault.invite.verify.doneText') }}
          </span>
        </div>

        <!-- This side reads groups 5 to 8 and ticks 1 to 4. -->
        <VerifyTogether
          v-else-if="groups"
          :groups="groups"
          role="cosigner"
          :peer="invite.inviter.label"
          :busy="busy"
          :intro="false"
          @confirm="confirm()"
        />

        <div v-else class="joined-verify__unlock">
          <p class="t-body-sm gvc-muted">{{ $t('gerovault.invite.verify.unlock') }}</p>
          <v-text-field
            v-if="keySource === 'password'"
            v-model="password"
            type="password"
            autocomplete="current-password"
            :label="$t('wallet.spendingPassword')"
            density="compact"
            variant="outlined"
            hide-details="auto"
            :disabled="busy"
            data-test="joined-verify-password"
            @keyup.enter="open()"
          />
        </div>

        <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="joined-verify-problem">{{ $t(problem) }}</GNote>

        <div v-if="saved || !groups" class="joined-verify__actions">
          <GButton v-if="saved" tier="primary" data-test="joined-verify-open" @click="openVault()">{{ $t('gerovault.create.openVault') }}</GButton>
          <GButton v-else tier="primary" :loading="busy" :disabled="keySource === 'password' && !password" data-test="joined-verify-unlock" @click="open()">
            {{ $t('gerovault.invite.verify.showNumber') }}
          </GButton>
        </div>
      </template>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { decodeManifest, displayLabel, numberVerification, verificationDigest, verificationNumber, type CosignerVerification, type MultisigAccountPublicKey } from '@/shared/gerovault';
import { GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import type { KeySource } from '@/modules/gerovault/create/eligibility';
import { OwnAccountKeyError } from '@/modules/gerovault/create/ownAccountKeyFlow';
import { LedgerVaultError } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { KeystoneVaultError } from '@/modules/gerovault/keystone/keystoneVaultRules';
import { TrezorVaultError } from '@/modules/gerovault/trezor/trezorVaultRules';
import { UNLOCK_PROBLEM_KEYS, saveProblemKey } from '@/modules/gerovault/create/messages';
import { inviteErrorCode, type InviteAuth, type InviteClient, type ReceivedView } from './inviteClient';
import { buildJoinedVault, saveJoinedVault, type JoinedVault } from './joinedVault';
import { inviteProblemKey } from './messages';
import VerifySteps from './VerifySteps.vue';
import VerifyTogether from './VerifyTogether.vue';

/**
 * The cosigner's side of a vault they joined (canvas "Verify together"):
 *
 * - two owners, before the inviter's final manifest arrived: their own keys from their account key
 *   behind their credential, the inviter's from the checked invitation, the same 40 digits read in
 *   turns; on a match the vault is kept here, accepted, with that record;
 * - once the vault is stored here with its manifest (the background stores it when the final
 *   manifest arrives): every other owner is listed and verified by the same number, one at a time;
 * - three or more owners before that: one approval links this device, then it waits for the others.
 *
 * Funding still waits for every cosigner and every owner's device (`fundingVerified`).
 */
const props = defineProps<{
  isOpen: boolean;
  invite: ReceivedView;
  keySource: KeySource | null;
  /** This wallet's CIP-1854 account key behind its credential (`ownAccountKey.ts`). */
  unlockAccountKey: (password: string) => Promise<MultisigAccountPublicKey>;
  /** The credential of one request, to link this device (three or more owners). */
  auth?: (password: string) => Promise<InviteAuth>;
  /** Vaults are not open to this hardware wallet yet (its gero-sync flag): linking waits. */
  deviceClosed?: boolean;
  store: VaultStore;
  client: Pick<InviteClient, 'markJoined'> & Partial<Pick<InviteClient, 'linkDevice' | 'admitProposers'>>;
}>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'changed', view: ReceivedView): void; (e: 'saved', vaultId: string): void }>();

const inviter = computed(() => displayLabel(props.invite.inviter.label));
const vaultName = computed(() => displayLabel(props.invite.vault.name));
const many = computed(() => props.invite.vault.owners > 2);
const title = computed(() => (many.value
  ? props.invite.join?.link === 'needsApproval' ? 'gerovault.invite.link.title' : 'gerovault.invite.verify.titleOwners'
  : props.invite.join?.link === 'needsApproval' && (props.invite.join?.proposersToAdmit?.length ?? 0) > 0 ? 'gerovault.keyless.admit.dialogTitle' : 'gerovault.invite.verify.title'));

const password = ref('');
/** The proposers this owner admits in the round (GV-153), by device id: none until ticked. */
const admit = ref<string[]>([]);
const proposers = computed(() => props.invite.join?.proposersToAdmit ?? []);
const busy = ref(false);
const problem = ref<string | null>(null);
const joined = shallowRef<JoinedVault | null>(null);
const saved = ref<string | null>(null);
const groups = computed(() => (joined.value?.manifestState.ok ? verificationNumber(joined.value.manifestState.manifest) : null));

// The stored vault (once the background kept it with the final manifest) ---------------------------
const record = shallowRef<VaultRecord | null>(null);
watch(() => [props.isOpen, props.invite.join?.vaultId, props.invite.join?.walletId] as const, async ([isOpen, vaultId, walletId]) => {
  if (!isOpen || !vaultId || walletId === undefined || saved.value) return;
  try {
    record.value = (await props.store.get(walletId, vaultId)) ?? null;
  } catch {
    record.value = null;
  }
}, { immediate: true });

const manifest = computed(() => {
  const cbor = record.value?.manifest?.cbor;
  const decoded = cbor ? decodeManifest(cbor) : undefined;
  return decoded?.ok ? decoded.manifest : null;
});
const recordGroups = computed(() => (manifest.value ? verificationNumber(manifest.value) : null));

interface OwnerRow {
  readonly credential: string;
  /** The label this device holds for them (the inviter's, from the invitation); absent for the others. */
  readonly name?: string;
  /** Their place among the owners, for "Owner 3" when there is no label. */
  readonly n: number;
  readonly checked: boolean;
  readonly byQr: boolean;
  /** Who reads groups 1 to 4: the inviter with anyone; between two cosigners, the lower key hash. */
  readonly role: 'initiator' | 'cosigner';
}

const others = computed<OwnerRow[]>(() => {
  const row = record.value;
  const m = manifest.value;
  if (!row || !m) return [];
  const digest = verificationDigest(m);
  const own = row.participants.find(p => p.self)?.credential ?? '';
  return row.participants.filter(p => !p.self).map((p, i) => {
    const current = row.verifications.filter(v => v.credential === p.credential && (v.method === 'number' || v.method === 'qr') && v.verificationDigest === digest);
    const fromInviter = p.label !== undefined && p.label === props.invite.inviter.label;
    return {
      credential: p.credential,
      ...(p.label !== undefined ? { name: p.label } : {}),
      n: i + 2,
      checked: current.length > 0,
      byQr: current.some(v => v.method === 'qr'),
      role: fromInviter || p.credential < own ? 'cosigner' : 'initiator',
    };
  });
});
const allChecked = computed(() => others.value.length > 0 && others.value.every(o => o.checked));
const selected = shallowRef<OwnerRow | null>(null);

/**
 * - `approve`: this device has to be linked (one approval);
 * - `waiting`: three or more owners, and the vault is not stored here yet;
 * - `record`: the stored vault lists every other owner;
 * - `build`: two owners, the number from this wallet's own keys and the invitation.
 */
const mode = computed<'admit' | 'approve' | 'waiting' | 'record' | 'build'>(() => {
  // Two owners: this device's binding came with its ACCEPT, so a round with proposers asks only who
  // to admit (GV-153), with no credential and no "link this device".
  if (props.invite.join?.link === 'needsApproval' && !many.value && proposers.value.length) return 'admit';
  if (props.invite.join?.link === 'needsApproval') return 'approve';
  if (record.value && manifest.value && !saved.value) return 'record';
  return many.value ? 'waiting' : 'build';
});

async function link(): Promise<void> {
  const linkDevice = props.client.linkDevice;
  if (busy.value || props.deviceClosed || !linkDevice || !props.auth) return;
  busy.value = true;
  problem.value = null;
  const typed = password.value;
  password.value = '';
  try {
    emit('changed', await linkDevice(props.invite.ref, await props.auth(typed), admit.value));
  } catch (error) {
    problem.value = inviteProblemKey(inviteErrorCode(error));
  } finally {
    busy.value = false;
  }
}

/** Two owners, a round with proposers: only who this owner admits goes (GV-153), no credential. */
async function sendAdmissions(): Promise<void> {
  const send = props.client.admitProposers;
  if (busy.value || !send) return;
  busy.value = true;
  problem.value = null;
  try {
    emit('changed', await send(props.invite.ref, admit.value));
  } catch (error) {
    problem.value = inviteProblemKey(inviteErrorCode(error));
  } finally {
    busy.value = false;
  }
}

async function confirmOwner(): Promise<void> {
  const row = record.value;
  const m = manifest.value;
  const owner = selected.value;
  const join = props.invite.join;
  if (!row || !m || !owner || !join || busy.value) return;
  busy.value = true;
  problem.value = null;
  try {
    const made = numberVerification(m, owner.credential as CosignerVerification['credential'], Math.floor(Date.now() / 1000));
    const verifications = [...row.verifications.filter(v => !(v.credential === owner.credential && v.method === 'number')), made];
    record.value = await props.store.update(join.walletId, row.vaultId, { verifications });
    selected.value = null;
    emit('saved', row.vaultId);
    if (allChecked.value) {
      const view = await props.client.markJoined(props.invite.ref, row.vaultId).catch(() => null);
      if (view) emit('changed', view);
    }
  } catch (error) {
    problem.value = saveProblemKey((error as { code?: string })?.code ?? 'UNKNOWN');
  } finally {
    busy.value = false;
  }
}

async function open(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = null;
  const typed = password.value;
  password.value = '';
  try {
    const account = await props.unlockAccountKey(typed);
    const built = await buildJoinedVault(account, props.invite, Math.floor(Date.now() / 1000));
    if (!built.manifestState.ok) {
      problem.value = 'gerovault.invite.problem.REFUSED';
      return;
    }
    joined.value = built;
  } catch (error) {
    if (error instanceof OwnAccountKeyError || error instanceof LedgerVaultError || error instanceof KeystoneVaultError || error instanceof TrezorVaultError) problem.value = UNLOCK_PROBLEM_KEYS[error.code];
    else problem.value = (error as { code?: string })?.code === 'KEY_MISMATCH' ? 'gerovault.invite.verify.keyMismatch' : 'gerovault.invite.problem.REFUSED';
  } finally {
    busy.value = false;
  }
}

const router = useRouter();

/**
 * Close, then go: the dialog lives in the kept-alive Vaults overview, so a plain link changed the
 * page behind it and left the dialog open on top ("Open vault does nothing").
 */
async function openVault(): Promise<void> {
  const vaultId = saved.value ?? record.value?.vaultId;
  if (!vaultId) return;
  emit('close');
  await router.push({ name: GEROVAULT_VAULT_ROUTE, params: { vaultId } });
}

async function confirm(): Promise<void> {
  const built = joined.value;
  const join = props.invite.join;
  if (!built || !join || busy.value) return;
  busy.value = true;
  problem.value = null;
  try {
    const { record: kept } = await saveJoinedVault(props.store, join.walletId, built, props.invite.vault.name, Math.floor(Date.now() / 1000));
    saved.value = kept.vaultId;
    // The vault list behind this dialog shows it now, not only when the page is come back to.
    emit('saved', kept.vaultId);
    const view = await props.client.markJoined(props.invite.ref, kept.vaultId).catch(() => null);
    if (view) emit('changed', view);
  } catch (error) {
    problem.value = saveProblemKey((error as { code?: string })?.code ?? 'UNKNOWN');
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.joined-verify {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  /* The read-in-turns state is the tallest: every state takes its height, so nothing jumps. */
  min-height: 600px;
  padding-top: var(--g-s-2);
}
.joined-verify p {
  margin: 0;
}
.joined-verify__admit {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  padding: var(--g-s-3);
  border-radius: var(--g-r-card);
}
.joined-verify__unlock {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.joined-verify__owners {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.joined-verify__owner {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  padding: var(--g-s-2) var(--g-s-3);
  border-radius: var(--g-r-card);
}
.joined-verify__owner-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.joined-verify__done {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-3);
  padding: var(--g-s-3);
  border-radius: var(--g-r-card);
  color: var(--g-text-2);
}
.joined-verify__done > .v-icon {
  flex: 0 0 auto;
  margin-top: 2px;
  color: var(--g-success);
}
.joined-verify__done strong {
  color: var(--g-text-1);
}
.joined-verify__actions {
  display: flex;
  justify-content: flex-end;
  margin-top: auto;
}
.joined-verify__actions--start {
  justify-content: flex-start;
}
</style>
