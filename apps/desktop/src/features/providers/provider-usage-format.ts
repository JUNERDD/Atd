import type {
  ProviderUsageBalance,
  ProviderUsageReport,
  ProviderUsageResponse,
  ProviderUsageWindow,
  ProviderUsageWindowId,
} from '@atd/agent-contracts';
import type { NumberFlowProps } from '@number-flow/react';

/** Full labels for the detail views. */
export const WINDOW_LABELS = {
  session: 'connections.usage.windows.session',
  weekly: 'connections.usage.windows.weekly',
  monthly: 'connections.usage.windows.monthly',
  monthlyCode: 'connections.usage.windows.monthlyCode',
} as const satisfies Record<ProviderUsageWindowId, string>;

/** Compact labels for the connection row and the model picker. */
export const WINDOW_SHORT_LABELS = {
  session: 'connections.usage.windows.sessionShort',
  weekly: 'connections.usage.windows.weeklyShort',
  monthly: 'connections.usage.windows.monthlyShort',
  monthlyCode: 'connections.usage.windows.monthlyCodeShort',
} as const satisfies Record<ProviderUsageWindowId, string>;

/** Usage from which a meter warns, then shows the destructive color; the context ring shares them. */
const USAGE_WARNING_PERCENT = 75;
const USAGE_ERROR_PERCENT = 90;

export type UsageLevel = 'normal' | 'warning' | 'error';

/** The color level of a rounded usage percentage, so a shown `75%` is already a warning. */
export function usageLevel(percent: number): UsageLevel {
  if (percent >= USAGE_ERROR_PERCENT) return 'error';
  return percent >= USAGE_WARNING_PERCENT ? 'warning' : 'normal';
}

/** The level of one allowance window, judged on the percentage `percent` shows. */
export function windowLevel(window: ProviderUsageWindow): UsageLevel {
  return usageLevel(Math.round(window.usedRatio * 100));
}

/**
 * A usage number in NumberFlow's terms: the value its digits roll between and how it is written.
 * `usageText` writes the same parts NumberFlow draws, so labels, the dialog and the rolling slots
 * cannot disagree.
 */
export type UsageNumber = Pick<NumberFlowProps, 'locales' | 'format' | 'prefix' | 'suffix'> & {
  value: number;
};

export function usageText({ value, locales, format, prefix = '', suffix = '' }: UsageNumber) {
  return `${prefix}${new Intl.NumberFormat(locales, format).format(value)}${suffix}`;
}

/** Percentages keep Western digits and no grouping in every language. */
const PERCENT_FORMAT = { maximumFractionDigits: 0, useGrouping: false } as const;

export function percentNumber(ratio: number): UsageNumber {
  const value = ratio * 100;
  const shown = { locales: 'en', format: PERCENT_FORMAT, suffix: '%' };
  // A sliver of use is not 0%: it reads "<1%", whose digit rolls on to 1% and beyond.
  if (value > 0 && value < 1) return { ...shown, value: 1, prefix: '<' };
  return { ...shown, value: Math.round(value) };
}

export function percent(ratio: number): string {
  return usageText(percentNumber(ratio));
}

/** A reset time as a short relative phrase, or null when the provider sent none or it has passed. */
export function resetIn(resetsAt: string | undefined, language: string): string | null {
  if (!resetsAt) return null;
  const at = Date.parse(resetsAt);
  if (Number.isNaN(at)) return null;
  const minutes = Math.round((at - Date.now()) / 60_000);
  if (minutes <= 0) return null;
  const formatter = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  if (minutes < 60) return formatter.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 48) return formatter.format(hours, 'hour');
  return formatter.format(Math.round(hours / 24), 'day');
}

/** An amount in its currency; a code `Intl` rejects is written before two decimals instead. */
export function moneyNumber(value: number, currency: string, language: string): UsageNumber {
  const amount: UsageNumber = {
    value,
    locales: language,
    format: { style: 'currency', currency, maximumFractionDigits: 2 },
  };
  try {
    // Intl throws a RangeError for a malformed code; NumberFlow formats with the same options.
    usageText(amount);
    return amount;
  } catch {
    const format = { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false };
    return { value, locales: 'en', format, prefix: `${currency} ` };
  }
}

export function money(value: number, currency: string, language: string): string {
  return usageText(moneyNumber(value, currency, language));
}

export function soonestReset(windows: readonly ProviderUsageWindow[]): ProviderUsageWindow | null {
  // A reset that has already elapsed, or lands inside the next minute where `resetIn` returns
  // null, must not mask a later window that still has a usable reset time.
  const now = Date.now();
  return (
    windows
      .flatMap((window) => {
        const at = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
        return Number.isFinite(at) && at - now >= 30_000 ? [{ window, at }] : [];
      })
      .sort((a, b) => a.at - b.at)[0]?.window ?? null
  );
}

export function balanceNumber(balance: ProviderUsageBalance, language: string): UsageNumber {
  return moneyNumber(balance.remaining, balance.currency, language);
}

export function balanceText(balance: ProviderUsageBalance, language: string): string {
  return usageText(balanceNumber(balance, language));
}

/** The order a read's undeclared windows take after the declared ones. */
const CANONICAL_WINDOWS: readonly ProviderUsageWindowId[] = [
  'session',
  'weekly',
  'monthly',
  'monthlyCode',
];

/** One window slot: its label from the first frame, its numbers once a read returned them. */
export interface ShownWindow {
  id: ProviderUsageWindowId;
  window: ProviderUsageWindow | null;
}

/** What a compact usage surface (the settings row, the model popover) draws. */
export type ShownUsage =
  | { kind: 'windows'; windows: ShownWindow[] }
  | { kind: 'balance'; balance: ProviderUsageBalance | null }
  | { kind: 'note' };

/**
 * The slots a compact surface draws for a connection's report. Before a read they are the
 * report's own windows (or its balance) without numbers. After a read the line keeps at most as
 * many windows as the report declared, so it never grows past its first-frame width: declared
 * windows the read returned come first in report order, then other returned windows in canonical
 * order. A read without windows falls back to its balance, and one without either to the note.
 * The usage dialog keeps the full set.
 */
export function shownUsage(
  report: ProviderUsageReport,
  usage: ProviderUsageResponse | undefined,
): ShownUsage {
  const declared = report.kind === 'windows' ? report.windows : [];
  if (!usage)
    return report.kind === 'balance'
      ? { kind: 'balance', balance: null }
      : { kind: 'windows', windows: declared.map((id) => ({ id, window: null })) };
  if (usage.kind !== 'ok') return { kind: 'note' };
  const returned = new Map(usage.windows.map((window) => [window.id, window]));
  const order = [...declared, ...CANONICAL_WINDOWS.filter((id) => !declared.includes(id))];
  const windows = order
    .flatMap((id) => {
      const window = returned.get(id);
      return window ? [{ id, window }] : [];
    })
    .slice(0, declared.length);
  if (windows.length) return { kind: 'windows', windows };
  if (usage.balance) return { kind: 'balance', balance: usage.balance };
  return { kind: 'note' };
}

/** The windows of a shown set that carry numbers, for the soonest reset. */
export function shownWindows(shown: ShownUsage): ProviderUsageWindow[] {
  return shown.kind === 'windows' ? shown.windows.flatMap(({ window }) => window ?? []) : [];
}
