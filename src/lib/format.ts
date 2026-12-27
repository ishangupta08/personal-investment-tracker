let masked = false;
export function setMasked(v: boolean) {
  masked = v;
}

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const num = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });

export function money(v: number | undefined, precise = false): string {
  if (v === undefined || !Number.isFinite(v)) return '—';
  if (masked) return '₹ ••••';
  return (precise ? inr2 : inr).format(v);
}

/** Compact Indian notation: ₹12.4 L, ₹1.25 Cr. */
export function moneyShort(v: number | undefined): string {
  if (v === undefined || !Number.isFinite(v)) return '—';
  if (masked) return '₹ ••••';
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (a >= 1e7) return `${sign}₹${(a / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `${sign}₹${(a / 1e5).toFixed(2)} L`;
  if (a >= 1e3) return `${sign}₹${(a / 1e3).toFixed(1)} K`;
  return inr.format(v);
}

export function units(v: number | undefined): string {
  if (v === undefined || !Number.isFinite(v)) return '—';
  if (masked) return '••';
  return num.format(v);
}

export function pct(v: number | undefined, digits = 1): string {
  if (v === undefined || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '' : '-'}${Math.abs(v).toFixed(digits)}%`;
}

export function signedPct(v: number | undefined, digits = 1): string {
  if (v === undefined || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : '-'}${Math.abs(v).toFixed(digits)}%`;
}

export function date(iso: string | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? iso + 'T00:00:00' : iso);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function ago(iso: string | undefined): string {
  if (!iso) return 'never';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export const today = () => new Date().toISOString().slice(0, 10);
export const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
export const uid = () => globalThis.crypto.randomUUID();

/**
 * Indian date (yyyy-mm-dd) of a Unix timestamp in seconds. Market data APIs stamp NSE/BSE
 * sessions at 09:15 IST, which is still the previous day in UTC, so shift by +5:30 first.
 */
export const istDate = (unixSeconds: number) => new Date((unixSeconds + 19800) * 1000).toISOString().slice(0, 10);

/** "₹1,23,456.78", "1,234", " 12.5 " → number (NaN if it isn't one). */
export const parseNumber = (s: unknown) => parseFloat(String(s ?? '').replace(/[₹,\s]/g, ''));
