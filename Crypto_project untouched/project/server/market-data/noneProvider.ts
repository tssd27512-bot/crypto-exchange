/**
 * The default provider: MARKET_DATA_PROVIDER=none.
 *
 * It makes no network calls, holds no key and returns `not_configured` for every
 * request. This is what runs unless the operator opts in.
 */
import type {
  Attribution,
  HistoricalSeries,
  LiveSubscription,
  MarketDataProvider,
  ReferencePrice,
  Result,
} from './types';
import { err } from './types';

export class NoneProvider implements MarketDataProvider {
  readonly name = 'none' as const;
  readonly attribution: Attribution | null = null;

  constructor(private readonly reason = 'Market data provider is disabled (MARKET_DATA_PROVIDER=none).') {}

  get isConfigured(): boolean {
    return false;
  }

  async getReferencePrice(): Promise<Result<ReferencePrice>> {
    return err<ReferencePrice>('not_configured', this.reason);
  }

  async getHistorical(): Promise<Result<HistoricalSeries>> {
    return err<HistoricalSeries>('not_configured', this.reason);
  }

  subscribeLive(): Result<LiveSubscription> {
    return err<LiveSubscription>('not_configured', this.reason);
  }
}
