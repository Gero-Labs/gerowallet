<template>
  <div class="derivation-choice">
    <p class="derivation-choice__intro t-body-sm" role="status">{{ t('trezorDerivation.intro') }}</p>
    <ul class="derivation-choice__list" role="radiogroup" :aria-label="t('trezorDerivation.title')">
      <li v-for="option in options" :key="option.derivationType">
        <button
          type="button"
          role="radio"
          class="derivation-row glass-tier"
          :class="{ 'derivation-row--selected': modelValue === option.derivationType }"
          :aria-checked="modelValue === option.derivationType"
          @click="emit('update:modelValue', option.derivationType)"
        >
          <v-icon size="20" class="derivation-row__check">
            {{ modelValue === option.derivationType ? 'mdi-radiobox-marked' : 'mdi-radiobox-blank' }}
          </v-icon>
          <span class="derivation-row__text">
            <span class="derivation-row__name t-body">{{ t(LABELS[option.derivationType]) }}</span>
            <span v-if="option.address" class="derivation-row__address g-mono" :title="option.address">{{ shortAddress(option.address) }}</span>
          </span>
          <span class="derivation-row__meta">
            <span v-if="option.balance" class="derivation-row__balance t-body-sm g-num">{{ option.balance }}</span>
            <span class="t-caption">{{ statusLabel(option.activity) }}</span>
          </span>
        </button>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
// More than one of the Trezor's Cardano derivations has history (or one could not be
// checked): the user picks the wallet to pair (issue 1495, trezorDerivation.ts).
import { useTranslation } from '@/shared/composables/useTranslation';
import type { AccountActivity } from '@/shared/utils/accountDiscovery';
import { TREZOR_DERIVATION, type TrezorDerivationType } from '@/shared/utils/trezorDerivation';

export interface TrezorDerivationOption {
  derivationType: TrezorDerivationType;
  /** Account 0's first receive address. */
  address: string;
  /** Formatted with its unit, when known. */
  balance: string;
  activity: AccountActivity;
}

defineProps<{
  options: TrezorDerivationOption[];
  modelValue: TrezorDerivationType | null;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: TrezorDerivationType): void;
}>();

const { t } = useTranslation();

const LABELS: Record<TrezorDerivationType, string> = {
  [TREZOR_DERIVATION.ICARUS]: 'trezorDerivation.icarus',
  [TREZOR_DERIVATION.ICARUS_TREZOR]: 'trezorDerivation.icarusTrezor',
  [TREZOR_DERIVATION.LEDGER]: 'trezorDerivation.ledger',
};

const statusLabel = (activity: AccountActivity): string => {
  if (activity === 'used') return t('accounts.used');
  if (activity === 'unused') return t('miniGero.new');
  return t('common.unknown');
};
const shortAddress = (address: string) => (address.length > 30 ? `${address.slice(0, 15)}…${address.slice(-8)}` : address);
</script>

<style scoped lang="scss">
// The same choice card as the accounts step (StepAccounts.vue): glass-tier, its hover
// lift and its selected tint, never an accent repaint.
.derivation-choice__intro { margin: 0 0 var(--g-s-3); text-align: left; }
.derivation-choice__list { list-style: none; padding: 0; margin: 0 0 var(--g-s-2); display: flex; flex-direction: column; gap: var(--g-s-2); }

.derivation-row {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  width: 100%;
  min-height: var(--g-row-h-panel);
  padding: var(--g-s-2) var(--g-s-3);
  text-align: left;
  color: var(--g-text-1);
  transition: border-color var(--g-dur-fast) var(--g-ease), background-color var(--g-dur-fast) var(--g-ease);

  &:hover { @include g-glass-tier-hover; }
  &--selected,
  &--selected:hover { @include g-glass-tier-active; }
}
.derivation-row__check { color: var(--g-text-3); flex: none; }
.derivation-row--selected .derivation-row__check { color: var(--g-accent); }
.derivation-row__text { display: flex; align-items: baseline; gap: var(--g-s-3); flex: 1; min-width: 0; }
.derivation-row__name { color: var(--g-text-1); font-weight: 500; flex: none; }
.derivation-row__address {
  color: var(--g-text-2);
  min-width: 0;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  word-break: normal;
}
.derivation-row__meta { display: flex; align-items: baseline; gap: var(--g-s-3); flex: none; }
.derivation-row__balance { color: var(--g-text-1); }
</style>
