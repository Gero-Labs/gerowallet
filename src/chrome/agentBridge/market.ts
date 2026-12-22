import { parseBigJson } from '@/api/bigJson';
import { swapAxiosInstance } from '@/api/nexus-swap.api';

// Public mainnet research only. Never send an address, fetch a quote using wallet inputs,
// or allow a caller to supply paths, headers, network, discounts or routing options.
const UNIT = /^(?:lovelace|[0-9a-f]{56}(?:[0-9a-f]{2}){0,32})$/;
const options = { params: { network: 'mainnet' }, timeout: 9000, responseType: 'text' as const };
export interface MarketAsset { unit: string; ticker: string; decimals: number }
export interface Comparison { tokenIn: string; tokenOut: string; amounts: string[]; slippageBps: number }
type Row = Record<string, unknown>;

function row(value: unknown): value is Row {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function quantity(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  return typeof value === 'string' && /^(0|[1-9]\d{0,29})$/.test(value) ? value : null;
}

function positive(value: unknown): value is string {
  return typeof value === 'string' && !!quantity(value) && value !== '0' && BigInt(value) <= 18_446_744_073_709_551_615n;
}

export function comparison(input: unknown): Comparison | null {
  if (!row(input) || Object.keys(input).some(k => !['tokenIn', 'tokenOut', 'amounts', 'slippageBps'].includes(k))) return null;
  const { tokenIn, tokenOut, amounts, slippageBps = 50 } = input;
  if (typeof tokenIn !== 'string' || !UNIT.test(tokenIn) || typeof tokenOut !== 'string' || !UNIT.test(tokenOut) || tokenIn === tokenOut
    || !Array.isArray(amounts) || amounts.length < 1 || amounts.length > 3 || !amounts.every(positive) || new Set(amounts).size !== amounts.length
    || typeof slippageBps !== 'number' || !Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 500) return null;
  return { tokenIn, tokenOut, amounts, slippageBps };
}

export async function marketAssets(): Promise<MarketAsset[]> {
  const { data } = await swapAxiosInstance.get<string>('/api/aggregator/tokens', options);
  const list = parseBigJson<unknown>(data);
  if (!Array.isArray(list)) throw Error('market unavailable');
  const assets = new Map<string, MarketAsset>();
  assets.set('lovelace', { unit: 'lovelace', ticker: 'ADA', decimals: 6 });
  for (const item of list) {
    if (!row(item) || item['tradable'] !== true || typeof item['unit'] !== 'string' || !UNIT.test(item['unit']) || assets.has(item['unit'])
      || typeof item['ticker'] !== 'string' || !/^[\p{L}\p{N}._$-]{1,32}$/u.test(item['ticker'])
      || typeof item['decimals'] !== 'number' || !Number.isInteger(item['decimals']) || item['decimals'] < 0 || item['decimals'] > 18) continue;
    assets.set(item['unit'], { unit: item['unit'], ticker: item['ticker'], decimals: item['decimals'] });
  }
  return [...assets.values()];
}

function route(raw: unknown, pair: Comparison, amount: string) {
  if (!row(raw) || raw['tokenIn'] !== pair.tokenIn || raw['tokenOut'] !== pair.tokenOut || quantity(raw['amountIn']) !== amount
    || typeof raw['dex'] !== 'string' || !/^[\w.-]{1,48}$/.test(raw['dex'])) throw Error('invalid route');
  const expected = quantity(raw['expectedOutput']);
  const minimum = quantity(raw['minimumOutput']);
  if (!expected || !minimum || BigInt(expected) < BigInt(minimum) || minimum === '0') throw Error('invalid output');
  return {
    dex: raw['dex'], verified: raw['verified'] === true, expected, minimum,
    priceImpactPercent: typeof raw['priceImpact'] === 'number' && Number.isFinite(raw['priceImpact']) ? Math.abs(raw['priceImpact']) : null,
    lpFeePercent: typeof raw['lpFeePercent'] === 'number' && Number.isFinite(raw['lpFeePercent']) ? raw['lpFeePercent'] : null,
    batcherFeeLovelace: quantity(raw['batcherFeeLovelace']), networkFeeLovelace: quantity(raw['estimatedTxFeeLovelace']),
    aggregatorFeeLovelace: quantity(raw['aggregatorFeeLovelace']), partnerFeeLovelace: quantity(raw['partnerFeeLovelace']),
    depositLovelace: quantity(raw['orderDepositLovelace']),
  };
}

export async function compareMarket(pair: Comparison) {
  const { tokenIn, tokenOut, slippageBps } = pair;
  const quotedAt = Date.now();
  const sizes = await Promise.all(pair.amounts.map(async amountIn => {
    const { data } = await swapAxiosInstance.post<string>('/api/aggregator/quote/routes',
      { tokenIn, tokenOut, amountIn, slippageTolerance: slippageBps / 100 }, options);
    const response = parseBigJson<unknown>(data);
    if (!row(response) || !Array.isArray(response['routes'])) throw Error('invalid quote');
    const routes = response['routes'].map(r => route(r, pair, amountIn))
      .sort((a, b) => BigInt(a.expected) === BigInt(b.expected) ? 0 : BigInt(a.expected) > BigInt(b.expected) ? -1 : 1);
    return { amountIn, routes: routes.slice(0, 8), truncated: routes.length > 8 };
  }));
  return { network: 'cardano:mainnet', indicativeOnly: true, quotedAt, tokenIn, tokenOut, slippageBps, sizes };
}

export type MarketReport = Awaited<ReturnType<typeof compareMarket>>;
