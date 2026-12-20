import type { FluidLendingPosition, FluidLoan, FluidMarket } from './types';

/**
 * The figures the screens derive from FluidTokens' numbers. Every one is an estimate
 * for display: the quote FluidTokens builds is what the user signs, and the review step
 * shows the quote's own figures once the API exists.
 */

/** Collateral value / debt. 3.59 reads as 359%. Infinity when nothing is owed. */
export function loanHealth(collateralAmount: number, collateralPrice: number, debt: number): number {
  if (debt <= 0) return Number.POSITIVE_INFINITY;
  return (collateralAmount * collateralPrice) / debt;
}

/** The collateral price at which the loan is liquidated, in principal units. */
export function liquidationPrice(debt: number, collateralAmount: number, liquidationRatio: number): number {
  if (collateralAmount <= 0) return Number.POSITIVE_INFINITY;
  return (debt * liquidationRatio) / collateralAmount;
}

/** How far the collateral price can fall before liquidation, 0 to 1. 0 when already there. */
export function priceDropToLiquidation(currentPrice: number, liqPrice: number): number {
  if (currentPrice <= 0) return 0;
  return Math.max(0, 1 - liqPrice / currentPrice);
}

/** The most a borrower can take against `collateralAmount` before liquidation, capped by the pool. */
export function maxBorrow(market: FluidMarket, collateralAmount: number): number {
  const byCollateral = (collateralAmount * market.collateralPrice) / market.liquidationRatio;
  return Math.max(0, Math.min(byCollateral, market.borrowable));
}

export interface BorrowPreview {
  borrow: number;
  protocolFee: number;
  deposit: number;
  networkFee: number;
  /** What reaches the wallet: borrow less the fee, the deposit and the network fee. */
  receive: number;
  collateralValue: number;
  health: number;
  liquidationPrice: number;
  priceDrop: number;
}

/** Network fee shown before FluidTokens quotes one: an estimate, labelled as such. */
export const ESTIMATED_BORROW_NETWORK_FEE = 0.8;
export const ESTIMATED_SUPPLY_NETWORK_FEE = 0.21;

export function borrowPreview(market: FluidMarket, collateralAmount: number, borrow: number): BorrowPreview {
  const protocolFee = borrow * market.protocolFeeRate;
  const deposit = market.borrowDeposit;
  const networkFee = ESTIMATED_BORROW_NETWORK_FEE;
  const liq = liquidationPrice(borrow, collateralAmount, market.liquidationRatio);
  return {
    borrow,
    protocolFee,
    deposit,
    networkFee,
    receive: Math.max(0, borrow - protocolFee - deposit - networkFee),
    collateralValue: collateralAmount * market.collateralPrice,
    health: loanHealth(collateralAmount, market.collateralPrice, borrow),
    liquidationPrice: liq,
    priceDrop: priceDropToLiquidation(market.collateralPrice, liq),
  };
}

export interface SupplyPreview {
  amount: number;
  deposit: number;
  networkFee: number;
  /** What leaves the wallet. */
  walletDebit: number;
}

export function supplyPreview(market: FluidMarket, amount: number): SupplyPreview {
  const networkFee = ESTIMATED_SUPPLY_NETWORK_FEE;
  return { amount, deposit: market.supplyDeposit, networkFee, walletDebit: amount + market.supplyDeposit + networkFee };
}

export interface DebtForecastRow {
  /** ISO date. */
  date: string;
  debt: number;
  interest: number;
}

/** Simple accrual at today's rate, no repayments: an illustration, not a schedule. */
export function debtForecast(principal: number, apr: number, from: Date, monthsAhead: readonly number[]): DebtForecastRow[] {
  return monthsAhead.map((months) => {
    const at = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + months, from.getUTCDate()));
    const days = (at.getTime() - from.getTime()) / 86_400_000;
    const interest = principal * apr * (days / 365);
    return { date: at.toISOString().slice(0, 10), debt: principal + interest, interest };
  });
}

export function availableToWithdraw(position: FluidLendingPosition): number {
  return Math.max(0, position.supplied - position.lentOut);
}

export interface EarnLendingTotals {
  /** Principal supplied, by ticker. */
  supplied: Record<string, number>;
  /** Principal withdrawable now, by ticker. */
  available: Record<string, number>;
  /** Debt on open loans, by ticker. */
  debt: Record<string, number>;
  /** Lowest health across open loans; null when none is open. */
  lowestHealth: number | null;
}

export function lendingTotals(lending: FluidLendingPosition[], loans: FluidLoan[], markets: FluidMarket[]): EarnLendingTotals {
  const add = (into: Record<string, number>, key: string, v: number) => {
    into[key] = (into[key] ?? 0) + v;
  };
  const totals: EarnLendingTotals = { supplied: {}, available: {}, debt: {}, lowestHealth: null };
  for (const p of lending) {
    add(totals.supplied, p.principal.ticker, p.supplied);
    add(totals.available, p.principal.ticker, availableToWithdraw(p));
  }
  for (const l of loans) {
    if (l.status === 'closed' || l.status === 'submitted') continue;
    add(totals.debt, l.principal.ticker, l.debt);
    const market = markets.find((m) => m.id === l.marketId);
    if (!market) continue;
    const h = loanHealth(l.collateralAmount, market.collateralPrice, l.debt);
    totals.lowestHealth = totals.lowestHealth === null ? h : Math.min(totals.lowestHealth, h);
  }
  return totals;
}

/** Health is shown as a tone: below this ratio over the liquidation ratio a loan reads at risk. */
export const AT_RISK_MARGIN = 1.5;

export function healthTone(health: number, liquidationRatio: number): 'good' | 'warning' | 'critical' {
  if (health <= liquidationRatio) return 'critical';
  if (health < liquidationRatio * AT_RISK_MARGIN) return 'warning';
  return 'good';
}
