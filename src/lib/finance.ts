// Pure finance helpers. No I/O.

import type { Txn } from '../types';

const DAY = 86_400_000;
export const daysBetween = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / DAY;

export interface CashFlow {
  date: string;
  amount: number; // negative = money out of pocket, positive = money back / current value
}

/** A transaction as money in or out of your pocket: buys are negative, sells positive. */
export const cashFlow = (t: Txn): CashFlow => ({ date: t.date, amount: (t.kind === 'buy' ? -1 : 1) * t.units * t.price });

/** XIRR of a set of transactions, with `current` as the value today. */
export function txnXirr(txns: Txn[], current: number, asOf: string): number | undefined {
  if (!txns.length) return undefined;
  const flows = [...txns].sort((a, b) => a.date.localeCompare(b.date)).map(cashFlow);
  if (current > 0) flows.push({ date: asOf, amount: current });
  return xirr(flows);
}

/** Annualised internal rate of return, as a percentage. Undefined when it cannot converge. */
export function xirr(flows: CashFlow[]): number | undefined {
  if (flows.length < 2) return undefined;
  if (!flows.some((f) => f.amount < 0) || !flows.some((f) => f.amount > 0)) return undefined;
  const t0 = flows[0].date;
  const ts = flows.map((f) => daysBetween(t0, f.date) / 365);
  const npv = (r: number) => flows.reduce((s, f, i) => s + f.amount / Math.pow(1 + r, ts[i]), 0);
  if (ts[ts.length - 1] < 1 / 365) return undefined;

  // Bisection is slower than Newton but never diverges, which matters for odd cash flows.
  let lo = -0.9999;
  let hi = 10;
  let fLo = npv(lo);
  const fHi = npv(hi);
  if (fLo * fHi > 0) return undefined;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (Math.abs(fMid) < 1e-7) return mid * 100;
    if (fLo * fMid < 0) hi = mid;
    else {
      lo = mid;
      fLo = fMid;
    }
  }
  return ((lo + hi) / 2) * 100;
}

const PERIODS = { monthly: 12, quarterly: 4, yearly: 1 } as const;

/** Value of a fixed deposit on `asOf` (capped at maturity). `payout` deposits pay interest out, so value stays at principal. */
export function fdValue(
  principal: number,
  ratePct: number,
  start: string,
  maturity: string | undefined,
  compounding: 'monthly' | 'quarterly' | 'yearly' | 'payout',
  asOf: string,
): number {
  if (compounding === 'payout') return principal;
  const end = maturity && maturity < asOf ? maturity : asOf;
  const years = Math.max(0, daysBetween(start, end) / 365);
  const n = PERIODS[compounding];
  return principal * Math.pow(1 + ratePct / 100 / n, n * years);
}

/** Recurring deposit: each monthly instalment compounds quarterly until `asOf` (capped at maturity). */
export function rdValue(monthly: number, ratePct: number, start: string, maturity: string | undefined, asOf: string) {
  const end = maturity && maturity < asOf ? maturity : asOf;
  let value = 0;
  let paid = 0;
  const d = new Date(start + 'T00:00:00');
  for (let date = isoDate(d); date <= end; d.setMonth(d.getMonth() + 1), date = isoDate(d)) {
    const years = daysBetween(date, end) / 365;
    value += monthly * Math.pow(1 + ratePct / 100 / 4, 4 * years);
    paid += monthly;
  }
  return { value, paid };
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/** Simple accrual for balance-based accounts (EPF, PPF, savings) since the balance date. */
export function accrue(balance: number, ratePct: number | undefined, asOfBalance: string | undefined, asOf: string) {
  if (!ratePct || !asOfBalance) return balance;
  const years = Math.max(0, daysBetween(asOfBalance, asOf) / 365);
  return balance * (1 + (ratePct / 100) * years);
}
