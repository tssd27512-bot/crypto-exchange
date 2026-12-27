import { describe, expect, it } from 'vitest';
import {
  computeMarketVolumeByQuote,
  formatUnitsOrFallback,
  isValidDecimals,
  safeFormatUnits,
  safeNotionalUnits,
  summarizeTradeTotalsByQuote,
  valueBalancesInQuote,
  type MarketPrecisionMeta,
} from '../precision';
import {
  canCancelWithdrawalRow,
  evaluatePaperWithdrawalEligibility,
  validatePaperWithdrawalInput,
} from '../withdrawalFlow';

const BTC_USDT_6: MarketPrecisionMeta = {
  market_id: 'mkt-btc-usdt',
  market_symbol: 'BTC/USDT',
  base_symbol: 'BTC',
  base_decimals: 8,
  quote_symbol: 'USDT',
  quote_decimals: 6,
  price_scale: 8,
  notional_scale: 10, // 8 + 8 - 6
};

const ETH_USDT_6: MarketPrecisionMeta = {
  market_id: 'mkt-eth-usdt',
  market_symbol: 'ETH/USDT',
  base_symbol: 'ETH',
  base_decimals: 18,
  quote_symbol: 'USDT',
  quote_decimals: 6,
  price_scale: 8,
  notional_scale: 20, // 8 + 18 - 6
};

const SOL_USDC_18: MarketPrecisionMeta = {
  market_id: 'mkt-sol-usdc',
  market_symbol: 'SOL/USDC',
  base_symbol: 'SOL',
  base_decimals: 9,
  quote_symbol: 'USDC',
  quote_decimals: 18,
  price_scale: 8,
  notional_scale: -1, // intentionally invalid for test coverage
};

