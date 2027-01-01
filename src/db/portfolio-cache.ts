import marketApi from '@/api/market-api';
import type { WalletSnapshot } from '@/api/market-api';
import { Network } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { debugLog } from '@/utils/debug';

/**
 * Map UI timeframe to Market API resolution parameter
 */
function getResolutionForTimeframe(timeframe: string): string {
  switch (timeframe) {
    case '24h': return '1H';
    case '7d': return '6H';
    case '30d':
    case '90d': return '1D';
    case '1y':
    case 'all':
    default: return '1W';
  }
}

/** Keep only reported totals in history. The chart fills missing EUR points at the current rate. */
function snapshotsToDataPoints(
  snapshots: WalletSnapshot[],
  field: 'totalValueAda' | 'totalValueUsd' | 'totalValueEur',
): PortfolioDataPoint[] {
  const points: PortfolioDataPoint[] = [];
  for (const snapshot of snapshots) {
    const value = snapshot[field];
    if (snapshot.timestamp > 0 && value != null) points.push([snapshot.timestamp * 1000, value]);
  }
  return points.sort((a, b) => a[0] - b[0]);
}

// TypeScript types for portfolio data points
export type PortfolioDataPoint = [timestamp: number, value: number];

export interface PortfolioCacheOptions {
  cacheTimeMs?: number;
  enableCache?: boolean;
}

interface PortfolioResult {
  adaData: PortfolioDataPoint[];
  usdData: PortfolioDataPoint[];
  eurData: PortfolioDataPoint[];
  /**
   * Set when the history is not ready yet (202 PENDING: the wallet's full history is still
   * being fetched upstream). The series are then empty because there is nothing to show yet,
   * not because the wallet has no history. Ask again after this many seconds.
   */
  pendingRetryAfterSeconds?: number;
  /** Set when the read failed: the empty series mean "unknown", so the caller keeps what it shows. */
  failed?: true;
}

export class PortfolioCacheService {
  /**
   * Fetch portfolio data from Market API for a given timeframe and adaOnly mode
   */
  async loadForTimeframe(address: string, timeframe: string, adaOnly: boolean = false): Promise<PortfolioResult> {
    if (!address || walletStore.loggedWallet?.network === Network.MUSASHI) {
      return { adaData: [], usdData: [], eurData: [] };
    }

    const stakeAddress = walletStore.loggedWallet?.stakeAddress;
    if (!stakeAddress) {
      console.warn('No stake address available for portfolio data');
      return { adaData: [], usdData: [], eurData: [] };
    }

    const resolution = getResolutionForTimeframe(timeframe);
    debugLog(`📊 loadForTimeframe: timeframe=${timeframe}, resolution=${resolution}, adaOnly=${adaOnly}`);

    try {
      const history = await marketApi.getWalletHistory(stakeAddress, resolution, adaOnly);
      if (history.state === 'pending') {
        debugLog(`📊 loadForTimeframe: history pending, retry after ${history.retryAfterSeconds}s`);
        return { adaData: [], usdData: [], eurData: [], pendingRetryAfterSeconds: history.retryAfterSeconds };
      }
      const snapshots = history.data;
      debugLog(`📊 loadForTimeframe: received ${snapshots.length} snapshots`);

      const adaData = snapshotsToDataPoints(snapshots, 'totalValueAda');
      const usdData = snapshotsToDataPoints(snapshots, 'totalValueUsd');
      const eurData = snapshotsToDataPoints(snapshots, 'totalValueEur');

      return { adaData, usdData, eurData };
    } catch (error) {
      console.error('Error loading portfolio data:', error);
      return { adaData: [], usdData: [], eurData: [], failed: true };
    }
  }

  /**
   * Refresh portfolio data (same as loadForTimeframe, no cache to bust)
   */
  async refreshPortfolioData(address: string, adaOnly: boolean = false): Promise<PortfolioResult> {
    return this.loadForTimeframe(address, '7d', adaOnly);
  }
}
