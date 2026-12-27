// Performance and risk metrics from price series. Pure functions, no I/O.
//
// Conventions:
//  - A series is ascending [{ date: 'yyyy-mm-dd', value }]. Daily or weekly both work.
//  - Returns are in % (18.2 means 18.2%). Volatility is annualised from weekly log returns.
//  - "N-year return" is CAGR between the last value and the value on/before the date N years earlier.

import { cashFlow, txnXirr } from './finance';
import type { Txn } from '../types';

export interface Point {
  date: string;
  value: number;
}

const DAY = 86_400_000;
const yearsBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY / 365.25;
const shiftYears = (iso: string, years: number) => {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() - Math.round(years * 12));
  return d.toISOString().slice(0, 10);
};

/** Last point on or before `date` (binary search). */
export function valueAt(series: Point[], date: string): Point | undefined {
  let lo = 0;
  let hi = series.length - 1;
  let best: Point | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].date <= date) {
      best = series[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/** First point on or after `date`. */
export function valueOnOrAfter(series: Point[], date: string): Point | undefined {
  let lo = 0;
  let hi = series.length - 1;
  let best: Point | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].date >= date) {
      best = series[mid];
      hi = mid - 1;
    } else lo = mid + 1;
  }
  return best;
}

/** CAGR over the last `years` (needs data reaching back that far, within 10 days). */
export function trailingReturn(series: Point[], years: number): number | undefined {
  if (series.length < 2) return undefined;
  const end = series[series.length - 1];
  const target = shiftYears(end.date, years);
  const start = valueAt(series, target);
  if (!start || yearsBetween(start.date, target) > 10 / 365 || start.value <= 0) return undefined;
  const y = yearsBetween(start.date, end.date);
  return (Math.pow(end.value / start.value, 1 / y) - 1) * 100;
}

/** Last value of each ISO week (Mon-Sun), so daily and weekly series compare alike. */
export function toWeekly(series: Point[]): Point[] {
  const out: Point[] = [];
  let lastKey = '';
  for (const p of series) {
    const d = new Date(p.date + 'T00:00:00Z');
    const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
    if (monday === lastKey) out[out.length - 1] = p;
    else {
      out.push(p);
      lastKey = monday;
    }
  }
  return out;
}

const window_ = (series: Point[], years: number) => {
  if (!series.length) return [];
  const from = shiftYears(series[series.length - 1].date, years);
  return series.filter((p) => p.date >= from);
};

/** Annualised volatility (%) of weekly log returns over the last `years`. Needs ≥ 26 weeks. */
export function volatility(series: Point[], years = 3): number | undefined {
  const w = toWeekly(window_(series, years));
  if (w.length < 27) return undefined;
  const r: number[] = [];
  for (let i = 1; i < w.length; i++) if (w[i - 1].value > 0 && w[i].value > 0) r.push(Math.log(w[i].value / w[i - 1].value));
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const variance = r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1);
  return Math.sqrt(variance * 52) * 100;
}

/** Largest peak-to-trough fall (%) over the last `years`, as a negative number. */
export function maxDrawdown(series: Point[], years = 3): number | undefined {
  const w = window_(series, years);
  if (w.length < 10) return undefined;
  let peak = w[0].value;
  let worst = 0;
  for (const p of w) {
    peak = Math.max(peak, p.value);
    worst = Math.min(worst, p.value / peak - 1);
  }
  return worst * 100;
}

/** Beta against a benchmark from aligned weekly returns over the last `years`. */
export function beta(series: Point[], bench: Point[], years = 3): number | undefined {
  const a = toWeekly(window_(series, years));
  const bw = toWeekly(bench);
  const pairs: [number, number][] = [];
  for (let i = 1; i < a.length; i++) {
    const b0 = valueAt(bw, a[i - 1].date);
    const b1 = valueAt(bw, a[i].date);
    if (!b0 || !b1 || b0.date === b1.date || a[i - 1].value <= 0) continue;
    pairs.push([a[i].value / a[i - 1].value - 1, b1.value / b0.value - 1]);
  }
  if (pairs.length < 26) return undefined;
  const ma = pairs.reduce((s, p) => s + p[0], 0) / pairs.length;
  const mb = pairs.reduce((s, p) => s + p[1], 0) / pairs.length;
  let cov = 0;
  let varB = 0;
  for (const [x, y] of pairs) {
    cov += (x - ma) * (y - mb);
    varB += (y - mb) ** 2;
  }
  return varB ? cov / varB : undefined;
}

