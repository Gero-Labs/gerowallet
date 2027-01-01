<template>
  <v-window-item>
    <div class="d-flex flex-column py-0">
      <v-row no-gutters class="py-2">
        <v-col cols="7" class="text-left">
          <h3 style="color: var(--g-text-0)">{{ $t('settings.walletName') }}</h3>
          <span class="helper my-0">{{ $t('settings.editWalletName') }}</span>
        </v-col>
        <v-col cols="5" style="align-content: center">
          <EditableTextField
            :placeholder="t('settings.walletNamePlaceholder')"
            :rules="[
              rules.required(),
              rules.minCharacters(3),
              rules.maxCharacters(40),
              invalidWalletNames(),
              existedWalletName(),
            ]"
            outlined
            dense
            hide-details
            v-model="walletName"
            @onSave="setLoggedWalletName"
          ></EditableTextField>
        </v-col>
      </v-row>
      <v-row v-if="accountPath" no-gutters class="py-2">
        <v-col cols="7" class="text-left">
          <h3 class="t-body-lg">{{ $t('accounts.label', { index: loggedRecord?.accountIndex ?? 0 }) }}</h3>
          <span class="helper my-0">{{ $t('navigation.hdPath') }}</span>
        </v-col>
        <v-col cols="5" class="text-left" style="align-content: center">
          <span class="g-mono">{{ accountPath }}</span>
        </v-col>
      </v-row>
      <v-row no-gutters class="py-2">
        <v-col cols="7" class="text-left">
          <h3 style="color: var(--g-text-0)">
            {{ $t('settings.walletProfilePicture') }}
            <v-icon color="error" size="x-small" class="ml-1" v-if="hasNewProfilePicture">
              mdi-circle
            </v-icon>
          </h3>
          <span class="helper">{{ $t('settings.chooseProfilePicture') }}</span>
        </v-col>
        <v-col cols="5" class="d-flex justify-center" style="align-content: center">
          <v-tooltip location="top"  content-class="custom-tooltip">
            <template v-slot:activator="{ props: activatorProps }">
              <NotificationDot v-bind="activatorProps" :show="hasNewProfilePicture" overlap bordered pulse>
                <v-avatar
                  size="96"
                  rounded
                  class="profile-avatar-clickable"
                  v-bind="activatorProps"

                  @click="openProfilePicDialog"
                >
                  <v-img v-if="loggedWallet" :src="avatar" />
                  <div class="profile-avatar-overlay">
                    <v-icon color="white" size="20">mdi-camera</v-icon> <!-- theme-invariant: on the black hover veil over the avatar picture -->
                  </div>
                </v-avatar>
              </NotificationDot>
            </template>
            <span>{{ $t('settings.clickToChange') }}</span>
          </v-tooltip>
        </v-col>
      </v-row>
      <ProfilePictureDialog ref="profilePicDialog" />
      <v-row no-gutters class="py-2">
        <v-col cols="7" class="text-left">
          <h3 style="color: var(--g-text-0)">{{ $t('settings.currencyPreference') }}</h3>
          <span class="helper">{{ $t('settings.choosePreferredCurrency') }}</span>
        </v-col>
        <v-col cols="5" style="align-content: center">
          <v-select
            :items="currencies"
            variant="outlined"
            density="compact"
            v-model="selectedCurrency"
            hide-details
            attach
            item-title="text"
            item-value="value"
          ></v-select>
        </v-col>
      </v-row>
      <v-row v-if="explorerOptions.length > 1" no-gutters class="py-2">
        <v-col cols="7" class="text-left">
          <h3 style="color: var(--g-text-0)">{{ $t('settings.blockExplorer') }}</h3>
          <span class="helper">{{ $t('settings.blockExplorerHelper') }}</span>
        </v-col>
        <v-col cols="5" style="align-content: center">
          <v-select
            :items="explorerOptions"
            variant="outlined"
            density="compact"
            v-model="selectedExplorer"
            :hint="explorerHint"
            :persistent-hint="!!explorerHint"
            :hide-details="!explorerHint"
            attach
            item-title="name"
            item-value="id"
          >
            <template v-slot:item="{ item , props: itemProps }"><v-list-item v-bind="itemProps"><template #title>
              <v-avatar size="20" class="mr-2">
                <v-img :src="EXPLORER_LOGOS[item.id]" alt="" />
              </v-avatar>
              <div class="g-list-content">
                <v-list-item-title>{{ item.name }}</v-list-item-title>
              </div>
            </template></v-list-item></template>
            <template v-slot:selection="{ item }">
              <v-avatar size="20" class="mr-2">
                <v-img :src="EXPLORER_LOGOS[item.id]" alt="" />
              </v-avatar>
              <span>{{ item.name }}</span>
            </template>
          </v-select>
        </v-col>
      </v-row>
      <v-row no-gutters class="py-2">
        <v-col cols="7" class="text-left">
          <h3 style="color: var(--g-text-0)">
            {{ $t('settings.displayLanguage') }}
            <v-icon color="error" size="x-small" class="ml-1" v-if="hasNewLanguage">
              mdi-circle
            </v-icon>
          </h3>
          <span class="helper">{{ $t('settings.setLanguageHelper') }}</span>
        </v-col>
        <v-col cols="5" style="align-content: center">
          <v-select
            v-model="loc"
            :items="availableLanguages"
            item-title="name"
            item-value="iso"
            variant="outlined"
            density="compact"
            hide-details
            attach
            @focus="handleLanguageSelectorFocus"
          >
            <template v-slot:item="{ item , props: itemProps }"><v-list-item v-bind="itemProps"><template #title>
              <v-avatar size="20" class="mr-2">
                <flag :iso="item.iso" square style="font-size: 20px"></flag>
              </v-avatar>
              <div class="g-list-content">
                <v-list-item-title>{{ languageLabel(item) }}</v-list-item-title>
              </div>
            </template></v-list-item></template>
            <template v-slot:selection="{ item }">
              <v-avatar size="20" class="mr-2">
                <flag :iso="item.iso" square style="font-size: 20px"></flag>
              </v-avatar>
              <span>{{ languageLabel(item) }}</span>
            </template>
          </v-select>
          <!--          <v-text-field disabled outlined dense value="English" hide-details></v-text-field>-->
        </v-col>
      </v-row>
      <v-row no-gutters class="py-2">
        <v-col cols="7" class="text-left">
          <h3 style="color: var(--g-text-0)">{{ $t('settings.appearance') }}</h3>
          <span class="helper">{{ $t('settings.appearanceHelper') }}</span>
        </v-col>
        <v-col cols="5" style="align-content: center">
          <div
            class="appearance-options"
            role="radiogroup"
            :aria-label="$t('settings.appearance')"
            data-test="appearance-options"
          >
            <button
              v-for="(option, index) in APPEARANCE_OPTIONS"
              :key="option.mode"
              :ref="(el) => { appearanceButtons[index] = el as HTMLButtonElement | null; }"
              type="button"
              role="radio"
              class="t-body-sm appearance-options__option"
              :class="{ 'appearance-options__option--on': appearanceMode === option.mode }"
              :aria-checked="appearanceMode === option.mode ? 'true' : 'false'"
              :aria-label="$t(option.label)"
              :tabindex="appearanceMode === option.mode ? 0 : -1"
              :data-test="`appearance-${option.mode}`"
              @click="chooseAppearance(option.mode)"
              @keydown="onAppearanceKeydown($event, index)"
            >{{ $t(option.label) }}</button>
          </div>
          <p v-if="appearanceSaveFailed" class="t-caption appearance-options__error" role="alert" data-test="appearance-error">
            {{ $t('settings.appearanceSaveFailed') }}
          </p>
        </v-col>
      </v-row>
      <v-row no-gutters class="py-2">
        <v-col cols="7" class="text-left">
          <h3 style="color: var(--g-text-0)">{{ $t('settings.region') }}</h3>
          <span class="helper">{{ $t('settings.regionHelper') }}</span>
        </v-col>
        <v-col cols="5" style="align-content: center">
          <v-text-field variant="outlined" disabled density="compact" :model-value="$t('settings.regionValue')" hide-details></v-text-field>
        </v-col>
      </v-row>
      <v-row no-gutters class="pt-2">
        <v-col cols="7" class="text-left">
          <h3 style="color: var(--g-text-0)">{{ $t('settings.welcomeGuide') }}</h3>
          <span class="helper">{{ $t('settings.welcomeGuideHelper') }}</span>
        </v-col>
        <v-col cols="5" style="align-content: center">
          <v-btn block variant="outlined" color="var(--g-icon-faint)" @click="showGuide">
            <span>{{ $t('settings.showGuide') }}</span>
          </v-btn>
        </v-col>
      </v-row>
    </div>
  </v-window-item>
