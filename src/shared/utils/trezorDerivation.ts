/**
 * Which Cardano derivation a Trezor wallet uses (issue 1495).
 *
 * A Trezor derives Cardano keys from its seed in one of three ways, Connect's
 * `CardanoDerivationType` (proto enum): LEDGER = 0, ICARUS = 1, ICARUS_TREZOR = 2.
 * For a 12 or 18-word seed ICARUS and ICARUS_TREZOR give the same keys; for a
 * 24-word seed they differ. Trezor Suite creates Cardano accounts with ICARUS, while
 * Gero paired and signed with ICARUS_TREZOR only, so a 24-word Suite wallet paired
 * in Gero showed a different, empty wallet.
 *
 * Pairing now reads account 0 with all three, keeps the one with on-chain history
 * (asks when more than one has some, ICARUS when none has), and stores it on the
 * wallet record. Every Cardano call to the device names the stored type. A record
 * paired before this has none: it was paired with ICARUS_TREZOR, so it reads as that.
 *
 * Plain numbers, not the protobuf import, so pages and specs can use this without
 * Connect; `trezorDerivation.spec.ts` pins them to the proto enum.
 */
import type { AccountActivity } from '@/shared/utils/accountDiscovery';
import type { AccountXpub } from '@/shared/utils/walletAccount';

export const TREZOR_DERIVATION = { LEDGER: 0, ICARUS: 1, ICARUS_TREZOR: 2 } as const;

export type TrezorDerivationType = typeof TREZOR_DERIVATION[keyof typeof TREZOR_DERIVATION];

/** The order pairing asks for them in, and prefers them in when two give the same keys. */
export const TREZOR_DERIVATION_PROBE_ORDER: readonly TrezorDerivationType[] = [
  TREZOR_DERIVATION.ICARUS,
  TREZOR_DERIVATION.ICARUS_TREZOR,
  TREZOR_DERIVATION.LEDGER,
];

/** Trezor Suite's default: what pairing takes when no derivation has any history. */
export const DEFAULT_TREZOR_DERIVATION: TrezorDerivationType = TREZOR_DERIVATION.ICARUS;

/** What every Trezor wallet paired before issue 1495 was paired and signs with. */
export const LEGACY_TREZOR_DERIVATION: TrezorDerivationType = TREZOR_DERIVATION.ICARUS_TREZOR;

export function isTrezorDerivationType(value: unknown): value is TrezorDerivationType {
  return value === TREZOR_DERIVATION.LEDGER || value === TREZOR_DERIVATION.ICARUS || value === TREZOR_DERIVATION.ICARUS_TREZOR;
}

/**
 * The derivation a wallet record's Trezor calls name. Absent: a wallet paired before
 * the type was stored, so ICARUS_TREZOR. Anything else that is not one of the three
 * throws: a device asked with the wrong type signs for other keys.
 */
export function trezorDerivationOf(wallet: { readonly trezorDerivationType?: unknown } | null | undefined): TrezorDerivationType {
  const stored = wallet?.trezorDerivationType;
  if (stored === undefined || stored === null) return LEGACY_TREZOR_DERIVATION;
  if (!isTrezorDerivationType(stored)) throw new Error('This Trezor wallet has an unknown derivation type');
  return stored;
}

/** The accounts the device exported with one derivation type, account 0 included. */
export interface TrezorDerivationAccounts {
  readonly derivationType: TrezorDerivationType;
  readonly accounts: readonly AccountXpub[];
}

const accountZeroKey = (entry: TrezorDerivationAccounts): string | undefined =>
  entry.accounts.find((account) => account.accountIndex === 0)?.publicKey;

/**
 * One entry per distinct wallet: two types whose account 0 is the same key are the
 * same wallet (ICARUS and ICARUS_TREZOR on a 12 or 18-word seed), and the first in
 * `TREZOR_DERIVATION_PROBE_ORDER` stands for it. An entry without account 0 is dropped.
 */
export function distinctTrezorDerivations(entries: readonly TrezorDerivationAccounts[]): TrezorDerivationAccounts[] {
  const ordered = [...entries].sort((a, b) =>
    TREZOR_DERIVATION_PROBE_ORDER.indexOf(a.derivationType) - TREZOR_DERIVATION_PROBE_ORDER.indexOf(b.derivationType));
  const seen = new Set<string>();
  return ordered.filter((entry) => {
    const key = accountZeroKey(entry);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export type TrezorDerivationChoice =
  | { readonly kind: 'pick'; readonly derivationType: TrezorDerivationType }
  | { readonly kind: 'ask'; readonly options: readonly TrezorDerivationType[] };

/**
 * Which derivation to pair, from each distinct wallet's account 0 activity:
 * - one wallet only: that one;
 * - exactly one used and none unknown: the used one;
 * - more than one used: ask among the used ones;
 * - an unknown one: ask among all (it may be the used one);
 * - none used: ICARUS, Suite's default.
 */
export function chooseTrezorDerivation(
  wallets: readonly { readonly derivationType: TrezorDerivationType; readonly activity: AccountActivity }[],
): TrezorDerivationChoice {
  if (wallets.length === 0) throw new Error('The Trezor returned no Cardano account');
  if (wallets.length === 1) return { kind: 'pick', derivationType: wallets[0].derivationType };
  const used = wallets.filter((wallet) => wallet.activity === 'used');
  const unknown = wallets.some((wallet) => wallet.activity === 'unknown' || wallet.activity === 'unchecked');
  if (used.length > 1) return { kind: 'ask', options: used.map((wallet) => wallet.derivationType) };
  if (unknown) return { kind: 'ask', options: wallets.map((wallet) => wallet.derivationType) };
  if (used.length === 1) return { kind: 'pick', derivationType: used[0].derivationType };
  const fallback = wallets.find((wallet) => wallet.derivationType === DEFAULT_TREZOR_DERIVATION) ?? wallets[0];
  return { kind: 'pick', derivationType: fallback.derivationType };
}
