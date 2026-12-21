<template>
  <v-window-item eager>
    <v-list nav class="transparent px-0">
      <v-list-item v-if="showsPublicKey" class="px-2 py-1">
        <v-avatar class="my-0" style="align-self: self-start;">
          <v-icon
            start
            class="mr-1"
          >
            mdi-key-chain
          </v-icon>
        </v-avatar>
        <div class="py-0 g-list-content" style="align-self: self-start;">
          <v-list-item-title class="text-left">
            <h3 style="color: var(--g-text-0); font-size: 16px;">{{ inAccountGroup ? $t('accounts.accountPublicKey', { index: loggedWallet?.accountIndex ?? 0 }) : $t('settings.extendedPublicKey') }}</h3>
          </v-list-item-title>
          <v-list-item-subtitle class="text-left">
            {{ $t(publicKeyKind) }}
          </v-list-item-subtitle>
          <v-list-item-subtitle class="text-left">
            <CopyButton v-if="loggedWallet" :title="filters.truncate(loggedWallet?.publicKey) " :value="loggedWallet?.publicKey" x-small />
          </v-list-item-subtitle>
        </div>
        <v-avatar size="120" rounded>
          <div ref="qrCodeRef" class="security-public-key-qr" style="width: 120px; height: 120px;"></div>
        </v-avatar>
      </v-list-item>
      <!-- A Bitcoin account's watch-only descriptor (BIP-380): its key, origin and script type -->
      <BitcoinDescriptorRow v-if="loggedWallet?.chain === Blockchain.BITCOIN && showsPublicKey" :wallet="loggedWallet" />
      <!-- A Bitcoin account's names as a BIP-329 label file -->
      <!-- OX Agent: [javascript-authorization-security] contacts and the account key are exported only while the wallet is unlocked -->
      <BitcoinLabelsRow
        v-if="loggedWallet?.chain === Blockchain.BITCOIN && showsPublicKey && !walletStore.isLocked"
        :wallet="loggedWallet"
        :contacts="walletStore.contacts"
      />
      <v-list-item class="px-2 py-1" v-if="canBackup && !managedBy" @click="backupWalletDialog = true">
        <v-avatar class="my-0">
          <v-badge
            v-if="!backup"
            bordered
            dot
            color="error"
            overlap
          >
            <v-icon
              class="mr-1"
            >
              mdi-key
            </v-icon>
          </v-badge>
          <v-icon
            v-else
            start
            class="mr-1"
          >
            mdi-key
          </v-icon>
        </v-avatar>
        <div class="py-0 g-list-content">
          <v-list-item-title class="text-left">
            <h3 style="color: var(--g-text-0); font-size: 16px;">{{ $t('settings.recoveryPhrase') }}
              <v-tooltip location="top"  v-if="backup" content-class="custom-tooltip">
                <template v-slot:activator="{ props: activatorProps }">
                  <v-icon
                    color="primary"
                    size="small"
                    v-bind="activatorProps"

                  >
                    mdi-shield-check-outline
                  </v-icon>
                </template>
                <span>{{ $t('settings.yourWalletWasBackedUp') }}</span>
              </v-tooltip>
            </h3>
          </v-list-item-title>
          <v-list-item-subtitle class="text-left">
            {{ backup ? $t('settings.seedPhraseMasterKey') : $t('settings.walletBackupRequired') }}
          </v-list-item-subtitle>
        </div>
        <div class="my-0 g-list-icon" style="align-self: center">
          <v-icon size="large">
            mdi-chevron-right
          </v-icon>
        </div>
      </v-list-item>

      <!-- Import wallets and Back up wallets: new in 2.8.3, so each carries the new-feature dot
           until it has been opened once. Built like the rows around them. -->
      <v-list-item v-if="loggedWallet" class="px-2 py-1" :disabled="walletStore.isLocked || loadingBackup" data-test="security-import-wallets" @click="openImportWallets">
        <v-avatar class="my-0">
          <NotificationDot :show="isFeatureNew(IMPORT_WALLETS_FEATURE)" color="error" overlap bordered>
            <v-icon>mdi-file-import-outline</v-icon>
          </NotificationDot>
        </v-avatar>
        <div class="py-0 g-list-content">
          <v-list-item-title class="text-left">
            <h3 style="color: var(--g-text-0); font-size: 16px;">{{ t('walletImport.title') }}</h3>
          </v-list-item-title>
          <v-list-item-subtitle class="text-left text-wrap">{{ t('walletImport.subtitle') }}</v-list-item-subtitle>
        </div>
        <div class="my-0 g-list-icon" style="align-self: center"><v-icon size="large">mdi-chevron-right</v-icon></div>
      </v-list-item>
      <v-list-item v-if="loggedWallet" class="px-2 py-1" :disabled="walletStore.isLocked || loadingBackup" data-test="security-back-up-wallets" @click="handleBackupExportClick">
        <v-avatar class="my-0">
          <NotificationDot :show="isFeatureNew(BACKUP_WALLETS_FEATURE)" color="error" overlap bordered>
            <v-icon>mdi-shield-lock-outline</v-icon>
          </NotificationDot>
        </v-avatar>
        <div class="py-0 g-list-content">
          <v-list-item-title class="text-left">
            <h3 style="color: var(--g-text-0); font-size: 16px;">{{ t('walletBackup.title') }}</h3>
          </v-list-item-title>
          <v-list-item-subtitle class="text-left text-wrap">{{ t('walletBackup.subtitle') }}</v-list-item-subtitle>
        </div>
        <div class="my-0 g-list-icon" style="align-self: center"><v-icon size="large">mdi-chevron-right</v-icon></div>
      </v-list-item>
      <p v-if="backupConfigError" class="t-caption text-error" role="alert">{{ t('walletBackup.failed') }}</p>

      <!-- MPC "Sign in with Google": change recovery password -->
      <v-list-item v-if="isMpcWallet && !managedBy" class="px-2 py-1" @click="changeRecoveryPasswordDialog = true">
        <v-avatar class="my-0">
          <v-icon>mdi-form-textbox-password</v-icon>
        </v-avatar>
        <div class="py-0 g-list-content">
          <v-list-item-title class="text-left">
            <h3 style="color: var(--g-text-0); font-size: 16px;">{{ $t('security.mpcRecoveryChangeTitle') }}</h3>
          </v-list-item-title>
          <v-list-item-subtitle class="text-left">
            {{ $t('security.mpcRecoveryChangeRowSubtitle') }}
          </v-list-item-subtitle>
        </div>
        <div class="my-0 g-list-icon" style="align-self: center">
          <v-icon size="large">mdi-chevron-right</v-icon>
        </div>
      </v-list-item>

      <!-- MPC "Sign in with Google": reveal secret recovery phrase -->
      <v-list-item v-if="isMpcWallet && !managedBy" class="px-2 py-1" @click="revealRecoveryPhraseDialog = true">
        <v-avatar class="my-0">
          <v-icon>mdi-key-alert-outline</v-icon>
        </v-avatar>
        <div class="py-0 g-list-content">
          <v-list-item-title class="text-left">
            <h3 style="color: var(--g-text-0); font-size: 16px;">{{ $t('security.mpcRevealTitle') }}</h3>
          </v-list-item-title>
          <v-list-item-subtitle class="text-left">
            {{ $t('security.mpcRevealRowSubtitle') }}
          </v-list-item-subtitle>
        </div>
        <div class="my-0 g-list-icon" style="align-self: center">
          <v-icon size="large">mdi-chevron-right</v-icon>
        </div>
      </v-list-item>

      <v-list-item class="px-2 py-1" v-if="loggedWallet?.type === WalletType.Normal && !isPrfWallet && !managedBy" @click="changePasswordDialog = true">
        <v-avatar class="my-0">
          <v-icon>
            mdi-shield-key-outline
          </v-icon>
        </v-avatar>
        <div class="py-0 g-list-content">
          <v-list-item-title class="text-left">
            <h3 style="color: var(--g-text-0); font-size: 16px;">{{ $t('settings.spendingSecuritySettings') }}</h3>
          </v-list-item-title>
          <v-list-item-subtitle class="text-left">
            {{ $t('settings.modifySpendingSecuritySettings') }}
          </v-list-item-subtitle>
        </div>
        <div class="my-0 g-list-icon" style="align-self: center">
          <v-icon size="large">
            mdi-chevron-right
          </v-icon>
        </div>
      </v-list-item>

      <!-- An added account: its recovery phrase, password and lock are its account #0's -->
      <v-list-item v-if="managedBy" class="px-2 py-1" :disabled="openingManagingWallet" @click="openManagingWallet">
        <v-avatar class="my-0">
          <v-icon>mdi-shield-lock-outline</v-icon>
        </v-avatar>
        <div class="py-0 g-list-content">
          <v-list-item-title class="text-left">
            <h3 class="t-body-lg">{{ $t('accounts.groupSecurity') }}</h3>
          </v-list-item-title>
          <v-list-item-subtitle class="text-left">
            {{ $t('accounts.managedBy', { name: managedBy.name }) }}
          </v-list-item-subtitle>
        </div>
        <div class="my-0 g-list-icon" style="align-self: center">
          <v-icon size="large">mdi-chevron-right</v-icon>
        </div>
      </v-list-item>

      <!-- Lock Settings (Unlock Method + Auto-Lock) -->
      <v-list-item v-else class="px-2 py-1" @click="handleLockSettingsClick">
        <v-avatar class="my-0">
          <!-- New Feature Notification Dot -->
          <NotificationDot
            :show="isFeatureNew('settings.security.lockSettings')"
            color="error"
            overlap
            bordered
          >
            <v-icon>
              mdi-shield-lock-outline
            </v-icon>
          </NotificationDot>
        </v-avatar>
        <div class="py-0 g-list-content">
          <v-list-item-title class="text-left">
            <h3 style="color: var(--g-text-0); font-size: 16px;">
              {{ isPrfWallet ? $t('security.lockSettingsOnly') : $t('security.lockSettings') }}
            </h3>
          </v-list-item-title>
          <v-list-item-subtitle class="text-left">
            <template v-if="isMpcWallet || isPrfWallet">
              {{ $t('security.lockSummary', { method: unlockMethodText, autoLock: autoLockText }) }}
            </template>
            <template v-else>
              {{ $t('security.lockSummaryWithPassKey', { method: unlockMethodText, autoLock: autoLockText, passKey: passKeyText }) }}
            </template>
          </v-list-item-subtitle>
        </div>
        <div class="my-0 g-list-icon" style="align-self: center">
          <v-icon size="large">
            mdi-chevron-right
          </v-icon>
        </div>
      </v-list-item>

      <!-- Remote signing (cross-device) - flag-gated, Cardano software wallets -->
      <v-list-item v-if="canRemoteSigning" class="px-2 py-1" @click="handleRemoteSigningClick">
        <v-avatar class="my-0">
          <v-icon>mdi-cellphone-link</v-icon>
        </v-avatar>
        <div class="py-0 g-list-content">
          <v-list-item-title class="text-left">
            <h3 style="color: var(--g-text-0); font-size: 16px;">{{ $t('crossDevice.settings.title') }}</h3>
          </v-list-item-title>
          <v-list-item-subtitle class="text-left" :class="{ 'warning--text': remoteSigningNeedsProof }">
            {{ remoteSigningSubtitle }}
          </v-list-item-subtitle>
        </div>
        <div class="my-0 g-list-icon" style="align-self: center">
          <v-icon size="large">mdi-chevron-right</v-icon>
        </div>
      </v-list-item>

      <!-- Verify Address on Device (Hardware Wallets Only) -->
      <v-list-item
        v-if="isHardwareWallet && canVerifyAddress"
        class="px-2 py-1"
        @click="verifyAddressOnDevice"
      >
        <v-avatar class="my-0">
          <v-icon>
            mdi-shield-check
          </v-icon>
        </v-avatar>
        <div class="py-0 g-list-content">
          <v-list-item-title class="text-left">
            <h3 style="color: var(--g-text-0); font-size: 16px;">{{ $t('settings.verifyAddress') }}</h3>
          </v-list-item-title>
          <v-list-item-subtitle class="text-left">
            {{ $t('settings.verifyAddressOnDevice') }}
          </v-list-item-subtitle>
        </div>
        <div class="my-0 g-list-icon" style="align-self: center">
          <v-icon size="large">
            mdi-chevron-right
          </v-icon>
        </div>
      </v-list-item>

      <!-- Two-Factor Authentication - DISABLED FOR NOW (see 2FA_IMPLEMENTATION_PLAN.md) -->
      <template v-if="false">
        <v-list-item class="px-2 py-1" @click="twoFactorDialog = true">
          <v-avatar class="my-0">
            <v-icon>
              mdi-two-factor-authentication
            </v-icon>
          </v-avatar>
          <div class="py-0 g-list-content">
            <v-list-item-title class="text-left">
              <h3 style="color: var(--g-text-0); font-size: 16px;">{{ $t('security.twoFactorAuth') }}</h3>
            </v-list-item-title>
            <v-list-item-subtitle class="text-left">
              {{ twoFactorEnabled ? $t('security.2FAEnabled') : $t('security.2FADisabled') }}
            </v-list-item-subtitle>
          </div>
          <div class="my-0 g-list-icon" style="align-self: center">
            <v-icon size="large">
              mdi-chevron-right
            </v-icon>
          </div>
        </v-list-item>

        <v-divider />
      </template>
      <v-list-item>
        <v-avatar size="30" class="my-0 ml-1 mr-5" rounded="0">
          <v-img :src="assets.cardanoShieldLogo" :alt="$t('common.cardanoShieldLogo')"  />
        </v-avatar>
        <div class="g-list-content">
          <v-list-item-title class="text-left"><h2>Cardano Shield<v-icon>mdi-external-link</v-icon></h2></v-list-item-title>
        </div>
      </v-list-item>
      <v-list-item class="px-2 py-1">
        <v-avatar class="my-0">
          <v-icon>
            mdi-security
          </v-icon>
        </v-avatar>
        <div class="py-0 g-list-content">
          <v-list-item-title class="text-left">
            <h3 style="color: var(--g-text-0); font-size: 16px;">{{ $t('settings.websiteProtection') }}</h3>
          </v-list-item-title>
          <v-list-item-subtitle class="text-left">
            {{ $t('settings.protectAgainstMalicious') }}
          </v-list-item-subtitle>
        </div>
        <div class="my-0 g-list-action">
          <ToggleSwitch text-left="OFF" text-right="ON" font-size="10px" v-model="websiteProtection" :label="$t('settings.websiteProtection')" />
        </div>
      </v-list-item>
    </v-list>

    <OwnershipProofSettingsRow
      v-if="OWNERSHIP_ENABLED && active && !walletStore.isLocked && !backupWalletDialog && !exportOpen && !revealRecoveryPhraseDialog && isOwnershipWallet(loggedWallet)"
      :key="[loggedWallet.id, loggedWallet.publicKey, secretsWalletId(loggedWallet), loggedWallet.encryptionMethod, loggedWallet.webAuthnCredentialId].join(':')"
      :wallet-id="loggedWallet.id"
      :account-public-key="loggedWallet.publicKey"
      :secrets-id="secretsWalletId(loggedWallet)"
      :prf="(managedBy ?? loggedWallet).encryptionMethod === 'prf'"
      :wallet-name="walletDisplayName(loggedWallet, geroStore.wallets)"
    />

    <!-- Verification Overlay -->
    <v-overlay
      :model-value="showVerificationOverlay"
      opacity="0.95"
      z-index="9999"
    >
      <v-card class="verification-card px-3 pa-2 liquid-glass" elevation="8" max-width="400" rounded="lg">
        <v-card-title class="justify-center">
          <v-icon start color="primary" size="large">mdi-lock-check</v-icon>
          {{ getVerifyTitle(unlockMethod) }}
        </v-card-title>

        <v-card-text class="pt-4">
          <!-- PIN Verification -->
          <div v-if="unlockMethod === 'pin'" class="text-center">
            <v-card class="transparent" flat>
              <v-card-text class="text-center px-0">
                <v-tooltip :open-on-hover="false" :open-on-focus="false" :open-on-click="false" location="top"
                  v-model="tooltip.enabled"

                  color="red"
                >
                  <template v-slot:activator="{ props: activatorProps }">
                    <v-otp-input v-bind="activatorProps"
                      ref="verificationPinInput"
                      v-model="verificationInput"
                      :length="pinLength"
                      type="password"
                      @finish="handleVerificationPinFinish"
                    ></v-otp-input>
                  </template>
                  <span>{{ tooltip.text }}</span>
                </v-tooltip>
              </v-card-text>
            </v-card>
          </div>

          <!-- Pattern Verification -->
          <div v-else-if="unlockMethod === 'pattern'" class="text-center">
            <div class="caption mb-4">{{ $t('security.drawCurrentPattern') }}</div>
            <pattern-lock
              v-model="verificationPattern"
              @complete="handleVerificationPatternComplete"
            />
          </div>

          <!-- Password Verification -->
          <div v-else-if="unlockMethod === 'password'">
            <v-tooltip :open-on-hover="false" :open-on-focus="false" :open-on-click="false" location="top"
              v-model="tooltip.enabled"

              color="red"
            >
              <template v-slot:activator="{ props: activatorProps }">
                <v-text-field v-bind="activatorProps"
                  ref="verificationPasswordInput"
                  v-model="verificationInput"
                  :label="$t('security.spendingPassword')"
                  :type="showPassword ? 'text' : 'password'"
                  :rules="[rules.required()]"
                  variant="outlined"
                  density="compact"
                  hide-details
                  :disabled="verifying"
                  @keydown.enter.stop="handleVerificationPasswordSubmit"
                >
                  <template v-slot:append-inner>
                    <v-icon @click="showPassword = !showPassword" tabindex="-1">
                      {{ showPassword ? 'mdi-eye' : 'mdi-eye-off' }}
                    </v-icon>
                  </template>
                  <template v-slot:append>
                    <v-btn
                      block
                      variant="outlined"
                      size="small"
                      color="primary"
                      class="ml-2 px-1"
                      style="height: 40px;"
                      @click="handleVerificationPasswordSubmit"
                      :loading="verifying"
                      :disabled="verifying"
                    >
                      <v-icon>
                        mdi-arrow-right
                      </v-icon>
                    </v-btn>
                  </template>
                </v-text-field>
              </template>
              <span>{{ tooltip.text }}</span>
            </v-tooltip>
          </div>

          <!-- PassKey Option (if enabled) -->
          <div v-if="passKeyForUnlock && webAuthnCredentialId" class="text-center mt-4">
            <v-btn
              size="small"
              variant="text"
              color="primary"
              @click="handleVerificationPassKeyAuth"
              :loading="passKeyVerifying"
              :disabled="verifying"
            >
              <v-avatar size="18" class="mr-2">
                <v-img
                  :src="assets.passKeySvg"

                  class="passkey-icon"
                  :style="{
                    width: '18px',
                    height: '18px',
                    filter: 'brightness(0) saturate(100%) invert(71%) sepia(43%) saturate(4033%) hue-rotate(146deg) brightness(95%) contrast(103%)',
                    opacity: passKeyVerifying ? '0.5' : 1,
                  }"
                  tabindex="-1"
                />
              </v-avatar>
              {{ $t('security.usePassKey') }}
            </v-btn>
          </div>
        </v-card-text>

        <v-card-actions class="px-4 pb-4 pt-0">
          <v-btn
            block
            variant="text"
            plain
            size="small"
            @click="cancelVerification"
            :disabled="verifying"
            color="error"
          >
            {{ $t('common.cancel') }}
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-overlay>

    <WalletBackupDialog v-if="exportOpen && active && loggedWallet && !walletStore.isLocked" @close="exportOpen = false" />
    <BackupWalletDialog :is-open="backupWalletDialog" @close="backupWalletDialog = false" />
    <ChangePasswordDialog :is-open="changePasswordDialog" @close="changePasswordDialog = false" />
    <RemoteSigningDialog :is-open="remoteSigningDialog" @close="remoteSigningDialog = false" />
    <ChangeRecoveryPasswordDialog :is-open="changeRecoveryPasswordDialog" @close="changeRecoveryPasswordDialog = false" />
    <RevealRecoveryPhraseDialog :is-open="revealRecoveryPhraseDialog" @close="revealRecoveryPhraseDialog = false" />

    <!-- Lock Settings Dialog (Unlock Method + Auto-Lock) -->
    <LockSettingsDialog
      v-model="securitySettingsDialog"
      :reload-trigger="lockSettingsReloadTrigger"
      @setup-unlock-method="handleUnlockMethodSelect"
      @updated="loadSecurityConfig"
    />
    <PinSetupDialog v-model="pinSetupDialog" @updated="handleSecuritySetupComplete" />
    <PatternSetupDialog v-model="patternSetupDialog" @updated="handleSecuritySetupComplete" />
    <LockPasswordSetupDialog v-model="lockPasswordSetupDialog" @updated="handleSecuritySetupComplete" />

    <!-- 2FA Dialog -->
    <TwoFactorSetupDialog v-model="twoFactorDialog" @updated="loadSecurityConfig" />
  </v-window-item>
