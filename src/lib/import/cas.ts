// Parser for the CAMS / KFintech Consolidated Account Statement (detailed, PDF).
// Runs fully in the browser; the PDF never leaves the device.

import type { Txn } from '../../types';
import { uid } from '../format';
import { searchMf, type MfSearchResult } from '../prices';
import { pdfTextLines } from './extract';

export interface CasScheme {
  name: string;
  isin?: string;
  folio?: string;
  plan?: 'direct' | 'regular';
  txns: Txn[];
  closingUnits?: number;
}

export { PdfPasswordError as CasPasswordError } from './extract';

const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
const casDate = (d: string) => {
  const [dd, mon, yyyy] = d.split('-');
  return `${yyyy}-${MONTHS[mon.toLowerCase()]}-${dd}`;
};
const n = (s: string) => {
  const neg = s.startsWith('(') || s.startsWith('-');
  const v = parseFloat(s.replace(/[(),\-\s]/g, ''));
  return neg ? -v : v;
};

const NUM = String.raw`\(?-?[\d,]+\.\d+\)?`;
const TXN_RE = new RegExp(String.raw`^(\d{2}-[A-Za-z]{3}-\d{4})\s+(.+?)\s+(${NUM})\s+(${NUM})\s+(${NUM})\s+(${NUM})\s*$`);

export function parseCasLines(lines: string[]): CasScheme[] {
  const schemes: CasScheme[] = [];
  let folio: string | undefined;
  let cur: CasScheme | undefined;

  for (const raw of lines) {
    const line = raw.replace(/\s+/g, ' ').trim();
    const f = line.match(/Folio No\s*:\s*([A-Za-z0-9/ ]+?)(?:\s+(?:KYC|PAN|$))/i) ?? line.match(/Folio No\s*:\s*([A-Za-z0-9/]+)/i);
    if (f) {
      folio = f[1].replace(/\s+/g, '').trim();
      continue;
    }
    const isin = line.match(/ISIN\s*:\s*(IN[A-Z0-9]{10})/i);
    if (isin) {
      const name = line
        .slice(0, line.search(/ISIN\s*:/i))
        .replace(/^[A-Z0-9]{2,10}\s*-\s*/, '') // scheme short code, e.g. "B205RG-"
        .replace(/[\s-]+$/, '')
        .trim();
      cur = {
        name,
        isin: isin[1].toUpperCase(),
        folio,
        plan: /direct/i.test(name) ? 'direct' : /regular/i.test(name) ? 'regular' : undefined,
        txns: [],
      };
      schemes.push(cur);
      continue;
    }
    if (!cur) continue;
    const close = line.match(/Closing Unit Balance\s*:\s*([\d,]+\.\d+)/i);
    if (close) {
      cur.closingUnits = n(close[1]);
      continue;
    }
    if (line.includes('***')) continue; // stamp duty / STT lines
    const t = line.match(TXN_RE);
    if (t) {
      const units = n(t[4]);
      const nav = n(t[5]);
      if (!units || !nav) continue;
      cur.txns.push({ id: uid(), date: casDate(t[1]), kind: units > 0 ? 'buy' : 'sell', units: Math.abs(units), price: nav });
    }
  }
  return schemes.filter((s) => s.txns.length || (s.closingUnits ?? 0) > 0);
}

export async function parseCasPdf(data: ArrayBuffer, password?: string): Promise<CasScheme[]> {
  return parseCasLines(await pdfTextLines(data, password));
}

export const looksLikeCas = (lines: string[]) => lines.some((l) => /consolidated account statement/i.test(l)) && lines.some((l) => /folio no/i.test(l));

const tokens = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/\(.*?\)/g, ' ')
      .replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1 && !['fund', 'plan', 'option', 'the', 'formerly', 'known', 'as', 'scheme'].includes(w)),
  );

/** Find the best mfapi.in scheme for a CAS scheme name. Returns candidates for the user to confirm. */
export async function matchScheme(name: string): Promise<{ best?: MfSearchResult; candidates: MfSearchResult[] }> {
  const t = tokens(name);
  const query = [...t].filter((w) => !['direct', 'regular', 'growth', 'idcw', 'dividend', 'reinvestment', 'payout'].includes(w)).slice(0, 3).join(' ');
  const results = await searchMf(query).catch(() => []);
  const scored = results
    .map((r) => {
      const rt = tokens(r.schemeName);
      let inter = 0;
      for (const w of t) if (rt.has(w)) inter++;
      let score = inter / (t.size + rt.size - inter || 1);
      if (/direct/i.test(name) !== /direct/i.test(r.schemeName)) score -= 0.3;
      if (/growth/i.test(name) !== /growth/i.test(r.schemeName)) score -= 0.2;
      return { r, score };
    })
    .sort((a, b) => b.score - a.score);
  return { best: scored[0]?.score > 0.3 ? scored[0].r : undefined, candidates: scored.slice(0, 8).map((s) => s.r) };
}
