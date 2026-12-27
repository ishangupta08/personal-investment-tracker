import { describe, expect, it } from 'vitest';
import { cellNumber, normalizeLine, parseAmount, parseDate, parseFd, parseFunds, parseStatement, parseStocks } from './statement';

describe('amounts and dates', () => {
  it('parses Indian amounts', () => {
    expect(parseAmount('₹1,23,456.78')).toBe(123456.78);
    expect(parseAmount('Rs. 5,000')).toBe(5000);
    expect(parseAmount('1.76L')).toBeCloseTo(176000);
    expect(parseAmount('2.5 Cr')).toBe(25000000);
    expect(parseAmount('abc')).toBeUndefined();
  });
  it('parses day-first dates', () => {
    expect(parseDate('05/03/2025')).toBe('2025-03-05');
    expect(parseDate('5-Mar-2025')).toBe('2025-03-05');
    expect(parseDate('05 March 2025')).toBe('2025-03-05');
    expect(parseDate('Mar 5, 2025')).toBe('2025-03-05');
    expect(parseDate('Sept 30 2026')).toBe('2026-09-30');
    expect(parseDate('no date here')).toBeUndefined();
    expect(parseDate('30-Sep-26')).toBe('2026-09-30');
  });
  it('fixes ₹ misread by OCR', () => {
    expect(normalizeLine('Avg. %1,500.50')).toBe('Avg. ₹1,500.50');
    expect(normalizeLine('Current ¥1,76,123.40')).toBe('Current ₹1,76,123.40'); // seen in real Tesseract output
    expect(normalizeLine('Returns +12.5%')).toBe('Returns +12.5%');
  });
});