</template>
<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import { passwordCheckFailure } from '@/shared/utils/passwordCheck';
import { ref, computed, defineAsyncComponent, onMounted, nextTick, toRefs, watch } from 'vue';
import BackupWalletDialog from '@/modules/navigation/dialogs/BackupWalletDialog.vue';
import ChangePasswordDialog from '@/modules/dashboard/dialogs/ChangePasswordDialog.vue';
import RemoteSigningDialog from '@/modules/dashboard/dialogs/RemoteSigningDialog.vue';
import ChangeRecoveryPasswordDialog from '@/modules/dashboard/dialogs/ChangeRecoveryPasswordDialog.vue';
import RevealRecoveryPhraseDialog from '@/modules/dashboard/dialogs/RevealRecoveryPhraseDialog.vue';
import LockSettingsDialog from '@/modules/dashboard/dialogs/LockSettingsDialog.vue';
import PinSetupDialog from '@/modules/dashboard/dialogs/PinSetupDialog.vue';
import PatternSetupDialog from '@/modules/dashboard/dialogs/PatternSetupDialog.vue';
import LockPasswordSetupDialog from '@/modules/dashboard/dialogs/LockPasswordSetupDialog.vue';
import TwoFactorSetupDialog from '@/modules/dashboard/dialogs/TwoFactorSetupDialog.vue';
import PatternLock from '@/modules/dashboard/components/PatternLock.vue';
import { Blockchain, WalletType } from '@/models/types';
import QRCodeStyling from 'qr-code-styling';
import assets from '@/utils/assets';
import { Options } from 'qr-code-styling';
import CopyButton from '@/shared/components/CopyButton.vue';
import BitcoinDescriptorRow from '@/modules/dashboard/components/BitcoinDescriptorRow.vue';
import BitcoinLabelsRow from '@/modules/dashboard/components/BitcoinLabelsRow.vue';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import filters from '@/shared/utils/filters';
import WalletStore, { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { remoteSigningStore } from '@/stores/remoteSigningStore';
import { BackgroundResponse, Messaging, VerifyPasswordResponse } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { dispatchTrezor } from '@/shared/utils/trezorDispatch';
import rules from '@/utils/rules';
import NotificationDot from '@/shared/components/NotificationDot.vue';
import {
  BACKUP_WALLETS_FEATURE, IMPORT_WALLETS_FEATURE, isFeatureNew, markFeatureAsSeen,
} from '@/shared/composables/useFeatureNotifications';
import { getErrorMessage } from '@/shared/utils/errorHandler';
import { geroStore } from '@/stores/geroStore';
import { accountGroup, parentWallet, secretsWalletId, walletDisplayName } from '@/shared/utils/walletAccount';

import { isOwnershipWallet } from '@/chrome/ownershipProofEligibility';
import { OWNERSHIP_ENABLED } from '@/chains/cardano/ownership/buildFlags';

// The settings window keeps inactive tabs mounted. End the session on exit.
const props = defineProps<{ active?: boolean }>();
const emit = defineEmits<{ 'import-wallets': [] }>();

function openImportWallets() {
  markFeatureAsSeen(IMPORT_WALLETS_FEATURE);
  emit('import-wallets');
}
defineExpose({ openBackup: handleBackupExportClick });
const WalletBackupDialog = defineAsyncComponent(() => import('@/modules/dashboard/dialogs/WalletBackupDialog.vue'));
const exportOpen = ref(false);
const loadingBackup = ref(false);
const backupConfigError = ref(false);
let verificationEpoch = 0;
const { t } = useTranslation();
const backupWalletDialog = ref<boolean>(false);
const changePasswordDialog = ref<boolean>(false);
const remoteSigningDialog = ref<boolean>(false);
const changeRecoveryPasswordDialog = ref<boolean>(false);
const revealRecoveryPhraseDialog = ref<boolean>(false);
// After the verification overlay succeeds, which dialog to open.
const verificationTarget = ref<'lockSettings' | 'remoteSigning' | 'walletBackup'>('lockSettings');
const securitySettingsDialog = ref<boolean>(false);
const pinSetupDialog = ref<boolean>(false);
const patternSetupDialog = ref<boolean>(false);
const lockPasswordSetupDialog = ref<boolean>(false);
const twoFactorDialog = ref<boolean>(false);

// Reload trigger for LockSettingsDialog
const lockSettingsReloadTrigger = ref<number>(0);

const OwnershipProofSettingsRow = OWNERSHIP_ENABLED
  ? defineAsyncComponent(() => import('./OwnershipProofSettingsRow.vue')) : undefined;
const { loggedWallet, config } = toRefs(walletStore);

// Security config from wallet database
const unlockMethod = ref<string | null>(null);
const twoFactorEnabled = ref<boolean>(false);
const autoLockMinutes = ref<number>(0);
const passKeyForUnlock = ref<boolean>(false);
const passKeyForPasswordAutofill = ref<boolean>(false);

// Verification overlay state
const showVerificationOverlay = ref<boolean>(false);
const verificationInput = ref<string>('');
const verificationPattern = ref<number[]>([]);
const verifying = ref<boolean>(false);
const passKeyVerifying = ref<boolean>(false);
const showPassword = ref<boolean>(false);
const pinLength = ref<number>(6);
const webAuthnCredentialId = ref<string | null>(null);

// Template refs for verification inputs
const verificationPinInput = ref(null);
const verificationPasswordInput = ref<{ focus: () => void } | null>(null);

const backup = computed(() => config.value?.backup || false);
const websiteProtection = computed({
  get() {
    return config.value?.websiteProtection !== undefined ? config.value.websiteProtection : true;
  },
  set(value) {
    WalletStore.setWebsiteProtection(value);
  }
});

// One whole title per method rather than "Verify" + method name: the glued form
// kept English word order and mid-sentence title case in other languages.
const getVerifyTitle = (method: string | null) => {
  switch (method) {
    case 'password':
      return t('security.verifySpendingPassword');
    case 'pin':
      return t('security.verifyPin');
    case 'pattern':
      return t('security.verifyPattern');
    default:
      return t('security.verify');
  }
};

const isPrfWallet = computed(() => loggedWallet.value?.encryptionMethod === 'prf');

// An account added under another record keeps none of the group's secrets or
// security settings: they are its account #0's, edited there.
const managedBy = computed(() => (loggedWallet.value ? parentWallet(loggedWallet.value, geroStore.wallets) : null));
const inAccountGroup = computed(() => !!loggedWallet.value && accountGroup(loggedWallet.value, geroStore.wallets).length > 1);
const openingManagingWallet = ref(false);
async function openManagingWallet() {
  const wallet = managedBy.value;
  if (!wallet || openingManagingWallet.value) return;
  openingManagingWallet.value = true;
  try {
    await Messaging.sendToBackgroundFromOptions({ method: MessageTypes.LOGIN, data: { wallet } });
  } finally {
    openingManagingWallet.value = false;
  }
}

// MPC "Sign in with Google" wallet: unlock is Google sign-in + the secret
// chosen at creation, not a local unlock method / config-table passkey. The
// lock-settings row therefore shows only the auto-lock summary (matching the
// reduced dialog), not the misleading "Unlock Method: None • PassKey: Not
// configured" the generic branch would render.
const isMpcWallet = computed(() => loggedWallet.value?.encryptionMethod === 'mpc');

const canBackup = computed(() => {
  return loggedWallet.value?.type === WalletType.Normal && WalletStore.hasBackup();
});

// The public key row: a Bitcoin wallet's key is a secp256k1 BIP32 account xpub, the
// Cardano-family chains' an Ed25519 extended key. A Midnight wallet's publicKey is a
// JSON of its addresses, not a key, so it gets no row.
// The account key reaches the page from the extension's private copy after the page
// mounts, and a watch wallet has none: the row (and its QR) waits for a key.
const publicKeyText = computed(() => (loggedWallet.value?.publicKey ? String(loggedWallet.value.publicKey) : ''));
const showsPublicKey = computed(() => loggedWallet.value?.chain !== Blockchain.MIDNIGHT && !!publicKeyText.value);
const publicKeyKind = computed(() =>
  loggedWallet.value?.chain === Blockchain.BITCOIN ? 'settings.bitcoinExtendedKey' : 'settings.ed25519ExtendedKey',
);

// Remote signing: shown for Cardano software wallets when the server flag is on.
const canRemoteSigning = computed(() =>
  featureFlagsStore.isCrossDeviceSigningEnabled() &&
  loggedWallet.value?.chain === Blockchain.CARDANO &&
  loggedWallet.value?.type === WalletType.Normal,
);

// Remote signing is on but this device has no valid wallet-control proof (never
// produced, storage cleared, or rejected by the relay). Tapping the row opens the
// existing auth step, which signs a fresh one; without it the relay will stop
// registering this browser once it enforces proofs.
const remoteSigningNeedsProof = computed(() => remoteSigningStore.needsProof());

const remoteSigningSubtitle = computed(() => {
  const s = remoteSigningStore.state.settings;
  if (!s.enabled) return t('crossDevice.settings.subtitleOff');
  if (remoteSigningNeedsProof.value) return t('crossDevice.settings.reconfirmSubtitle');
  const count = Object.keys(s.trustedDevices).length;
  const policyText = s.policy === 'require_remote'
    ? t('crossDevice.settings.policyRequire')
    : t('crossDevice.settings.policyAsk');
  return t('crossDevice.settings.subtitleOn', { count, policy: policyText });
});

// Computed properties for security settings display
const unlockMethodText = computed(() => {
  if (!unlockMethod.value) {
    return t('security.none');
  }

  switch (unlockMethod.value) {
    case 'passkey':
      return t('security.passkey');
    case 'password':
      return t('security.spendingPassword');
    case 'pin':
      return t('security.pin');
    case 'pattern':
      return t('security.pattern');
    default:
      return t('security.none');
  }
});

const autoLockText = computed(() => {
  if (autoLockMinutes.value === 0) {
    return t('security.never');
  }

  if (autoLockMinutes.value === 1) {
    return t('security.1Minute');
  }

  if (autoLockMinutes.value < 60) {
    return t('security.xMinutes', { minutes: autoLockMinutes.value });
  }

  const hours = Math.floor(autoLockMinutes.value / 60);
  if (hours === 1) {
    return t('security.1Hour');
  }

  return t('security.xHours', { hours });
});

const passKeyText = computed(() => {
  const features: string[] = [];

  if (passKeyForUnlock.value) {
    features.push(t('security.unlockFeature'));
  }

  if (passKeyForPasswordAutofill.value && loggedWallet.value?.type === WalletType.Normal) {
    features.push(t('security.passwordAutofill'));
  }

  if (features.length === 0) {
    return t('security.notConfigured');
  }

  return features.join(', ');
});

// Hardware wallet address verification
const isHardwareWallet = computed(() => {
  return loggedWallet.value?.type === WalletType.Ledger ||
         loggedWallet.value?.type === WalletType.Trezor ||
         loggedWallet.value?.type === WalletType.Keystone;
});

const canVerifyAddress = computed(() => {
  // Only Ledger and Trezor have screens to display addresses
  // Keystone is air-gapped and doesn't support address verification via app
  return (loggedWallet.value?.type === WalletType.Ledger ||
          loggedWallet.value?.type === WalletType.Trezor) &&
         loggedWallet.value?.chain === Blockchain.BITCOIN;
});

const verifyAddressOnDevice = async () => {
  if (!loggedWallet.value || !canVerifyAddress.value) return;

  try {
    const addressType = loggedWallet.value.addressType || 'segwit';
    const accountIndex = 0;
    const addressIndex = 0;
    const isChange = false;
    // The network picks the path's coin type: the device shows the address the wallet does.
    const { network } = loggedWallet.value;

    if (loggedWallet.value.type === WalletType.Ledger) {
      // Verify address on Ledger
      const ledger = await import('@/shared/utils/ledger');
      await ledger.default.verifyBitcoinAddress(addressType, accountIndex, addressIndex, isChange, true, network);
    } else if (loggedWallet.value.type === WalletType.Trezor) {
      // Verify address on Trezor
      const data = {
        method: 'verifyBitcoinAddress',
        addressType,
        accountIndex,
        addressIndex,
        isChange,
        network,
      };
      const response = (featureFlagsStore.state.flags.isTrezorWebUsbEnabled
        ? await dispatchTrezor(data)
        : await Messaging.sendToBackgroundFromOptions({
          method: MessageTypes.TREZOR,
          data,
        })) as BackgroundResponse<VerifyPasswordResponse>;

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to verify address on Trezor');
      }
    }
  } catch (error: unknown) {
    console.error('Error verifying address:', error);
    // Error handling is done in the hardware wallet utilities
  }
};

