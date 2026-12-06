/**
 * What the Trezor is being asked right now (GV-107), for the screen: kept apart from the device
 * code so a vault screen can show the sheet without loading Connect until a Trezor is used.
 */
import { reactive } from 'vue';
import type { AttestedDigest } from '@/shared/gerovault';
import type { DevicePreview } from '@/modules/gerovault/ledger/devicePreview';

export interface TrezorPrompt {
  /** `export`: the account public keys; `attest`: a digest to sign; `sign`: a vault transaction. */
  readonly step: 'export' | 'attest' | 'sign';
  readonly kind?: AttestedDigest['kind'];
  /** `m/1854'/1815'/0'/0/i`. */
  readonly path?: string;
  /** The 32-byte digest in hex, as the device shows it. */
  readonly digest?: string;
  /** For `sign`: what the device will show. */
  readonly sign?: DevicePreview;
}

export const trezorPrompt = reactive<{ current: TrezorPrompt | null }>({ current: null });
