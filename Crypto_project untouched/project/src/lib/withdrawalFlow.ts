/**
 * Pure eligibility and input-validation rules for paper-mode withdrawal
 * requests (`request_withdrawal` / `cancel_my_withdrawal` from migration
 * 20261005100200_exchange_user_submissions.sql).
 *
 * Mirror of server-side checks only — PostgreSQL remains the authority.
 */

import { isValidDecimals, parseBigIntUnits, type UnitLike } from './precision';

export interface PaperWithdrawalSettings {
  mode?: string | null;
  paper_withdrawals_enabled?: boolean | null;
  maintenance_mode?: boolean | null;
  withdrawals_enabled?: boolean | null;
}

export interface PaperWithdrawalNetwork {
  asset_id: string;
  network: string;
  withdrawal_enabled: boolean;
  requires_memo?: boolean;
  min_withdrawal_units: UnitLike;
  max_withdrawal_units: UnitLike;
}

export interface EligibilityResult {
  enabled: boolean;
  reason: string | null;
}

/**
 * Determine whether the simulated paper withdrawal request form may submit to
 * `request_withdrawal()`. Fails closed whenever mode, settings, network, or
 * metadata are missing or disallow paper requests.
 */
export function evaluatePaperWithdrawalEligibility(params: {
  mode: string | null | undefined;
  settings: PaperWithdrawalSettings | null | undefined;
  network: PaperWithdrawalNetwork | null | undefined;
  assetDecimals: unknown;
}): EligibilityResult {
  const { mode, settings, network, assetDecimals } = params;
  const resolvedMode = mode ?? settings?.mode ?? null;

  if (resolvedMode !== 'paper') {
    return {
      enabled: false,
      reason:
        resolvedMode === 'live'
          ? 'Client withdrawal requests are disabled outside paper mode.'
          : 'Exchange mode could not be verified as paper mode. Submissions remain disabled.',
    };
  }

  if (!settings) {
    return {
      enabled: false,
      reason: 'App safety settings could not be verified from the backend. Submissions remain disabled.',
    };
  }

  if (settings.paper_withdrawals_enabled !== true) {
    return {
      enabled: false,
      reason: 'Paper withdrawals are currently disabled by app_settings.paper_withdrawals_enabled.',
    };
  }

  if (settings.maintenance_mode === true) {
    return {
      enabled: false,
      reason: 'Withdrawals are paused while maintenance mode is active.',
    };
  }

  if (!isValidDecimals(assetDecimals)) {
    return {
      enabled: false,
      reason: 'Asset decimal precision metadata is missing or invalid.',
    };
  }

  if (!network) {
    return {
      enabled: false,
      reason: 'No registered withdrawal network is configured for this asset.',
    };
  }

  if (!network.withdrawal_enabled) {
    return {
      enabled: false,
      reason: `Paper withdrawals are disabled for network ${network.network}.`,
    };
  }

  if (network.requires_memo === true) {
    return {
      enabled: false,
      reason: `Network ${network.network} requires a destination tag/memo, which request_withdrawal does not accept.`,
    };
  }

  return { enabled: true, reason: null };
}

function parseExactUnits(input: string, decimals: number): bigint | null {
  const text = input.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  if (fraction.length > decimals) return null;
  const scale = 10n ** BigInt(decimals);
  return BigInt(whole) * scale + BigInt(fraction.padEnd(decimals, '0') || '0');
}

export type ValidationResult =
  | { ok: true; amountUnits: bigint; destinationAddress: string }
  | { ok: false; error: string };

/**
 * Client-side mirror of `_withdrawal_ingest` and `withdrawal_requests` checks:
 *  - valid integer base units > 0 within asset decimals
 *  - within network [min_withdrawal_units, max_withdrawal_units]
 *  - destination address trimmed length 4..200 with no whitespace
 *  - available balance covers amount + quoted fee (when fee is known)
 */
export function validatePaperWithdrawalInput(params: {
  amountText: string;
  decimals: unknown;
  network: PaperWithdrawalNetwork | null;
  destinationAddress: string;
  availableUnits: UnitLike;
  feeUnits?: UnitLike;
}): ValidationResult {
  const { amountText, decimals, network, destinationAddress, availableUnits, feeUnits } = params;

  if (!isValidDecimals(decimals)) {
    return { ok: false, error: 'Asset decimal precision metadata is missing or invalid.' };
  }
  if (!network || !network.withdrawal_enabled) {
    return { ok: false, error: 'Select an enabled paper withdrawal network.' };
  }

  const amountUnits = parseExactUnits(amountText, decimals);
  if (amountUnits === null) {
    return { ok: false, error: `Enter a valid decimal amount with at most ${decimals} decimals.` };
  }
  if (amountUnits <= 0n) {
    return { ok: false, error: 'Enter an amount greater than zero.' };
  }

  const minUnits = parseBigIntUnits(network.min_withdrawal_units);
  const maxUnits = parseBigIntUnits(network.max_withdrawal_units);
  if (minUnits > 0n && amountUnits < minUnits) {
    return { ok: false, error: 'Amount is below the configured minimum for this network.' };
  }
  if (maxUnits > 0n && amountUnits > maxUnits) {
    return { ok: false, error: 'Amount exceeds the configured maximum for this network.' };
  }

  const dest = destinationAddress.trim();
  if (dest.length < 4 || dest.length > 200 || /\s/.test(dest)) {
    return {
      ok: false,
      error: 'Enter a destination reference between 4 and 200 characters with no spaces.',
    };
  }

  const fee = feeUnits !== undefined && feeUnits !== null ? parseBigIntUnits(feeUnits) : 0n;
  const required = amountUnits + fee;
  const available = parseBigIntUnits(availableUnits);
  if (available < required) {
    return {
      ok: false,
      error:
        fee > 0n
          ? 'Insufficient available paper balance to cover the requested amount plus quoted fee.'
          : 'Insufficient available paper balance for this amount.',
    };
  }

  return { ok: true, amountUnits, destinationAddress: dest };
}

/** Only pending paper-environment withdrawal requests may be cancelled via `cancel_my_withdrawal`. */
export function canCancelWithdrawalRow(row: { status: string; environment: string }): boolean {
  return row.status === 'pending' && row.environment === 'paper';
}