// Load security config from wallet database. An added account's lock settings
// are its account #0's, so they are read from there, as the drawer and the lock
// screen read them; the Remote Signing gate below verifies against the same.
async function loadSecurityConfig() {
  try {
    if (!loggedWallet.value) return false;

    const { getDb } = await import('@/db/wallet-db');
    const db = await getDb(secretsWalletId(loggedWallet.value));
    const configTable = db.table('config');

    const unlockMethodConfig = await configTable.where({ key: 'unlockMethod' }).first();
    const twoFactorConfig = await configTable.where({ key: 'twoFactorEnabled' }).first();
    const autoLockConfig = await configTable.where({ key: 'autoLockMinutes' }).first();
    const passKeyUnlockConfig = await configTable.where({ key: 'passKeyForUnlock' }).first();
    const passKeyAutofillConfig = await configTable.where({ key: 'passKeyForPasswordAutofill' }).first();
    const webAuthnCredentialConfig = await configTable.where({ key: 'webAuthnCredentialId' }).first();

    unlockMethod.value = unlockMethodConfig?.value || null;
    twoFactorEnabled.value = twoFactorConfig?.value || false;
    autoLockMinutes.value = autoLockConfig?.value || 0;
    passKeyForUnlock.value = passKeyUnlockConfig?.value || false;
    passKeyForPasswordAutofill.value = passKeyAutofillConfig?.value || false;
    webAuthnCredentialId.value = webAuthnCredentialConfig?.value || null;

    // Dispatch custom event to notify NavigationDrawer of security settings change
    window.dispatchEvent(new CustomEvent('security-settings-updated', {
      detail: { unlockMethod: unlockMethod.value }
    }));
    return true;
  } catch (error) {
    console.error('Error loading security config:', error);
    unlockMethod.value = null;
    twoFactorEnabled.value = false;
    autoLockMinutes.value = 0;
    passKeyForUnlock.value = false;
    passKeyForPasswordAutofill.value = false;
    webAuthnCredentialId.value = null;
    return false;
  }
}

