<template>
  <!-- The vault as a DRep (GV-93): every owner shares their DRep key first. The vault's addresses never change. -->
  <!-- Folds away (GerovaultTabPanel's Governance tab); open while an exchange waits on someone. -->
  <CollapsibleCard
    class="drep-keys"
    :title="$t('gerovault.drepKeys.title')"
    :summary="$t('gerovault.drepKeys.progress', { shared: sharedCount, owners: owners.length })"
    :default-open="sharedCount > 0 && sharedCount < owners.length"
    :storage-key="`gerovault.fold.${vaultId}.drepKeys`"
    data-test="drep-keys"
  >
    <p class="t-body-sm">{{ $t('gerovault.drepKeys.hint') }}</p>

    <ul class="drep-keys__owners" data-test="drep-keys-owners">
      <li v-for="owner in owners" :key="owner.credential" class="glass-tier drep-keys__owner">
        <span class="t-body drep-keys__name">{{ owner.name }}</span>
        <span class="drep-keys__chip" :class="owner.shared ? 'drep-keys__chip--ok' : ''" :data-test="`drep-key-${owner.shared ? 'shared' : 'waiting'}`">
          {{ $t(owner.shared ? 'gerovault.drepKeys.shared' : 'gerovault.drepKeys.waiting') }}
        </span>
      </li>
    </ul>

    <div v-if="drepId" class="glass-tier drep-keys__id" data-test="drep-keys-id">
      <span class="t-label">{{ $t('gerovault.drepKeys.drepId') }}</span>
      <span class="g-mono drep-keys__mono">{{ drepId }}</span>
      <CopyButton :value="drepId" x-small />
    </div>
    <p v-else class="t-caption drep-keys__progress" data-test="drep-keys-progress">{{ $t('gerovault.drepKeys.progress', { shared: sharedCount, owners: owners.length }) }}</p>

    <!-- This owner's key: shared once with the spending password, then copied as often as needed. -->
    <div class="drep-keys__mine">
      <template v-if="ownText">
        <span class="t-body-sm drep-keys__label">{{ $t('gerovault.drepKeys.yourKey') }}</span>
        <div class="drep-keys__text">
          <code class="g-mono drep-keys__mono" data-test="drep-keys-own-text">{{ ownText }}</code>
          <CopyButton :value="ownText" x-small />
        </div>
        <span class="t-caption">{{ $t('gerovault.drepKeys.yourKeyHint') }}</span>
        <!-- Sent again to the vault's room: the co-owners' devices keep it as they pull. -->
        <GButton tier="secondary" :disabled="sending" :loading="sending" data-test="drep-keys-send-room" @click="sendToRoom()">
          {{ $t('gerovault.drepKeys.sendRoom') }}
        </GButton>
      </template>
      <!-- A Ledger holds the key on the device: it signs the announcement there (GV-109), twice, while
           the vault screen's Ledger sheet shows what it asks. No password field. -->
      <template v-else-if="onLedger">
        <span class="t-caption" data-test="drep-keys-ledger-hint">{{ $t('gerovault.drepKeys.ledgerHint') }}</span>
        <GButton tier="primary" :disabled="busy" :loading="busy" data-test="drep-keys-ledger-share" @click="shareFromLedger()">
          {{ $t('gerovault.drepKeys.ledgerShare') }}
        </GButton>
      </template>
      <!-- A Keystone shares no DRep key from the device yet (GV-108). -->
      <GNote v-else-if="onKeystone" icon="mdi-qrcode-scan" role="status" data-test="drep-keys-keystone-later">
        {{ $t('gerovault.drepKeys.keystoneLater') }}
      </GNote>
      <!-- A Trezor can never sign as a DRep (GV-107): no field for a key it could not use. -->
      <GNote v-else-if="onTrezor" icon="mdi-usb-flash-drive-outline" role="status" data-test="drep-keys-trezor-never">
        {{ $t('gerovault.drepKeys.trezorNever') }}
      </GNote>
      <template v-else>
        <v-text-field
          v-model="password"
          type="password"
          :label="$t('wallet.spendingPassword')"
          variant="outlined"
          density="compact"
          hide-details="auto"
          autocomplete="current-password"
          data-test="drep-keys-password"
        />
        <GButton tier="primary" :disabled="!password || busy" :loading="busy" data-test="drep-keys-share" @click="share()">
          {{ $t('gerovault.drepKeys.share') }}
        </GButton>
      </template>
    </div>

    <!-- A co-owner's key, pasted. Checked against this vault before it is kept. -->
    <div class="drep-keys__add">
      <v-textarea
        v-model="pasted"
        :label="$t('gerovault.drepKeys.paste')"
        variant="outlined"
        density="compact"
        rows="2"
        auto-grow
        hide-details="auto"
        data-test="drep-keys-paste"
      />
      <GButton tier="secondary" :disabled="!pasted.trim() || adding" :loading="adding" data-test="drep-keys-add" @click="add()">
        {{ $t('gerovault.drepKeys.add') }}
      </GButton>
    </div>
    <GNote v-if="message" :tone="messageTone" :role="messageTone === 'error' ? 'alert' : 'status'" data-test="drep-keys-message">{{ message }}</GNote>
  </CollapsibleCard>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import CollapsibleCard from '@/shared/components/CollapsibleCard.vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { WalletType } from '@/models/types';
import { useTranslation } from '@/shared/composables/useTranslation';
import { drepKeyFromText, drepKeyText } from '@/shared/gerovault/drepKeys';
import { vaultStore as defaultVaultStore } from '@/db/vaultStore';
import type { VaultStore } from '@/modules/gerovault/contracts';
import { errorText, ownLabelOf, participantName } from '@/modules/gerovault/spend/display';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';
import { useProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { requestDRepKeyAnnouncement, type DRepKeyLedgerAuth, type SendToBackground } from './drepKeyClient';

defineOptions({ name: 'VaultDRepKeysCard' });

const emit = defineEmits<{
  /** A key was shared or added: the vault's DRep script may exist now. */
  changed: [];
}>();

const props = defineProps<{
  vaultId: string;
  /** A test passes its own store, background and Ledger. */
  store?: VaultStore;
  send?: SendToBackground;
  ledgerAuth?: () => Promise<DRepKeyLedgerAuth>;
}>();

const { t } = useTranslation();
const vaultId = computed(() => props.vaultId);
const store = props.store ?? defaultVaultStore;
const { load, wallet, walletId, reload } = useVaultSpend(vaultId, store);
const onLedger = computed(() => (wallet?.value as { type?: unknown } | null | undefined)?.type === WalletType.Ledger);
const onKeystone = computed(() => (wallet?.value as { type?: unknown } | null | undefined)?.type === WalletType.Keystone);
const onTrezor = computed(() => (wallet?.value as { type?: unknown } | null | undefined)?.type === WalletType.Trezor);
const proposals = useProposalClient();
const ready = computed(() => (load.value.status === 'ready' ? load.value : null));

const owners = computed(() => {
  const current = ready.value;
  if (!current) return [];
  const keys = current.record.drep?.keys ?? {};
  const own = ownLabelOf(current.record);
  return current.context.owners.map((credential, i) => {
    const participant = current.context.participants.find(p => p.credential === credential);
    const fallback = t('gerovault.spend.signers.owner', { n: i + 1 });
    const name = participant ? participantName(participant.self && participant.label === undefined && own !== undefined ? { label: own } : participant, fallback) : fallback;
    return { credential, name: participant?.self ? t('gerovault.spend.signers.you', { name }) : name, shared: keys[credential] !== undefined };
  });
});
const sharedCount = computed(() => owners.value.filter(o => o.shared).length);
const drepId = computed(() => ready.value?.context.drep?.drepId ?? null);
const ownText = computed(() => {
  const current = ready.value;
  const announcement = current?.record.drep?.announcements?.[current.context.self.credential];
  return announcement ? drepKeyText(announcement) : '';
});

const password = ref('');
const busy = ref(false);
const pasted = ref('');
const adding = ref(false);
const sending = ref(false);
const message = ref('');
const messageTone = ref<'error' | 'success'>('success');

const STORE_ERRORS: Readonly<Record<string, string>> = {
  DREP_KEY_INVALID: 'gerovault.drepKeys.invalid',
  DREP_KEY_CONFLICT: 'gerovault.drepKeys.conflict',
};

/** The Ledger's account keys and this page's port to it, checked as this wallet's device. Throws `VaultSpendError`. */
async function deviceAuth(): Promise<DRepKeyLedgerAuth> {
  if (props.ledgerAuth) return props.ledgerAuth();
  // The device code loads only when a Ledger is used.
  const [{ ledgerKeyAuth }, { ledgerVaultFailure }] = await Promise.all([
    import('@/modules/gerovault/ledger/ledgerAttester'),
    import('@/modules/gerovault/ledger/ledgerVaultDevice'),
  ]);
  const logged = wallet?.value;
  if (!logged) throw new VaultSpendError('UNSUPPORTED_WALLET', 'No wallet');
  try {
    return await ledgerKeyAuth(logged);
  } catch (error) {
    throw new VaultSpendError('LEDGER', 'The Ledger did not answer', ledgerVaultFailure(error).code);
  }
}

function share(): Promise<void> {
  return announce(async (id, vault) => {
    await requestDRepKeyAnnouncement({ walletId: id, vaultId: vault, password: password.value }, props.send);
    password.value = '';
  });
}

function shareFromLedger(): Promise<void> {
  return announce(async (id, vault) => {
    // The device first: Chrome shows its USB picker only shortly after the click.
    const ledger = await deviceAuth();
    await requestDRepKeyAnnouncement({ walletId: id, vaultId: vault, ledger }, props.send);
  });
}

/** Makes this owner's announcement (`make`), then reloads and sends it to the vault's room. */
async function announce(make: (walletId: number, vaultId: string) => Promise<void>): Promise<void> {
  const current = ready.value;
  const id = walletId.value;
  if (!current || id === null || busy.value) return;
  busy.value = true;
  message.value = '';
  try {
    await make(id, current.context.vaultId);
    await reload();
    emit('changed');
    // Also to the vault's room; without one (or when it cannot be reached) the text is still there to copy.
    const sent = await post(id, current.context.vaultId);
    messageTone.value = 'success';
    message.value = t(sent === 'sent' ? 'gerovault.drepKeys.sentRoom' : 'gerovault.drepKeys.sharedYours');
  } catch (error) {
    messageTone.value = 'error';
    message.value = errorText(error, t);
  } finally {
    busy.value = false;
  }
}

/** Posts this owner's stored announcement to the vault's room. Never throws. */
async function post(id: number, vault: string): Promise<'sent' | 'no_room' | 'failed'> {
  try {
    await proposals.announceDRepKey(id, vault);
    return 'sent';
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === 'NO_ROOM' ? 'no_room' : 'failed';
  }
}

async function sendToRoom(): Promise<void> {
  const current = ready.value;
  const id = walletId.value;
  if (!current || id === null || sending.value) return;
  sending.value = true;
  message.value = '';
  const sent = await post(id, current.context.vaultId);
  sending.value = false;
  messageTone.value = sent === 'sent' ? 'success' : 'error';
  message.value = t(sent === 'sent' ? 'gerovault.drepKeys.sentRoom' : sent === 'no_room' ? 'gerovault.drepKeys.noRoom' : 'gerovault.drepKeys.roomFailed');
}

async function add(): Promise<void> {
  const current = ready.value;
  const id = walletId.value;
  if (!current || id === null || adding.value) return;
  const announcement = drepKeyFromText(pasted.value);
  message.value = '';
  if (!announcement) {
    messageTone.value = 'error';
    message.value = t('gerovault.drepKeys.notAKey');
    return;
  }
  adding.value = true;
  try {
    await store.update(id, current.context.vaultId, { drepKey: announcement });
    pasted.value = '';
    await reload();
    emit('changed');
    messageTone.value = 'success';
    message.value = t('gerovault.drepKeys.added');
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    messageTone.value = 'error';
    message.value = t(typeof code === 'string' && STORE_ERRORS[code] ? STORE_ERRORS[code] : 'gerovault.drepKeys.invalid');
  } finally {
    adding.value = false;
  }
}
</script>

<style scoped lang="scss">
.drep-keys { padding: var(--g-s-5); display: flex; flex-direction: column; gap: var(--g-s-4); }
.drep-keys__head { display: flex; flex-direction: column; gap: var(--g-s-1); }
.drep-keys__head h2, .drep-keys__head p { margin: 0; }
.drep-keys__owners { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--g-s-2); }
.drep-keys__owner { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); padding: var(--g-s-2) var(--g-s-4); }
.drep-keys__name { color: var(--g-text-1); }
.drep-keys__chip { display: inline-flex; align-items: center; height: 24px; padding: 0 var(--g-s-3); border-radius: var(--g-r-pill); font-size: 12px; font-weight: 550; border: 1px solid var(--g-hairline-2); color: var(--g-text-2); }
.drep-keys__chip--ok { background: var(--g-success-fill); border-color: var(--g-success-line); color: var(--g-success); }
.drep-keys__id { display: flex; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; padding: var(--g-s-3) var(--g-s-4); }
.drep-keys__mono { overflow-wrap: anywhere; color: var(--g-text-2); }
.drep-keys__progress { margin: 0; }
.drep-keys__mine, .drep-keys__add { display: flex; flex-direction: column; gap: var(--g-s-2); align-items: stretch; }
.drep-keys__mine :deep(.g-btn), .drep-keys__add :deep(.g-btn) { align-self: flex-start; }
.drep-keys__label { color: var(--g-text-1); }
.drep-keys__text { display: flex; align-items: flex-start; gap: var(--g-s-2); }
</style>
