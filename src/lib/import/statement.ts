// Rule-based readers for text pulled out of statements and app screenshots.
// No AI: each pattern below matches a layout used by Indian brokers, fund apps and bank FD
// receipts. Results are always shown for review before import, because OCR is imperfect.

import { looksLikeCas, parseCasLines, type CasScheme } from './cas';
import { parseNumber } from '../format';

export interface StockCandidate {
  symbol?: string; // exchange symbol, e.g. HDFCBANK
  name?: string;
  invested?: number; // exact total cost from the statement, when it agrees with qty × avg
  qty: number;
  avgPrice?: number;
  ltp?: number;
}
export interface FundCandidate {
  name: string;
  units?: number;
  invested?: number;
  current?: number;
  avgNav?: number;
}
export interface FdCandidate {
  institution?: string;
  principal?: number;
  rate?: number;
  startDate?: string;
  maturityDate?: string;
}
export interface ParseResult {
  docType: 'cas' | 'holdings' | 'fd' | 'unknown';
  stocks: StockCandidate[];
  funds: FundCandidate[];
  fds: FdCandidate[];
  cas: CasScheme[];
}

// ---- numbers and dates ---------------------------------------------------------------------

const AMOUNT = String.raw`(?:₹|Rs\.?|INR)?\s*-?\d[\d,]*(?:\.\d+)?(?:\s*(?:L|Lakh|Lac|Cr|Crore|K)\b)?`;

/** "₹1,23,456.78" → 123456.78; "1.2L" → 120000; "2.5 Cr" → 25000000. */
export function parseAmount(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const m = s.replace(/₹|Rs\.?|INR/gi, '').replace(/,/g, '').trim().match(/^(-?\d+(?:\.\d+)?)\s*(L|Lakh|Lac|Cr|Crore|K)?$/i);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  const unit = (m[2] ?? '').toLowerCase();
  return unit.startsWith('l') ? n * 1e5 : unit.startsWith('c') ? n * 1e7 : unit === 'k' ? n * 1e3 : n;
}

const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const iso = (y: number, m: number, d: number) =>
  y > 1900 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : undefined;
