// Public market data. Nothing about the user is sent: only scheme codes and ticker symbols.
//  - Mutual fund NAVs: mfapi.in (mirrors AMFI daily NAVs, CORS-enabled)
//  - Stocks, ETFs, gold futures, USD/INR: Yahoo Finance via a relay (Vite proxy in dev,
//    worker/price-relay.js in production) because Yahoo blocks browser requests.

import type { Asset, Prices, Settings } from '../types';
import { parseYahooSplits } from './corporate';

const MFAPI = 'https://api.mfapi.in/mf';
const TROY_OZ_GRAMS = 31.1034768;

export interface MfSearchResult {
  schemeCode: number;
  schemeName: string;
}

export async function searchMf(q: string): Promise<MfSearchResult[]> {
  if (q.trim().length < 3) return [];
  const r = await fetch(`${MFAPI}/search?q=${encodeURIComponent(q.trim())}`);
  if (!r.ok) throw new Error('Fund search failed');
  return r.json();
}

interface MfApiResponse {
  meta: { scheme_name: string; scheme_category?: string; isin_growth?: string | null; fund_house?: string };
  data: { date: string; nav: string }[];
  status?: string;
}

/** dd-mm-yyyy -> yyyy-mm-dd */
const mfDate = (d: string) => d.split('-').reverse().join('-');

export async function fetchMfLatest(code: string) {
  const r = await fetch(`${MFAPI}/${code}/latest`);
  if (!r.ok) throw new Error(`NAV fetch failed for ${code}`);
  const j: MfApiResponse = await r.json();
  if (!j.data?.length) throw new Error(`No NAV for scheme ${code}`);
  return {
    nav: parseFloat(j.data[0].nav),
    date: mfDate(j.data[0].date),
    name: j.meta.scheme_name,
    category: j.meta.scheme_category,
    isin: j.meta.isin_growth ?? undefined,
  };
}

/** Full NAV history, ascending by date. Used to back-fill SIP instalments. */
export async function fetchMfHistory(code: string): Promise<{ date: string; nav: number }[]> {
  const r = await fetch(`${MFAPI}/${code}`);
  if (!r.ok) throw new Error(`NAV history fetch failed for ${code}`);
  const j: MfApiResponse = await r.json();
  return j.data.map((d) => ({ date: mfDate(d.date), nav: parseFloat(d.nav) })).reverse();
}

/**
 * Base URL of the market-data relay: your deployed worker, or '' in dev (the dev server proxies
 * the same paths). `undefined` means no relay is available, so Yahoo/AMFI/Nifty data can't load.
 */
export function relayBase(settings: Settings): string | undefined {
  if (settings.relayUrl) return settings.relayUrl.replace(/\/$/, '');
  return import.meta.env.DEV ? '' : undefined;
}

export async function fetchQuote(base: string, symbol: string) {
  const r = await fetch(`${base}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`);
  if (!r.ok) throw new Error(`Quote failed for ${symbol}`);
  const j = await r.json();
  const meta = j?.chart?.result?.[0]?.meta;
  if (!meta?.regularMarketPrice) throw new Error(`No price for ${symbol}`);
  return { price: meta.regularMarketPrice as number, prevClose: meta.chartPreviousClose as number | undefined };
}

/** Full split/bonus history for a symbol. */
export async function fetchSplits(base: string, symbol: string) {
  const r = await fetch(`${base}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1mo&range=max&events=split`);
  if (!r.ok) throw new Error(`Split history failed for ${symbol}`);
  const j = await r.json();
  return parseYahooSplits(j?.chart?.result?.[0]?.events?.splits);
}

export interface StockSearchResult {
  symbol: string;
  name: string;
  exchange: string;
  type: string;
}

export async function searchStocks(base: string, q: string): Promise<StockSearchResult[]> {
  if (q.trim().length < 2) return [];
  const r = await fetch(`${base}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=12&newsCount=0`);
  if (!r.ok) throw new Error('Stock search failed');
  const j = await r.json();
  return (j.quotes ?? [])
    .filter((x: { exchange?: string }) => x.exchange === 'NSI' || x.exchange === 'BSE')
    .map((x: { symbol: string; longname?: string; shortname?: string; exchange: string; quoteType: string }) => ({
      symbol: x.symbol,
      name: x.longname || x.shortname || x.symbol,
      exchange: x.exchange === 'NSI' ? 'NSE' : 'BSE',
      type: x.quoteType,
    }));
}

/** Indian 24K spot per gram ≈ COMEX gold (USD/oz) × USD/INR ÷ 31.103 × (1 + import duty). */
export async function fetchGoldPerGram(base: string, dutyPct: number): Promise<number> {
  const [gold, fx] = await Promise.all([fetchQuote(base, 'GC=F'), fetchQuote(base, 'INR=X')]);
  return ((gold.price * fx.price) / TROY_OZ_GRAMS) * (1 + dutyPct / 100);
}

export interface RefreshResult {
  prices: Prices;
  errors: string[];
}

/** Refresh every price the given assets depend on. Failures are collected, never thrown. */
export async function refreshPrices(assets: Asset[], current: Prices, settings: Settings): Promise<RefreshResult> {
  const prices: Prices = structuredClone(current);
  const errors: string[] = [];
  const now = new Date().toISOString();
  const base = relayBase(settings);
  const jobs: Promise<void>[] = [];
  /** Run a fetch, store its result with `save`, or record the error. */
  const track = <T>(p: Promise<T>, save: (v: T) => void, label = '') =>
    jobs.push(p.then(save, (e) => void errors.push(label + String(e?.message ?? e))));

  const codes = new Set(assets.filter((a) => a.type === 'mf' && a.schemeCode).map((a) => a.schemeCode!));
  const symbols = new Set(assets.filter((a) => a.type === 'stock' && a.symbol).map((a) => a.symbol!));

  for (const code of codes)
    track(fetchMfLatest(code), (p) => (prices.mf[code] = { nav: p.nav, date: p.date, fetchedAt: now, name: p.name, category: p.category }));

  if (symbols.size && base === undefined) errors.push('Stock prices need a price relay URL (Settings → Live prices).');
  if (base !== undefined)
    for (const s of symbols) {
      track(fetchQuote(base, s), (q) => (prices.quotes[s] = { ...q, fetchedAt: now }));
      // Corporate actions change rarely: re-check each symbol once a day.
      const known = prices.splits?.[s];
      if (!known || now.slice(0, 10) > known.fetchedAt.slice(0, 10))
        track(fetchSplits(base, s), (events) => ((prices.splits ??= {})[s] = { fetchedAt: now, events }));
    }

  if (assets.some((a) => a.type === 'gold')) {
    if (settings.manualGoldPerGram) prices.gold = { perGram24: settings.manualGoldPerGram, fetchedAt: now, source: 'manual' };
    else if (base !== undefined) track(fetchGoldPerGram(base, settings.goldDutyPct), (g) => (prices.gold = { perGram24: g, fetchedAt: now, source: 'market' }), 'Gold: ');
    else errors.push('Gold price needs a relay URL or a manual rate in Settings.');
  }

  await Promise.all(jobs);
  return { prices, errors };
}
