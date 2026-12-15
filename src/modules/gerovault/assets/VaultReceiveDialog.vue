<template>
  <!-- Receive into the vault (GV-98): the address and its QR, what the address takes, and what arrived
       lately. Mounted only while open, as the vault's other dialogs are. -->
  <BaseDialog
    :is-open="isOpen"
    size="sm"
    :min-height="0"
    :title="title ?? $t('gerovault.receive.title')"
    :subtitle="intro"
    :img="assets.qrCodeSvg"
    img-color="var(--g-text-1)"
    @close="$emit('close')"
  >
    <!-- The header and the buttons stay put; only the body between them scrolls. -->
    <div class="vault-receive" data-test="vault-address-qr-dialog">
      <div class="vault-receive__body">
        <VaultQr :value="address" :label="$t('gerovault.detail.address.qrLabel')" />
        <ChunkedValue :value="address" bech32 copy :copy-label="$t('gerovault.detail.address.copy')" testid="vault-address-qr-value" />

        <section v-if="threshold" class="glass-tier vault-receive__takes" data-test="vault-receive-takes">
          <span class="t-body vault-receive__strong">{{ $t('gerovault.receive.takes') }}</span>
          <span class="vault-receive__chips">
            <StateChip tone="success">{{ $t('gerovault.receive.kind.ada') }}</StateChip>
            <StateChip tone="success">{{ $t('gerovault.receive.kind.tokens') }}</StateChip>
            <StateChip tone="success">{{ $t('gerovault.receive.kind.nfts') }}</StateChip>
          </span>
          <span class="t-body-sm vault-receive__muted">{{ $t('gerovault.receive.minAda') }}</span>
          <span class="t-body-sm vault-receive__muted">{{ $t('gerovault.receive.signatures', threshold) }}</span>
        </section>

        <!-- The limited release's meter (GV-37's VaultCapMeter), where the vault page has it to give. -->
        <div v-if="$slots['limit']" class="vault-receive__limit" data-test="vault-receive-limit"><slot name="limit" /></div>

        <section v-if="arrivals" class="vault-receive__arrivals" :aria-labelledby="arrivalsId">
          <h3 :id="arrivalsId" class="t-label">{{ $t('gerovault.receive.recent') }}</h3>
          <p v-if="arrivals.length === 0" class="t-body-sm vault-receive__muted" data-test="vault-receive-none">{{ $t('gerovault.receive.none') }}</p>
          <div v-for="arrival in arrivals" :key="arrival.txHash" class="vault-receive__arrival" data-test="vault-receive-arrival">
            <div class="vault-receive__arrival-head">
              <span class="t-caption vault-receive__muted">{{ fromText(arrival) }}</span>
              <StateChip :tone="statusTone(arrival)" data-test="vault-receive-status">{{ statusText(arrival) }}</StateChip>
            </div>
            <VaultAssetLines :value="arrival.value" sign="+" compact />
          </div>
          <p class="t-caption vault-receive__muted">{{ $t('gerovault.receive.counts') }}</p>
        </section>
      </div>

      <div class="vault-receive__actions">
        <!-- Deposit: paying from the open wallet is one way among others, so it comes second. -->
        <GButton v-if="sendFromWallet" tier="secondary" data-test="vault-receive-send" @click="$emit('send')">
          <v-icon size="small" start aria-hidden="true">mdi-send-outline</v-icon>{{ $t('gerovault.deposit.sendFromWallet') }}
        </GButton>
        <GButton tier="primary" data-test="vault-address-qr-done" @click="$emit('close')">{{ $t('common.done') }}</GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { useId } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import { shortAddress } from '@/modules/gerovault/proposals/proposalDisplay';
import ChunkedValue from '@/modules/gerovault/detail/components/ChunkedValue.vue';
import VaultQr from '@/modules/gerovault/detail/components/VaultQr.vue';
import { HISTORY_SETTLED_DEPTH } from '@/modules/gerovault/history/historyDisplay';
import type { Arrival } from './receiveArrivals';
import VaultAssetLines from './VaultAssetLines.vue';
import assets from '@/utils/assets';

defineOptions({ name: 'VaultReceiveDialog' });

withDefaults(defineProps<{
  isOpen: boolean;
  address: string;
  /** What arrived lately; no section when not given (Deposit). */
  arrivals?: readonly Arrival[];
  /** How many owners must sign to spend, said beside what the address takes; no "takes" card when not given (Deposit). */
  threshold?: { threshold: number; owners: number };
  /** The dialog's title; Receive's when not given. */
  title?: string;
  /** A line above the QR (Deposit: where funds can come from). */
  intro?: string;
  /** Offer "Send from this wallet", which emits `send` (Deposit, when the open wallet can pay). */
  sendFromWallet?: boolean;
}>(), { arrivals: undefined, threshold: undefined, title: undefined, intro: undefined, sendFromWallet: false });
defineEmits<{ (e: 'close'): void; (e: 'send'): void }>();

const { t } = useTranslation();
const arrivalsId = useId();

function fromText(arrival: Arrival): string {
  const when = arrival.blockTime ? new Date(arrival.blockTime * 1000).toLocaleString() : t('gerovault.receive.justNow');
  if (!arrival.from) return when;
  const who = arrival.from.party === 'wallet' ? t('gerovault.history.thisWallet') : shortAddress(arrival.from.address);
  return t('gerovault.receive.from', { who, when });
}

function statusText(arrival: Arrival): string {
  switch (arrival.status.key) {
    case 'counting': return t('gerovault.receive.status.counting', { depth: arrival.status.depth, needed: HISTORY_SETTLED_DEPTH });
    case 'received': return t('gerovault.receive.status.received');
    case 'final': return t('gerovault.receive.status.final');
    default: return t('gerovault.receive.status.pending');
  }
}

const statusTone = (arrival: Arrival) => (arrival.status.key === 'counting' || arrival.status.key === 'pending' ? 'warning' : arrival.status.key === 'received' ? 'success' : 'neutral');
</script>

<style scoped>
/* Bounded so the dialog never outgrows the window: the body scrolls, the actions stay in view. */
.vault-receive { display: flex; flex-direction: column; gap: var(--g-s-4); min-height: 0; max-height: min(640px, calc(100vh - 220px)); }
.vault-receive__body { display: flex; flex-direction: column; gap: var(--g-s-4); align-items: stretch; flex: 1 1 auto; min-height: 0; overflow-y: auto; padding-inline-end: var(--g-s-1); }
.vault-receive__body > .vault-qr { align-self: center; flex: none; }
.vault-receive__actions { display: flex; flex-direction: column; gap: var(--g-s-2); flex: none; }
.vault-receive__limit :deep(.glass-panel) { padding: var(--g-s-3) var(--g-s-4); }
.vault-receive__takes { display: flex; flex-direction: column; gap: var(--g-s-2); padding: var(--g-s-3) var(--g-s-4); }
.vault-receive__chips { display: flex; flex-wrap: wrap; gap: var(--g-s-2); }
.vault-receive__arrivals { display: flex; flex-direction: column; gap: var(--g-s-3); }
.vault-receive__arrivals h3, .vault-receive__arrivals p { margin: 0; }
.vault-receive__arrival { display: flex; flex-direction: column; gap: var(--g-s-2); padding-top: var(--g-s-3); border-top: 1px solid var(--g-hairline-1); }
.vault-receive__arrival-head { display: flex; align-items: center; justify-content: space-between; gap: var(--g-s-2); flex-wrap: wrap; }
.vault-receive__strong { color: var(--g-text-1); }
.vault-receive__muted { color: var(--g-text-3); }
</style>
