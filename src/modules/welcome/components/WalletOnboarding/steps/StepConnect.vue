<template>
  <div class="step-connect" :class="{ 'step-connect--guided': reconnectKey }" style="text-align: -webkit-center;">
    <div class="step-scroll" :class="{ 'step-scroll--center': isKeystone }">
    <!-- Drawn inline (bundled art, no outside input) so the cable takes the
         chain accent: an <img> cannot read the page's CSS variables. -->
    <div
      v-if="walletType === WalletType.Ledger"
      class="connect-art"
      role="img"
      :aria-label="t('wallet.connectLedger')"
      v-html="connectLedgerArt"
    />
    <div
      v-if="walletType === WalletType.Trezor"
      class="connect-art"
      role="img"
      :aria-label="t('wallet.connectTrezor')"
      v-html="connectTrezorArt"
    />
    <!-- Keystone, both stages: the device and its steps beside the QR it scans,
         then beside the camera that scans its answer. -->
    <div v-if="isKeystone" class="keystone-pair">
      <div class="keystone-pair__guide">
        <div class="keystone-pair__device" role="img" :aria-label="t('wallet.connectKeystone')" v-html="connectKeystoneArt" />
        <NumberedSteps :steps="keystoneScan ? keystoneScanSteps : keystoneShowSteps" />
      </div>
      <div v-if="!keystoneScan" id="qr-code" ref="qrCodeRef" class="keystone-pair__qr" />
      <QrViewfinder v-else :size="PAIRING_QR_SIZE + 16">
        <AnimatedQRScanner
          purpose="sync"
          :urTypes="['crypto-multi-accounts']"
          width="100%"
          height="100%"
          @scan="onKeystoneScan"
          @error="onKeystoneError"
          @progress="onKeystoneProgress"
        />
      </QrViewfinder>
    </div>
    <TrezorDerivationChoice
      v-else-if="derivationOptions"
      v-model="chosenDerivation"
      :options="derivationOptions"
    />
    <template v-else>
    <v-alert color="primary" density="compact" variant="outlined" type="info" border="start" class="connect-info text-left">
      <div v-if="walletType === WalletType.Ledger">
        <ul class="connect-steps t-body">
          <li v-if="!reconnectKey">{{ $t('welcome.setupHardwareWallet', { walletType }) }}</li>
          <li v-if="isBitcoin">{{ $t('welcome.installBitcoinApp', { walletType }) }}</li>
          <li v-else-if="isSolana">{{ $t('welcome.installSolanaApp', { walletType }) }}</li>
          <li v-else>{{ $t('welcome.installCardanoApp', { walletType }) }}</li>
          <li>{{ $t('welcome.unlockHardwareWallet') }}</li>
          <li v-if="isBitcoin">{{ $t('welcome.openBitcoinApp') }}</li>
          <li v-else-if="isSolana">{{ $t('welcome.openSolanaApp') }}</li>
          <li v-else>{{ $t('welcome.openCardanoApp') }}</li>
        </ul>
      </div>
      <div v-if="walletType === WalletType.Trezor">
        <ul class="connect-steps t-body">
          <li v-if="!reconnectKey">{{ $t('welcome.setupHardwareWallet', { walletType }) }}</li>
          <li>{{ $t('welcome.unlockHardwareWallet') }}</li>
        </ul>
      </div>
    </v-alert>

    <div class="mt-4" style="display: flex; justify-content: center;" v-if="walletType === WalletType.Ledger">
      <ToggleSwitch
        :text-left="$t('dashboard.usb')"
        icon-left="mdi-usb"
        :text-right="$t('dashboard.bluetooth')"
        icon-right="mdi-bluetooth"
        v-model="isBluetooth"
      />
    </div>
    </template>
    </div>

    <!-- Navigation buttons -->
    <div v-if="!reconnectKey" class="onboarding-actions d-flex" style="text-align: initial;">
      <GButton tier="tertiary" @click="$emit('back')">{{ $t('common.back') }}</GButton>
      <v-spacer />
      <GButton
        tier="primary"
        class="step-next"
        :disabled="!!derivationOptions && chosenDerivation === null"
        @click="derivationOptions ? confirmDerivation() : walletCreationStep2()"
      >{{ $t('common.continue') }}</GButton>
    </div>

    <!-- The device prompt is mounted globally in options/App.vue and driven by
         the hardwareLoading singleton this step writes to. -->
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, nextTick } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { Blockchain, coin_type, purpose, WalletType } from '@/models/types';
import ledger from '@/shared/utils/ledger';
import hardwareLoading from '@/plugins/hardwareLoading';
import {
  getKeystoneAccountsUR, getKeystonePublicKeyUR, generateBitcoinSyncQR, parseBitcoinAccount, parseKeystoneAccounts,
} from '@/shared/utils/keystone';
import type { AccountXpub } from '@/shared/utils/walletAccount';
import { getKeystoneSolanaAccountsUR, parseKeystoneSolanaAccounts } from '@/shared/utils/solanaKeystone';
import QRCodeStyling from 'qr-code-styling';
import { connectKeystoneArt, connectLedgerArt, connectTrezorArt } from './connectArt';
import { chainQrLogo } from '@/shared/utils/chainQrLogo';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import AnimatedQRScanner from '@/shared/components/AnimatedQRScanner.vue';
import NumberedSteps, { type NumberedStep } from '@/shared/components/NumberedSteps.vue';
import QrViewfinder from '@/shared/components/QrViewfinder.vue';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import snackbar from '@/plugins/snackbar';
import { UR } from '@keystonehq/keystone-sdk';
import { debugLog } from '@/utils/debug';
import type { NetworkInfo } from '@/utils/networks';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { dispatchTrezor } from '@/shared/utils/trezorDispatch';
import GButton from '@/shared/components/GButton/GButton.vue';
import TrezorDerivationChoice, { type TrezorDerivationOption } from './TrezorDerivationChoice.vue';
import { discoverAccounts, discoveredBalance, type DiscoveredAccount } from '@/shared/utils/accountDiscovery';
import { formatBalance } from '@/shared/utils/format';
import {
  chooseTrezorDerivation,
  distinctTrezorDerivations,
  isTrezorDerivationType,
  type TrezorDerivationAccounts,
  type TrezorDerivationType,
} from '@/shared/utils/trezorDerivation';