// Handle unlock method selection
function handleUnlockMethodSelect(method: string) {
  if (method === 'pin') {
    pinSetupDialog.value = true;
  } else if (method === 'pattern') {
    patternSetupDialog.value = true;
  } else if (method === 'password') {
    lockPasswordSetupDialog.value = true;
  }
}

// Reload LockSettingsDialog when PIN/Pattern setup completes
function handleSecuritySetupComplete() {
  loadSecurityConfig();
  lockSettingsReloadTrigger.value++;
}

// Open the dialog the verification was requested for.
function openVerifiedTarget() {
  if (verificationTarget.value === 'walletBackup') {
    exportOpen.value = !!(props.active && loggedWallet.value && !walletStore.isLocked);
  } else if (verificationTarget.value === 'remoteSigning') {
    remoteSigningDialog.value = true;
  } else {
    securitySettingsDialog.value = true;
  }
}

// Shared "verify current unlock method, then open the target dialog" flow. When no
// unlock method is configured, opens directly (nothing to verify against).
async function startVerifiedOpen() {
  const epoch = ++verificationEpoch;
  const passkeyOnly = verificationTarget.value === 'walletBackup' && passKeyForUnlock.value;
  if (!unlockMethod.value && !passkeyOnly) {
    openVerifiedTarget();
    return;
  }

  // Load PIN length for verification
  try {
    const wallet = loggedWallet.value;
    if (!wallet) return;

    const { getDb } = await import('@/db/wallet-db');
    const db = await getDb(secretsWalletId(wallet));
    const configTable = db.table('config');
    const pinLengthConfig = await configTable.where({ key: 'pinLength' }).first();
    pinLength.value = pinLengthConfig?.value || 6;
  } catch (error) {
    console.error('Error loading PIN length:', error);
    pinLength.value = 6;
  }

  if (epoch !== verificationEpoch) return;
  // Show verification overlay
  showVerificationOverlay.value = true;
  verificationInput.value = '';
  verificationPattern.value = [];
}

