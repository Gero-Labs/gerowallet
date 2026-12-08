<template>
  <section class="glass-panel ledger-check" data-test="ledger-script-check">
    <div class="ledger-check__row">
      <v-icon class="ledger-check__icon" size="20" aria-hidden="true">mdi-shield-check-outline</v-icon>
      <div class="ledger-check__copy">
        <span class="t-body ledger-check__title">
          {{ $t('gerovault.ledger.check.title') }}
          <InfoTooltip :label="$t('gerovault.ledger.check.title')" :text="$t('gerovault.ledger.check.info')" />
        </span>
        <span class="t-caption ledger-check__text">{{ $t('gerovault.ledger.check.text') }}</span>
      </div>
      <span v-if="outcome === 'ok'" class="t-caption ledger-check__ok" role="status" data-test="ledger-script-check-ok">
        <v-icon size="14" aria-hidden="true">mdi-check-circle-outline</v-icon>{{ $t('gerovault.ledger.check.ok') }}
      </span>
      <GButton
        compact
        :tier="outcome === 'ok' ? 'tertiary' : 'secondary'"
        :loading="busy"
        data-test="ledger-script-check-run"
        @click="run()"
      >
        {{ outcome === 'ok' ? $t('gerovault.ledger.check.again') : $t('gerovault.ledger.check.action') }}
      </GButton>
    </div>
    <GNote v-if="outcome && outcome !== 'ok'" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="ledger-script-check-problem">
      {{ $t(LEDGER_VAULT_ERROR_KEYS[outcome]) }}
    </GNote>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import type { Wallet } from '@/models/types';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { checkVaultOnLedger } from './scriptCheckFlow';
import { rememberLedgerCheck } from './ledgerCheckMemory';
import { ledgerVaultFailure } from './ledgerVaultDevice';
import { LEDGER_VAULT_ERROR_KEYS } from './messages';
import type { LedgerVaultErrorCode } from './ledgerVaultRules';

/**
 * "Check on your Ledger" (GV-105): optional, recommended once after creating or joining. The device
 * recomputes both script hashes from its own keys; the outcome stays on this screen. One row: what
 * it is (the three device requests in the tooltip), the result as a chip, the action.
 */
const props = defineProps<{ wallet: Pick<Wallet, 'publicKey'>; record: VaultRecord }>();

const busy = ref(false);
const outcome = ref<'ok' | LedgerVaultErrorCode | null>(null);

async function run(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  outcome.value = null;
  try {
    await checkVaultOnLedger(props.wallet, props.record);
    outcome.value = 'ok';
    rememberLedgerCheck(props.record.vaultId);
  } catch (error) {
    outcome.value = ledgerVaultFailure(error).code;
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.ledger-check {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-3) var(--g-s-4);
  border-radius: var(--g-r-card);
}
.ledger-check__row {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
}
.ledger-check__icon {
  flex: 0 0 auto;
  color: var(--g-text-2);
}
.ledger-check__copy {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
}
.ledger-check__title {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
}
.ledger-check__text {
  color: var(--g-text-2);
}
.ledger-check__ok {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: var(--g-s-1);
  padding: 0 var(--g-s-2);
  border: 1px solid var(--g-success-line);
  border-radius: var(--g-r-chip);
  background: var(--g-success-fill);
  color: var(--g-success);
}
</style>
