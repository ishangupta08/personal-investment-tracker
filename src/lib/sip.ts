import type { Asset, Txn } from '../types';
import { uid } from './format';

/**
 * Build SIP instalment transactions from the plan and NAV history.
 * Each instalment uses the first available NAV on or after the SIP date (holidays roll forward).
 * Existing transactions on the same dates are kept; only missing instalments are added.
 */
export function backfillSip(asset: Asset, history: { date: string; nav: number }[], asOf: string): Txn[] {
  const sip = asset.sip;
  if (!sip || !history.length) return [];
  const have = new Set((asset.txns ?? []).map((t) => t.date));
  const out: Txn[] = [];
  const end = sip.endDate && sip.endDate < asOf ? sip.endDate : asOf;
  const start = new Date(sip.startDate + 'T00:00:00');
  let y = start.getFullYear();
  let m = start.getMonth();
  if (start.getDate() > sip.day) m += 1;

  let hi = 0;
  for (;;) {
    const d = new Date(y, m, sip.day);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (iso > end) break;
    while (hi < history.length && history[hi].date < iso) hi++;
    if (hi >= history.length) break;
    const navDay = history[hi];
    if (!have.has(navDay.date)) {
      // 0.005% stamp duty is deducted from SIP purchases.
      const units = (sip.amount * (1 - 0.00005)) / navDay.nav;
      out.push({ id: uid(), date: navDay.date, kind: 'buy', units: round3(units), price: sip.amount / round3(units) });
    }
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
  }
  return out;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