// Verify the current wallet's configured lock, just as for Remote Signing.
// A failed or pending settings read must never count as "no lock configured".
async function handleBackupExportClick() {
  if (!props.active || !loggedWallet.value || walletStore.isLocked || loadingBackup.value || showVerificationOverlay.value) return;
  markFeatureAsSeen(BACKUP_WALLETS_FEATURE);
  const epoch = ++verificationEpoch;
  backupConfigError.value = false;
  loadingBackup.value = true;
  try {
    const loaded = await loadSecurityConfig();
    if (epoch !== verificationEpoch) return;
    if (!loaded || (!unlockMethod.value && passKeyForUnlock.value && !webAuthnCredentialId.value)) {
      backupConfigError.value = true;
      return;
    }
    verificationTarget.value = 'walletBackup';
    await startVerifiedOpen();
  } finally {
    loadingBackup.value = false;
  }
}

watch([() => props.active, () => loggedWallet.value?.id, () => walletStore.isLocked], () => {
  exportOpen.value = false;
  backupConfigError.value = false;
  cancelVerification();
}, { flush: 'sync' });

// Handle Lock Settings button click
async function handleLockSettingsClick() {
  verificationTarget.value = 'lockSettings';
  await startVerifiedOpen();
}

// Handle Remote Signing button click (auth-gated like Lock Settings)
async function handleRemoteSigningClick() {
  verificationTarget.value = 'remoteSigning';
  await startVerifiedOpen();
}