/**
 * "What if": the same rupees on the same dates in the benchmark instead. Returns the XIRR (%) of
 * that alternative, so your XIRR minus this is how much you beat (or trailed) the benchmark.
 * Sells are mirrored by selling the same rupee amount of benchmark units.
 */
export function benchmarkXirr(txns: Txn[], bench: Point[], asOf: string): number | undefined {
  if (!txns.length || bench.length < 2) return undefined;
  let benchUnits = 0;
  for (const t of txns) {
    const p = valueOnOrAfter(bench, t.date) ?? valueAt(bench, t.date);
    if (!p) return undefined;
    benchUnits -= cashFlow(t).amount / p.value; // money in buys benchmark units, money out sells them
  }
  const last = valueAt(bench, asOf);
  if (!last || benchUnits <= 0) return undefined;
  return txnXirr(txns, benchUnits * last.value, asOf);
}

/** CAGR (%) of a holding since its first purchase: (current / invested)^(1/years) − 1. */
export function holdingCagr(invested: number, current: number, firstDate: string, asOf: string): number | undefined {
  const y = yearsBetween(firstDate, asOf);
  if (invested <= 0 || current <= 0 || y < 1 / 12) return undefined;
  return (Math.pow(current / invested, 1 / y) - 1) * 100;
}

export interface InstrumentMetrics {
  r1y?: number;
  r3y?: number;
  r5y?: number;
  vol3y?: number;
  maxDd3y?: number;
  beta3y?: number;
  /** 3-year CAGR minus the benchmark's 3-year CAGR (percentage points). */
  alpha3y?: number;
  /**
   * A fall of 35%+ between two consecutive prices in the last 5 years. Usually a demerger or
   * corporate action the data source didn't adjust for, which makes returns look worse than they were.
   */
  jump?: { date: string; pct: number };
}

/** Largest single-step fall (≤ -35%) between consecutive points in the last `years`. */
export function suspiciousJump(series: Point[], years = 5): { date: string; pct: number } | undefined {
  const w = window_(series, years);
  let worst: { date: string; pct: number } | undefined;
  for (let i = 1; i < w.length; i++) {
    const pctChange = (w[i].value / w[i - 1].value - 1) * 100;
    if (pctChange <= -35 && (!worst || pctChange < worst.pct)) worst = { date: w[i].date, pct: pctChange };
  }
  return worst;
}

export function instrumentMetrics(series: Point[], bench?: Point[]): InstrumentMetrics {
  const r3y = trailingReturn(series, 3);
  const b3y = bench ? trailingReturn(bench, 3) : undefined;
  return {
    jump: suspiciousJump(series),
    r1y: trailingReturn(series, 1),
    r3y,
    r5y: trailingReturn(series, 5),
    vol3y: volatility(series, 3),
    maxDd3y: maxDrawdown(series, 3),
    beta3y: bench ? beta(series, bench, 3) : undefined,
    alpha3y: r3y !== undefined && b3y !== undefined ? r3y - b3y : undefined,
  };
}

export interface PercentileInfo {
  /** % of peers with a strictly lower value (ties count half). 0–100. */
  percentile: number;
  n: number;
  median: number;
  /** Quartile where 1 = best, taking the metric's direction into account. */
  quartile: 1 | 2 | 3 | 4;
}

/** Where `value` sits among `peers`. `higherIsBetter` decides which end is "top". */
export function percentileRank(value: number, peers: number[], higherIsBetter = true): PercentileInfo | undefined {
  const xs = peers.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (xs.length < 5) return undefined;
  let below = 0;
  let equal = 0;
  for (const x of xs) {
    if (x < value) below++;
    else if (x === value) equal++;
  }
  const percentile = ((below + equal / 2) / xs.length) * 100;
  const median = xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2;
  const goodness = higherIsBetter ? percentile : 100 - percentile;
  const quartile = (goodness >= 75 ? 1 : goodness >= 50 ? 2 : goodness >= 25 ? 3 : 4) as 1 | 2 | 3 | 4;
  return { percentile, n: xs.length, median, quartile };
}
