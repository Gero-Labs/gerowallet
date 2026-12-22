/**
 * FluidTokens lending as the Earn page shows it. Amounts are in whole units of their
 * asset (ADA, FLDT), already scaled by the asset's decimals: the client maps FluidTokens'
 * base-unit answers into these shapes, so the screens never see raw quantities.
 */

export interface FluidAsset {
  /** policy id + asset name hex; '' for ADA. */
  unit: string;
  ticker: string;
  decimals: number;
  /** Shown as Verified only when the asset is in the token registry. */
  verified: boolean;
}

/** Why a market cannot take a supply or a loan right now. 'ok' when it can. */
export type FluidMarketStatus = 'ok' | 'fully-utilized' | 'low-liquidity' | 'oracle-stale' | 'permissioned';

export interface FluidMarket {
  id: string;
  /** What lenders supply and borrowers receive. */
  principal: FluidAsset;
  /** What borrowers lock. */
  collateral: FluidAsset;
  supplied: number;
  /** Liquidity a borrower can take now, in principal units (not pool TVL). */
  borrowable: number;
  /** 0 to 1. */
  utilization: number;
  /** Yearly, as a fraction (0.0684 = 6.84%). */
  borrowApr: number;
  /** Yearly, as a fraction; null until FluidTokens gives it. */
  lendApy: number | null;
  minSupply: number;
  /** Refundable deposit, in ADA, paid when a supply position is opened. */
  supplyDeposit: number;
  /** Refundable deposit, in ADA, held while a loan is open. */
  borrowDeposit: number;
  /** Fee taken from the principal when a loan opens, as a fraction. */
  protocolFeeRate: number;
  /** Collateral value / debt below which a loan is liquidated (1.25 = 125%). */
  liquidationRatio: number;
  /** Fraction of the collateral taken as a penalty on liquidation. */
  liquidationPenalty: number;
  /** One collateral unit, in principal units. */
  collateralPrice: number;
  /** Seconds since the price feed last updated. */
  oracleAgeSeconds: number;
  status: FluidMarketStatus;
}

export type FluidLendingStatus = 'active' | 'fully-lent';

export interface FluidLendingPosition {
  id: string;
  principal: FluidAsset;
  /** Collateral tickers this position lends against. */
  collateral: string[];
  supplied: number;
  lentOut: number;
  /** null until FluidTokens reports realised earnings. */
  earnings: number | null;
  deposit: number;
  status: FluidLendingStatus;
  openedAt: string;
}

export type FluidLoanStatus = 'healthy' | 'at-risk' | 'submitted' | 'closed';

export interface FluidLoan {
  id: string;
  marketId: string;
  principal: FluidAsset;
  collateral: FluidAsset;
  collateralAmount: number;
  /** Principal plus accrued interest, in principal units. */
  debt: number;
  borrowed: number;
  rateApr: number;
  deposit: number;
  status: FluidLoanStatus;
  openedAt: string;
  closedAt?: string;
}

export interface FluidLendingSnapshot {
  /** 'sample' until FluidTokens' partner API is wired: the screens say so. */
  source: 'sample' | 'api';
  updatedAt: string;
  markets: FluidMarket[];
  lending: FluidLendingPosition[];
  loans: FluidLoan[];
}