// Verification handlers
async function handleVerificationPinFinish(pin: string) {
  verificationInput.value = pin;
  await verifyCurrentMethod();
}

async function handleVerificationPatternComplete(patternData: number[]) {
  verificationPattern.value = patternData;
  await verifyCurrentMethod();
}

async function handleVerificationPasswordSubmit() {
  await verifyCurrentMethod();
}

async function verifyCurrentMethod() {
  const epoch = verificationEpoch;
  verifying.value = true;
  try {
    const wallet = loggedWallet.value;
    if (!wallet) throw new Error('No wallet logged in');

    const { getDb } = await import('@/db/wallet-db');
    const db = await getDb(secretsWalletId(wallet));
    const configTable = db.table('config');

    let isValid = false;

    if (unlockMethod.value === 'pin') {
      const { verifyPin } = await import('@/shared/utils/security');
      const pinHashConfig = await configTable.where({ key: 'pinHash' }).first();
      const storedHash = pinHashConfig?.value;
      if (storedHash) {
        isValid = await verifyPin(verificationInput.value, storedHash);
      }
      if (!isValid) {
        tooltip.value.text = t('security.incorrectPin');
        enableToolTip();
      }
    } else if (unlockMethod.value === 'pattern') {
      const { verifyPattern } = await import('@/shared/utils/security');
      const encryptedPatternHashConfig = await configTable.where({ key: 'encryptedPatternHash' }).first();
      const storedHash = encryptedPatternHashConfig?.value;
      if (storedHash) {
        isValid = await verifyPattern(verificationPattern.value, storedHash);
      }
      if (!isValid) {
        tooltip.value.text = t('security.incorrectPattern');
        enableToolTip();
      }
    } else if (unlockMethod.value === 'password') {
      if (isPrfWallet.value) {
        // PRF wallet: verify against lockPasswordHash (same pattern as PIN verification)
        try {
          const lockPasswordHashConfig = await configTable.where({ key: 'lockPasswordHash' }).first();
          if (!lockPasswordHashConfig?.value) {
            tooltip.value.text = t('security.lockPasswordNotConfigured');
            enableToolTip();
            return;
          }
          const { verifyPin } = await import('@/shared/utils/security');
          isValid = await verifyPin(verificationInput.value, lockPasswordHashConfig.value);
          if (!isValid) {
            tooltip.value.text = t('security.wrongLockPassword');
            enableToolTip();
          }
        } catch (error) {
          console.error('Error verifying lock password:', error);
          isValid = false;
        }
      } else {
        // Normal wallet: verify spending password via background
        try {
          const passwordVerification = await Messaging.sendToBackgroundFromOptions({
            method: MessageTypes.VERIFY_SPENDING_PASSWORD,
            data: { password: verificationInput.value }
          }) as BackgroundResponse<VerifyPasswordResponse>;
          isValid = passwordVerification.data.success;
          if (!isValid) {
            tooltip.value.text = passwordCheckFailure(passwordVerification, t('errors.wrongPassword'));
            enableToolTip();
          }
        } catch (error) {
          isValid = false;
        }
      }
    }
    if (epoch !== verificationEpoch || !showVerificationOverlay.value) return;
    if (isValid) {
      // Verification successful, open the requested settings dialog
      showVerificationOverlay.value = false;
      verificationInput.value = '';
      verificationPattern.value = [];
      openVerifiedTarget();
    } else {
      verificationInput.value = '';
      verificationPattern.value = [];
    }
  } catch (error: unknown) {
    console.error('Verification error:', error);
  } finally {
    verifying.value = false;
  }
}

