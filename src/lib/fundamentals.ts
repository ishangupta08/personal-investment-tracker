// Company fundamentals and dividends for the stock detail pop-up.
// Sources (no login needed): Yahoo's fundamentals time series (EPS, equity, debt, revenue,
// net income, shares, valuation ratios) and chart events (dividends, 52-week range).

import type { Settings } from '../types';
import { relayBase } from './prices';
import { mapLimit } from './history';
import { sessionCache } from './cache';
import { istDate } from './format';

export interface Fundamentals {
  asOf?: string; // latest statement date used
  marketCap?: number; // ₹
  pe?: number; // trailing P/E (Yahoo's monthly snapshot; same source for every company, so comparable)
  forwardPe?: number;
  peg?: number;
  pb?: number;
  epsTtm?: number;
  shares?: number;
  roe?: number; // %, annual net income / shareholders' equity
  debtToEquity?: number; // ×
  netMargin?: number; // %, annual net income / revenue
  revenue?: number;
  netIncome?: number;
  equity?: number;
}

export interface Dividends {
  last?: { amount: number; date: string };
  ttm: number; // ₹ per share in the last 12 months
  history: { amount: number; date: string }[];
  high52?: number;
  low52?: number;
  price?: number;
}

const TYPES = [
  'trailingPeRatio',
  'trailingForwardPeRatio',
  'trailingPegRatio',
  'trailingPbRatio',
  'trailingMarketCap',
  'trailingDilutedEPS',
  'annualNetIncome',
  'annualStockholdersEquity',
  'annualTotalDebt',
  'annualTotalRevenue',
  'annualOrdinarySharesNumber',
];

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Turn Yahoo's timeseries response into the latest value per type. */
export function parseTimeseries(json: any): Record<string, { value: number; date: string }> {
  const out: Record<string, { value: number; date: string }> = {};
  for (const r of json?.timeseries?.result ?? []) {
    const type = r?.meta?.type?.[0];
    const arr = (r?.[type] ?? []).filter((x: any) => x?.reportedValue?.raw != null);
    const last = arr[arr.length - 1];
    if (type && last) out[type] = { value: last.reportedValue.raw, date: last.asOfDate };
  }
  return out;
}

export function deriveFundamentals(ts: Record<string, { value: number; date: string }>): Fundamentals {
  const v = (k: string) => ts[k]?.value;
  const equity = v('annualStockholdersEquity');
  const ni = v('annualNetIncome');
  const rev = v('annualTotalRevenue');
  const debt = v('annualTotalDebt');
  const pos = (x?: number) => (x !== undefined && x > 0 ? x : undefined);
  return {
    asOf: ts.annualNetIncome?.date ?? ts.trailingDilutedEPS?.date,
    marketCap: v('trailingMarketCap'),
    pe: pos(v('trailingPeRatio')),
    forwardPe: pos(v('trailingForwardPeRatio')),
    peg: pos(v('trailingPegRatio')),
    pb: pos(v('trailingPbRatio')),
    epsTtm: v('trailingDilutedEPS'),
    shares: v('annualOrdinarySharesNumber'),
    roe: ni !== undefined && equity ? (ni / equity) * 100 : undefined,
    debtToEquity: debt !== undefined && equity && equity > 0 ? debt / equity : undefined,
    netMargin: ni !== undefined && rev ? (ni / rev) * 100 : undefined,
    revenue: rev,
    netIncome: ni,
    equity,
  };
}

function requireRelay(settings: Settings): string {
  const base = relayBase(settings);
  if (base === undefined) throw new Error('Needs the price relay (Settings → Live prices).');
  return base;
}

export function fetchFundamentals(settings: Settings, symbol: string): Promise<Fundamentals> {
  return sessionCache('fundamentals:' + symbol, async () => {
    const base = requireRelay(settings);
    const now = Math.floor(Date.now() / 1000);
    const r = await fetch(
      `${base}/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(symbol)}?type=${TYPES.join(',')}&period1=${now - 4 * 365 * 86400}&period2=${now}`,
    );
    if (!r.ok) throw new Error(`Fundamentals unavailable for ${symbol}`);
    return deriveFundamentals(parseTimeseries(await r.json()));
  });
}

export function fetchDividends(settings: Settings, symbol: string): Promise<Dividends> {
  return sessionCache('dividends:' + symbol, async () => {
    const base = requireRelay(settings);
    const r = await fetch(`${base}/v8/finance/chart/${encodeURIComponent(symbol)}?range=5y&interval=1mo&events=div`);
    if (!r.ok) throw new Error(`Dividends unavailable for ${symbol}`);
    return parseDividends((await r.json())?.chart?.result?.[0]);
  });
}

export function parseDividends(res: any, now = Date.now()): Dividends {
  const history = Object.values(res?.events?.dividends ?? {})
    .map((d: any) => ({ amount: d.amount as number, date: istDate(d.date) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const yearAgo = new Date(now - 365 * 86_400_000).toISOString().slice(0, 10);
  return {
    history,
    last: history[history.length - 1],
    ttm: history.filter((d) => d.date > yearAgo).reduce((s, d) => s + d.amount, 0),
    high52: res?.meta?.fiftyTwoWeekHigh,
    low52: res?.meta?.fiftyTwoWeekLow,
    price: res?.meta?.regularMarketPrice,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface FundamentalsSet {
  key: string;
  label: string;
  computedAt: string;
  peers: Record<string, Fundamentals>;
}

export const industryKey = (industry: string) => `fund:industry:${industry}`;

/** Fundamentals for every Nifty 500 company in an industry (from the cached Nifty 500 peer list). */
export async function computeIndustryFundamentals(
  settings: Settings,
  industry: string,
  symbols: string[],
  onProgress: (msg: string) => void,
): Promise<FundamentalsSet> {
  const peers: Record<string, Fundamentals> = {};
  let done = 0;
  await mapLimit(symbols, 5, async (s) => {
    peers[s] = await fetchFundamentals(settings, s);
    onProgress(`Comparing with ${industry} companies… ${++done}/${symbols.length}`);
  });
  return { key: industryKey(industry), label: `${industry} companies in the Nifty 500`, computedAt: new Date().toISOString(), peers };
}