interface ConnectionPayload {
  publicKey: string;
  keys: Array<{ publicKey: string; chainCode: string; path: string }>;
  btSupported: boolean;
  xfp?: string;
  /** Keystone: the firmware version its pairing answer reported, when it reports one. */
  firmwareVersion?: string;
  /** Multi-account pairing: every account the device exported, by index. */
  accounts?: AccountXpub[];
  /** Trezor Cardano: the derivation type the accounts were read with (trezorDerivation.ts). */
  trezorDerivationType?: number;
}

const { t } = useTranslation();
const props = defineProps<{
  network: NetworkInfo;
  walletType: string | undefined;
  /** A backup's expected public account zero. Never use this as a device response. */
  reconnectKey?: string;
  /** Accounts to ask the device for. Set only for multi-account pairing (Cardano and Solana). */
  accountIndices?: number[];
  /**
   * Trezor Cardano: read with this derivation only, no probe. Set for a further scan and for
   * accounts added to a paired wallet; otherwise pairing reads all three (issue 1495).
   */
  trezorDerivationType?: number;
}>();

const multiAccount = computed(() => props.network?.blockchain === Blockchain.CARDANO && !!props.accountIndices?.length);

// Solana (Ledger, Trezor, Keystone): the device exports addresses at m/44'/501'/n'/0'. Without
// the multi-account step only account #0 is asked for, and the payload is single-account.
const isSolana = computed(() => props.network?.blockchain === Blockchain.SOLANA);
const solanaMultiAccount = computed(() => isSolana.value && !!props.accountIndices?.length);
const solanaIndices = (): number[] => (solanaMultiAccount.value ? props.accountIndices! : [0]);
const solanaPayload = (accounts: AccountXpub[], btSupported: boolean, xfp?: string, firmwareVersion?: string): ConnectionPayload =>
  solanaMultiAccount.value
    ? accountsPayload(accounts, btSupported, xfp, firmwareVersion)
    : {
      publicKey: accounts[0].publicKey,
      keys: accounts[0].keys,
      btSupported,
      ...(xfp ? { xfp } : {}),
      ...(firmwareVersion ? { firmwareVersion } : {}),
    };

/** The payload for a multi-account export; the record fields come from each account. */
const accountsPayload = (accounts: AccountXpub[], btSupported: boolean, xfp?: string, firmwareVersion?: string): ConnectionPayload => ({
  publicKey: accounts[0].publicKey,
  keys: accounts[0].keys,
  btSupported,
  ...(xfp ? { xfp } : {}),
  ...(firmwareVersion ? { firmwareVersion } : {}),
  accounts,
});

