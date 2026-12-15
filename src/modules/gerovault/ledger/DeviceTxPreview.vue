<template>
  <div class="device-tx">
    <ol class="device-tx__outputs" data-test="ledger-prompt-outputs">
      <li v-for="(output, i) in preview.outputs" :key="i" class="device-tx__output">
        <span class="g-mono t-caption device-tx__address">{{ output.address }}</span>
        <span class="t-body-sm g-num">{{ $t('gerovault.ledger.sign.ada', { amount: output.ada }) }}</span>
        <span v-if="output.change" class="t-caption device-tx__change" data-test="ledger-prompt-change">{{ $t('gerovault.ledger.sign.change') }}</span>
        <span v-for="token in output.tokens" :key="token.id" class="device-tx__token" data-test="ledger-prompt-token">
          <span class="g-mono t-caption">{{ tokenForm === 'id' ? token.id : token.fingerprint }}</span>
          <span class="t-caption g-num">{{ token.quantity }}</span>
        </span>
      </li>
    </ol>
    <dl v-if="preview.certificates.length || preview.withdrawals.length || preview.votes.length" class="device-tx__facts">
      <template v-if="preview.certificates.length">
        <dt class="t-label">{{ $t('gerovault.ledger.sign.certificates') }}</dt>
        <dd data-test="ledger-prompt-certificates">
          <span v-for="(cert, i) in preview.certificates" :key="i" class="device-tx__line">
            <span class="t-body-sm">{{ $t(CERTIFICATE_KEYS[cert.kind]) }}</span>
            <span v-if="cert.pool" class="g-mono t-caption device-tx__muted">{{ cert.pool }}</span>
            <span v-if="cert.drep" class="t-caption device-tx__muted" :class="{ 'g-mono': cert.drep.id }">{{ cert.drep.id ?? $t(DREP_KEYS[cert.drep.fixed ?? 'abstain']) }}</span>
            <span v-if="cert.deposit" class="t-caption g-num device-tx__muted">{{ $t('gerovault.ledger.sign.deposit', { amount: cert.deposit }) }}</span>
          </span>
        </dd>
      </template>
      <template v-if="preview.withdrawals.length">
        <dt class="t-label">{{ $t('gerovault.ledger.sign.withdrawals') }}</dt>
        <dd data-test="ledger-prompt-withdrawals">
          <span v-for="w in preview.withdrawals" :key="w.account" class="device-tx__line">
            <span class="g-mono t-caption">{{ w.account }}</span>
            <span class="t-body-sm g-num">{{ $t('gerovault.ledger.sign.ada', { amount: w.ada }) }}</span>
          </span>
        </dd>
      </template>
      <template v-if="preview.votes.length">
        <dt class="t-label">{{ $t('gerovault.ledger.sign.votes') }}</dt>
        <dd data-test="ledger-prompt-votes">
          <span v-for="v in preview.votes" :key="v.action" class="device-tx__line">
            <span class="g-mono t-caption">{{ v.action }}</span>
            <span class="t-body-sm">{{ $t(VOTE_KEYS[v.vote]) }}</span>
          </span>
        </dd>
      </template>
    </dl>
    <dl class="device-tx__facts">
      <dt class="t-label">{{ $t('gerovault.ledger.sign.fee') }}</dt>
      <dd class="t-body-sm g-num" data-test="ledger-prompt-fee">{{ $t('gerovault.ledger.sign.ada', { amount: preview.fee }) }}</dd>
    </dl>
  </div>
</template>

<script setup lang="ts">
import type { DevicePreview, PreviewCertificateKind, PreviewDRep } from './devicePreview';

/**
 * What a hardware wallet shows for a vault transaction, in its own order: each output with its
 * tokens (the change back to the vault marked, which no device can), the certificates, withdrawals,
 * votes and the fee. Shared by the Ledger sheet (GV-106) and the Keystone sheet (GV-108); each adds
 * what only its own device shows (the Trezor's sheet uses it too, GV-107). A token is named as the
 * device names it: by CIP-14 fingerprint on a Ledger or Trezor, by `<policy id>#<asset name>` on a
 * Keystone (`tokenForm: 'id'`).
 */
withDefaults(defineProps<{ preview: DevicePreview; tokenForm?: 'fingerprint' | 'id' }>(), { tokenForm: 'fingerprint' });

const CERTIFICATE_KEYS: Readonly<Record<PreviewCertificateKind, string>> = {
  stakeRegister: 'gerovault.ledger.sign.cert.stakeRegister',
  stakeDeregister: 'gerovault.ledger.sign.cert.stakeDeregister',
  stakeDelegate: 'gerovault.ledger.sign.cert.stakeDelegate',
  voteDelegate: 'gerovault.ledger.sign.cert.voteDelegate',
  stakeVoteDelegate: 'gerovault.ledger.sign.cert.stakeVoteDelegate',
  drepRegister: 'gerovault.ledger.sign.cert.drepRegister',
  drepRetire: 'gerovault.ledger.sign.cert.drepRetire',
  drepUpdate: 'gerovault.ledger.sign.cert.drepUpdate',
  other: 'gerovault.ledger.sign.cert.other',
};
const DREP_KEYS: Readonly<Record<NonNullable<PreviewDRep['fixed']>, string>> = {
  abstain: 'gerovault.staking.voteAbstain',
  noConfidence: 'gerovault.staking.voteNoConfidence',
};
const VOTE_KEYS = { yes: 'governance.voteChoice.yes', no: 'governance.voteChoice.no', abstain: 'governance.voteChoice.abstain' } as const;
</script>

<style scoped>
.device-tx {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.device-tx__muted {
  color: var(--g-text-2);
}
.device-tx__outputs {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.device-tx__output {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--g-s-1) var(--g-s-3);
}
.device-tx__address {
  flex: 1 1 100%;
  overflow-wrap: anywhere;
}
.device-tx__change {
  padding: 0 var(--g-s-2);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-chip);
}
.device-tx__token {
  display: flex;
  flex: 1 1 100%;
  gap: var(--g-s-2);
  justify-content: space-between;
  overflow-wrap: anywhere;
}
.device-tx__line {
  display: flex;
  flex-direction: column;
  overflow-wrap: anywhere;
}
.device-tx__line + .device-tx__line {
  margin-top: var(--g-s-2);
}
.device-tx__facts {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: var(--g-s-2) var(--g-s-3);
  margin: 0;
}
.device-tx__facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
