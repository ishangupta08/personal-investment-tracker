import type { Asset, AssetClass, Prices, Txn } from '../types';
import { accrue, cashFlow, fdValue, rdValue, txnXirr, xirr, type CashFlow } from './finance';
import { actionsFor, activeActions, adjustTxns } from './corporate';

export interface Valuation {
  invested: number;
  current: number;
  units?: number;
  price?: number; // current price per unit
  priceDate?: string;
  xirr?: number;
  dayChange?: number;
  split: Partial<Record<AssetClass, number>>; // current value by asset class
  stale?: boolean; // no live price available, value is cost or last known
  actionsApplied?: number; // splits/bonuses that changed the share count
}

export function holdingFromTxns(txns: Txn[] = []) {
  let units = 0;
  let cost = 0;
  const sorted = [...txns].sort((a, b) => a.date.localeCompare(b.date));
  for (const t of sorted) {
    if (t.kind === 'buy') {
      units += t.units;
      cost += t.units * t.price;
    } else {
      const avg = units > 0 ? cost / units : 0;
      units -= t.units;
      cost -= avg * t.units;
    }
  }
  return { units: Math.max(0, units), cost: Math.max(0, cost), sorted };
}

/** Split a mutual fund's value across asset classes using its SEBI category. Approximate by design. */
export function mfSplit(category = '', name = ''): Partial<Record<AssetClass, number>> {
  const c = `${category} ${name}`.toLowerCase();
  if (/gold|silver/.test(c) && !/multi asset/.test(c)) return { gold: 1 };
  if (/liquid|overnight|money market/.test(c)) return { cash: 1 };
  if (/debt scheme|gilt|bond|corporate|banking and psu|credit risk|duration|floater|income/.test(c) || /arbitrage/.test(c)) return { debt: 1 };
  if (/multi asset/.test(c)) return { equity: 0.6, debt: 0.25, gold: 0.15 };
  if (/conservative/.test(c)) return { equity: 0.25, debt: 0.75 };
  if (/equity savings/.test(c)) return { equity: 0.35, debt: 0.65 };
  if (/balanced advantage|dynamic asset/.test(c)) return { equity: 0.6, debt: 0.4 };
  if (/aggressive|hybrid/.test(c)) return { equity: 0.75, debt: 0.25 };
  return { equity: 1 };
}

const scale = (s: Partial<Record<AssetClass, number>>, v: number) =>
  Object.fromEntries(Object.entries(s).map(([k, w]) => [k, (w ?? 0) * v])) as Partial<Record<AssetClass, number>>;

