// Rule-based portfolio checks. Deterministic, no AI. These are general observations, not advice.

import type { Asset, AssetClass, Prices, Profile } from '../types';
import { CLASS_LABEL } from '../types';
import { daysBetween } from './finance';
import { actionsFor, adjustTxns } from './corporate';
import { moneyShort, pct } from './format';
import type { OverlapReport } from './overlap';
import { holdingFromTxns, mfSplit, summarize } from './valuation';

export type Severity = 'high' | 'medium' | 'info';
export interface Insight {
  id: string;
  severity: Severity;
  category: 'Safety' | 'Allocation' | 'Concentration' | 'Costs' | 'Deposits' | 'Tax' | 'Housekeeping';
  title: string;
  detail: string;
}

const DICGC_LIMIT = 500_000;
const LTCG_EXEMPTION = 125_000;
const TYPICAL_REGULAR_EXTRA_TER = 0.75; // % a year; actual gap varies by fund

/** Unrealised long-term gains (lots held > 1 year) on equity holdings, FIFO. */
export function unrealisedEquityLtcg(assets: Asset[], prices: Prices, asOf: string): number {
  let total = 0;
  for (const a of assets) {
    let price: number | undefined;
    if (a.type === 'stock' && a.symbol) price = prices.quotes[a.symbol]?.price;
    else if (a.type === 'mf' && a.schemeCode) {
      const split = mfSplit(a.category ?? prices.mf[a.schemeCode]?.category, a.name);
      if ((split.equity ?? 0) < 0.65) continue; // equity-taxed funds only
      price = prices.mf[a.schemeCode]?.nav;
    } else continue;
    if (!price) continue;

    const lots: { date: string; units: number; price: number }[] = [];
    const txns = a.type === 'stock' ? adjustTxns(a.txns, actionsFor(a, prices)) : a.txns;
    for (const t of holdingFromTxns(txns).sorted) {
      if (t.kind === 'buy') lots.push({ date: t.date, units: t.units, price: t.price });
      else {
        let left = t.units;
        while (left > 1e-9 && lots.length) {
          const take = Math.min(left, lots[0].units);
          lots[0].units -= take;
          left -= take;
          if (lots[0].units <= 1e-9) lots.shift();
        }
      }
    }
    for (const l of lots) if (daysBetween(l.date, asOf) > 365) total += l.units * (price - l.price);
  }
  return total;
}