</template>
<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import { ref, computed, onMounted, toRefs } from 'vue';
import languages from '@/plugins/languages';
import snackbar from '@/plugins/snackbar';
import assets from '@/utils/assets';
import EditableTextField from '@/modules/dashboard/components/EditableTextField.vue';
import ProfilePictureDialog from '@/modules/dashboard/dialogs/ProfilePictureDialog.vue';
import NotificationDot from '@/shared/components/NotificationDot.vue';
import rules from '@/utils/rules';
import { walletStore } from '@/stores/walletStore';
import { geroStore } from '@/stores/geroStore';
import geroStoreDefault from '@/stores/geroStore';
import WalletStore from '@/stores/walletStore';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { DISPLAY_CURRENCIES } from '@/shared/utils/displayCurrency';
import { useExplorer } from '@/shared/composables/useExplorer';
import { DEFAULT_CARDANO_EXPLORER } from '@/shared/utils/explorer';
import { EXPLORER_LOGOS } from '@/shared/utils/explorerLogos';
import { setWalletConfiguration } from '@/db/wallet-db';
import { accountGroup, cardanoAccountPath, conflictingWalletNames } from '@/shared/utils/walletAccount';
import { supportedWallets } from '@/shared/utils/supportedWallet';
import { bitcoinAccountPath } from '@/chains/bitcoin/bitcoinKeyManager';
import { Blockchain } from '@/models/types';
import { isFeatureNew, markFeatureAsSeen } from '@/shared/composables/useFeatureNotifications';
import { appearanceMode } from '@/shared/appearance/useAppearance';
import type { AppearanceMode } from '@/shared/appearance/appearance';