const tooltip = ref({
  enabled: false,
  text: t('errors.wrongPassword'),
});

const enableToolTip = () => {
  tooltip.value.enabled = true;
  setTimeout(() => {
    tooltip.value.enabled = false;
  }, 3000);
}

// Handle PassKey verification
async function handleVerificationPassKeyAuth() {
  const epoch = verificationEpoch;
  passKeyVerifying.value = true;
  try {
    console.log('🔐 Starting PassKey authentication for verification overlay');

    if (!webAuthnCredentialId.value) {
      console.error('No WebAuthn credential ID found');
      return;
    }

    const { authenticateWebAuthn } = await import('@/shared/utils/security');
    const authenticated = await authenticateWebAuthn(webAuthnCredentialId.value);

    if (epoch !== verificationEpoch || !showVerificationOverlay.value) return;
    if (authenticated) {
      console.log('✅ PassKey verification successful - opening settings');
      // Verification successful, open the requested settings dialog
      showVerificationOverlay.value = false;
      verificationInput.value = '';
      verificationPattern.value = [];
      openVerifiedTarget();
    } else {
      console.error('❌ PassKey verification failed');
      tooltip.value.text = t('security.passKeyAuthFailed');
      enableToolTip();
    }
  } catch (error: unknown) {
    console.error('❌ PassKey verification error:', error);
    tooltip.value.text = getErrorMessage(error, t('security.passKeyAuthFailed'));
    enableToolTip();
  } finally {
    passKeyVerifying.value = false;
  }
}

