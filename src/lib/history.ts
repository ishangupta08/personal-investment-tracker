// Price histories and market peer groups for the Performance page.
//  - Fund NAV history: mfapi.in (AMFI data). Fund categories: AMFI's daily NAVAll.txt.
//  - Stock / index history: Yahoo Finance (adjusted for splits and dividends).
//  - Stock peers: the official Nifty 500 constituent list from niftyindices.com.
// AMFI and niftyindices block browser requests, so they go through the same relay as Yahoo.

import type { Settings } from '../types';
import { fetchMfHistory, relayBase } from './prices';
import { instrumentMetrics, type InstrumentMetrics, type Point } from './metrics';
import { istDate } from './format';
import { sessionCache } from './cache';

export const NIFTY50 = '^NSEI';

const NEEDS_RELAY = 'Peer data needs the price relay (Settings → Live prices).';

/** Daily adjusted closes for a Yahoo symbol, up to 10 years. */
export function stockHistory(settings: Settings, symbol: string): Promise<Point[]> {
  return sessionCache('history:' + symbol, async () => {
    const base = relayBase(settings);
    if (base === undefined) throw new Error('Stock history needs the price relay (Settings → Live prices).');
    const r = await fetch(`${base}/v8/finance/chart/${encodeURIComponent(symbol)}?range=10y&interval=1d`);
    if (!r.ok) throw new Error(`History unavailable for ${symbol}`);
    return parseChart((await r.json())?.chart?.result?.[0]);
  });
}

/** Full NAV history of a mutual fund scheme. */
export function fundHistory(code: string): Promise<Point[]> {
  return sessionCache('nav:' + code, async () => (await fetchMfHistory(code)).map((x) => ({ date: x.date, value: x.nav })).filter((x) => x.value > 0));
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function parseChart(res: any, weekly = false): Point[] {
  const ts: number[] = res?.timestamp ?? [];
  const closes: (number | null)[] = res?.indicators?.adjclose?.[0]?.adjclose ?? res?.indicators?.quote?.[0]?.close ?? [];
  const out: Point[] = [];
  ts.forEach((t, i) => {
    const v = closes[i];
    // Yahoo timestamps are market open in UTC; shift to IST before taking the date.
    if (v != null && v > 0) out.push({ date: weekly ? weekEnd(t) : istDate(t), value: v });
  });
  return out;
}

/**
 * Yahoo labels a weekly bar with the week's Monday, but its close is Friday's. Date it Friday so
 * weekly returns line up with daily benchmark data (otherwise beta compares mismatched weeks).
 * The current, unfinished week is capped at today.
 */
export function weekEnd(t: number): string {
  return istDate(Math.min(t + 4 * 86400, Date.now() / 1000));
}

/** Weekly closes for many symbols at once (Yahoo spark, 20 per request). Falls back to one-by-one. */
async function sparkHistories(base: string, symbols: string[], onProgress: (done: number) => void): Promise<Map<string, Point[]>> {
  const out = new Map<string, Point[]>();
  let done = 0;
  for (let i = 0; i < symbols.length; i += 20) {
    const batch = symbols.slice(i, i + 20);
    try {
      // 10y so the 5-year window has a starting point (exactly 5y can fall a few days short).
      const r = await fetch(`${base}/v8/finance/spark?symbols=${batch.map(encodeURIComponent).join(',')}&range=10y&interval=1wk`);
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      for (const sym of batch) {
        // v8 shape: { "SYM": { timestamp: [], close: [] } }; v7 shape: { spark: { result: [{ symbol, response: [chart] }] } }
        const v8 = j?.[sym];
        const v7 = j?.spark?.result?.find((x: any) => x.symbol === sym)?.response?.[0];
        const pts = v8?.timestamp
          ? (v8.timestamp as number[]).map((t, k) => ({ date: weekEnd(t), value: v8.close[k] })).filter((p) => p.value > 0)
          : v7
            ? parseChart(v7, true)
            : [];
        if (pts.length) out.set(sym, pts);
      }
    } catch {
      await mapLimit(batch, 4, async (sym) => {
        const r = await fetch(`${base}/v8/finance/chart/${encodeURIComponent(sym)}?range=10y&interval=1wk`).catch(() => undefined);
        if (r?.ok) out.set(sym, parseChart((await r.json())?.chart?.result?.[0], true));
      });
    }
    done += batch.length;
    onProgress(done);
  }
  return out;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export async function mapLimit<T>(items: T[], limit: number, fn: (x: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i).catch(() => undefined);
      }
    }),
  );
}

// ---- peer groups ----------------------------------------------------------------------------

/** Bump when peer metrics are computed differently, so cached sets are recomputed. */
export const PEER_VERSION = 2; // 2: weekly bars dated on Friday (fixes peer beta)

export interface PeerSet {
  version?: number;
  key: string;
  label: string; // e.g. "Flexi Cap funds (Direct, Growth)" or "Nifty 500 stocks"
  computedAt: string;
  /** Metrics per peer, keyed by scheme code or Yahoo symbol. */
  peers: Record<string, InstrumentMetrics & { industry?: string }>;
}