describe('precision helpers', () => {
  it('validates integer decimal scales strictly within 0..38', () => {
    expect(isValidDecimals(0)).toBe(true);
    expect(isValidDecimals(6)).toBe(true);
    expect(isValidDecimals(18)).toBe(true);
    expect(isValidDecimals(38)).toBe(true);

    expect(isValidDecimals(-1)).toBe(false);
    expect(isValidDecimals(39)).toBe(false);
    expect(isValidDecimals(6.5)).toBe(false);
    expect(isValidDecimals(Number.NaN)).toBe(false);
    expect(isValidDecimals(null)).toBe(false);
    expect(isValidDecimals(undefined)).toBe(false);
    expect(isValidDecimals('6')).toBe(false);
  });

  it('formats units across 0, 2, 6, 8, 9, and 18 decimals and rejects invalid metadata', () => {
    expect(safeFormatUnits('42', 0)).toBe('42');
    expect(safeFormatUnits('12345', 2, 2)).toBe('123.45');
    expect(safeFormatUnits('1500000', 6, 2)).toBe('1.5');
    expect(safeFormatUnits('100000000', 8, 8)).toBe('1');
    expect(safeFormatUnits('1250000000', 9, 4)).toBe('1.25');
    expect(safeFormatUnits('1500000000000000000', 18, 4)).toBe('1.5');

    expect(safeFormatUnits('1500000', null)).toBeNull();
    expect(safeFormatUnits('1500000', -2)).toBeNull();
    expect(formatUnitsOrFallback('1500000', undefined)).toBe('—');
    expect(formatUnitsOrFallback('1500000', Number.NaN, 2, 'N/A')).toBe('N/A');
  });

  it('computes safe notional units and rejects invalid notional scales', () => {
    // 0.5 BTC (50_000_000) * 60,000.00 (6_000_000_000_000) / 10^10 = 30,000 USDT (30_000_000_000)
    expect(safeNotionalUnits('50000000', '6000000000000', 10)).toBe(30_000_000_000n);
    expect(safeNotionalUnits('1', '1', -1)).toBeNull();
    expect(safeNotionalUnits('1', '1', undefined)).toBeNull();
  });

  it('groups 24h market volume by quote asset and decimals instead of assuming 6', () => {
    const empty = computeMarketVolumeByQuote([BTC_USDT_6], []);
    expect(empty.status).toBe('empty');

    const single = computeMarketVolumeByQuote(
      [BTC_USDT_6, ETH_USDT_6],
      [
        { market_id: 'mkt-btc-usdt', volume_quote_units: '12000000' },
        { market_id: 'mkt-eth-usdt', volume_quote_units: '3500000' },
      ],
    );
    expect(single.status).toBe('single');
    expect(single.quoteSymbol).toBe('USDT');
    expect(single.quoteDecimals).toBe(6);
    expect(single.totalUnits).toBe(15_500_000n);

    const mixed = computeMarketVolumeByQuote(
      [BTC_USDT_6, { ...SOL_USDC_18, notional_scale: 0 }],
      [
        { market_id: 'mkt-btc-usdt', volume_quote_units: '2000000' },
        { market_id: 'mkt-sol-usdc', volume_quote_units: '3000000000000000000' },
      ],
    );
    expect(mixed.status).toBe('mixed');
    expect(mixed.totalsByQuote).toHaveLength(2);

    const missing = computeMarketVolumeByQuote(
      [BTC_USDT_6],
      [{ market_id: 'unknown-market', volume_quote_units: '5000000' }],
    );
    expect(missing.status).toBe('missing_metadata');
    expect(missing.missingCount).toBe(1);
  });

  it('groups trade volume and fees by quote metadata and flags missing market metadata', () => {
    const summary = summarizeTradeTotalsByQuote(
      [
        { market_id: 'mkt-btc-usdt', quote_units: '1000000', taker_fee_units: '500', maker_fee_units: '0' },
        { market_id: 'mkt-eth-usdt', quote_units: '2500000', taker_fee_units: '0', maker_fee_units: '1000' },
      ],
      [BTC_USDT_6, ETH_USDT_6],
    );
    expect(summary.volume.status).toBe('single');
    expect(summary.volume.totalUnits).toBe(3_500_000n);
    expect(summary.fees.totalUnits).toBe(1_500n);

    const missing = summarizeTradeTotalsByQuote(
      [{ market_id: 'missing', quote_units: '100', taker_fee_units: '1', maker_fee_units: '0' }],
      [BTC_USDT_6],
    );
    expect(missing.volume.status).toBe('missing_metadata');
    expect(missing.fees.status).toBe('missing_metadata');
  });

  it('values balances strictly from metadata decimals and excludes incompatible quotes', () => {
    // Non-6 quote decimals test (USDT configured with 8 decimals here)
    const usdt8Market: MarketPrecisionMeta = {
      market_id: 'mkt-btc-usdt8',
      base_symbol: 'BTC',
      base_decimals: 8,
      quote_symbol: 'USDT',
      quote_decimals: 8,
      price_scale: 8,
      notional_scale: 8,
    };
    const valuation = valueBalancesInQuote(
      [
        { symbol: 'USDT', base_decimals: 8, total_units: '1000000000' }, // 10 USDT (8 dec)
        { symbol: 'BTC', base_decimals: 8, total_units: '50000000' }, // 0.5 BTC
      ],
      [usdt8Market],
      [{ market_id: 'mkt-btc-usdt8', last_price_units: '6000000000000', best_bid_units: '0' }],
      [{ symbol: 'USDT', base_decimals: 8 }],
      'USDT',
    );
    expect(valuation.quoteDecimals).toBe(8);
    expect(valuation.totalQuoteUnits).toBe(3_001_000_000_000n);
    expect(valuation.unpricedCount).toBe(0);

    // Missing USDT metadata refuses to assume 6 decimals
    const missingMeta = valueBalancesInQuote(
      [{ symbol: 'BTC', base_decimals: 8, total_units: '100000000' }],
      [],
      [],
      [],
      'USDT',
    );
    expect(missingMeta.quoteDecimals).toBeNull();
    expect(missingMeta.totalQuoteUnits).toBeNull();
    expect(missingMeta.unpricedCount).toBe(1);

    // Different quote market is excluded instead of summed
    const diffQuote = valueBalancesInQuote(
      [
        { symbol: 'USDT', base_decimals: 6, total_units: '5000000' },
        { symbol: 'SOL', base_decimals: 9, total_units: '1000000000' },
      ],
      [{ ...SOL_USDC_18, notional_scale: 0 }],
      [{ market_id: 'mkt-sol-usdc', last_price_units: '10000000000', best_bid_units: '0' }],
      [{ symbol: 'USDT', base_decimals: 6 }],
      'USDT',
    );
    expect(diffQuote.quoteDecimals).toBe(6);
    expect(diffQuote.totalQuoteUnits).toBe(5_000_000n);
    expect(diffQuote.unpricedCount).toBe(1);
    expect(diffQuote.items.find((i) => i.row.symbol === 'SOL')?.reason).toBe('different_quote');
  });
});