const emit = defineEmits<{
  (e: 'connected', payload: ConnectionPayload): void;
  (e: 'mismatch'): void;
  (e: 'interrupted'): void;
  (e: 'back'): void;
}>();

const isBluetooth = ref(false);
const keystoneScan = ref(false);
const qrCodeRef = ref<HTMLElement | null>(null);
const qrCode = ref<InstanceType<typeof QRCodeStyling> | undefined>(undefined);

const isBitcoin = computed(() => props.network?.blockchain === Blockchain.BITCOIN);
/** Keystone's two stages (the QR it scans, then the camera for its answer) share one card. */
const isKeystone = computed(() => props.walletType === WalletType.Keystone);
const keystoneShowSteps = computed<NumberedStep[]>(() => [
  { text: t('welcome.unlockKeystone') },
  { text: t('welcome.selectScanQR'), icon: 'mdi-line-scan' },
  { text: t('welcome.scanQRWithKeystone') },
  { text: t('welcome.approveOnKeystone') },
]);
const keystoneScanSteps = computed<NumberedStep[]>(() => [
  { text: t('welcome.adjustDistance') },
  { text: t('welcome.lowDensitySetting') },
]);

/** The pairing QR has the right half of the Keystone card to itself, so it is drawn larger than the signing QRs (190). */
const PAIRING_QR_SIZE = 230;

const initKeystoneQR = (): void => {
  if (props.walletType !== WalletType.Keystone) return;
  if (qrCode.value) {
    qrCode.value = undefined;
    if (qrCodeRef.value) qrCodeRef.value.innerHTML = '';
  }
  let qrOptions;
  if (isSolana.value) {
    qrOptions = getKeystoneSolanaAccountsUR(solanaIndices());
  } else if (multiAccount.value) {
    qrOptions = getKeystoneAccountsUR(props.accountIndices!);
  } else if (props.network?.blockchain === Blockchain.CARDANO) {
    qrOptions = getKeystonePublicKeyUR(purpose.hdwallet, 0);
  } else if (props.network?.blockchain === Blockchain.BITCOIN) {
    qrOptions = generateBitcoinSyncQR(props.network.network, 'segwit', 0);
  }
  if (qrOptions) {
    qrCode.value = new QRCodeStyling({
      ...qrOptions,
      // The chain's own Gero mark in the middle, as on Receive.
      image: chainQrLogo(props.network?.blockchain) ?? qrOptions.image,
      width: PAIRING_QR_SIZE,
      height: PAIRING_QR_SIZE,
      // Rounded down to whole pixels, ~80 modules came out 2 px each at 190 and at 230 alike,
      // leaving the rest as white margin. Fractional modules fill the size asked.
      dotsOptions: { ...qrOptions.dotsOptions, roundSize: false },
    });
    nextTick(() => {
      if (qrCodeRef.value) qrCode.value?.append(qrCodeRef.value);
    });
  }
};

onMounted(() => {
  initKeystoneQR();
});