export interface AmfiScheme {
  code: string;
  name: string;
  category: string;
  direct: boolean;
  growth: boolean;
}

/** All schemes with their SEBI category, from AMFI's daily NAV file. */
export function amfiSchemes(settings: Settings): Promise<AmfiScheme[]> {
  return sessionCache('amfi-schemes', async () => {
    const base = relayBase(settings);
    if (base === undefined) throw new Error(NEEDS_RELAY);
    const r = await fetch(`${base}/amfi/spages/NAVAll.txt`);
    if (!r.ok) throw new Error('Could not load the AMFI scheme list');
    return parseAmfiNavAll(await r.text());
  });
}

/**
 * NAVAll.txt: "Open Ended Schemes(Equity Scheme - Flexi Cap Fund)" headers followed by rows.
 * Current layout: "code;isin;isin;name;plan;option;nav;date". Older layout (no plan/option
 * columns, both inside the name): "code;isin;isin;name;nav;date".
 */
export function parseAmfiNavAll(text: string): AmfiScheme[] {
  const out: AmfiScheme[] = [];
  let category = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const h = line.match(/^[A-Za-z ]*Schemes?\s*\((.+)\)$/);
    if (h) {
      category = h[1].trim();
      continue;
    }
    const f = line.split(';').map((x) => x.trim());
    if (!/^\d+$/.test(f[0]) || !category || f.length < 6) continue;
    const name = f[3];
    const [plan, option] = f.length >= 8 ? [f[4], f[5]] : [name, name];
    out.push({
      code: f[0],
      name,
      category,
      direct: /direct/i.test(plan),
      growth: /growth/i.test(option) && !/idcw|dividend|bonus/i.test(option),
    });
  }
  return out;
}

/** Same category, same plan type (Direct/Regular), Growth option only. */
export function fundPeers(all: AmfiScheme[], category: string, direct: boolean): AmfiScheme[] {
  return all.filter((s) => s.category.toLowerCase() === category.toLowerCase() && s.direct === direct && s.growth && !/segregated/i.test(s.name));
}

export async function computeFundPeers(settings: Settings, category: string, direct: boolean, bench: Point[], onProgress: (msg: string) => void): Promise<PeerSet> {
  const list = fundPeers(await amfiSchemes(settings), category, direct).slice(0, 150);
  const peers: PeerSet['peers'] = {};
  let done = 0;
  await mapLimit(list, 6, async (s) => {
    const series = await fundHistory(s.code);
    if (series.length > 60) peers[s.code] = instrumentMetrics(series, bench);
    onProgress(`Comparing with ${category.replace(/^.*-\s*/, '')} funds… ${++done}/${list.length}`);
  });
  const short = category.replace(/^.*Scheme\s*-\s*/i, '').replace(/\s*Fund$/i, '');
  return { version: PEER_VERSION, key: peerKeyFund(category, direct), label: `${short} funds (${direct ? 'Direct' : 'Regular'}, Growth)`, computedAt: new Date().toISOString(), peers };
}

export const peerKeyFund = (category: string, direct: boolean) => `mf:${category}:${direct ? 'direct' : 'regular'}`;
export const PEER_KEY_NIFTY500 = 'stock:nifty500';

/** Nifty 500 constituents: "Company Name,Industry,Symbol,Series,ISIN Code". */
export function parseNifty500(csv: string): { symbol: string; industry: string }[] {
  const lines = csv.trim().split(/\r?\n/);
  const head = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const si = head.indexOf('symbol');
  const ii = head.indexOf('industry');
  return lines
    .slice(1)
    .map((l) => l.split(','))
    .filter((f) => f[si])
    .map((f) => ({ symbol: f[si].trim(), industry: (f[ii] ?? '').trim() }));
}

export async function computeNifty500Peers(settings: Settings, bench: Point[], onProgress: (msg: string) => void): Promise<PeerSet> {
  const base = relayBase(settings);
  if (base === undefined) throw new Error(NEEDS_RELAY);
  const r = await fetch(`${base}/niftyindices/IndexConstituent/ind_nifty500list.csv`);
  if (!r.ok) throw new Error('Could not load the Nifty 500 list');
  const list = parseNifty500(await r.text());
  const symbols = list.map((x) => x.symbol + '.NS');
  const hist = await sparkHistories(base, symbols, (n) => onProgress(`Comparing with Nifty 500 stocks… ${n}/${symbols.length}`));
  const peers: PeerSet['peers'] = {};
  for (const { symbol, industry } of list) {
    const s = hist.get(symbol + '.NS');
    if (s && s.length > 26) peers[symbol + '.NS'] = { ...instrumentMetrics(s, bench), industry };
  }
  return { version: PEER_VERSION, key: PEER_KEY_NIFTY500, label: 'Nifty 500 stocks', computedAt: new Date().toISOString(), peers };
}