describe('paper withdrawal flow', () => {
  const baseNetwork = {
    asset_id: 'asset-usdt',
    network: 'tron-paper',
    withdrawal_enabled: true,
    requires_memo: false,
    min_withdrawal_units: '1000000', // 1 USDT
    max_withdrawal_units: '100000000', // 100 USDT
  };

  it('allows submission only when paper mode, settings, network, and metadata all permit it', () => {
    expect(
      evaluatePaperWithdrawalEligibility({
        mode: 'paper',
        settings: { mode: 'paper', paper_withdrawals_enabled: true, maintenance_mode: false },
        network: baseNetwork,
        assetDecimals: 6,
      }),
    ).toEqual({ enabled: true, reason: null });

    expect(
      evaluatePaperWithdrawalEligibility({
        mode: 'live',
        settings: { mode: 'live', paper_withdrawals_enabled: true },
        network: baseNetwork,
        assetDecimals: 6,
      }).enabled,
    ).toBe(false);

    expect(
      evaluatePaperWithdrawalEligibility({
        mode: 'paper',
        settings: { mode: 'paper', paper_withdrawals_enabled: false },
        network: baseNetwork,
        assetDecimals: 6,
      }).enabled,
    ).toBe(false);

    expect(
      evaluatePaperWithdrawalEligibility({
        mode: 'paper',
        settings: { mode: 'paper', paper_withdrawals_enabled: true, maintenance_mode: true },
        network: baseNetwork,
        assetDecimals: 6,
      }).enabled,
    ).toBe(false);

    expect(
      evaluatePaperWithdrawalEligibility({
        mode: 'paper',
        settings: null,
        network: baseNetwork,
        assetDecimals: 6,
      }).enabled,
    ).toBe(false);

    expect(
      evaluatePaperWithdrawalEligibility({
        mode: 'paper',
        settings: { mode: 'paper', paper_withdrawals_enabled: true },
        network: { ...baseNetwork, withdrawal_enabled: false },
        assetDecimals: 6,
      }).enabled,
    ).toBe(false);

    expect(
      evaluatePaperWithdrawalEligibility({
        mode: 'paper',
        settings: { mode: 'paper', paper_withdrawals_enabled: true },
        network: { ...baseNetwork, requires_memo: true },
        assetDecimals: 6,
      }).enabled,
    ).toBe(false);

    expect(
      evaluatePaperWithdrawalEligibility({
        mode: 'paper',
        settings: { mode: 'paper', paper_withdrawals_enabled: true },
        network: baseNetwork,
        assetDecimals: Number.NaN,
      }).enabled,
    ).toBe(false);
  });

  it('validates amount precision, limits, destination format, and fee-inclusive balance', () => {
    const ok = validatePaperWithdrawalInput({
      amountText: '10.5',
      decimals: 6,
      network: baseNetwork,
      destinationAddress: 'paper-demo-addr-01',
      availableUnits: '12000000',
      feeUnits: '500000',
    });
    expect(ok).toEqual({
      ok: true,
      amountUnits: 10_500_000n,
      destinationAddress: 'paper-demo-addr-01',
    });

    expect(
      validatePaperWithdrawalInput({
        amountText: '0',
        decimals: 6,
        network: baseNetwork,
        destinationAddress: 'paper-demo-addr-01',
        availableUnits: '12000000',
      }).ok,
    ).toBe(false);

    expect(
      validatePaperWithdrawalInput({
        amountText: '1.1234567',
        decimals: 6,
        network: baseNetwork,
        destinationAddress: 'paper-demo-addr-01',
        availableUnits: '12000000',
      }).ok,
    ).toBe(false);

    expect(
      validatePaperWithdrawalInput({
        amountText: '0.5',
        decimals: 6,
        network: baseNetwork,
        destinationAddress: 'paper-demo-addr-01',
        availableUnits: '12000000',
      }).ok,
    ).toBe(false);

    expect(
      validatePaperWithdrawalInput({
        amountText: '150',
        decimals: 6,
        network: baseNetwork,
        destinationAddress: 'paper-demo-addr-01',
        availableUnits: '200000000',
      }).ok,
    ).toBe(false);

    expect(
      validatePaperWithdrawalInput({
        amountText: '5',
        decimals: 6,
        network: baseNetwork,
        destinationAddress: 'has spaces',
        availableUnits: '20000000',
      }).ok,
    ).toBe(false);

    expect(
      validatePaperWithdrawalInput({
        amountText: '5',
        decimals: 6,
        network: baseNetwork,
        destinationAddress: 'abc',
        availableUnits: '20000000',
      }).ok,
    ).toBe(false);

    expect(
      validatePaperWithdrawalInput({
        amountText: '10',
        decimals: 6,
        network: baseNetwork,
        destinationAddress: 'paper-demo-addr-01',
        availableUnits: '10400000',
        feeUnits: '500000',
      }).ok,
    ).toBe(false);
  });

  it('allows cancelling only pending paper withdrawal rows', () => {
    expect(canCancelWithdrawalRow({ status: 'pending', environment: 'paper' })).toBe(true);
    expect(canCancelWithdrawalRow({ status: 'approved', environment: 'paper' })).toBe(false);
    expect(canCancelWithdrawalRow({ status: 'pending', environment: 'live' })).toBe(false);
    expect(canCancelWithdrawalRow({ status: 'cancelled', environment: 'paper' })).toBe(false);
  });
});
