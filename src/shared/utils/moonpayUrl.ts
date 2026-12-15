import { accentFor } from '@/config/themes';
import { Blockchain } from '@/models/types';
import type { ResolvedTheme } from '@/shared/appearance/appearance';

export type MoonPaySide = 'buy' | 'sell';

export interface MoonPayWidgetOptions {
  side: MoonPaySide;
  /** The logged wallet's chain. */
  chain: string | undefined | null;
  /** Where the bought coins go (buy) or a failed sale is refunded (sell). */
  address: string;
  /** The page's resolved appearance: the widget follows it. */
  theme: ResolvedTheme;
  apiKey: string;
}

/**
 * Themes saved on Gero's live MoonPay account (Configuration > Theming), each
 * with a light and a dark palette in the chain's colours. Ids are public.
 */
const MOONPAY_THEME_IDS: Record<'btc' | 'ada', string> = {
  btc: '90b622c9-0e0c-4f0e-af53-cfdd9185ce66',
  ada: '87370005-a5e3-44a6-b48f-acc47eb5edbe',
};

/** The MoonPay currency a wallet of `chain` buys and sells. */
export function moonPayCurrencyCode(chain: string | undefined | null): 'btc' | 'ada' {
  return chain === Blockchain.BITCOIN ? 'btc' : 'ada';
}

/** The logged wallet's receive address, whichever shape its chain stores. */
export function moonPayAddress(baseAddress: unknown): string {
  if (typeof baseAddress === 'string') return baseAddress;
  const value = (baseAddress as { value?: unknown } | null | undefined)?.value;
  return typeof value === 'string' ? value : '';
}

/**
 * The unsigned MoonPay widget URL. Its theme is the page's (dark or light) and
 * its accent is the chain's accent for that theme, the same colour the wallet
 * paints its own controls with, so the widget reads as part of the page.
 * The backend signs the URL exactly as built here.
 */
export function buildMoonPayUrl(o: MoonPayWidgetOptions): string {
  const currencyCode = moonPayCurrencyCode(o.chain);
  const url = new URL(o.side === 'buy' ? 'https://buy.moonpay.com/' : 'https://sell.moonpay.com/');
  const p = url.searchParams;
  p.set('apiKey', o.apiKey);
  if (o.side === 'buy') {
    // Bitcoin keeps MoonPay's own choice of payment methods.
    if (currencyCode === 'ada') p.set('enabledPaymentMethods', 'credit_debit_card');
  } else {
    p.set('paymentMethod', 'credit_debit_card');
  }
  p.set('theme', o.theme);
  p.set('themeId', MOONPAY_THEME_IDS[currencyCode]);
  p.set(o.side === 'buy' ? 'walletAddress' : 'refundWalletAddress', o.address);
  p.set('colorCode', accentFor(o.chain, o.theme).accent);
  if (o.side === 'buy') {
    p.set('currencyCode', currencyCode);
    p.set('baseCurrencyCode', 'usd');
  } else {
    // A sale's base currency is the coin sold and its quote the fiat paid out. The sell
    // widget ignores `currencyCode`, and a fiat code as base shows "Coming soon to your region".
    p.set('baseCurrencyCode', currencyCode);
    p.set('quoteCurrencyCode', 'eur');
  }
  return url.toString();
}
