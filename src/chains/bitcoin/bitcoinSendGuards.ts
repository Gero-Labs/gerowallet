/**
 * Fund-safety limits for transactions the wallet builds itself (Send, Max).
 *
 * Inscriptions and runes: the wallet has no ordinals indexer it can rely on
 * (Hiro's API, the only one wired, now refuses unauthenticated requests), so it
 * cannot tell which UTxOs carry them. Inscriptions and runes almost always sit in
 * small "postage" outputs (546, 330, 600 or 10,000 sats), so on mainnet those are
 * never chosen as inputs. An inscription inside a larger UTxO is NOT protected:
 * that needs an indexer check, which fails closed when the indexer can't answer.
 *
 * Fees: the rate comes from a public fee API or the page; a broken or hostile
 * answer must not be signed. Both the rate and the absolute fee are capped.
 */
import type { IUnifiedUtxo } from '@/chains/common/interfaces';

/** On mainnet, UTxOs at or below this value are never spent by a wallet-built transaction. */
export const PROTECTED_UTXO_MAX_SATS = 10_000n;

/** Highest fee rate the wallet signs for its own transactions, in sat/vB. */
export const MAX_FEE_RATE_SAT_VB = 1000;

/** Highest absolute fee the wallet signs for its own transactions: 0.01 BTC. */
export const MAX_FEE_SATS = 1_000_000n;

export const PROTECTED_UTXOS_ONLY_ERROR =
  'Only small coins are left (10,000 sats or less). They are kept out of sends because they may hold inscriptions or runes.';

const isMainnet = (network: string) => network.toLowerCase() === 'mainnet';

/** True when this UTxO is kept out of coin selection on `network`. */
export function isProtectedUtxo(utxo: Pick<IUnifiedUtxo, 'value'>, network: string): boolean {
  return isMainnet(network) && BigInt(utxo.value) <= PROTECTED_UTXO_MAX_SATS;
}

/**
 * The UTxOs a wallet-built transaction may spend on `network`. Throws a readable
 * error when the wallet holds coins but every one of them is protected.
 */
export function spendableUtxos<U extends Pick<IUnifiedUtxo, 'value'>>(utxos: U[], network: string): U[] {
  const spendable = utxos.filter((utxo) => !isProtectedUtxo(utxo, network));
  if (utxos.length > 0 && spendable.length === 0) throw new Error(PROTECTED_UTXOS_ONLY_ERROR);
  return spendable;
}

/** Refuses a fee rate that is not a positive finite number or is above the cap. */
export function assertFeeRateWithinLimits(feeRate: number): void {
  if (!Number.isFinite(feeRate) || feeRate <= 0) {
    throw new Error('Fee rate must be positive');
  }
  if (feeRate > MAX_FEE_RATE_SAT_VB) {
    throw new Error(`Fee rate too high: ${feeRate} sat/vB is above the ${MAX_FEE_RATE_SAT_VB} sat/vB limit`);
  }
}

/** Refuses a built transaction whose fee is above the absolute cap. */
export function assertFeeWithinLimits(fee: bigint): void {
  if (fee > MAX_FEE_SATS) {
    throw new Error(`Fee too high: ${fee} sats is above the ${MAX_FEE_SATS} sats limit`);
  }
}