const onKeystoneScan = async (ur: { type: string; cbor: string }): Promise<void> => {
  try {
    debugLog('[Keystone] QR code scanned', ur.type);

    if (isSolana.value) {
      const { xfp, accounts, firmwareVersion } = parseKeystoneSolanaAccounts(Buffer.from(ur.cbor, 'hex'), solanaIndices());
      if (!props.reconnectKey) snackbar.fireSuccess(t('wallet.keystoneQRScannedSuccess') as string);
      keystoneScan.value = false;
      emit('connected', solanaPayload(accounts, false, xfp, firmwareVersion));
      return;
    }

    if (props.network?.blockchain === Blockchain.BITCOIN) {
      // Keep the scanned type: UR.from() would label it 'bytes' and parseBitcoinAccount rejects that.
      const bitcoinUR = new UR(Buffer.from(ur.cbor, 'hex'), ur.type);
      // The account the QR asked for (initKeystoneQR); any other key in the answer is refused.
      const bitcoinAccount = parseBitcoinAccount(bitcoinUR, props.network.network, 'segwit', 0);

      const payload: ConnectionPayload = {
        xfp: bitcoinAccount.xfp,
        publicKey: bitcoinAccount.xpub,
        keys: [{
          publicKey: bitcoinAccount.publicKey,
          chainCode: bitcoinAccount.chainCode,
          path: bitcoinAccount.path,
        }],
        btSupported: false,
        ...(bitcoinAccount.firmwareVersion ? { firmwareVersion: bitcoinAccount.firmwareVersion } : {}),
      };

      if (!props.reconnectKey) snackbar.fireSuccess(t('wallet.keystoneQRScannedSuccess') as string);
      keystoneScan.value = false;
      emit('connected', payload);
      return;
    }

    if (multiAccount.value) {
      const { xfp, accounts, firmwareVersion } = parseKeystoneAccounts(Buffer.from(ur.cbor, 'hex'), props.accountIndices!);
      if (!props.reconnectKey) snackbar.fireSuccess(t('wallet.keystoneQRScannedSuccess') as string);
      keystoneScan.value = false;
      emit('connected', accountsPayload(accounts, false, xfp, firmwareVersion));
      return;
    }

    // The one account asked for (#0), read as the multi-account answer is; the payload stays
    // single-account (no `accounts`), so the review creates one record as before.
    const { xfp, accounts, firmwareVersion } = parseKeystoneAccounts(Buffer.from(ur.cbor, 'hex'), [0]);
    const payload: ConnectionPayload = {
      publicKey: accounts[0].publicKey,
      keys: accounts[0].keys,
      btSupported: false,
      xfp,
      ...(firmwareVersion ? { firmwareVersion } : {}),
    };

    snackbar.fireSuccess(t('wallet.keystoneQRScannedSuccess') as string);
    keystoneScan.value = false;
    emit('connected', payload);
  } catch (error) {
    if (props.reconnectKey) { emit('interrupted'); return; }
    console.error('[Keystone] Error processing QR code:', error);
    snackbar.setError(t('wallet.keystoneQRScanError') as string);
  }
};

const onKeystoneError = (error: string): void => {
  if (props.reconnectKey) { emit('interrupted'); return; }
  console.error('[Keystone] Scanner error:', error);
  snackbar.setError(t('wallet.keystoneQRScanError') as string);
};

const onKeystoneProgress = (progress: number): void => {
  debugLog('[Keystone] Scan progress', Math.round(progress * 100) + '%');
};

// Trezor Cardano (issue 1495): the device's wallets by derivation type, when the user must choose.
const derivationOptions = ref<TrezorDerivationOption[] | null>(null);
const chosenDerivation = ref<TrezorDerivationType | null>(null);
let pendingDerivations: { entries: TrezorDerivationAccounts[]; btSupported: boolean } | null = null;

const accountZero = (entry: TrezorDerivationAccounts): AccountXpub => {
  const account = entry.accounts.find((a) => a.accountIndex === 0);
  if (!account) throw new Error('Trezor returned no account #0');
  return account;
};

/** Every account of one derivation, with the type it was read with. */
const emitTrezor = (entry: TrezorDerivationAccounts, btSupported: boolean): void => {
  const first = accountZero(entry);
  const payload: ConnectionPayload = multiAccount.value
    ? accountsPayload([...entry.accounts], btSupported)
    : { publicKey: first.publicKey, keys: first.keys, btSupported };
  derivationOptions.value = null;
  chosenDerivation.value = null;
  pendingDerivations = null;
  emit('connected', { ...payload, trezorDerivationType: entry.derivationType });
};

/** Account 0 of each distinct wallet, read over REST; a failed read is 'unknown'. */
async function accountZeroActivity(entries: TrezorDerivationAccounts[]): Promise<DiscoveredAccount[] | null> {
  try {
    return await discoverAccounts(props.network.blockchain, props.network.network, entries.map(accountZero));
  } catch (error) {
    debugLog('[TREZOR] derivation lookup failed', error);
    return null;
  }
}

/**
 * Keep the derivation whose wallet has history: one wallet, or one with history, is paired
 * at once; two with history, or one that could not be checked, are offered to the user;
 * none with history pairs ICARUS, Suite's default (trezorDerivation.ts).
 */
