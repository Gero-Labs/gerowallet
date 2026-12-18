/**
 * Token and NFT lines of a payment from a vault (GV-100), shared by an owner's Send and a proposer's
 * New request (GV-156), so both read an amount, an NFT and a balance by the same rules: a line's
 * decimals are fixed when it is added, from the signed asset row; a unit whose row has not answered
 * is typed in base units and says so; an NFT is one; the lines of one payment never ask for more
 * than the vault holds. What the person saw is what is sent.
 */
import { displayLabel } from '@/shared/gerovault';
import { decimalToBaseUnits, exceedsDecimals } from '@/shared/utils/amount';
import { isVaultNft } from '@/modules/gerovault/assets/vaultHoldings';
import type { VaultAssetMeta } from '@/modules/gerovault/assets/vaultAssetMeta';
import { exactQuantityText } from '@/modules/gerovault/assets/assetDisplay';
import { tokenName } from './display';

/**
 * One token or NFT line. `quantity` is typed in display units with `decimals` (fixed when the line
 * was added, from the signed asset row), or in base units when `base` (no row, or a rebuilt proposal).
 */
export interface TokenDraft { id: number; unit: string; quantity: string; decimals: number; base: boolean }

/** What a line shows of its asset: a name, a ticker, a picture, whether it is an NFT, what the vault holds. */
export interface AssetInfo { name: string; ticker: string; image?: string; nft: boolean; held: bigint }

/** The asset behind a unit, from its resolved metadata, the vault's balance and its holdings row picture. */
export function assetInfoOf(unit: string, info: VaultAssetMeta | undefined, held: bigint, rowImage?: string): AssetInfo {
  const image = info?.image || rowImage;
  return {
    name: displayLabel(info?.name ?? (tokenName({ assetNameHex: unit.slice(56) }) || unit.slice(0, 16))),
    ticker: info?.ticker ? displayLabel(info.ticker) : '',
    ...(image ? { image } : {}),
    nft: isVaultNft(held, info),
    held,
  };
}

/** A new line for a unit picked in the asset picker: an NFT is one, a token waits for its amount. */
export function newTokenLine(id: number, unit: string, info: VaultAssetMeta | undefined, nft: boolean): TokenDraft {
  const decimals = info?.decimals;
  return { id, unit, quantity: nft ? '1' : '', decimals: decimals ?? 0, base: !nft && decimals === undefined };
}

/** The decimals a line is typed in: none for a line in base units. */
export const lineDecimals = (token: TokenDraft): number => (token.base ? 0 : token.decimals);

/** Base units a line asks for, or null when its amount does not read. */
export function lineUnits(token: TokenDraft, nft: boolean): bigint | null {
  if (nft) return 1n;
  const text = token.quantity.trim().replace(/,/g, '');
  if (!/^[0-9]+(\.[0-9]+)?$/.test(text) || exceedsDecimals(text, lineDecimals(token))) return null;
  const units = decimalToBaseUnits(text, lineDecimals(token));
  return units > 0n ? units : null;
}

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** Why a line's amount does not read: too many decimals, or not an amount. */
export function lineErrorText(token: TokenDraft, t: Translate): string {
  return exceedsDecimals(token.quantity.trim().replace(/,/g, ''), lineDecimals(token))
    ? t('gerovault.send.error.decimals', { decimals: lineDecimals(token) })
    : t('gerovault.send.error.amount');
}

/**
 * The lines, keyed by the caller's error key, that together ask for more of a unit than the vault
 * holds, each with the message to show beside it. `asked` is base units per unit across every line.
 */
export function moreThanHeldErrors(
  asked: ReadonlyMap<string, { units: bigint; lines: readonly string[] }>,
  lines: readonly TokenDraft[],
  assetOf: (unit: string) => AssetInfo,
  t: Translate,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const [unit, { units, lines: keys }] of asked) {
    const info = assetOf(unit);
    if (units <= info.held) continue;
    const token = lines.find(line => line.unit === unit);
    const message = t('gerovault.send.error.moreThanHeld', { amount: exactQuantityText(info.held, token ? lineDecimals(token) : 0), name: info.ticker || info.name });
    for (const key of keys) errors[key] = message;
  }
  return errors;
}
