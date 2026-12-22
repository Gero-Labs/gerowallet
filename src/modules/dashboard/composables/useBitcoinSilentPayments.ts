/**
 * The Receive screen's BIP-352 silent payment address: whether the worker offers it, the address
 * once receiving is on, turning it on with the spending password or PassKey, and turning it off. The page never
 * sees a key: the worker derives and keeps them (silentPaymentStore.ts).
 *
 * Offered only behind `isBtcSilentPaymentsEnabled` (default off) and only to a Bitcoin software
 * wallet: the address must not reach users before gero-sync scans for it.
 */
import { computed, ref, watch, type Ref } from 'vue';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { Blockchain, WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { useTranslation } from '@/shared/composables/useTranslation';
import { SILENT_PAYMENT_MAX_LOOKBACK_DAYS, silentPaymentSincePastCap } from '@/chains/bitcoin/silentPaymentFlag';

interface SilentPaymentStatus {
  offered: boolean;
  enabled: boolean;
  address?: string;
  found: number;
}

const NO_PHRASE_TYPES = new Set<string>([WalletType.Ledger, WalletType.Trezor, WalletType.Keystone, WalletType.Watch]);

export function useBitcoinSilentPayments(open: Ref<boolean>) {
  const { t } = useTranslation();
  const status = ref<SilentPaymentStatus | null>(null);
  const password = ref('');
  const passwordError = ref<string | undefined>(undefined);
  const error = ref('');
  const enabling = ref(false);
  /** The user asked to turn it off and is reading what that means */
  const confirmingOff = ref(false);
  const disabling = ref(false);
  /** "Received since" (YYYY-MM-DD, local day); empty scans from now */
  const since = ref('');
  let prfOutput: Uint8Array | null = null;

  const wallet = computed(() => walletStore.loggedWallet);
  const isPrfWallet = computed(() =>
    wallet.value?.encryptionMethod === 'prf'
    || (!!wallet.value?.prfEncryptedPrivateKey && !!wallet.value?.webAuthnCredentialId));
  /** Shown at all: the flag, a Bitcoin wallet that holds a recovery phrase, and the worker's word. */
  const available = computed(() =>
    featureFlagsStore.isBtcSilentPaymentsEnabled()
    && wallet.value?.chain === Blockchain.BITCOIN
    && !NO_PHRASE_TYPES.has(String(wallet.value?.type))
    && status.value?.offered === true);
  const sinceMs = computed<number | null>(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(since.value)) return null;
    const ms = new Date(`${since.value}T00:00:00`).getTime();
    return Number.isFinite(ms) && ms <= Date.now() ? ms : null;
  });
  /** The chosen date is further back than the scan can start: it starts at the cap */
  const sincePastCap = computed(() => sinceMs.value !== null && silentPaymentSincePastCap(sinceMs.value, Date.now()));
  const sinceMax = new Date().toISOString().slice(0, 10);
  const address = computed(() => (status.value?.enabled ? status.value.address ?? '' : ''));

  async function refresh(): Promise<void> {
    if (!featureFlagsStore.isBtcSilentPaymentsEnabled() || wallet.value?.chain !== Blockchain.BITCOIN) {
      status.value = null;
      return;
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sendToBackgroundFromOptions resolves an untyped messaging envelope
      const response: any = await Messaging.sendToBackgroundFromOptions({ method: MessageTypes.BITCOIN_SP_STATUS, data: {} });
      status.value = response?.data?.success ? (response.data.result as SilentPaymentStatus) : null;
    } catch {
      status.value = null;
    }
  }

  function wipePrf(): void {
    prfOutput?.fill(0);
    prfOutput = null;
  }

  async function enable(): Promise<void> {
    if (enabling.value) return;
    error.value = '';
    const data: { password?: string; privateKeyBytes?: number[]; sinceMs?: number } = {};
    if (sinceMs.value !== null) data.sinceMs = sinceMs.value;
    if (isPrfWallet.value) {
      if (!prfOutput) return;
      data.privateKeyBytes = Array.from(prfOutput);
    } else {
      if (!password.value) return;
      data.password = password.value;
    }
    enabling.value = true;
    try {
      if (!isPrfWallet.value) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sendToBackgroundFromOptions resolves an untyped messaging envelope
        const check: any = await Messaging.sendToBackgroundFromOptions({
          method: MessageTypes.VERIFY_SPENDING_PASSWORD,
          data: { password: password.value },
        });
        if (!check?.data?.success) {
          passwordError.value = t('errors.wrongPassword');
          return;
        }
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sendToBackgroundFromOptions resolves an untyped messaging envelope
      const response: any = await Messaging.sendToBackgroundFromOptions({ method: MessageTypes.BITCOIN_SP_ENABLE, data });
      if (!response?.data?.success) {
        error.value = t('receive.silentPayment.enableFailed');
        return;
      }
      password.value = '';
      await refresh();
    } catch {
      error.value = t('receive.silentPayment.enableFailed');
    } finally {
      data.privateKeyBytes?.fill(0);
      wipePrf();
      enabling.value = false;
    }
  }

  async function disable(): Promise<void> {
    if (disabling.value) return;
    error.value = '';
    disabling.value = true;
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sendToBackgroundFromOptions resolves an untyped messaging envelope
      const response: any = await Messaging.sendToBackgroundFromOptions({ method: MessageTypes.BITCOIN_SP_DISABLE, data: {} });
      if (!response?.data?.success) {
        error.value = t('receive.silentPayment.disableFailed');
        return;
      }
      confirmingOff.value = false;
      await refresh();
    } catch {
      error.value = t('receive.silentPayment.disableFailed');
    } finally {
      disabling.value = false;
    }
  }

  function onPrfOutput(bytes: Uint8Array): void {
    wipePrf();
    prfOutput = new Uint8Array(bytes);
  }

  function onPassKeySuccess(decryptedKey: Uint8Array): void {
    decryptedKey.fill(0);
    if (!prfOutput) {
      error.value = t('security.passKeyAuthFailed');
      return;
    }
    void enable();
  }

  function onPassKeyError(): void {
    wipePrf();
    error.value = t('security.passKeyAuthFailed');
  }

  watch(password, () => { passwordError.value = undefined; });
  watch(
    () => [open.value, wallet.value?.id, featureFlagsStore.isBtcSilentPaymentsEnabled()] as const,
    ([isOpen]) => {
      if (isOpen) void refresh();
      else {
        password.value = '';
        error.value = '';
        since.value = '';
        confirmingOff.value = false;
        wipePrf();
      }
    },
    { immediate: true },
  );

  return {
    available, address, status, password, since, sinceMax, sincePastCap, maxLookbackDays: SILENT_PAYMENT_MAX_LOOKBACK_DAYS, passwordError, error, enabling, isPrfWallet,
    confirmingOff, disabling, enable, disable, onPrfOutput, onPassKeySuccess, onPassKeyError,
  };
}
