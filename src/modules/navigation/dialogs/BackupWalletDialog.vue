<template>
  <BaseDialog
    :title="t('settings.recoveryPhrase')"
    :subtitle="backup ? t('settings.seedPhraseMasterKey') : t('settings.walletBackupRequired')"
    solid
    :is-open="props.isOpen"
    @close="approval.invalidate(); $emit('close')"
    scrollable
    max-width="850"
    :width="598"
    :min-height="0"
    :persistent="persistent"
    icon="mdi-key"
  >
    <v-card-title class="pa-0" style="font-size: 12px">
      <v-stepper
        v-model="step"
        flat
        style="background-color: transparent; width: 100%; height: 36px;"
        non-linear
      >
        <v-stepper-header style="box-shadow: none; height: 32px" >
          <v-stepper-item
            class="py-0"
            :complete="step > 1"
            :value="1"
          >
            {{ t('navigation.seedPhraseStep') }}
          </v-stepper-item>
          <v-divider></v-divider>
          <v-stepper-item
            class="py-0"
            :complete="step > 2"
            :value="2"
          >
            {{ t('navigation.confirmPhrase') }}
          </v-stepper-item>
        </v-stepper-header>
      </v-stepper>
    </v-card-title>
    <v-card-text class="pa-0">
      <v-stepper
        v-model="step"
        flat
        style="background-color: transparent;"
        non-linear
      >
        <v-stepper-header style="display: none">
          <v-stepper-item
            :complete="step > 1"
            :value="1"
          >
            {{ $t('navigation.walletCreation') }}
          </v-stepper-item>
          <v-divider></v-divider>
          <v-stepper-item
            :complete="step > 2"
            :value="2"
          >
            Seed Phrase
          </v-stepper-item>
          <v-divider></v-divider>
          <v-stepper-item
            :value="3"
          >
            Confirm Phrase
          </v-stepper-item>
        </v-stepper-header>
        <v-stepper-window :model-value="step" class="ma-0">
          <v-stepper-window-item :value="1" style="text-align: -webkit-center;" class="pa-0">
            <v-form ref="form2" v-model="valid">
              <v-card flat class="transparent" style="max-width: 556px; min-height: 500px;">
                <v-card-text class="pa-0 text-left">
                  <v-alert
                    color="error"
                    density="compact"
                    variant="outlined"
                    type="error"
                    prominent
                    border="start"
                  >
                    <ul>
                      <li>{{ $t('wallet.backupWriteDownOrder') }}</li>
                      <li>{{ $t('wallet.backupNeededToRestore') }}</li>
                      <li>{{ $t('wallet.saveSeedPhraseSafe') }}</li>
                    </ul>
                  </v-alert>
                  <!-- Reserve room for authentication after reset clears every seed word. -->
                  <v-hover v-slot="{ isHovering: hover, props: hoverProps }">
                    <v-card v-bind="hoverProps" flat variant="outlined" class="mb-4 position-relative"
                            :min-height="overlay ? 280 : undefined"
                            :style="overlay ? {backgroundColor: 'var(--g-canvas)'} : {backgroundColor: 'transparent'}">
                      <v-row no-gutters>
                        <v-col class="pa-2" cols="12" md="3" sm="4" v-for="(item,index) in seedPhrase" :key="index">
                          <v-chip color="var(--g-seed-chip)" size="large" style="width: 100%; height: 30px"><span
                            style="color: var(--g-seed-index)">{{ (index + 1) + '.' }}</span>&nbsp;&nbsp;{{ item }}
                          </v-chip>
                        </v-col>
                      </v-row>
                      <v-overlay
                        contained
                        persistent
                        class="align-center justify-center"
                        :opacity="hover ? 0.4 : 1"
                        :style=" hover && overlay ? { backdropFilter: 'blur(6px)' } : {}"
                        scrim="var(--g-scrim-cover)"
                        :model-value="overlay"
                      >
                        <v-form ref="formUnlock" v-model="validUnlock" style="max-width: 340px">
                          <v-list-item class="px-0">
                            <div class="g-list-content">
                              <v-list-item-title>
                                {{ isPrfWallet ? $t('wallet.passkeyProtected') : $t('wallet.passwordProtected') }}
                              </v-list-item-title>
                              <v-list-item-subtitle>
                                {{ isPrfWallet ? $t('wallet.usePassKeyToUnlock') : $t('wallet.enterPasswordToUnlock') }}
                              </v-list-item-subtitle>
                            </div>
                          </v-list-item>

                          <!-- Password field for normal wallets -->
                          <template v-if="!isPrfWallet">
                            <PassKeyPasswordField
                              ref="passwordField"
                              :model-value="password"
                              @update:model-value="password = $event"
                              outlined
                              dense
                              :rules="[rules.required()]"
                              :label="t('wallet.password')"
                              @enter="validUnlock && decryptMnemonic()"
                            />
                            <v-btn
                              color="primary"
                              block
                              :disabled="!validUnlock"
                              @click="decryptMnemonic"
                            >
                              <v-icon class="mr-1">mdi-key</v-icon>
                              {{ t('wallet.unlock').toUpperCase() }}
                            </v-btn>
                          </template>

                          <!-- PassKey button for PRF wallets -->
                          <template v-else>
                            <v-btn
                              color="primary"
                              block
                              @click="decryptMnemonicWithPassKey"
                              :loading="decryptingWithPassKey"
                            >
                              <v-avatar size="18" class="mr-1">
                                <v-img :src="assets.passKeySvg" ></v-img>
                              </v-avatar>
                              {{ t('security.usePassKey').toUpperCase() }}
                            </v-btn>
                          </template>
                        </v-form>
                      </v-overlay>
                    </v-card>
                  </v-hover>
                  <!-- A Bitcoin wallet's BIP-39 passphrase, sealed with the phrase: shown with it, apart from the words -->
                  <div v-if="!overlay && seedPassphrase" class="backup-passphrase mb-4" data-test="backup-passphrase">
                    <div class="t-label">{{ t('wallet.backupPassphraseLabel') }}</div>
                    <div class="g-mono backup-passphrase__value">{{ seedPassphrase }}</div>
                    <p class="t-body-sm backup-passphrase__note">{{ t('wallet.backupPassphraseNote') }}</p>
                    <template v-if="seedFingerprint">
                      <div class="t-label mt-3">{{ t('welcome.reviewFingerprint') }}</div>
                      <div class="g-mono backup-passphrase__value" data-test="backup-fingerprint">{{ seedFingerprint }}</div>
                      <p class="t-body-sm backup-passphrase__note">{{ t('wallet.backupPassphraseFingerprint') }}</p>
                    </template>
                  </div>
                  <v-checkbox
                    class="mt-0"
                    hide-details
                    v-model="recoverSeedChecked"
                    :label="$t('wallet.understandLosePhrase')"
                    :rules="[(recoverSeedChecked)]"
                  >
                  </v-checkbox>
                </v-card-text>
              </v-card>
            </v-form>
          </v-stepper-window-item>

          <v-stepper-window-item :value="2" class="pa-0">
            <v-form ref="form" :model-value="valid2">
              <!-- Fill the blanks: the missing words, tapped in order. A picked word goes back with a tap. -->
              <div class="backup-confirm" data-test="backup-confirm">
                <p class="t-body backup-confirm__hint">{{ t('backupDialog.confirm.hint') }}</p>
                <ol class="backup-confirm__slots">
                  <li v-for="(item, index) in seedPhraseToConfirm" :key="index" class="backup-confirm__slot">
                    <span class="t-caption g-num backup-confirm__n">{{ index + 1 }}</span>
                    <button
                      v-if="typeof item === 'object'"
                      type="button"
                      class="t-body-sm backup-confirm__word backup-confirm__word--picked"
                      :aria-label="t('backupDialog.confirm.remove', { word: item.word })"
                      @click="removeWord(item, index)"
                    >{{ item.word }}</button>
                    <span
                      v-else-if="item === ''"
                      class="backup-confirm__word backup-confirm__word--blank"
                      :class="{ 'backup-confirm__word--next': isNextToFill(index) }"
                      :aria-label="t('backupDialog.confirm.blank')"
                    />
                    <span v-else class="t-body-sm backup-confirm__word">{{ item }}</span>
                  </li>
                </ol>
                <div class="backup-confirm__choices">
                  <div class="backup-confirm__bank" role="group" :aria-label="t('backupDialog.confirm.choices')">
                    <button
                      v-for="(item, index) in seedPhraseReplaced"
                      :key="index"
                      type="button"
                      class="t-body-sm backup-confirm__choice"
                      :disabled="!item.state"
                      @click="fillNext(index)"
                    >{{ item.word }}</button>
                  </div>
                  <GButton tier="tertiary" compact :disabled="!seedPhraseReplaced.some(item => !item.state)" @click="reset">
                    <v-icon size="small" start aria-hidden="true">mdi-reload</v-icon>{{ t('backupDialog.confirm.reset') }}
                  </GButton>
                </div>
              </div>
            </v-form>
          </v-stepper-window-item>
        </v-stepper-window>
      </v-stepper>
    </v-card-text>
    <v-card-actions class="pa-0 align-self-end" style="width: 100%">
      <v-spacer></v-spacer>
      <v-btn
        v-if="step == 2"
        variant="text"
        color="primary"
        @click="back"
        elevation="0"
        :loading="loading"
      >
        {{ t('common.back') }}
      </v-btn>
      <v-btn
        color="primary"
        @click="backupWallet"
        elevation="0"
        :disabled="isDisabled"
        :loading="loading"
      >
        {{ t('common.continue') }}
      </v-btn>
    </v-card-actions>
  </BaseDialog>