// Define emits
const emit = defineEmits(['close']);

// Translation
const { t } = useTranslation();

import { READY_LANGUAGES } from '@/plugins/i18n.config';
import { languageLabel } from '@/shared/utils/languageLabel';

// Feature notification for the newest language (Japanese)
const hasNewLanguage = computed(() => isFeatureNew('settings.profile.japaneseLanguage'));

// Feature notification for new profile picture picker
const hasNewProfilePicture = computed(() => isFeatureNew('settings.profile.profilePicture'));

// Filter to only show ready languages
const availableLanguages = computed(() => {
  return Object.values(languages).filter(lang => READY_LANGUAGES.some(locale => locale === lang.iso));
});

// Get store instance
const { loggedWallet } = toRefs(walletStore);
const { wallets } = toRefs(geroStore);

// The setting is saved per wallet. Plain ADA is for wallets that hold ADA.
const currencies = computed(() => DISPLAY_CURRENCIES
  .filter(({ code }) => code !== 'ada' || loggedWallet.value?.chain === Blockchain.CARDANO)
  .map(({ code, symbol }) => ({ text: `${code.toUpperCase()} (${symbol})`, value: code })));

const { resetRateLoaded } = useCurrencyConverter();

const selectedCurrency = computed({
  get: () => walletStore.config?.currency || 'usd',
  set: async (newCurrency: string) => {
    walletStore.config.currency = newCurrency;
    resetRateLoaded();

    if (walletStore.loggedWallet?.id) {
      try {
        await setWalletConfiguration(walletStore.loggedWallet.id, 'currency', newCurrency);
      } catch (error) {
        console.error('Error saving currency to IndexedDB:', error);
      }
    }
  },
});

const walletName = ref('');
// Per-wallet: the choices depend on the wallet's chain and network. Hidden
// when the chain has no explorer choice (Bitcoin, Midnight).
const { explorerOptions, explorerId, setExplorer } = useExplorer();

const selectedExplorer = computed({
  get: () => explorerId.value,
  set: (id: string) => {
    setExplorer(id).catch((error) => {
      console.error('Error saving explorer preference:', error);
    });
  },
});

const explorerHint = computed(() => {
  const chosen = explorerOptions.value.find(option => option.id === explorerId.value);
  if (!chosen?.partial) return '';
  const fallback = explorerOptions.value.find(option => option.id === DEFAULT_CARDANO_EXPLORER);
  return t('settings.blockExplorerPartial', { explorer: chosen.name, fallback: fallback?.name ?? '' });
});

// Use locale codes as select values and the persisted global preference as the
// source of truth, just like the welcome-screen language selector.
const loc = computed({
  get: () => geroStore.config?.locale || 'us',
  set: async (locale: string) => {
    if (!READY_LANGUAGES.some(ready => ready === locale) || locale === geroStore.config?.locale) return;
    try {
      await WalletStore.setLocale(locale);
    } catch (error) {
      console.error(`Failed to set language ${locale}:`, error);
    }
  },
});
// Appearance: this device's look, saved app-wide in gero-db. The store applies a
// choice at once and puts the previous one back (and rejects) if the save fails.
const APPEARANCE_OPTIONS: readonly { mode: AppearanceMode; label: string }[] = [
  { mode: 'dark', label: 'settings.appearanceDark' },
  { mode: 'light', label: 'settings.appearanceLight' },
  { mode: 'system', label: 'settings.appearanceSystem' },
];
const appearanceButtons = ref<(HTMLButtonElement | null)[]>([]);
const appearanceSaveFailed = ref(false);

const chooseAppearance = async (mode: AppearanceMode) => {
  if (mode === appearanceMode.value) return;
  try {
    await geroStoreDefault.setAppearance(mode);
    appearanceSaveFailed.value = false;
  } catch {
    appearanceSaveFailed.value = true;
  }
};

