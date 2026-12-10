/**
 * What the Keystone is being asked right now (GV-108), for the QR sheet (`KeystonePromptSheet.vue`).
 *
 * A Keystone is reached by QR codes both ways: the sheet shows the request for the device to scan,
 * then reads the device's answer with the camera. `askKeystone` puts one request up and waits for
 * the sheet to hand back what the camera read (`answerKeystone`) or the owner to close it
 * (`cancelKeystone`, `KEYSTONE_CANCELLED`). One request at a time: a second one while another is
 * up refuses the first, so nothing waits on a sheet nobody sees. For the same reason a request is
 * refused at once (`KEYSTONE_UNREACHABLE`) while no sheet is on screen, and the one up is refused
 * when a sheet leaves the screen (`hostKeystoneSheet`): unmounted, or its page left. Every vault page
 * is kept alive, so leaving a page only deactivates its sheet. Kept apart from the device code so a
 * vault screen can host the sheet without loading the Keystone SDK until a Keystone is used.
 */
import { reactive } from 'vue';
import type { AttestedDigest } from '@/shared/gerovault';
import type { DevicePreview } from '@/modules/gerovault/ledger/devicePreview';
import { KeystoneVaultError } from './keystoneVaultRules';

/** A UR as the scanner hands it over: its type and CBOR payload. */
export interface ScannedUR {
  readonly type: string;
  readonly cbor: Uint8Array;
}

export interface KeystonePrompt {
  /** `export`: the account public keys; `attest`: a digest in an expired transaction; `sign`: a vault transaction. */
  readonly step: 'export' | 'attest' | 'sign';
  readonly kind?: AttestedDigest['kind'];
  /** `m/1854'/1815'/0'/0/i`, the key the device signs the attestation with. */
  readonly path?: string;
  /** The 32-byte digest in hex, as the device shows it in the transaction's metadata. */
  readonly digest?: string;
  /** For `sign`: what the device will show. */
  readonly sign?: DevicePreview;
  /** The request the device scans: a UR type and its CBOR in hex. */
  readonly request: { readonly type: string; readonly cbor: string };
  /** The UR types the camera takes back. */
  readonly answerTypes: readonly string[];
}

interface Current extends KeystonePrompt {
  /** Changes with every request, so the sheet starts each one on its QR code. */
  readonly id: number;
}

export const keystonePrompt = reactive<{ current: Current | null }>({ current: null });

let pending: { id: number; resolve(ur: ScannedUR): void; reject(error: Error): void } | null = null;
let nextId = 1;
/** How many sheets are on screen (mounted and active): without one, nobody could answer a request. */
let hosts = 0;

function settle(): typeof pending {
  const p = pending;
  pending = null;
  keystonePrompt.current = null;
  return p;
}

/** Puts `prompt` up and resolves with the device's answer as the camera read it. Throws `KeystoneVaultError`. */
export function askKeystone(prompt: KeystonePrompt): Promise<ScannedUR> {
  if (hosts === 0) return Promise.reject(new KeystoneVaultError('KEYSTONE_UNREACHABLE'));
  settle()?.reject(new KeystoneVaultError('KEYSTONE_CANCELLED'));
  const id = nextId++;
  return new Promise<ScannedUR>((resolve, reject) => {
    pending = { id, resolve, reject };
    keystonePrompt.current = { ...prompt, id };
  });
}

/** The camera read `ur` for request `id`; an answer for a request no longer up is dropped. */
export function answerKeystone(id: number, ur: ScannedUR): void {
  if (pending?.id !== id) return;
  settle()?.resolve(ur);
}

/** The owner closed the sheet: the request is refused here, whatever the device did. */
export function cancelKeystone(id?: number): void {
  if (!pending || (id !== undefined && pending.id !== id)) return;
  settle()?.reject(new KeystoneVaultError('KEYSTONE_CANCELLED'));
}

/**
 * A sheet is on screen: requests may be put up. Returns its release, called once when the sheet
 * leaves the screen (unmounted, or its kept-alive page deactivated). The request still up is refused
 * then (`KEYSTONE_UNREACHABLE`): it belongs to the screen that put it up, and that screen is gone.
 */
export function hostKeystoneSheet(): () => void {
  hosts++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    hosts--;
    settle()?.reject(new KeystoneVaultError('KEYSTONE_UNREACHABLE'));
  };
}