const year = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/** Day-first dates as written in India: 05/03/2025, 05-03-25, 5-Mar-2025, 5 March 2025, Mar 5, 2025, 2025-03-05. */
export function parseDate(s: string): string | undefined {
  let m = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/);
  if (m) return iso(year(m[3]), +m[2], +m[1]);
  m = s.match(/\b(\d{1,2})[\s-]([A-Za-z]{3,9})[\s,-]+(\d{2}|\d{4})\b/);
  if (m && month(m[2])) return iso(year(m[3]), month(m[2])!, +m[1]);
  m = s.match(/\b([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (m && month(m[1])) return iso(+m[3], month(m[1])!, +m[2]);
  return undefined;
}
const month = (s: string) => MON[s.toLowerCase().slice(0, 4)] ?? MON[s.toLowerCase().slice(0, 3)];

/** Common OCR slips: the ₹ sign read as ¥ / % / Z / € / F / 2-like glyphs right before a number. */
export function normalizeLine(line: string): string {
  return line
    .replace(/(^|[\s(:])[¥%Z€F]\s?(?=\d)/g, '$1₹')
    .replace(/™/g, 'M') // "TMCV" is often read as "T™CV"
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// ---- stocks ---------------------------------------------------------------------------------

const NOT_SYMBOLS = new Set(['TOTAL', 'NSE', 'BSE', 'NIFTY', 'SENSEX', 'QTY', 'AVG', 'LTP', 'INSTRUMENT', 'SYMBOL', 'HOLDINGS', 'INR', 'ISIN', 'NA', 'PNL', 'P&L']);
const isSymbol = (t: string) => /^[A-Z][A-Z0-9&-]{1,19}$/.test(t) && !NOT_SYMBOLS.has(t) && /[A-Z]{2}/.test(t);

/**
 * One number cell as OCR read it: "+2.280.00" → 2280 (dots used as thousands separators),
 * "-2.10%" → -2.1, "13,680.00" → 13680. For integer columns, "1.384" means 1,384.
 */
export function cellNumber(tok: string, integer = false): number | undefined {
  let t = tok.replace(/^[+₹]|%$/g, '').replace(/,/g, '');
  if (!/^-?[\d.]+$/.test(t)) return undefined;
  const dots = t.split('.').length - 1;
  if (dots > 1) t = t.replace(/\.(?=.*\.)/g, '');
  else if (integer && /^-?\d{1,3}\.\d{3}$/.test(t)) t = t.replace('.', '');
  const n = parseFloat(t);
  return Number.isFinite(n) ? n : undefined;
}

type Col = 'qty' | 'avg' | 'ltp' | 'dayPnl' | 'dayPct' | 'pnl' | 'pnlPct' | 'current' | 'invested';
const HEADER_RE =
  /(qty\.?)|(avg\.?\s*(?:price|cost)?)|(ltp)|(day'?s?\s*p&l)|(day\s*%|day\s*chg\.?)|(overall\s*p&l|p&l)|(overall\s*%|net\s*chg\.?)|(cur[a-z]*\.?(?:\s*val(?:ue)?)?)|(invest[a-z]*)/gi;
const HEADER_KEYS: Col[] = ['qty', 'avg', 'ltp', 'dayPnl', 'dayPct', 'pnl', 'pnlPct', 'current', 'invested'];

/** Column order from a holdings table header like "Symbol Qty. Avg. price LTP … Current Invested". */
function headerColumns(line: string): Col[] | undefined {
  if (!/\bqty\b/i.test(line) || !/\bavg\b/i.test(line)) return undefined;
  const cols: Col[] = [];
  for (const m of line.matchAll(HEADER_RE)) cols.push(HEADER_KEYS[m.slice(1).findIndex((g) => g !== undefined)]);
  return cols.length >= 2 ? cols : undefined;
}

const nearInt = (x: number) => Math.round(x) >= 1 && Math.abs(x - Math.round(x)) < 0.02 * Math.max(1, x / 100);
/**
 * Could `invested` be the exact cost behind an average price `avg` shown rounded to paise?
 * Rounding moves the average by at most ₹0.005, so the total by at most ₹0.005 × qty (+ 1 paisa).
 */
export const investedAgrees = (invested: number, qty: number, avg: number) => Math.abs(invested - qty * avg) <= 0.005 * qty + 0.011;

/** An average price more than 20× away from today's price is almost certainly a misread. */
const plausibleAvg = (avg: number | undefined, ltp: number | undefined) => !!avg && avg > 0 && (!ltp || (avg < ltp * 20 && avg > ltp / 20));

/**
 * OCR often drops or garbles a digit. When the table also has Invested (= qty × avg) or
 * Current (= qty × LTP), use those to pick the quantity and average price that agree.
 */
/**
 * x is q off by a power of ten: a total whose decimal point OCR dropped ("341771" for 3,417.71).
 * Returns the factor the total must be divided by to fix it (e.g. 100, or 0.01), or undefined.
 */
function decimalSlip(q: number, x?: number): number | undefined {
  if (x === undefined) return undefined;
  for (const f of [10, 100, 1000]) {
    if (Math.abs(q * f - x) / x < 0.002) return f;
    if (Math.abs(q / f - x) / x < 0.002) return 1 / f;
  }
  return undefined;
}

function reconcile(qty: number | undefined, avg: number | undefined, ltpRead?: number, currentRead?: number, investedRead?: number) {
  let ltp = ltpRead;
  let current = currentRead;
  let invested = investedRead;
  let fromInv = invested && avg ? invested / avg : undefined;
  let fromCur = current && ltp ? current / ltp : undefined;
  // If the quantity read is a clean integer and a total only disagrees by a power of ten, the
  // total lost its decimal point: keep the quantity and put the decimal point back in the total.
  // (When avg and LTP are wildly apart, the slip is in one of those prices instead, which the
  // steps below repair.)
  if (qty && Number.isInteger(qty) && plausibleAvg(avg, ltp)) {
    const fi = decimalSlip(qty, fromInv);
    if (fi && invested) {
      invested = Math.round((invested / fi) * 100) / 100;
      fromInv = invested / avg!;
    }
    const fc = decimalSlip(qty, fromCur);
    if (fc && current) {
      current = Math.round((current / fc) * 100) / 100;
      fromCur = current / ltp!;
    }
  }
  const agrees = (q: number, x?: number) => x === undefined || Math.abs(q - x) / q < 0.02;
  let q = qty;
  if (!(q && Number.isInteger(q) && agrees(q, fromInv) && agrees(q, fromCur))) {
    if (fromInv && nearInt(fromInv) && agrees(Math.round(fromInv), fromCur)) q = Math.round(fromInv);
    else if (fromCur && nearInt(fromCur)) q = Math.round(fromCur);
    else if (fromInv && nearInt(fromInv)) q = Math.round(fromInv);
  }
  // A dropped decimal point in LTP ("34435" for 344.35): Current ÷ qty is the better reading.
  if (q && current) {
    const fromCurrent = Math.round((current / q) * 100) / 100;
    if (!ltp || Math.abs(ltp - fromCurrent) / fromCurrent > 0.02) ltp = fromCurrent;
  }
  // Only replace the average when it's missing or implausible, and the Invested total gives a plausible one.
  let a = avg;
  const fromTotal = q && invested ? Math.round((invested / q) * 100) / 100 : undefined;
  if (!plausibleAvg(a, ltp) && plausibleAvg(fromTotal, ltp)) a = fromTotal;
  // Brokers show the average rounded to paise; the Invested total is exact. Keep it only when it
  // agrees within that rounding (≤ ₹0.005 per share): a bigger gap means OCR misread a digit.
  const exactInvested = q && a && invested && investedAgrees(invested, q, a) ? invested : undefined;
  return { qty: q, avg: a, ltp, invested: exactInvested };
}

export function parseStocks(lines: string[]): StockCandidate[] {
  const out: StockCandidate[] = [];
  const seen = new Set<string>();
  const push = (c: StockCandidate) => {
    const key = (c.symbol ?? c.name ?? '').toUpperCase();
    if (!key || seen.has(key) || !(c.qty > 0)) return;
    seen.add(key);
    out.push(c);
  };

  // A0. Tables with a header row (Kite web, Console, most broker PDFs): map cells to columns by
  //     position, then cross-check quantity and average with the Invested / Current totals.
  let cols: Col[] | undefined;
  for (const l of lines) {
    const h = headerColumns(l);
    if (h) {
      cols = h;
      continue;
    }
    if (!cols) continue;
    const toks = l.split(' ');
    const sym = toks[0].replace(/-(EQ|BE)$/, '');
    if (!isSymbol(sym)) continue;
    // Re-join cells OCR split at the decimal point ("5.327 .40").
    const cells: string[] = [];
    for (const t of toks.slice(1)) {
      if (/^IN[A-Z0-9]{10}$/.test(t)) continue;
      if (/^\.\d+%?$/.test(t) && cells.length) cells[cells.length - 1] += t;
      else cells.push(t);
    }
    if (cells.length < 3) continue;
    // Same count: map by position. Otherwise trust the first three columns from the left and the
    // last two from the right, so one garbled middle cell doesn't shift everything.
    const n = cols.length;
    const get = (c: Col) => {
      const i = cols!.indexOf(c);
      if (i < 0) return undefined;
      const j = cells.length === n ? i : i < 3 ? i : i >= n - 2 ? cells.length - (n - i) : -1;
      return j >= 0 && j < cells.length ? cellNumber(cells[j], c === 'qty') : undefined;
    };
    const { qty, avg, ltp, invested } = reconcile(get('qty'), get('avg'), get('ltp'), get('current'), get('invested'));
    if (qty) push({ symbol: sym, qty, avgPrice: avg, ltp, invested });
  }

  // A. Table rows (Zerodha Console / Kite web, Upstox, ICICI Direct PDFs):
  //    SYMBOL [ISIN] QTY AVG [LTP …]
  const row = new RegExp(String.raw`^([A-Z][A-Z0-9&-]{1,19})(?:-EQ|-BE)?(?:\s+IN[A-Z0-9]{10})?\s+(\d[\d,]{0,8})\s+₹?\s*([\d,]+\.\d{1,2})(?:\s+₹?\s*([\d,]+\.\d{1,2}))?`);
  for (const l of lines) {
    const m = l.match(row);
    const sym = m?.[1].replace(/-(EQ|BE)$/, '');
    if (m && sym && isSymbol(sym)) push({ symbol: sym, qty: parseNumber(m[2]), avgPrice: parseNumber(m[3]), ltp: m[4] ? parseNumber(m[4]) : undefined });
  }

  // B. Kite mobile: "Qty. 10 • Avg. 1,500.50" with the symbol on a neighbouring line.
  lines.forEach((l, i) => {
    const q = l.match(/Qty\.?\s*:?\s*(\d[\d,]*)/i);
    const a = (l + ' ' + (lines[i + 1] ?? '')).match(/Avg\.?\s*(?:price|cost)?\s*:?\s*₹?\s*([\d,]+(?:\.\d+)?)/i);
    if (!q || !a) return;
    const near = [lines[i - 1], lines[i + 1], lines[i + 2]].map((x) => x?.split(' ')[0]).find((t) => t && isSymbol(t));
    if (near) push({ symbol: near, qty: parseNumber(q[1]), avgPrice: parseNumber(a[1]) });
  });

  // C. Groww / INDmoney: "HDFC Bank" then "10 shares · Avg. ₹1,500.50".
  lines.forEach((l, i) => {
    const s = l.match(/(\d[\d,]*)\s*shares?\b/i);
    if (!s) return;
    const a = (l + ' ' + (lines[i + 1] ?? '')).match(/Avg\.?\s*(?:price|cost)?\s*:?\s*₹?\s*([\d,]+(?:\.\d+)?)/i);
    const prev = lines[i - 1] ?? '';
    const name = /\d/.test(prev) ? undefined : prev;
    if (!name) return;
    const sym = isSymbol(name.split(' ')[0]) && name.split(' ').length === 1 ? name : undefined;
    push({ symbol: sym, name: sym ? undefined : name, qty: parseNumber(s[1]), avgPrice: a ? parseNumber(a[1]) : undefined });
  });
  return out;
}

// ---- mutual funds ----------------------------------------------------------------------------

const FUND_WORD = /\b(fund|fof|etf|index|scheme|bees)\b/i;
const PLAN_WORD = /\b(direct|regular|growth|idcw|plan|option|dividend|payout|reinvest)\b/i;
const NOT_FUND = /^(mutual funds?|my funds|funds|index funds?|all funds|explore funds|sip|top funds)$/i;

type Field = 'invested' | 'current' | 'units' | 'avgNav';
const LABELS: [Field, RegExp][] = [
  ['avgNav', /avg\.?\s*nav/i],
  ['invested', /invest(?:ed|ment)?(?:\s*(?:value|amount))?/i],
  ['current', /(?:current|market)\s*(?:value)?|\bvalue\b/i],
  ['units', /\bunits?\b/i],
];

function labelledValues(text: string, into: Partial<Record<Field, number>>) {
  for (const [field, re] of LABELS) {
    if (into[field] !== undefined) continue;
    const m = text.match(new RegExp('(?:' + re.source + String.raw`)\s*:?\s*(` + AMOUNT + ')', 'i'));
    const v = parseAmount(m?.[1]);
    if (v !== undefined) into[field] = v;
  }
  // "1,967.932 units"
  if (into.units === undefined) {
    const u = text.match(/([\d,]+\.\d{2,4})\s*units?\b/i);
    if (u) into.units = parseNumber(u[1]);
  }
}

/** A row of labels ("Invested  Current  Units") followed by a row of values, in the same order. */
function labelRowValues(labelLine: string, valueLine: string | undefined, into: Partial<Record<Field, number>>) {
  if (!valueLine || /\d/.test(labelLine)) return;
  const found = LABELS.map(([f, re]) => ({ f, at: labelLine.search(re) })).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at);
  if (found.length < 2) return;
  const values = valueLine.match(new RegExp(AMOUNT, 'gi'))?.map(parseAmount) ?? [];
  found.forEach(({ f }, i) => {
    if (into[f] === undefined && values[i] !== undefined) into[f] = values[i];
  });
}

export function parseFunds(lines: string[]): FundCandidate[] {
  const out: FundCandidate[] = [];
  const isFundLine = (l: string) => FUND_WORD.test(l) && (l.match(/[A-Za-z]/g)?.length ?? 0) > l.length * 0.5 && !NOT_FUND.test(l.trim());
  for (let i = 0; i < lines.length; i++) {
    if (!isFundLine(lines[i])) continue;
    // Name is the text before any number; a wrapped plan line ("Direct Growth") is joined on.
    let name = lines[i].split(/\s(?=₹|\d)/)[0].trim();
    let j = i + 1;
    if (lines[j] && !/\d/.test(lines[j]) && PLAN_WORD.test(lines[j]) && !FUND_WORD.test(lines[j])) name += ' ' + lines[j++];
    if (name.split(' ').length < 3) continue;
    const vals: Partial<Record<Field, number>> = {};
    labelledValues(lines[i].slice(name.length), vals);
    for (let k = j; k < Math.min(lines.length, j + 6) && !isFundLine(lines[k]); k++) {
      labelledValues(lines[k], vals);
      labelRowValues(lines[k], lines[k + 1], vals);
    }
    if (out.some((f) => f.name.toLowerCase() === name.toLowerCase())) continue;
    out.push({ name, ...vals });
  }
  return out;
}

// ---- fixed deposits -------------------------------------------------------------------------

const BANKS = [
  'State Bank of India', 'SBI', 'HDFC Bank', 'ICICI Bank', 'Axis Bank', 'Kotak Mahindra Bank', 'Kotak', 'Bank of Baroda', 'Punjab National Bank', 'PNB',
  'Canara Bank', 'Union Bank of India', 'IDFC First Bank', 'Yes Bank', 'IndusInd Bank', 'AU Small Finance Bank', 'Bank of India', 'Indian Bank',
  'Central Bank of India', 'IDBI Bank', 'Federal Bank', 'RBL Bank', 'Bandhan Bank', 'Ujjivan Small Finance Bank', 'Equitas Small Finance Bank',
  'Post Office', 'Bajaj Finance', 'Shriram Finance', 'DBS Bank', 'Standard Chartered', 'HSBC', 'Citibank',
];

export function parseFd(lines: string[]): FdCandidate | undefined {
  const text = lines.join('\n');
  if (!/\b(fixed|term)\s+deposit\b|\bFD\b|\bTDR\b|\bSTDR\b/i.test(text)) return undefined;
  const fd: FdCandidate = {};
  const find = (re: RegExp) => lines.map((l) => l.match(re)).find(Boolean);
  const p = find(new RegExp(String.raw`(?:deposit|principal)\s*amount[^\d₹]*(` + AMOUNT + ')', 'i'));
  if (p) fd.principal = parseAmount(p[1]);
  const r = find(/(?:rate of interest|interest rate|\bROI\b|rate\s*\(%?\s*p\.?a\.?\)?)[^\d]*(\d{1,2}(?:\.\d{1,2})?)\s*%?/i);
  if (r) fd.rate = parseFloat(r[1]);
  for (const l of lines) {
    if (!fd.maturityDate && /maturity\s*date|matures\s*on|due\s*date/i.test(l)) fd.maturityDate = parseDate(l.replace(/^.*?(maturity\s*date|matures\s*on|due\s*date)/i, ''));
    if (!fd.startDate && /(value|start|opening|deposit|booking|issue)\s*date|date of (deposit|issue)/i.test(l))
      fd.startDate = parseDate(l.replace(/^.*?(value|start|opening|deposit|booking|issue)\s*date|^.*?date of (deposit|issue)/i, ''));
  }
  fd.institution = BANKS.find((b) => new RegExp(`\\b${b.replace(/ /g, '\\s+')}\\b`, 'i').test(text));
  return fd.principal || fd.rate ? fd : undefined;
}

// ---- entry point ----------------------------------------------------------------------------

export function parseStatement(rawLines: string[]): ParseResult {
  const lines = rawLines.map(normalizeLine).filter(Boolean);
  if (looksLikeCas(lines)) return { docType: 'cas', stocks: [], funds: [], fds: [], cas: parseCasLines(lines) };
  const fd = parseFd(lines);
  const stocks = parseStocks(lines);
  const funds = parseFunds(lines);
  const docType = stocks.length || funds.length ? 'holdings' : fd ? 'fd' : 'unknown';
  return { docType, stocks, funds, fds: fd ? [fd] : [], cas: [] };
}