</template>
<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import { computed, getCurrentInstance, nextTick, ref, toRefs, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import PassKeyPasswordField from '@/shared/components/PassKeyPasswordField.vue';
import * as bip39 from 'bip39';
import rules from '@/utils/rules';
import { SecretPurpose, decrypt } from '@/shared/utils/crypto';
import snackbar from '@/plugins/snackbar';
import WalletStore, { walletStore } from '@/stores/walletStore';
import assets from '@/utils/assets';
import { useApprovalFreshness } from '@/shared/composables/useApprovalFreshness';
import { secretsWalletId } from '@/shared/utils/walletAccount';
import { trackFunnel } from '@/services/usageCounters/trackFunnel';
import { openSeedText } from '@/shared/utils/seedSecret';
import { bitcoinSeedFingerprint } from '@/chains/bitcoin/bitcoinKeyManager';

const { t } = useTranslation();

interface Props {
  isOpen: boolean;
}
const props = defineProps<Props>();

const emit = defineEmits(['close']);

const { loggedWallet, config } = toRefs(walletStore);

const persistent = ref<boolean>(false);
const step = ref<number>(1);
const valid = ref<boolean>(false);
const validUnlock = ref<boolean>(false);
const loading = ref<boolean>(false);
const seedPhrase = ref<string[]>(bip39.generateMnemonic(256).split(' '));
/** A Bitcoin wallet's BIP-39 passphrase, opened with its phrase; empty for none. Never part of the words quiz. */
const seedPassphrase = ref<string>('');
/** With a passphrase: the master fingerprint it gives, to write down and check at restore. */
const seedFingerprint = computed(() => {
  if (!seedPassphrase.value || !seedPhrase.value.length) return '';
  try {
    return bitcoinSeedFingerprint({ mnemonic: seedPhrase.value.join(' '), passphrase: seedPassphrase.value });
  } catch {
    return '';
  }
});
// A shuffled seed word in the confirm grid: `state` false once the user has placed it.
type SeedWord = { word: string; state: boolean };
// Confirm slots hold either an empty-string placeholder or a placed SeedWord.
const seedPhraseToConfirm = ref<Array<string | SeedWord>>([]);
const seedPhraseReplaced = ref<SeedWord[]>([]);
const overlay = ref<boolean>(true);
const recoverSeedChecked = ref<boolean>(false);
const password = ref<string>('');
const passwordField = ref<{ showError: (msg: string) => void } | null>(null);
const decryptingWithPassKey = ref<boolean>(false);
const backup = computed(() => config.value?.backup || false);
const approval = useApprovalFreshness(
  () => [loggedWallet.value?.id, loggedWallet.value?.chain, loggedWallet.value?.network, walletStore.isLocked],
  () => props.isOpen,
  () => resetDialog(),
);

// Check if wallet uses PRF encryption
const isPrfWallet = computed(() => {
  const wallet = loggedWallet.value;

  // Check encryptionMethod field, OR fallback to checking for PRF-specific fields
  return wallet?.encryptionMethod === 'prf' ||
    (!!wallet?.prfEncryptedMnemonic && !!wallet?.webAuthnCredentialId);
});

const seedToStr = () => {
  let str = ''
  seedPhraseToConfirm.value.forEach(value => {
    if (typeof value === 'object') {
      str += value.word
    } else {
      str += value
    }
    str += ' '
  })
  return str.substring(0, str.length-1)
}

const valid2 = computed(() => {
  return seedPhraseToConfirm.value && seedPhraseToConfirm.value.indexOf("") === -1 && bip39.validateMnemonic(seedToStr())
})

const isNextToFill = (index: number): boolean => {
  return index === seedPhraseToConfirm.value.indexOf("")
}

const removeWord = async (item: SeedWord, index: number): Promise<void> => {
  seedPhraseToConfirm.value[index] = ''
  item.state = false
  const found = seedPhraseReplaced.value.find(value => value.word === item.word)
  if (found) found.state = true
}

const fillNext = async (index: number): Promise<void> => {
  seedPhraseToConfirm.value[seedPhraseToConfirm.value.indexOf("")] = seedPhraseReplaced.value[index]
  seedPhraseReplaced.value[index].state = false
  seedPhraseToConfirm.value = JSON.parse(JSON.stringify(seedPhraseToConfirm.value))
}

const reset = async (): Promise<void> => {
  seedPhraseToConfirm.value = seedPhraseToConfirm.value.map((value) => {
    if (typeof value === 'object') {
      const found = seedPhraseReplaced.value.find(val => val.word === value.word)
      if (found) found.state = true
      return ''
    }
    return value
  })
}

const isDisabled = computed(() => {
  if (step.value === 1) {
    return overlay.value || !valid.value
  } else if (step.value === 2) {
    return !valid2.value
  } else {
    return true
  }
})

const backupWallet = async (): Promise<void> => {
  if (step.value === 1) {
    await backupWalletStep1()
  } else if (step.value === 2) {
    await backupWalletStep2()
  }
}

const vmProxy = getCurrentInstance()!.proxy as unknown as {
  $refs: Record<string, { validate: () => Promise<{ valid: boolean }>; resetValidation: () => void }>;
  $snackbar?: { setError: (msg: string) => void };
}

const backupWalletStep1 = (): Promise<void> => approval.run(async () => {
  const current = approval.capture();
  if ((await vmProxy.$refs['form2'].validate()).valid && current()) {
    step.value = 2
    seedPhrase.value = bip39.generateMnemonic(256).split(' ');
    seedPassphrase.value = '';
  }
});

const backupWalletStep2 = (): Promise<void> => approval.run(async () => {
  const current = approval.capture();
  if ((await vmProxy.$refs['form'].validate()).valid && current()) {
    // Close only once the flag is stored: whoever opened this dialog reads it again on close.
    try {
      await WalletStore.setBackup(true);
    } catch {
      vmProxy.$snackbar?.setError(t('walletLibrary.saveFailed'));
      return;
    }
    trackFunnel({ type: 'phrase_backed_up' });
    emit('close')
    resetDialog()
    nextTick(() => {
      snackbar.fireSuccess(t('wallet.walletBackedUp'))
    })
  }
});

const resetDialog = (): void => {
  recoverSeedChecked.value = false
  valid.value = false
  validUnlock.value = false
  loading.value = false
  overlay.value = true
  seedPhraseToConfirm.value = []
  seedPhraseReplaced.value = []
  seedPhrase.value = [];
  seedPassphrase.value = '';
  persistent.value = false
  password.value = ''
  step.value = 1
}

const shuffleArray = (array: { word: string, state: boolean }[]) => {
  let len = array.length, currentIndex: number;
  for (currentIndex = len - 1; currentIndex > 0; currentIndex--) {
    let randIndex = Math.floor(Math.random() * (currentIndex + 1) );
    const temp = array[currentIndex];
    array[currentIndex] = array[randIndex];
    array[randIndex] = temp;
  }
  return array
}

const randomReplace = (array: string[], count: number): [Array<string | SeedWord>, SeedWord[]] => {
  const replaced: { word: string, state: boolean }[] = [];
  const indices = new Set();
  do {
    indices.add(Math.floor(Math.random() * array.length));
  } while (indices.size < count)
  const res = array.map((v, i) => {
    if (indices.has(i)) {
      replaced.push({ word: v, state: true })
      return ''
    }
    return v
  });
  return [res, shuffleArray(replaced)]
}

const decryptMnemonic = (): Promise<void> => approval.run(async () => {
  const current = approval.capture();
  const wallet = { ...loggedWallet.value };
  const enteredPassword = password.value;
  if ((await vmProxy.$refs['formUnlock'].validate()).valid && current() && enteredPassword === password.value) {
    try {
      const seed = openSeedText(decrypt(wallet.encryptedMnemonic, enteredPassword, SecretPurpose.Mnemonic))
      if (!bip39.validateMnemonic(seed.mnemonic)) {
        throw new Error('Invalid Password')
      }
      seedPhrase.value = seed.mnemonic.split(' ');
      seedPassphrase.value = seed.passphrase;
      [seedPhraseToConfirm.value, seedPhraseReplaced.value] = randomReplace(seedPhrase.value, 4);
      overlay.value = false
    } catch (e) {
      passwordField.value?.showError(t('errors.wrongPassword'));
      console.log(e) //TODO
    }
  }
});

const decryptMnemonicWithPassKey = (): Promise<void> => approval.run(async () => {
  const current = approval.capture();
  const wallet = { ...loggedWallet.value };
  decryptingWithPassKey.value = true;
  try {
    console.log('🔐 Decrypting mnemonic with PassKey for PRF wallet');

    // Check if mnemonic is backed up
    if (!wallet.prfEncryptedMnemonic) {
      throw new Error(t('wallet.mnemonicNotBackedUp'));
    }

    // Import PRF decryption function
    const { decryptMnemonicWithPrf } = await import('@/shared/utils/webauthn-prf');
    if (!current()) return;

    // Decrypt mnemonic using PRF (triggers PassKey prompt)
    const seed = openSeedText(await decryptMnemonicWithPrf(
      wallet.prfEncryptedMnemonic,
      wallet.webAuthnCredentialId,
      secretsWalletId(wallet).toString()
    ));
    if (!current()) return;

    // Validate mnemonic
    if (!bip39.validateMnemonic(seed.mnemonic)) {
      throw new Error('Invalid mnemonic');
    }

    // Set seed phrase and prepare confirmation
    seedPhrase.value = seed.mnemonic.split(' ');
    seedPassphrase.value = seed.passphrase;
    [seedPhraseToConfirm.value, seedPhraseReplaced.value] = randomReplace(seedPhrase.value, 4);
    overlay.value = false;

    console.log('✅ Mnemonic decrypted successfully');
  } catch (e: unknown) {
    if (!current()) return;
    console.error('❌ PassKey mnemonic decryption failed:', e);

    // Show user-friendly error
    const message = e instanceof Error ? e.message : '';
    if (message.includes('User cancelled')) {
      console.log('User cancelled PassKey authentication');
    } else {
      vmProxy.$snackbar?.setError(message || t('common.decryptionFailed'));
    }
  } finally {
    decryptingWithPassKey.value = false;
  }
});

watch(() => props.isOpen, (val) => {
  if (!val) {
    resetDialog()
  } else {
    nextTick(() => {
      vmProxy.$refs['formUnlock']?.resetValidation()
      vmProxy.$refs['form']?.resetValidation()
      vmProxy.$refs['form2']?.resetValidation()
    })
  }
})

const back = (): void => {
  approval.invalidate();
  seedPhrase.value = bip39.generateMnemonic(256).split(' ');
  seedPassphrase.value = '';
  overlay.value = true
  valid.value = false
  recoverSeedChecked.value = false
  validUnlock.value = false
  password.value = ''
  step.value = 1
  nextTick(() => {
    vmProxy.$refs['formUnlock'].resetValidation()
    vmProxy.$refs['form2'].resetValidation()
  })
}

</script>
<style scoped>
/* The BIP-39 passphrase, below the words it is not one of. */
.backup-passphrase {
  padding: var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
}
.backup-passphrase__value {
  margin-top: var(--g-s-1);
  color: var(--g-text-1);
  word-break: break-all;
  white-space: pre-wrap;
}
.backup-passphrase__note {
  margin: var(--g-s-2) 0 0;
  color: var(--g-text-2);
}

/* Step 2: the phrase with its blanks, then the missing words to tap. */
.backup-confirm {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  width: 100%;
  max-width: 556px; /* step 1's phrase card */
  min-height: 500px; /* and its height: the dialog keeps one size across the two steps */
  margin: 0 auto;
  padding: var(--g-s-3) 0;
  text-align: left;
}
.backup-confirm__hint {
  margin: 0;
  color: var(--g-text-1);
}
.backup-confirm__slots {
  display: grid;
  /* The same columns as the phrase on step 1 (v-col cols=12 sm=4 md=3): 4, 3 below md, 1 below sm. */
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--g-s-2) var(--g-s-3);
  margin: 0;
  padding: 0;
  list-style: none;
}
@media (max-width: 959.98px) {
  .backup-confirm__slots {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 599.98px) {
  .backup-confirm__slots {
    grid-template-columns: minmax(0, 1fr);
  }
}
.backup-confirm__slot {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  min-width: 0;
}
.backup-confirm__n {
  flex: 0 0 auto;
  min-width: 2ch;
  text-align: right;
  color: var(--g-text-3);
}
.backup-confirm__word {
  display: inline-flex;
  flex: 1 1 auto;
  align-items: center;
  min-width: 0;
  height: 32px;
  padding: 0 var(--g-s-3);
  overflow: hidden;
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-pill);
  background: var(--g-raised);
  color: var(--g-text-2);
  white-space: nowrap;
  text-overflow: ellipsis;
}
.backup-confirm__word--blank {
  border-style: dashed;
  border-color: var(--g-hairline-3);
  background: none;
}
.backup-confirm__word--next {
  border-style: solid;
  border-color: var(--g-accent);
}
.backup-confirm__word--picked {
  border-color: var(--g-accent);
  color: var(--g-text-1);
  cursor: pointer;
}
.backup-confirm__choices {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--g-s-3);
}
.backup-confirm__bank {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
.backup-confirm__choice {
  height: 36px;
  padding: 0 var(--g-s-4);
  border: 1px solid var(--g-accent);
  border-radius: var(--g-r-pill);
  background: var(--g-overlay);
  color: var(--g-text-1);
  cursor: pointer;
}
.backup-confirm__choice:disabled {
  border-color: var(--g-hairline-1);
  background: none;
  color: var(--g-text-3);
  cursor: default;
}
</style>
