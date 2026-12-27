import type { Asset, Prices, Txn } from '../types';
import { actionsFor, adjustTxns } from './corporate';
import { daysBetween, txnXirr } from './finance';
import { benchmarkXirr, holdingCagr, type Point } from './metrics';
import { holdingFromTxns } from './valuation';

export interface HoldingReturns {
  firstDate?: string;
  xirr?: number;
  cagr?: number;
  absPct?: number;
  /** XIRR of the same cash flows invested in the benchmark. */
  benchXirr?: number;
  /** Held under a month, or imported with today's date: annualised figures aren't meaningful. */
  isNew: boolean;
}

/** First purchase less than a month ago (or a snapshot imported today). */
export const isRecent = (firstDate: string | undefined, asOf: string) => !!firstDate && daysBetween(firstDate, asOf) < 30;

/** Transactions in today's share terms (stocks adjusted for splits and bonuses). */
export function effectiveTxns(a: Asset, prices: Prices): Txn[] {
  return a.type === 'stock' ? adjustTxns(a.txns, actionsFor(a, prices)) : (a.txns ?? []);
}

export function holdingReturns(a: Asset, prices: Prices, invested: number, current: number, asOf: string, bench?: Point[]): HoldingReturns {
  const sorted = holdingFromTxns(effectiveTxns(a, prices)).sorted;
  const firstDate = sorted[0]?.date;
  return {
    firstDate,
    isNew: isRecent(firstDate, asOf),
    absPct: invested ? ((current - invested) / invested) * 100 : undefined,
    xirr: txnXirr(sorted, current, asOf),
    cagr: firstDate ? holdingCagr(invested, current, firstDate, asOf) : undefined,
    benchXirr: bench?.length && sorted.length ? benchmarkXirr(sorted, bench, asOf) : undefined,
  };
}