export function buildInsights(
  assets: Asset[],
  prices: Prices,
  profile: Pick<Profile, 'monthlyExpenses' | 'targetAllocation'>,
  overlap: OverlapReport | undefined,
  asOf: string,
): Insight[] {
  const out: Insight[] = [];
  const s = summarize(assets, prices, asOf);
  if (!assets.length) return out;

  // Safety: emergency fund = bank + liquid funds + deposits maturing within a year.
  const liquid =
    s.byClass.cash +
    s.rows
      .filter(({ asset }) => (asset.type === 'fd' || asset.type === 'rd') && asset.maturityDate && daysBetween(asOf, asset.maturityDate) <= 365)
      .reduce((t, r) => t + r.v.current, 0);
  if (!profile.monthlyExpenses) {
    out.push({
      id: 'set-expenses',
      severity: 'info',
      category: 'Safety',
      title: 'Add your monthly expenses',
      detail: 'Set monthly expenses in Settings so the app can check whether your emergency fund covers 6 months.',
    });
  } else {
    const months = liquid / profile.monthlyExpenses;
    if (months < 6)
      out.push({
        id: 'emergency',
        severity: months < 3 ? 'high' : 'medium',
        category: 'Safety',
        title: `Emergency fund covers ${months.toFixed(1)} months`,
        detail: `Easily accessible money (savings, liquid funds, deposits maturing within a year) is ${moneyShort(liquid)}. A common guideline is 6 months of expenses, ${moneyShort(profile.monthlyExpenses * 6)}.`,
      });
    const idle = s.byClass.cash - profile.monthlyExpenses * 6;
    if (idle > Math.max(200_000, profile.monthlyExpenses * 3))
      out.push({
        id: 'idle-cash',
        severity: 'info',
        category: 'Allocation',
        title: `${moneyShort(idle)} more than your emergency need is in cash`,
        detail: 'Savings accounts usually earn 2.5–3.5%. Money not needed for emergencies could sit in options that match your goals, such as FDs, liquid funds or your target allocation.',
      });
  }

  // Allocation drift against the user's own targets.
  if (s.current > 0) {
    for (const cls of Object.keys(profile.targetAllocation) as AssetClass[]) {
      const actual = (s.byClass[cls] / s.current) * 100;
      const target = profile.targetAllocation[cls];
      const diff = actual - target;
      if (Math.abs(diff) >= 5)
        out.push({
          id: `drift-${cls}`,
          severity: Math.abs(diff) >= 10 ? 'medium' : 'info',
          category: 'Allocation',
          title: `${CLASS_LABEL[cls]} is ${pct(actual, 0)} vs your ${pct(target, 0)} target`,
          detail: `${diff > 0 ? 'Over' : 'Under'} by ${Math.abs(diff).toFixed(0)} percentage points (about ${moneyShort((Math.abs(diff) / 100) * s.current)}). You can rebalance by directing new money ${diff > 0 ? 'elsewhere' : 'here'} rather than selling.`,
        });
    }
  }

  // Concentration in a single company, counting what funds hold.
  if (overlap && overlap.equityTotal > 0) {
    for (const e of overlap.exposures.slice(0, 10)) {
      const share = (e.total / overlap.equityTotal) * 100;
      if (share >= 8)
        out.push({
          id: `conc-${e.key}`,
          severity: share >= 15 ? 'high' : 'medium',
          category: 'Concentration',
          title: `${e.name} is ${pct(share)} of your equity`,
          detail: `${moneyShort(e.total)} in total: ${moneyShort(e.direct)} held directly and ${moneyShort(e.viaFunds)} through ${new Set(e.sources.filter((x) => x.via === 'fund').map((x) => x.label)).size} fund(s).`,
        });
    }
    for (const p of overlap.fundPairs.filter((f) => f.overlapPct >= 40).slice(0, 5))
      out.push({
        id: `pair-${p.a.schemeCode}-${p.b.schemeCode}`,
        severity: p.overlapPct >= 60 ? 'high' : 'medium',
        category: 'Concentration',
        title: `${pct(p.overlapPct, 0)} overlap: ${short(p.a.name)} & ${short(p.b.name)}`,
        detail: `These funds hold many of the same stocks (${p.commonCount} in common, e.g. ${p.topCommon.slice(0, 3).join(', ')}). Holding both adds little diversification.`,
      });
  }
  const equityFunds = assets.filter((a) => a.type === 'mf' && (mfSplit(a.category, a.name).equity ?? 0) >= 0.65);
  if (equityFunds.length > 7)
    out.push({
      id: 'too-many-funds',
      severity: 'info',
      category: 'Concentration',
      title: `${equityFunds.length} equity funds`,
      detail: 'Beyond 4–6 well-chosen equity funds, extra funds mostly repeat the same stocks and make tracking harder.',
    });

  // Costs: regular plans pay distributor commission through a higher expense ratio.
  const regular = s.rows.filter(({ asset }) => asset.type === 'mf' && (asset.plan === 'regular' || /\bregular\b/i.test(asset.name)));
  if (regular.length) {
    const value = regular.reduce((t, r) => t + r.v.current, 0);
    out.push({
      id: 'regular-plans',
      severity: 'medium',
      category: 'Costs',
      title: `${regular.length} fund(s) in Regular plans`,
      detail: `${moneyShort(value)} is in Regular plans, which typically cost about ${TYPICAL_REGULAR_EXTRA_TER}% a year more than Direct plans: roughly ${moneyShort((value * TYPICAL_REGULAR_EXTRA_TER) / 100)} a year. Switching is a redemption, so check exit load and capital gains tax first.`,
    });
  }

  // Deposits: DICGC insures ₹5 lakh per depositor per bank.
  const perBank = new Map<string, number>();
  for (const { asset, v } of s.rows)
    if ((asset.type === 'fd' || asset.type === 'rd' || asset.type === 'bank') && asset.institution) {
      const k = asset.institution.trim().toLowerCase();
      perBank.set(k, (perBank.get(k) ?? 0) + v.current);
    }
  for (const [bank, total] of perBank)
    if (total > DICGC_LIMIT)
      out.push({
        id: `dicgc-${bank}`,
        severity: 'medium',
        category: 'Deposits',
        title: `${moneyShort(total)} with ${titleCase(bank)}`,
        detail: `Deposit insurance (DICGC) covers up to ₹5 lakh per depositor per bank. Amounts above that are not insured if the bank fails. Spreading across banks or holders keeps more of it covered.`,
      });

  const maturing = s.rows.filter(
    ({ asset }) => (asset.type === 'fd' || asset.type === 'rd' || asset.type === 'bond') && asset.maturityDate && daysBetween(asOf, asset.maturityDate) >= 0 && daysBetween(asOf, asset.maturityDate) <= 45,
  );
  for (const { asset, v } of maturing)
    out.push({
      id: `mature-${asset.id}`,
      severity: 'info',
      category: 'Deposits',
      title: `${asset.name} matures on ${asset.maturityDate}`,
      detail: `About ${moneyShort(v.current)} becomes available. Decide in advance whether to renew or move it, so it does not auto-renew at a lower rate.`,
    });
  const byMonth = new Map<string, number>();
  for (const { asset, v } of s.rows)
    if (asset.type === 'fd' && asset.maturityDate) byMonth.set(asset.maturityDate.slice(0, 7), (byMonth.get(asset.maturityDate.slice(0, 7)) ?? 0) + v.current);
  const fdTotal = s.byType.fd ?? 0;
  for (const [month, amt] of byMonth)
    if (fdTotal > 0 && amt / fdTotal > 0.6 && perBank.size >= 1 && s.rows.filter((r) => r.asset.type === 'fd').length >= 2)
      out.push({
        id: `ladder-${month}`,
        severity: 'info',
        category: 'Deposits',
        title: `${pct((amt / fdTotal) * 100, 0)} of your FDs mature in ${month}`,
        detail: 'Staggering maturities (an FD ladder) spreads reinvestment risk if rates fall and keeps some money becoming available regularly.',
      });

  // Tax: ₹1.25 lakh of equity long-term gains are tax-free each financial year.
  const ltcg = unrealisedEquityLtcg(assets, prices, asOf);
  if (ltcg > 10_000)
    out.push({
      id: 'ltcg-harvest',
      severity: 'info',
      category: 'Tax',
      title: `${moneyShort(ltcg)} unrealised long-term equity gains`,
      detail: `Long-term gains on equity up to ${moneyShort(LTCG_EXEMPTION)} per financial year are tax-free. Booking gains within that limit and reinvesting resets your cost price higher ("tax-gain harvesting"). Gains already booked this year count toward the limit.`,
    });

  // Housekeeping: manual balances that have not been updated in a while.
  for (const a of assets)
    if (['epf', 'ppf', 'nps', 'bank', 'real_estate', 'other'].includes(a.type) && a.asOf && daysBetween(a.asOf, asOf) > 120)
      out.push({
        id: `stale-${a.id}`,
        severity: 'info',
        category: 'Housekeeping',
        title: `Update ${a.name}`,
        detail: `The balance was last updated on ${a.asOf}. Enter the latest figure from your statement to keep net worth accurate.`,
      });
  const noNominee = assets.filter((a) => !a.nominee).length;
  if (noNominee)
    out.push({
      id: 'nominees',
      severity: 'info',
      category: 'Housekeeping',
      title: `${noNominee} holding(s) without a nominee recorded`,
      detail: 'Recording nominees here (and making sure they are registered with each institution) makes things much easier for your family.',
    });

  const order: Record<Severity, number> = { high: 0, medium: 1, info: 2 };
  return out.sort((a, b) => order[a.severity] - order[b.severity]);
}

const short = (n: string) => n.replace(/\s*-\s*(direct|regular).*$/i, '').slice(0, 40);
const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