describe('stocks', () => {
  it('reads table rows (Zerodha Console / Kite web)', () => {
    const s = parseStocks([
      'Instrument Qty. Avg. cost LTP Cur. val P&L',
      'HDFCBANK 40 750.25 692.80 27,712.00 -2,298.00',
      'NIFTYBEES 100 250.00 270.15 27,015.00 2,015.00',
      'Total 54,727.00',
    ]);
    expect(s).toEqual([
      { symbol: 'HDFCBANK', qty: 40, avgPrice: 750.25, ltp: 692.8 },
      { symbol: 'NIFTYBEES', qty: 100, avgPrice: 250, ltp: 270.15 },
    ]);
  });
  // The holdings below are made up. The misreadings are the kinds Tesseract makes on Kite web tables.
  it('repairs misread cells of a Kite web holdings table using the Invested column', () => {
    // 114 → "m", 117 → "17", 1,384 → "1.384", 3,417.71 → "3.41771".
    const s = parseStocks([
      'Symbol (13) Qty. Avg. price LTP Day P&L Day % Overall P&L Overall % Current Invested',
      'ALPHACEM m 120.00 140.00 -342.00 -2.10% +2.280.00 +16.67% 15.960.00 13,680.00',
      'BRAVOFIN 17 52.25 40.10 -58.50 -1.23% -1.421.55 -23.25% 4.691.70 6113.25',
      'CHARLIE 1.384 0.82 0.71 -27.68 -2.74% -149.00 -13.17% 982.64 1131.64',
      'DELTAPOW 356 41.15 88.20 -1.246.00 -3.82% +16.749.10 +114.33% 31,399.20 14,650.10',
      'FOXMOT 42 81.37 340.50 -609.00 -4.08% +10.883.29 +318.44% 14.301.00 3.41771',
    ]);
    expect(s.map((x) => [x.symbol, x.qty, x.avgPrice])).toEqual([
      ['ALPHACEM', 114, 120],
      ['BRAVOFIN', 117, 52.25],
      ['CHARLIE', 1384, 0.82],
      ['DELTAPOW', 356, 41.15],
      ['FOXMOT', 42, 81.37],
    ]);
  });
  it('reads all 13 rows of a full Kite web table despite a misspelt header, split cells and lost decimals', () => {
    const lines = [
      'Symbol (13) Qty. Avg. price LTP Day P&L Day % Overall P&L Overall % Curent Invested',
      'ALPHACEM 1m 120.00 140.00 -342.00 2.10% +2.280.00 +16.67% 15.960.00 13,680.00',
      'BRAVOFIN 17 52.25 40.10 58.50 -1.23% -1.421.55 -23.25% 4,691.70 6113.25',
      'CHARLIE 1,384 082 0.71 -27.68 -2.74% -149.00 -13.17% 982.64 1131.64',
      'DELTAPOW 356 41.15 88.20 -1.246.00 3M% +16.749.10 +114.33% 31,399.20 14,650.10',
      'ECHOTECH 7 640.00 602.30 -161.00 3.68% -263.90 -5.89% 4,216.10 4480.00',
      'FOXMOT 42 81.37 340.50 -609.00 4.08% +10.883.29 +318.44% 14,301.00 3,417.71',
      'GOLFCARS 42 193.06 251.20 -189.00 1.76% +2.442.00 +30.12% 10,550.40 8.10840',
      'HOTELYARN 240 28.45 19.35 -108.00 -2.27% -2.185.00 32.00% 4.644 .00 6.829.00',
      'INDIALUM 15 61.24 32215 -211.50 4.19% +3.913.61 +426.02% 4,832.25 918.64',
      'JULIETMIN 15 402.36 231.40 -128.25 -3.56% -2.564 45 42.49% 3,471.00 6,035.45',
      'KILOPOWER 15 964 27.90 -18.75 4.29% -1.027.00 -71.05% 418.50 1,445.50',
      'LIMASTEEL 15 47.22 25.80 -13.95 -3.48% -321.26 -45.36% 387.00 708.26',
      'MIKEOIL 15 158.91 2935 -2175 4.71% -1.943.45 -81.53% 440.25 2,383.70',
    ];
    expect(parseStocks(lines).map((x) => `${x.symbol} ${x.qty}@${x.avgPrice}`)).toEqual([
      'ALPHACEM 114@120', 'BRAVOFIN 117@52.25', 'CHARLIE 1384@0.82', 'DELTAPOW 356@41.15', 'ECHOTECH 7@640', 'FOXMOT 42@81.37',
      'GOLFCARS 42@193.06', 'HOTELYARN 240@28.45', 'INDIALUM 15@61.24', 'JULIETMIN 15@402.36', 'KILOPOWER 15@96.37', 'LIMASTEEL 15@47.22', 'MIKEOIL 15@158.91',
    ]);
  });
  it('keeps a correct quantity when both totals lost their decimal point (42, not 4200)', () => {
    const s = parseStocks([
      'Symbol Qty. Avg. price LTP Day P&L Day % Overall P&L Overall % Current Invested',
      'FOXMOT 42 81.37 340.50 -609.00 -4.08% +10.883.29 +318.44% 1430100 341771',
      'JULIETMIN 15 402.36 231.40 -128.25 -3.56% -2.564.45 -42.49% 347100 6,035.45',
      'BRAVOFIN 17 52.25 40.10 -58.50 -1.23% -1,421.55 -23.25% 4,691.70 6,113.25',
    ]);
    expect(s.map((x) => `${x.symbol} ${x.qty}@${x.avgPrice}`)).toEqual(['FOXMOT 42@81.37', 'JULIETMIN 15@402.36', 'BRAVOFIN 117@52.25']);
    // "341771" is put back to 3,417.71 (exact cost, not 42 × 81.37 = 3,417.54).
    expect(s.map((x) => x.invested)).toEqual([3417.71, 6035.45, 6113.25]);
  });
  it('reads "T™CV" as TMCV', () => {
    expect(normalizeLine('T™CV 10 50.00')).toBe('TMCV 10 50.00');
  });
  it('rejects an Invested total with a misread digit (outside paise rounding)', () => {
    const s = parseStocks([
      'Symbol Qty. Avg. price LTP Current Invested',
      'HOTELYARN 240 28.45 19.35 4,644.00 6,823.00', // real: 6,829.00
      'FOXMOT 42 81.37 340.50 14,301.00 3,417.91', // real: 3,417.71
      'GOLFCARS 42 193.06 251.20 10,550.40 8,108.40', // genuine: 42 × 193.06 = 8,108.52, within rounding
    ]);
    expect(s.map((x) => x.invested)).toEqual([undefined, undefined, 8108.4]);
  });
  it('keeps the exact Invested total instead of qty × rounded avg', () => {
    const [s] = parseStocks(['Symbol Qty. Avg. price LTP Current Invested', 'GOLFCARS 42 193.06 251.20 10,550.40 8,108.40']);
    expect(s).toMatchObject({ qty: 42, avgPrice: 193.06, invested: 8108.4 }); // 42 × 193.06 would be 8,108.52
  });
  it('parses OCR number cells', () => {
    expect(cellNumber('+2.280.00')).toBe(2280);
    expect(cellNumber('-2.10%')).toBe(-2.1);
    expect(cellNumber('1.384', true)).toBe(1384);
    expect(cellNumber('1.38')).toBe(1.38);
    expect(cellNumber('m')).toBeUndefined();
  });
  it('reads ISIN columns and -EQ suffixes', () => {
    expect(parseStocks(['RELIANCE-EQ INE002A01018 12 2,450.10 2,900.00'])[0]).toMatchObject({ symbol: 'RELIANCE', qty: 12, avgPrice: 2450.1 });
  });
  it('reads Kite mobile layout', () => {
    const s = parseStocks(['Qty. 15 • Avg. 1,520.40', 'INFY', 'Invested 22,806.00 LTP 1,890.00']);
    expect(s[0]).toMatchObject({ symbol: 'INFY', qty: 15, avgPrice: 1520.4 });
  });
  it('reads Groww layout', () => {
    const s = parseStocks(['Tata Consultancy Services', '8 shares · Avg. ₹3,410.00', '₹31,200.00']);
    expect(s[0]).toMatchObject({ name: 'Tata Consultancy Services', qty: 8, avgPrice: 3410 });
  });
});

