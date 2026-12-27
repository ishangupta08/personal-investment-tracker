import { describe, expect, it } from 'vitest';
import { deriveFundamentals, parseDividends, parseTimeseries } from './fundamentals';

const point = (type: string, raw: number, asOfDate: string) => ({ meta: { type: [type] }, [type]: [{ asOfDate, reportedValue: { raw } }] });

describe('fundamentals', () => {
  // Shape and values from Yahoo's live response for TCS.NS (Oct 2026).
  const json = {
    timeseries: {
      result: [
        point('trailingPeRatio', 15.293519, '2026-09-22'),
        point('trailingForwardPeRatio', 13.7552, '2026-09-22'),
        point('trailingPbRatio', 7.101897, '2026-09-22'),
        point('trailingMarketCap', 7616074225390, '2026-09-22'),
        point('trailingDilutedEPS', 137.64, '2026-06-30'),
        point('annualNetIncome', 492100000000, '2026-03-31'),
        point('annualStockholdersEquity', 1072400000000, '2026-03-31'),
        point('annualTotalDebt', 112830000000, '2026-03-31'),
        point('annualTotalRevenue', 2670210000000, '2026-03-31'),
        point('annualOrdinarySharesNumber', 3618087518, '2026-03-31'),
        { meta: { type: ['trailingPegRatio'] }, trailingPegRatio: [] }, // missing data is skipped
      ],
    },
  };
  it('reads the latest value of each series', () => {
    const ts = parseTimeseries(json);
    expect(ts.trailingPeRatio).toEqual({ value: 15.293519, date: '2026-09-22' });
    expect(ts.trailingPegRatio).toBeUndefined();
  });
  it('derives ROE, debt/equity and net margin', () => {
    const f = deriveFundamentals(parseTimeseries(json));
    expect(f.pe).toBeCloseTo(15.29, 2);
    expect(f.roe).toBeCloseTo(45.89, 1);
    expect(f.debtToEquity).toBeCloseTo(0.105, 3);
    expect(f.netMargin).toBeCloseTo(18.43, 1);
    expect(f.asOf).toBe('2026-03-31');
  });
  it('drops negative P/E (loss-making companies)', () => {
    expect(deriveFundamentals(parseTimeseries({ timeseries: { result: [point('trailingPeRatio', -12, '2026-09-22')] } })).pe).toBeUndefined();
  });
});

describe('dividends', () => {
  it('finds the last dividend and sums the last 12 months', () => {
    const ts = (d: string) => Date.parse(d + 'T03:45:00Z') / 1000 - 19800 + 19800; // seconds
    const res = {
      meta: { fiftyTwoWeekHigh: 3350, fiftyTwoWeekLow: 1976.8, regularMarketPrice: 2600 },
      events: {
        dividends: {
          a: { amount: 31, date: ts('2026-01-16') },
          b: { amount: 12, date: ts('2026-07-15') },
          c: { amount: 12, date: ts('2026-10-14') },
          d: { amount: 24, date: ts('2025-06-04') },
        },
      },
    };
    const d = parseDividends(res, Date.parse('2026-10-24'));
    expect(d.last).toEqual({ amount: 12, date: '2026-10-14' });
    expect(d.ttm).toBe(55);
    expect(d.history).toHaveLength(4);
    expect(d).toMatchObject({ high52: 3350, low52: 1976.8, price: 2600 });
  });
  it('handles stocks that pay none', () => {
    expect(parseDividends({ meta: {} })).toMatchObject({ ttm: 0, last: undefined, history: [] });
  });
});