async function pairCardanoTrezor(derivations: TrezorDerivationAccounts[], btSupported: boolean): Promise<void> {
  const entries = distinctTrezorDerivations((derivations ?? []).filter((entry) => isTrezorDerivationType(entry?.derivationType)));
  if (entries.length === 0) throw new Error('Trezor returned no Cardano account');
  if (props.reconnectKey) {
    // The archived key disambiguates derivations locally, without querying
    // the chain about any other accounts the device may have returned.
    const match = entries.find(entry => accountZero(entry).publicKey.toLowerCase() === props.reconnectKey!.toLowerCase());
    if (!match) { emit('mismatch'); return; }
    emitTrezor(match, btSupported);
    return;
  }
  if (entries.length === 1) {
    emitTrezor(entries[0], btSupported);
    return;
  }
  hardwareLoading.setText(t('trezorDerivation.checking') as string);
  const found = await accountZeroActivity(entries);
  const choice = chooseTrezorDerivation(entries.map((entry, i) => ({
    derivationType: entry.derivationType,
    activity: found?.[i]?.activity ?? 'unknown',
  })));
  if (choice.kind === 'pick') {
    emitTrezor(entries.find((entry) => entry.derivationType === choice.derivationType)!, btSupported);
    return;
  }
  pendingDerivations = { entries, btSupported };
  chosenDerivation.value = null;
  derivationOptions.value = choice.options.map((derivationType) => {
    const i = entries.findIndex((entry) => entry.derivationType === derivationType);
    const account = found?.[i];
    const balance = account?.activity === 'used' ? discoveredBalance(account) : undefined;
    return {
      derivationType,
      address: account?.address ?? '',
      balance: balance === undefined ? '' : `${formatBalance(balance)} ${props.network.currencySymbol}`,
      activity: account?.activity ?? 'unknown',
    };
  });
}

const confirmDerivation = (): void => {
  const entry = pendingDerivations?.entries.find((e) => e.derivationType === chosenDerivation.value);
  if (!entry || !pendingDerivations) return;
  emitTrezor(entry, pendingDerivations.btSupported);
};