describe('funds', () => {
  it('reads labelled values on following lines (Groww / Kuvera)', () => {
    const f = parseFunds([
      'Mutual Funds',
      'Parag Parikh Flexi Cap Fund',
      'Direct Growth',
      'Current ₹1,76,123.40',
      'Invested ₹1,70,000',
      'Units 1,967.932',
      'Axis Bluechip Fund Direct Plan Growth',
      'Invested 50,000 Current 61,200.10',
    ]);
    expect(f).toEqual([
      { name: 'Parag Parikh Flexi Cap Fund Direct Growth', current: 176123.4, invested: 170000, units: 1967.932 },
      { name: 'Axis Bluechip Fund Direct Plan Growth', invested: 50000, current: 61200.1 },
    ]);
  });
  it('reads a label row followed by a value row', () => {
    const f = parseFunds(['HDFC Index Fund Nifty 50 Plan Direct', 'Invested Current Units', '25,000 31,450.75 142.118']);
    expect(f[0]).toMatchObject({ invested: 25000, current: 31450.75, units: 142.118 });
  });
  it('ignores headings', () => {
    expect(parseFunds(['Mutual Funds', 'Index Funds', 'Explore funds'])).toEqual([]);
  });
});

describe('fixed deposits', () => {
  it('reads an FD receipt', () => {
    const fd = parseFd([
      'HDFC Bank',
      'Fixed Deposit Advice',
      'Deposit Amount : Rs. 2,00,000.00',
      'Rate of Interest : 7.10 % p.a.',
      'Value Date : 15/01/2025',
      'Maturity Date : 15-Jan-2027',
      'Maturity Amount : 2,30,456.00',
    ]);
    expect(fd).toEqual({ institution: 'HDFC Bank', principal: 200000, rate: 7.1, startDate: '2025-01-15', maturityDate: '2027-01-15' });
  });
  it('returns nothing for non-FD text', () => {
    expect(parseFd(['Savings account statement', 'Balance 12,000'])).toBeUndefined();
  });
});

describe('document routing', () => {
  it('routes CAS text to the CAS parser', () => {
    const r = parseStatement([
      'Consolidated Account Statement',
      'Folio No: 123 / 45 KYC : OK',
      'X1-Axis Bluechip Fund - Direct Growth - ISIN: INF846K01DP8 Registrar : CAMS',
      '10-Jan-2024 Purchase 4,999.75 98.765 50.62 98.765',
    ]);
    expect(r.docType).toBe('cas');
    expect(r.cas[0].txns).toHaveLength(1);
  });
  it('reports unknown when nothing matches', () => {
    expect(parseStatement(['Hello world']).docType).toBe('unknown');
  });
});
