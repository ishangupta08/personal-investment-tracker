import { describe, expect, it } from 'vitest';
import { benchmarkXirr, beta, holdingCagr, instrumentMetrics, maxDrawdown, percentileRank, toWeekly, trailingReturn, valueAt, volatility, type Point } from './metrics';
import { fundPeers, parseAmfiNavAll, parseNifty500 } from './history';

/** Daily series from start, growing at `annual`% a year, with an optional weekly wiggle. */
function series(start: string, days: number, annual: number, wiggle = 0): Point[] {
  const out: Point[] = [];
  const t0 = Date.parse(start);
  for (let i = 0; i < days; i++) {
    const d = new Date(t0 + i * 86_400_000).toISOString().slice(0, 10);
    const base = 100 * Math.pow(1 + annual / 100, i / 365.25);
    out.push({ date: d, value: base * (1 + wiggle * Math.sin(i / 3.5)) });
  }
  return out;
}

describe('returns', () => {
  const s = series('2020-01-01', 6 * 365 + 2, 12);
  it('trailing CAGR matches the growth rate', () => {
    expect(trailingReturn(s, 1)).toBeCloseTo(12, 1);
    expect(trailingReturn(s, 3)).toBeCloseTo(12, 1);
    expect(trailingReturn(s, 5)).toBeCloseTo(12, 1);
  });
  it('returns undefined without enough history', () => {
    expect(trailingReturn(series('2025-01-01', 400, 10), 3)).toBeUndefined();
  });
  it('holding CAGR', () => {
    expect(holdingCagr(100000, 121000, '2024-01-01', '2026-01-01')).toBeCloseTo(10, 0);
  });
  it('valueAt finds the last point on or before a date', () => {
    expect(valueAt([{ date: '2025-01-01', value: 1 }, { date: '2025-01-03', value: 2 }], '2025-01-02')?.value).toBe(1);
  });
});

describe('risk', () => {
  it('weekly resampling keeps one point per week', () => {
    expect(toWeekly(series('2025-01-06', 21, 0)).length).toBe(3);
  });
  it('a smooth series has ~0 volatility and drawdown; a wiggly one more', () => {
    const smooth = series('2020-01-01', 1500, 10);
    const wiggly = series('2020-01-01', 1500, 10, 0.05);
    expect(volatility(smooth)!).toBeLessThan(0.5);
    expect(volatility(wiggly)!).toBeGreaterThan(5);
    expect(maxDrawdown(smooth)!).toBeCloseTo(0, 1);
    expect(maxDrawdown(wiggly)!).toBeLessThan(-5);
  });
  it('beta of a 2x leveraged copy is ~2', () => {
    const bench = series('2020-01-01', 1500, 8, 0.04);
    const lev = bench.map((p, i) => ({ date: p.date, value: i ? 100 * (1 + 2 * (p.value / bench[0].value - 1)) : 100 }));
    const b = beta(lev, bench)!;
    expect(b).toBeGreaterThan(1.6);
    expect(b).toBeLessThan(2.6);
    expect(beta(bench, bench)).toBeCloseTo(1, 5);
  });
  it('flags an unadjusted demerger-style price drop', () => {
    const s = series('2022-01-01', 1200, 10);
    const cut = s.map((p, i) => (i > 900 ? { ...p, value: p.value * 0.4 } : p));
    expect(instrumentMetrics(cut).jump?.pct).toBeCloseTo(-60, 0);
    expect(instrumentMetrics(s).jump).toBeUndefined();
  });
  it('instrument metrics include alpha vs benchmark', () => {
    const m = instrumentMetrics(series('2020-01-01', 2200, 15), series('2020-01-01', 2200, 10));
    expect(m.alpha3y!).toBeCloseTo(5, 0);
  });
});

describe('benchmark XIRR', () => {
  it('same cash flows into a 10%/yr index give ~10% XIRR', () => {
    const bench = series('2022-01-01', 1500, 10);
    const r = benchmarkXirr(
      [
        { id: '1', date: '2022-02-01', kind: 'buy', units: 10, price: 1000 },
        { id: '2', date: '2023-06-01', kind: 'buy', units: 5, price: 2000 },
      ],
      bench,
      '2026-01-01',
    );
    expect(r!).toBeCloseTo(10, 0);
  });
});

describe('percentiles', () => {
  const peers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  it('ranks and picks quartiles in the right direction', () => {
    expect(percentileRank(9.5, peers)).toMatchObject({ percentile: 90, quartile: 1, n: 10, median: 5.5 });
    expect(percentileRank(1.5, peers)).toMatchObject({ percentile: 10, quartile: 4 });
    // For volatility, lower is better: a low value is top quartile.
    expect(percentileRank(1.5, peers, false)).toMatchObject({ quartile: 1 });
  });
  it('needs at least 5 peers', () => {
    expect(percentileRank(1, [1, 2, 3])).toBeUndefined();
  });
});

describe('weekly bar dates', () => {
  it('dates a Yahoo weekly bar (labelled Monday) on its Friday close', async () => {
    const { weekEnd } = await import('./history');
    const monday = Date.parse('2025-03-03T03:45:00Z') / 1000; // Mon 3 Mar 2025, 09:15 IST
    expect(weekEnd(monday)).toBe('2025-03-07');
  });
});

describe('peer universes', () => {
  it('parses the current AMFI NAVAll layout and filters Direct Growth peers', () => {
    const text = [
      'Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date',
      'Open Ended Schemes(Equity Scheme - Flexi Cap Fund)',
      'PPFAS Mutual Fund',
      '122639;INF879O01027;-;Parag Parikh Flexi Cap Fund;Direct Plan;Growth;88.9695;23-Oct-2026',
      '153964;-;INF879O01308;Parag Parikh Flexi Cap Fund;Direct Plan;Monthly IDCW Payout;88.9699;23-Oct-2026',
      '122640;INF879O01019;-;Parag Parikh Flexi Cap Fund;Regular Plan;Growth;80.9965;23-Oct-2026',
      'Open Ended Schemes(Equity Scheme - Large Cap Fund)',
      '100001;X;-;Some Bluechip Fund;Direct Plan;Growth;50.00;23-Oct-2026',
    ].join('\n');
    const all = parseAmfiNavAll(text);
    expect(all).toHaveLength(4);
    expect(fundPeers(all, 'Equity Scheme - Flexi Cap Fund', true).map((s) => s.code)).toEqual(['122639']);
    expect(fundPeers(all, 'Equity Scheme - Flexi Cap Fund', false).map((s) => s.code)).toEqual(['122640']);
  });
  it('parses the older AMFI layout (plan and option inside the name)', () => {
    const all = parseAmfiNavAll('Open Ended Schemes(Equity Scheme - Flexi Cap Fund)\n122639;INF879O01027;-;Parag Parikh Flexi Cap Fund - Direct Plan - Growth;88.97;23-Oct-2026');
    expect(all[0]).toMatchObject({ direct: true, growth: true });
  });
  it('parses the Nifty 500 list', () => {
    expect(parseNifty500('Company Name,Industry,Symbol,Series,ISIN Code\n360 ONE WAM Ltd.,Financial Services,360ONE,EQ,INE466L01038')).toEqual([
      { symbol: '360ONE', industry: 'Financial Services' },
    ]);
  });
});