// Radio group keys: an arrow moves the choice and the focus to the next option.
const onAppearanceKeydown = (event: KeyboardEvent, index: number) => {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  const next = (index + step + APPEARANCE_OPTIONS.length) % APPEARANCE_OPTIONS.length;
  appearanceButtons.value[next]?.focus();
  void chooseAppearance(APPEARANCE_OPTIONS[next].mode);
};

const profilePicDialog = ref<InstanceType<typeof ProfilePictureDialog>>();

// Computed properties
// The stored record, so its account fields are current; loggedWallet is the login-time copy.
const loggedRecord = computed(() => (loggedWallet.value ? wallets.value[loggedWallet.value.id] ?? loggedWallet.value : null));
// An added account is named within its wallet; any other wallet among the top-level ones.
// A wallet the lists hide (its network left the build) holds no name.
const otherWalletNames = computed(() => (loggedRecord.value ? conflictingWalletNames(loggedRecord.value, supportedWallets(wallets.value)) : []));
// Shown once a wallet has more than one account, so it is clear which one this is.
const accountPath = computed(() => {
  const record = loggedRecord.value;
  if (!record || accountGroup(record, wallets.value).length < 2) return '';
  return record.chain === Blockchain.BITCOIN
    ? bitcoinAccountPath(record.network, record.addressType ?? 'segwit', record.accountIndex ?? 0)
    : cardanoAccountPath(record.accountIndex ?? 0);
});

const avatar = computed(() => {
  if (loggedWallet.value.icon.includes('http')) {
    return loggedWallet.value.icon;
  } else {
    return assets.resolveIcon(loggedWallet.value.icon);
  }
});

// Validation functions
const invalidWalletNames = () => {
  return (value: string): string | boolean => !otherWalletNames.value.includes(value) || t('settings.walletNameTaken');
};

const existedWalletName = () => {
  return (value: string): string | boolean => value !== loggedRecord.value?.name || '';
};

// Methods
const showGuide = () => {
  emit('close');
  geroStoreDefault.setConfig({ welcomeDone: false });
};

const setLoggedWalletName = async (newWalletName: string) => {
  const wallet = loggedWallet.value;
  try {
    await geroStoreDefault.setWalletName(wallet.id, newWalletName);
    // The open wallet is the login-time copy: name it too, as the drawer's rename does.
    wallet.name = newWalletName;
    snackbar.fireSuccess(t('settings.walletNameUpdated'));
  } catch (error) {
    console.error('Error saving the wallet name:', error);
    walletName.value = loggedRecord.value?.name ?? wallet.name;
    snackbar.setError(t('common.somethingWentWrong'));
  }
};

const openProfilePicDialog = () => {
  if (hasNewProfilePicture.value) {
    markFeatureAsSeen('settings.profile.profilePicture');
  }
  profilePicDialog.value?.open();
};

const handleLanguageSelectorFocus = () => {
  // Mark the new-language feature as seen when user opens the language selector
  if (hasNewLanguage.value) {
    markFeatureAsSeen('settings.profile.japaneseLanguage');
  }
};

// Lifecycle - Set initial value from store
onMounted(() => {
  walletName.value = loggedRecord.value?.name ?? loggedWallet.value.name;
});
</script>

<style scoped>
h2 {
  font-size: 1.125rem;
  font-weight: 600;
  line-height: 1.75rem;
  color: var(--g-text-soft);
}

.helper {
  font-size: 0.875rem;
  font-weight: 400;
  line-height: 1.25rem;
  color: var(--g-text-muted);
}

/* A control, so a solid fill (no glass), as History's view switch. */
.appearance-options {
  display: flex;
  gap: 2px;
  padding: var(--g-s-1);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
}

.appearance-options__option {
  flex: 1 1 0;
  min-width: 0;
  padding: var(--g-s-1) var(--g-s-2);
  border: 0;
  border-radius: var(--g-r-chip);
  background: transparent;
  color: var(--g-text-2);
  cursor: pointer;
}

.appearance-options__option--on {
  background: color-mix(in srgb, var(--g-accent) 14%, transparent);
  color: var(--g-accent);
}

.appearance-options__error {
  margin: var(--g-s-1) 0 0;
  color: var(--g-error);
}

.col-6 {
  padding: 0 !important;
}

.profile-avatar-clickable {
  cursor: pointer;
  position: relative;
  transition: opacity 0.2s;
}

.profile-avatar-clickable:hover {
  opacity: 0.85;
}

.profile-avatar-clickable:hover .profile-avatar-overlay {
  opacity: 1;
}

.profile-avatar-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45); /* theme-invariant: hover veil over the avatar picture */
  border-radius: inherit;
  opacity: 0;
  transition: opacity 0.2s;
}
</style>
