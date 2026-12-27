import type { Asset, FundHoldings, Prices } from '../types';
import { valueAsset } from './valuation';

export interface Person {
  id: string;
  name: string;
  assets: Asset[];
  prices: Prices;
}

const STOP = /\b(limited|ltd|corporation|corp|company|co|inc|the|india|of)\b/g;

/** "HDFC Bank Ltd." and "HDFC Bank Limited" both become "hdfc bank". */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(STOP, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
const baseSymbol = (s: string) => s.toUpperCase().replace(/\.(NS|BO)$/, '');

export interface ExposureSource {
  personId: string;
  personName: string;
  via: 'direct' | 'fund';
  label: string; // fund name, or "Direct"
  value: number;
}
export interface Exposure {
  key: string;
  name: string;
  total: number;
  direct: number;
  viaFunds: number;
  sources: ExposureSource[];
}
export interface FundPair {
  a: { personName: string; name: string; schemeCode: string };
  b: { personName: string; name: string; schemeCode: string };
  overlapPct: number; // Σ min(weightA, weightB)
  commonCount: number;
  topCommon: string[];
}
export interface OverlapReport {
  exposures: Exposure[];
  equityTotal: number;
  fundPairs: FundPair[];
  missingHoldings: { name: string; schemeCode: string }[];
  sharedAcrossMembers: Exposure[];
  sameFundAcrossMembers: { name: string; schemeCode: string; people: string[] }[];
}

export function analyzeOverlap(people: Person[], holdings: Record<string, FundHoldings>, asOf: string): OverlapReport {
  // Holdings may carry symbols; map them to the canonical name key so direct stocks match.
  const symbolToKey = new Map<string, string>();
  for (const fh of Object.values(holdings))
    for (const h of fh.holdings) if (h.symbol) symbolToKey.set(baseSymbol(h.symbol), normalizeName(h.name));

  const map = new Map<string, Exposure>();
  const add = (key: string, name: string, src: ExposureSource) => {
    let e = map.get(key);
    if (!e) {
      e = { key, name, total: 0, direct: 0, viaFunds: 0, sources: [] };
      map.set(key, e);
    }
    e.total += src.value;
    if (src.via === 'direct') e.direct += src.value;
    else e.viaFunds += src.value;
    e.sources.push(src);
  };

  const missing = new Map<string, string>();
  const funds: { person: Person; asset: Asset; fh: FundHoldings }[] = [];
  const fundOwners = new Map<string, { name: string; people: Set<string> }>();
  let equityTotal = 0;

  for (const p of people) {
    for (const a of p.assets) {
      const v = valueAsset(a, p.prices, asOf);
      equityTotal += v.split.equity ?? 0;
      if (a.type === 'stock' && a.symbol && v.current > 0) {
        const key = symbolToKey.get(baseSymbol(a.symbol)) ?? normalizeName(a.name);
        add(key, a.name, { personId: p.id, personName: p.name, via: 'direct', label: 'Direct', value: v.current });
      }
      if (a.type === 'mf' && a.schemeCode && v.current > 0) {
        const o = fundOwners.get(a.schemeCode) ?? { name: a.name, people: new Set() };
        o.people.add(p.name);
        fundOwners.set(a.schemeCode, o);
        const fh = holdings[a.schemeCode];
        if (!fh) {
          missing.set(a.schemeCode, a.name);
          continue;
        }
        funds.push({ person: p, asset: a, fh });
        for (const h of fh.holdings) {
          const key = h.symbol ? symbolToKey.get(baseSymbol(h.symbol)) ?? normalizeName(h.name) : normalizeName(h.name);
          add(key, h.name, {
            personId: p.id,
            personName: p.name,
            via: 'fund',
            label: a.name,
            value: (v.current * h.weight) / 100,
          });
        }
      }
    }
  }

  // Pairwise overlap between distinct schemes (same scheme twice is 100% by definition, reported separately).
  const fundPairs: FundPair[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < funds.length; i++) {
    for (let j = i + 1; j < funds.length; j++) {
      const A = funds[i];
      const B = funds[j];
      if (A.asset.schemeCode === B.asset.schemeCode) continue;
      const pairKey = [A.asset.schemeCode, B.asset.schemeCode].sort().join('|');
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);
      const wb = new Map(B.fh.holdings.map((h) => [normalizeName(h.name), h.weight]));
      let overlap = 0;
      const common: { name: string; w: number }[] = [];
      for (const h of A.fh.holdings) {
        const w2 = wb.get(normalizeName(h.name));
        if (w2 !== undefined) {
          const m = Math.min(h.weight, w2);
          overlap += m;
          common.push({ name: h.name, w: m });
        }
      }
      common.sort((x, y) => y.w - x.w);
      fundPairs.push({
        a: { personName: A.person.name, name: A.asset.name, schemeCode: A.asset.schemeCode! },
        b: { personName: B.person.name, name: B.asset.name, schemeCode: B.asset.schemeCode! },
        overlapPct: overlap,
        commonCount: common.length,
        topCommon: common.slice(0, 5).map((c) => c.name),
      });
    }
  }
  fundPairs.sort((x, y) => y.overlapPct - x.overlapPct);

  const exposures = [...map.values()].sort((x, y) => y.total - x.total);
  const multi = people.length > 1;
  return {
    exposures,
    equityTotal,
    fundPairs,
    missingHoldings: [...missing].map(([schemeCode, name]) => ({ schemeCode, name })),
    sharedAcrossMembers: multi ? exposures.filter((e) => new Set(e.sources.map((s) => s.personId)).size > 1) : [],
    sameFundAcrossMembers: multi
      ? [...fundOwners]
          .filter(([, o]) => o.people.size > 1)
          .map(([schemeCode, o]) => ({ schemeCode, name: o.name, people: [...o.people] }))
      : [],
  };
}
