import Papa from 'papaparse';
import type { FundHoldings } from '../../types';
import { parseNumber, today } from '../format';

export interface BrokerRow {
  symbol: string; // bare exchange symbol, e.g. RELIANCE
  name?: string;
  isin?: string;
  quantity: number;
  avgPrice: number;
}


function findCol(headers: string[], ...patterns: RegExp[]): string | undefined {
  for (const p of patterns) {
    const h = headers.find((x) => p.test(x.trim().toLowerCase()));
    if (h) return h;
  }
  return undefined;
}

/** Holdings export from Zerodha, Groww, Upstox, Angel, ICICI Direct, etc. Columns are detected by name. */
export function parseBrokerCsv(text: string): { rows: BrokerRow[]; warnings: string[] } {
  // Some exports put a title block above the table; start from the first line that looks like a header.
  const lines = text.split(/\r?\n/);
  const headerIdx = lines.findIndex((l) => /(instrument|symbol|stock name|scrip|company)/i.test(l) && /(qty|quantity)/i.test(l));
  const body = headerIdx > 0 ? lines.slice(headerIdx).join('\n') : text;
  const parsed = Papa.parse<Record<string, string>>(body, { header: true, skipEmptyLines: true });
  const headers = parsed.meta.fields ?? [];
  const cSym = findCol(headers, /^(instrument|symbol|trading ?symbol|scrip|stock symbol)$/, /symbol/, /instrument/);
  const cName = findCol(headers, /^(stock name|company name|company|name)$/);
  const cIsin = findCol(headers, /isin/);
  const cQty = findCol(headers, /^(qty\.?|quantity|quantity available|net qty|shares)$/, /qty|quantity/);
  const cAvg = findCol(headers, /^(avg\.? ?cost|average price|avg\.? ?price|average cost|buy avg)/, /avg|average/);
  const warnings: string[] = [];
  if (!(cSym || cName) || !cQty || !cAvg) {
    warnings.push(`Could not find symbol, quantity and average price columns. Found: ${headers.join(', ')}`);
    return { rows: [], warnings };
  }
  const rows: BrokerRow[] = [];
  for (const r of parsed.data) {
    const symbol = String(r[cSym ?? cName!] ?? '').trim().toUpperCase().replace(/-(EQ|BE)$/, '');
    const quantity = parseNumber(r[cQty]);
    const avgPrice = parseNumber(r[cAvg]);
    if (!symbol || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(avgPrice)) continue;
    rows.push({ symbol, name: cName ? r[cName]?.trim() : undefined, isin: cIsin ? r[cIsin]?.trim() : undefined, quantity, avgPrice });
  }
  if (!rows.length) warnings.push('No holdings rows found.');
  return { rows, warnings };
}

/**
 * Fund portfolio CSV: scheme_code, stock_name, weight_pct, [isin], [symbol], [as_of]
 * One row per stock per fund. AMCs publish this monthly; the factsheet "top holdings" also works.
 */
export function parseHoldingsCsv(text: string): { data: Record<string, FundHoldings>; warnings: string[] } {
  const parsed = Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: true, transformHeader: (h) => h.trim().toLowerCase() });
  const headers = parsed.meta.fields ?? [];
  const cCode = findCol(headers, /scheme.?code|amfi/);
  const cName = findCol(headers, /stock|company|instrument|name/);
  const cW = findCol(headers, /weight|%|percent|allocation/);
  const cIsin = findCol(headers, /isin/);
  const cSym = findCol(headers, /symbol|ticker/);
  const cAsOf = findCol(headers, /as.?of|date|month/);
  const warnings: string[] = [];
  if (!cCode || !cName || !cW) {
    warnings.push('Need columns: scheme_code, stock_name, weight_pct (optional: isin, symbol, as_of).');
    return { data: {}, warnings };
  }
  const data: Record<string, FundHoldings> = {};
  for (const r of parsed.data) {
    const code = String(r[cCode] ?? '').trim();
    const w = parseNumber(r[cW]);
    if (!code || !r[cName] || !Number.isFinite(w)) continue;
    const fh = (data[code] ??= { asOf: (cAsOf && r[cAsOf]) || today(), holdings: [] });
    fh.holdings.push({ name: r[cName].trim(), weight: w, isin: cIsin ? r[cIsin]?.trim() || undefined : undefined, symbol: cSym ? r[cSym]?.trim() || undefined : undefined });
  }
  return { data, warnings };
}
