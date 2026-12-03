/**
 * What the Ledger is being asked right now (GV-105), for the screen: kept apart from the device code
 * so a vault screen can show the sheet without loading ledgerjs until a Ledger is used.
 */
import { reactive } from 'vue';
import type { AttestedDigest } from '@/shared/gerovault';

export interface LedgerPrompt {
  /** `export`: the account public keys; `attest`: a digest to sign; `script`: a vault script's hash; `sign`: a vault transaction. */
  readonly step: 'export' | 'attest' | 'script' | 'sign';
  readonly kind?: AttestedDigest['kind'];
  /** `m/1854'/1815'/0'/0/i`. */
  readonly path?: string;
  /** The 32-byte digest in hex, as the device shows it. */
  readonly digest?: string;
  /** For `script`: which script, and the hash the device should end on (the vault record's). */
  readonly role?: 'payment' | 'stake';
  readonly hash?: string;
  /** For `sign`: what the device will show, in its order (GV-106). */
  readonly sign?: {
    readonly outputs: readonly { readonly address: string; readonly ada: string; readonly assets: number; readonly change: boolean }[];
    readonly fee: string;
    readonly paths: readonly (readonly number[])[];
    /** The transaction has a validity start (a backup holder's claim): the device shows it in expert mode only. */
    readonly validFrom: boolean;
  };
  /** Where this request sits in a run of several on the device ("Step 2 of 3"), when it is one. */
  readonly progress?: { readonly n: number; readonly total: number };
}

export const ledgerPrompt = reactive<{ current: LedgerPrompt | null }>({ current: null });
