/**
 * The default provider: MARKET_DATA_PROVIDER=none.
 *
 * It makes no network calls, holds no key and returns `not_configured` for every
 * request. This is what runs unless the operator opts in.
 */
import type {
  Asset,
  Attribution,
  HistoricalRange,
  HistoricalSeries,
  LiveSubscription,
  LiveTick,
  MarketDataProvider,
  ReferencePrice,
  Result,
} from './types.ts';
import { err } from './types.ts';

export class NoneProvider implements MarketDataProvider {
  readonly name = 'none' as const;
  readonly attribution: Attribution | null = null;

  constructor(private readonly reason = 'Market data provider is disabled (MARKET_DATA_PROVIDER=none).') {}

  get isConfigured(): boolean {
    return false;
  }

  async getReferencePrice(asset: Asset): Promise<Result<ReferencePrice>> {
    void asset; // nothing is fetched: the provider is disabled
    return err<ReferencePrice>('not_configured', this.reason);
  }

  async getHistorical(asset: Asset, range: HistoricalRange): Promise<Result<HistoricalSeries>> {
    void asset;
    void range; // nothing is fetched: the provider is disabled
    return err<HistoricalSeries>('not_configured', this.reason);
  }

  subscribeLive(asset: Asset, _onTick: (tick: LiveTick) => void): Result<LiveSubscription> {
    void asset;
    void _onTick; // no live stream is offered
    return err<LiveSubscription>('not_configured', this.reason);
  }
}
