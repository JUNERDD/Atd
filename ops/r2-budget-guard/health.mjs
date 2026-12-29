// @ts-check

import { BILLING_CACHE_MAX_AGE } from './billing.mjs';

export const INVENTORY_INTERVAL = 60 * 60000;
export const PAUSED_CHECK_INTERVAL = 5 * 60000;
const PAUSED_IDLE_CHECK_INTERVAL = 60 * 60000;
const PAUSED_FAST_WINDOW = 30 * 60000;
const HEALTH_MAX_AGE = 5 * 60000;
const FAILURE_GRACE = 3 * 60000;
const LOW_USAGE_MAX_AGE = 15 * 60000;

/** @typedef {{checkedAt: number, classA: number, classB: number, subscriptionId?: string, projectedOperations?: {classA: number, classB: number}, storageBytes: number, storageCheckedAt: number, billingPeriod: {start: string, end: string}}} HealthySnapshot */
/** @typedef {{checkedAt: number, nextCheckAt?: number, successes: number, periodKey?: string}} PausedCheck */
/** @typedef {{requestedAt: string, reasons: string[], usage: object, reconfirm?: boolean}} PendingPause */
/** @typedef {import('./billing.mjs').BillingState & {lastHealthy?: HealthySnapshot, failureSince?: number, graceUntil?: number, retryNotBefore?: number, lastFailure?: import('./api.mjs').RequestFailure, pausedSince?: number, pausedCheck?: PausedCheck, pendingPause?: PendingPause}} MonitorState */

/** Preserve the scheduled interval across restarts and legacy state upgrades.
 * @param {PausedCheck} check */
export function pausedCheckDueAt(check) {
  return check.nextCheckAt ?? check.checkedAt + PAUSED_CHECK_INTERVAL;
}

/** A closed bucket needs fewer inventories once recovery is established or slow.
 * @param {MonitorState} state @param {number} now @param {number} successes
 * @param {string} [periodKey] */
export function recordPausedCheck(state, now, successes, periodKey) {
  if (!Number.isFinite(state.pausedSince) || /** @type {number} */ (state.pausedSince) > now)
    state.pausedSince = now;
  const interval =
    successes >= 3 || now - /** @type {number} */ (state.pausedSince) >= PAUSED_FAST_WINDOW
      ? PAUSED_IDLE_CHECK_INTERVAL
      : PAUSED_CHECK_INTERVAL;
  const periodEnd = successes > 0 ? Date.parse(state.billing?.period.end ?? '') : NaN;
  state.pausedCheck = {
    checkedAt: now,
    nextCheckAt: Math.min(now + interval, periodEnd > now ? periodEnd : Infinity),
    successes,
    ...(periodKey ? { periodKey } : {}),
  };
}

/** @param {MonitorState} state */
export function clearFailure(state) {
  delete state.failureSince;
  delete state.graceUntil;
  delete state.retryNotBefore;
  delete state.lastFailure;
}

/** @typedef {{classA: number, classB: number, storageBytes: number}} Limits */

/**
 * Only a transient error on the analytics query can use the longer window.
 * Reserve two full ten-minute intervals to cover up to 15 minutes without data.
 * @param {MonitorState} state
 * @param {HealthySnapshot} last
 * @param {Limits} limits
 */
function lowUsageOutage(state, last, limits) {
  const error = state.lastFailure;
  const billing = state.billing;
  const projected = last.projectedOperations;
  if (
    !error?.retryable ||
    error.method !== 'POST' ||
    error.path !== '/graphql' ||
    // A cooldown can defer access checks as well as analytics. Keep it short.
    error.status === 429 ||
    error.kind === 'rate_limit' ||
    error.retryAfterMs > 0 ||
    !billing ||
    state.billingFailure ||
    !last.subscriptionId ||
    last.subscriptionId !== billing.subscriptionId ||
    last.billingPeriod.start !== billing.period.start ||
    last.billingPeriod.end !== billing.period.end ||
    !projected ||
    last.storageBytes >= limits.storageBytes * 0.5
  )
    return false;
  return /** @type {const} */ (['classA', 'classB']).every((key) => {
    const recent = projected[key] - last[key];
    return recent >= 0 && projected[key] + recent < limits[key] * 0.5;
  });
}

/**
 * A failure can shorten an active window but cannot extend or restart it.
 * @param {MonitorState} state
 * @param {Limits} limits
 * @param {number} now
 */
export function graceDeadline(state, limits, now) {
  const last = state.lastHealthy;
  if (
    !last ||
    state.failureSince === undefined ||
    state.failureSince < last.checkedAt ||
    state.failureSince - last.checkedAt >= HEALTH_MAX_AGE
  )
    return 0;
  if (
    ![last.checkedAt, last.storageCheckedAt, state.failureSince].every(
      (time) => Number.isFinite(time) && time <= now,
    )
  )
    return 0;
  if (
    !['classA', 'classB', 'storageBytes'].every((key) => {
      const k = /** @type {'classA'|'classB'|'storageBytes'} */ (key);
      const value =
        k === 'storageBytes'
          ? last[k]
          : Math.max(last[k], last.projectedOperations?.[k] ?? last[k]);
      return Number.isFinite(value) && value >= 0 && value < limits[k] * 0.8;
    })
  )
    return 0;
  const periodStart = Date.parse(last.billingPeriod.start);
  const periodEnd = Date.parse(last.billingPeriod.end);
  if (!(periodStart <= last.checkedAt && now < periodEnd)) return 0;
  const deadline = lowUsageOutage(state, last, limits)
    ? last.checkedAt + LOW_USAGE_MAX_AGE
    : Math.min(state.failureSince + FAILURE_GRACE, last.checkedAt + HEALTH_MAX_AGE);
  return Math.min(
    state.graceUntil ?? Infinity,
    deadline,
    last.storageCheckedAt + INVENTORY_INTERVAL + HEALTH_MAX_AGE,
    periodEnd,
    state.billing ? state.billing.verifiedAt + BILLING_CACHE_MAX_AGE : Infinity,
  );
}
