import type { FluidAsset, FluidLendingSnapshot } from './types';

/**
 * Sample data for reviewing the screens before FluidTokens' partner API exists. Shown
 * only in a development build (`FLUID_LENDING_SAMPLE_MODE`), and every screen that shows
 * it says it is sample data. The figures follow Adam's Earn hub design.
 */

const ADA: FluidAsset = { unit: '', ticker: 'ADA', decimals: 6, verified: true };
const FLDT: FluidAsset = {
  unit: 'sample-fldt',
  ticker: 'FLDT',
  decimals: 6,
  verified: true,
};
const SNEK: FluidAsset = { unit: 'sample-snek', ticker: 'SNEK', decimals: 0, verified: true };
const HOSKY: FluidAsset = { unit: 'sample-hosky', ticker: 'HOSKY', decimals: 0, verified: true };
const USDM: FluidAsset = { unit: 'sample-usdm', ticker: 'USDM', decimals: 6, verified: true };

export const SAMPLE_SNAPSHOT: FluidLendingSnapshot = {
  source: 'sample',
  updatedAt: '2026-12-18T10:00:00Z',
  markets: [
    {
      id: 'ada-fldt', principal: ADA, collateral: FLDT, supplied: 108_400, borrowable: 41_200, utilization: 0.62,
      borrowApr: 0.0684, lendApy: 0.041, minSupply: 500, supplyDeposit: 6, borrowDeposit: 3, protocolFeeRate: 0.1,
      liquidationRatio: 1.25, liquidationPenalty: 0.1, collateralPrice: 0.1797, oracleAgeSeconds: 40, status: 'ok',
    },
    {
      id: 'ada-snek', principal: ADA, collateral: SNEK, supplied: 62_000, borrowable: 0, utilization: 1,
      borrowApr: 0.074, lendApy: 0.074, minSupply: 500, supplyDeposit: 6, borrowDeposit: 3, protocolFeeRate: 0.1,
      liquidationRatio: 1.3, liquidationPenalty: 0.1, collateralPrice: 0.0042, oracleAgeSeconds: 55, status: 'fully-utilized',
    },
    {
      id: 'ada-hosky', principal: ADA, collateral: HOSKY, supplied: 34_300, borrowable: 3_120, utilization: 0.91,
      borrowApr: 0.092, lendApy: 0.08, minSupply: 500, supplyDeposit: 6, borrowDeposit: 3, protocolFeeRate: 0.1,
      liquidationRatio: 1.5, liquidationPenalty: 0.12, collateralPrice: 0.00000062, oracleAgeSeconds: 70, status: 'low-liquidity',
    },
    {
      id: 'usdm-ada', principal: USDM, collateral: ADA, supplied: 18_500, borrowable: 12_000, utilization: 0.35,
      borrowApr: 0.058, lendApy: 0.019, minSupply: 100, supplyDeposit: 6, borrowDeposit: 3, protocolFeeRate: 0.05,
      liquidationRatio: 1.2, liquidationPenalty: 0.08, collateralPrice: 0.39, oracleAgeSeconds: 14 * 60, status: 'oracle-stale',
    },
  ],
  lending: [
    {
      id: 'lp_77b1e89', principal: ADA, collateral: ['FLDT', 'SNEK'], supplied: 500, lentOut: 380, earnings: 3.12,
      deposit: 6, status: 'active', openedAt: '2026-10-12T22:41:00Z',
    },
    {
      id: 'lp_3c0a412', principal: USDM, collateral: ['ADA'], supplied: 250, lentOut: 250, earnings: null,
      deposit: 6, status: 'fully-lent', openedAt: '2026-11-03T09:12:00Z',
    },
  ],
  loans: [
    {
      id: 'ln_4a7e3', marketId: 'ada-fldt', principal: ADA, collateral: FLDT, collateralAmount: 1_000, debt: 50.09,
      borrowed: 50, rateApr: 0.0684, deposit: 3, status: 'healthy', openedAt: '2026-10-12T22:41:00Z',
    },
    {
      id: 'ln_9d01b', marketId: 'ada-snek', principal: ADA, collateral: SNEK, collateralAmount: 800_000, debt: 120,
      borrowed: 120, rateApr: 0.074, deposit: 3, status: 'submitted', openedAt: '2026-12-18T09:58:00Z',
    },
    {
      id: 'ln_22cf8', marketId: 'ada-fldt', principal: ADA, collateral: FLDT, collateralAmount: 600, debt: 0,
      borrowed: 30, rateApr: 0.0684, deposit: 3, status: 'closed', openedAt: '2026-09-01T12:00:00Z', closedAt: '2026-10-02T15:20:00Z',
    },
  ],
};