export function valueAsset(a: Asset, prices: Prices, asOf: string): Valuation {
  switch (a.type) {
    case 'mf': {
      const { units, cost, sorted } = holdingFromTxns(a.txns);
      const p = a.schemeCode ? prices.mf[a.schemeCode] : undefined;
      const current = p ? units * p.nav : cost;
      return {
        invested: cost,
        current,
        units,
        price: p?.nav,
        priceDate: p?.date,
        xirr: p ? txnXirr(sorted, current, asOf) : undefined,
        split: scale(mfSplit(a.category ?? p?.category, a.name), current),
        stale: !p,
      };
    }
    case 'stock': {
      const actions = activeActions(actionsFor(a, prices)).filter((c) => a.txns?.some((t) => t.date < c.date));
      const { units, cost, sorted } = holdingFromTxns(adjustTxns(a.txns, actions));
      const q = a.symbol ? prices.quotes[a.symbol] : undefined;
      const current = q ? units * q.price : cost;
      const label = `${a.symbol} ${a.name}`.toLowerCase();
      const cls: AssetClass = /gold/.test(label) ? 'gold' : /liquid/.test(label) ? 'cash' : 'equity';
      return {
        invested: cost,
        current,
        units,
        price: q?.price,
        priceDate: q?.fetchedAt,
        xirr: q ? txnXirr(sorted, current, asOf) : undefined,
        dayChange: q?.prevClose ? units * (q.price - q.prevClose) : undefined,
        split: { [cls]: current },
        stale: !q,
        actionsApplied: actions.length,
      };
    }
    case 'gold': {
      const { units: grams, cost, sorted } = holdingFromTxns(a.txns);
      const g = prices.gold?.perGram24;
      const purity = (a.purity ?? 24) / 24;
      const perGram = g ? g * purity : undefined;
      let current = perGram ? grams * perGram : cost;
      // SGBs also pay 2.5% a year on the issue price; the coupon is paid out, so it counts as return, not value.
      if (a.goldForm === 'sgb' && !perGram) current = cost;
      return {
        invested: cost,
        current,
        units: grams,
        price: perGram,
        priceDate: prices.gold?.fetchedAt,
        xirr: perGram ? txnXirr(sorted, current, asOf) : undefined,
        split: { gold: current },
        stale: !perGram,
      };
    }
    case 'fd': {
      const P = a.principal ?? 0;
      const current = fdValue(P, a.rate ?? 0, a.startDate ?? asOf, a.maturityDate, a.compounding ?? 'quarterly', asOf);
      return { invested: P, current, split: { debt: current }, xirr: a.rate };
    }
    case 'rd': {
      const { value, paid } = rdValue(a.monthlyDeposit ?? 0, a.rate ?? 0, a.startDate ?? asOf, a.maturityDate, asOf);
      return { invested: paid, current: value, split: { debt: value }, xirr: a.rate };
    }
    case 'bond': {
      const { units, cost, sorted } = holdingFromTxns(a.txns);
      const unitPrice = a.currentPrice ?? a.faceValue;
      const current = unitPrice ? units * unitPrice : cost;
      return { invested: cost, current, units, price: unitPrice, split: { debt: current }, xirr: txnXirr(sorted, current, asOf) };
    }
    case 'epf':
    case 'ppf': {
      const current = accrue(a.balance ?? 0, a.rate, a.asOf, asOf);
      return { invested: a.invested ?? a.balance ?? 0, current, split: { debt: current } };
    }
    case 'bank': {
      const current = a.balance ?? 0;
      return { invested: current, current, split: { cash: current } };
    }
    case 'nps': {
      const current = a.balance ?? 0;
      const eq = (a.equityPct ?? 50) / 100;
      return { invested: a.invested ?? current, current, split: { equity: current * eq, debt: current * (1 - eq) } };
    }
    case 'real_estate':
    case 'other': {
      const current = a.balance ?? 0;
      const cls = a.assetClass ?? (a.type === 'real_estate' ? 'real_estate' : 'debt');
      return { invested: a.invested ?? current, current, split: { [cls]: current } };
    }
  }
}

export interface PortfolioSummary {
  invested: number;
  current: number;
  dayChange: number;
  byClass: Record<AssetClass, number>;
  byType: Partial<Record<Asset['type'], number>>;
  rows: { asset: Asset; v: Valuation }[];
  xirr?: number;
}

export function summarize(assets: Asset[], prices: Prices, asOf: string): PortfolioSummary {
  const byClass: Record<AssetClass, number> = { equity: 0, debt: 0, gold: 0, real_estate: 0, cash: 0 };
  const byType: PortfolioSummary['byType'] = {};
  let invested = 0;
  let current = 0;
  let dayChange = 0;
  const rows = assets.map((asset) => {
    const v = valueAsset(asset, prices, asOf);
    invested += v.invested;
    current += v.current;
    dayChange += v.dayChange ?? 0;
    byType[asset.type] = (byType[asset.type] ?? 0) + v.current;
    for (const [k, val] of Object.entries(v.split)) byClass[k as AssetClass] += val ?? 0;
    return { asset, v };
  });

  // Portfolio XIRR over market-linked holdings with transaction history.
  const flows: CashFlow[] = [];
  for (const { asset, v } of rows) {
    if (!asset.txns?.length || v.stale) continue;
    flows.push(...asset.txns.map(cashFlow));
    flows.push({ date: asOf, amount: v.current });
  }
  flows.sort((a, b) => a.date.localeCompare(b.date));

  return { invested, current, dayChange, byClass, byType, rows, xirr: xirr(flows) };
}