const walletCreationStep2 = async (): Promise<void> => {
  if (props.walletType === WalletType.Ledger) {
    hardwareLoading.begin('Ledger', t('wallet.followHardwareInstructions', { walletType: props.walletType }) as string);

    try {
      let coldWalletProps;
      const index = 0;

      if (isSolana.value) {
        const { getLedgerSolanaAccounts } = await import('@/shared/utils/solanaLedger');
        const { btSupported, accounts } = await getLedgerSolanaAccounts(isBluetooth.value, solanaIndices());
        emit('connected', solanaPayload(accounts, btSupported));
        return;
      } else if (multiAccount.value) {
        const { btSupported, accounts } = await ledger.initLedgerAccounts(isBluetooth.value, props.accountIndices!);
        emit('connected', accountsPayload(accounts, btSupported));
        return;
      } else if (props.network?.blockchain === Blockchain.CARDANO) {
        const path = `m/${purpose.hdwallet}'/${coin_type.cardano}'/${index}'`;
        coldWalletProps = await ledger.initLedger(isBluetooth.value, path);
      } else if (props.network?.blockchain === Blockchain.BITCOIN) {
        coldWalletProps = await ledger.initBitcoinLedger(isBluetooth.value, 'segwit', index, props.network.network);

        if (coldWalletProps) {
          const { xpub, ...rest } = coldWalletProps;
          const coinType = props.network.network === 'Mainnet' ? 0 : 1;
          coldWalletProps = {
            ...rest,
            hwPublicKey: xpub,
            keys: [{ publicKey: xpub, chainCode: '', path: `m/84'/${coinType}'/0'` }],
          };
        }
      }

      if (coldWalletProps) {
        const payload: ConnectionPayload = {
          publicKey: coldWalletProps.hwPublicKey,
          keys: coldWalletProps.keys,
          btSupported: coldWalletProps.btSupported,
        };
        emit('connected', payload);
      } else if (props.reconnectKey) {
        emit('interrupted');
      }
    } catch (e) {
      if (props.reconnectKey) { emit('interrupted'); return; }
      console.error(e);
      snackbar.setError((e as Error)?.message || (t('welcome.hardwareConnectionFailed') as string));
    } finally {
      hardwareLoading.setLoading(false);
    }
  } else if (props.walletType === WalletType.Trezor) {
    hardwareLoading.begin('Trezor', t('wallet.followHardwareInstructions', { walletType: props.walletType }) as string);
    try {
      hardwareLoading.setText(t('wallet.connectingToTrezor') as string);
      if (isSolana.value) {
        // Trezor Connect runs through Trezor Suite from the page as well as from the worker.
        const trezor = (await import('@/shared/utils/trezor')).default;
        const { btSupported, accounts } = await trezor.getSolanaAccounts(solanaIndices());
        emit('connected', solanaPayload(accounts, btSupported));
        return;
      }
      const isCardano = props.network?.blockchain === Blockchain.CARDANO;
      const fixed = isCardano && props.trezorDerivationType !== undefined;
      if (fixed && !isTrezorDerivationType(props.trezorDerivationType)) throw new Error('Unknown Trezor derivation type');
      const data = {
        method: 'initTrezor', chain: props.network?.blockchain, network: props.network?.network,
        ...(multiAccount.value ? { accountIndices: props.accountIndices } : {}),
        ...(fixed ? { derivationType: props.trezorDerivationType } : {}),
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response: any = featureFlagsStore.state.flags.isTrezorWebUsbEnabled
        ? await dispatchTrezor(data)
        : await Messaging.sendToBackgroundFromOptions({ method: MessageTypes.TREZOR, data });

      debugLog('[TREZOR] init success', response?.data?.success);

      if (!response?.data?.success || !response.data.coldWalletProps) {
        throw new Error(response?.data?.error || 'Failed to initialize Trezor');
      }
      if (isCardano) {
        const { btSupported, derivations } = response.data.coldWalletProps as { btSupported: boolean; derivations: TrezorDerivationAccounts[] };
        await pairCardanoTrezor(derivations, btSupported);
        return;
      }
      const coldWalletProps = response.data.coldWalletProps;
      const payload: ConnectionPayload = {
        publicKey: coldWalletProps.hwPublicKey,
        keys: coldWalletProps.keys,
        btSupported: coldWalletProps.btSupported,
      };
      emit('connected', payload);
    } catch (e) {
      if (props.reconnectKey) { emit('interrupted'); return; }
      console.error(e);
      snackbar.setError((e as Error)?.message || (t('welcome.hardwareConnectionFailed') as string));
    } finally {
      hardwareLoading.setLoading(false);
    }
  } else if (props.walletType === WalletType.Keystone) {
    keystoneScan.value = true;
    if (qrCode.value) {
      qrCode.value = undefined;
      if (qrCodeRef.value) qrCodeRef.value.innerHTML = '';
    }
  }
};

// The guided restore dialog supplies its own fixed action bar.
defineExpose({ connect: walletCreationStep2, scanning: keystoneScan });
</script>

<style scoped lang="scss">
/* Drawn inline like .connect-art, so its cable takes the chain accent. */
.keystone-pair__device {
  width: 230px;
  max-width: 100%;
  color: var(--g-accent);

  :deep(svg) {
    display: block;
    width: 100%;
    height: auto;
  }
}

.connect-art {
  width: 400px;
  max-width: 100%;
  margin-inline: auto;
  color: var(--g-accent);

  :deep(svg) {
    display: block;
    width: 100%;
    height: auto;
  }
}

// In the guided restore dialog the art is small: the dialog has its own header,
// note and fixed action bar, and must not scroll inside itself.
.step-connect--guided {
  .step-scroll { overflow: visible; }

  .step-scroll > .connect-art {
    width: auto;

    :deep(svg) {
      width: auto;
      max-width: 100%;
      height: 110px;
      margin-inline: auto;
    }
  }
}

// Type comes from the ramp class in the markup; the alert sets the tone.
.connect-steps {
  text-align: left;
  line-height: 1.5;
}

// The Keystone card sits in the middle of the free height. Auto margins, not
// justify-content: when the window is too short they drop to 0 and the card
// scrolls from its top instead of being clipped.
.step-scroll--center {
  display: flex;
  flex-direction: column;

  > .keystone-pair {
    margin-block: auto;
  }
}

// Keystone pairing: one tier card, the device and numbered steps on the left and
// the QR it scans on the right, so it fits the onboarding card without
// scrolling (issue 1656). Stacked on a phone.
.keystone-pair {
  @include g-glass-tier;
  display: flex;
  align-items: center;
  gap: var(--g-s-5);
  padding: var(--g-s-5);
  border-radius: var(--g-r-card);
  text-align: left;

  &__guide {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--g-s-4);
  }

  // Centered over the steps: it heads the column instead of sitting in its corner.
  &__device {
    align-self: center;
    width: 200px;
    height: auto;
    margin-bottom: var(--g-s-2);
  }

  // A QR needs a light quiet zone to scan, so this box stays solid white.
  // (The steps are NumberedSteps; the camera stage is QrViewfinder, the QR box's size.)
  &__qr {
    flex: none;
    padding: var(--g-s-2);
    background: white; /* theme-invariant: scanners need the QR on white */
    border-radius: var(--g-r-control);
    line-height: 0;
  }

  @media (max-width: 600px) {
    flex-direction: column;
  }
}
</style>
