import marketApi from '@/api/market-api';
import type { WalletSnapshot } from '@/api/market-api';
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

/**
 * Transform WalletSnapshot array to PortfolioDataPoint array for a specific currency. A snapshot
 * without a EUR total takes the USD one at today's rate, and is left out of EUR while that is unknown (0).
 */
function snapshotsToDataPoints(
  snapshots: WalletSnapshot[],
  currency: 'ADA' | 'USD' | 'EUR',
  usdToEurRate: number
): PortfolioDataPoint[] {
  return snapshots
    .filter(s => s.timestamp > 0 && (currency !== 'EUR' || s.totalValueEur != null || usdToEurRate > 0))
    .map(s => {
      const timestamp = s.timestamp * 1000; // API returns seconds, we store milliseconds
      let value: number;
      switch (currency) {
        case 'ADA': value = s.totalValueAda; break;
        case 'USD': value = s.totalValueUsd; break;
        case 'EUR': value = s.totalValueEur ?? s.totalValueUsd * usdToEurRate; break;
      }
      return [timestamp, value] as PortfolioDataPoint;
    })
    .sort((a, b) => a[0] - b[0]);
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
  /** Units of EUR per 1 USD; 0 while unknown. */
  public usdToEurRate: number = 0;

  /**
   * Fetch portfolio data from Market API for a given timeframe and adaOnly mode
   */
  async loadForTimeframe(address: string, timeframe: string, adaOnly: boolean = false): Promise<PortfolioResult> {
    if (!address) {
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

      const adaData = snapshotsToDataPoints(snapshots, 'ADA', this.usdToEurRate);
      const usdData = snapshotsToDataPoints(snapshots, 'USD', this.usdToEurRate);
      const eurData = snapshotsToDataPoints(snapshots, 'EUR', this.usdToEurRate);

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