function cancelVerification() {
  verificationEpoch++;
  showVerificationOverlay.value = false;
  verificationInput.value = '';
  verificationPattern.value = [];
}

const qrCodeRef = ref<HTMLElement|null>(null)

// QR-center Gero logo.
const qrLogo = computed(() => assets.geroLogo);

const options = computed((): Partial<Options> => ({
  width: 170,
  height: 170,
  type: 'svg',
  data: publicKeyText.value,
  image: qrLogo.value,
  margin: 2,
  qrOptions: {
    typeNumber: 0,
    mode: 'Byte',
    errorCorrectionLevel: 'Q',
  },
  imageOptions: {
    hideBackgroundDots: true,
    imageSize: 0.5,
    margin: 10,
    crossOrigin: 'anonymous',
  },
  backgroundOptions: {
    color: '#ffffff', // theme-invariant: scanners need the QR on white
  },
  cornersSquareOptions: {
    type: 'extra-rounded',
  },
  cornersDotOptions: {
    type: 'dot',
  },
}));
let qrCode: QRCodeStyling | null = null;
let qrHost: HTMLElement | null = null;

// Draw the QR once its box is on screen and a key is known, and redraw it when the
// key changes (it arrives after mount, or the row was re-created).
watch([qrCodeRef, options], ([el]) => {
  if (!el || !publicKeyText.value) return;
  if (!qrCode) qrCode = new QRCodeStyling(options.value);
  else qrCode.update(options.value);
  if (qrHost !== el) {
    qrCode.append(el);
    qrHost = el;
  }
}, { flush: 'post', immediate: true });

onMounted(async () => {

  // Load security config
  await loadSecurityConfig();

  // Warm the remote-signing settings so the row subtitle is accurate.
  if (canRemoteSigning.value) {
    void remoteSigningStore.ensureLoaded();
  }
})

// Watch for overlay visibility and auto-focus the appropriate input
watch(showVerificationOverlay, async (newValue) => {
  if (newValue) {
    // Wait for the overlay and inputs to render
    await nextTick();

    // Focus the appropriate input based on unlock method
    if (unlockMethod.value === 'pin' && verificationPinInput.value) {
      // For v-otp-input, focus the first input field
      verificationPinInput.value.focus();
    } else if (unlockMethod.value === 'password' && verificationPasswordInput.value) {
      // For v-text-field, use the focus method
      verificationPasswordInput.value.focus();
    }
    // Pattern lock doesn't need focus as it's already interactive
  }
});
</script>
<style scoped>
/* Vuetify no longer scales nested SVGs to their avatar's dimensions. Keep
   the complete QR viewBox visible instead of clipping its 170px drawing. */
.security-public-key-qr :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
}

/* Make PIN password dots bigger and textboxes square */
.verification-card :deep(.v-otp-input) {
  display: inline-flex !important;
  justify-content: center;
  width: auto !important;
}

.verification-card :deep(.v-otp-input__content) {
  gap: 12px;
  padding: 0;
  width: auto;
  max-width: none;
  height: 56px !important;
}

.verification-card :deep(.v-otp-input .v-field) {
  width: 56px !important;
  min-width: 56px;
  max-width: 56px !important;
  flex: 0 0 56px !important;
  border-radius: 8px !important;
}

.verification-card :deep(.v-otp-input__field) {
  font-size: 32px !important;
  font-weight: bold !important;
}

/* The former append-outer slot is the native append cell. */
:deep(.v-input__append) {
  margin: 0!important;
}
</style>
