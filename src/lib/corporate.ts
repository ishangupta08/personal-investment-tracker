// Stock splits and bonus issues. Both multiply the share count and divide the price, so
// they are handled the same way: transactions before the ex-date are restated in today's shares.
// Amounts paid never change, so invested value and XIRR are unaffected.

import type { Asset, CorporateAction, Prices, Txn } from '../types';
import { istDate } from './format';

/** Bonus a:b means a new shares for every b held. */
export const bonusRatio = (a: number, b: number) => (a + b) / b;
/** Split from face value ₹old to ₹new (e.g. 10 → 2 gives 5 shares for each 1). */
export const splitRatio = (oldFv: number, newFv: number) => oldFv / newFv;

export function describeAction(c: CorporateAction): string {
  if (c.label) return c.label;
  const r = Math.round(c.ratio * 1000) / 1000;
  return c.kind === 'bonus' ? `Bonus (${r}× shares)` : `Split (${r}× shares)`;
}

/** Auto-detected actions for the symbol, with the user's manual entries and overrides applied (same date wins). */
export function actionsFor(asset: Pick<Asset, 'symbol' | 'corporateActions'>, prices: Prices): CorporateAction[] {
  const byDate = new Map<string, CorporateAction>();
  for (const e of (asset.symbol && prices.splits?.[asset.symbol]?.events) || []) byDate.set(e.date, e);
  for (const m of asset.corporateActions ?? []) byDate.set(m.date, m);
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export const activeActions = (list: CorporateAction[]) => list.filter((c) => !c.ignored && c.ratio > 0 && c.ratio !== 1);

/** Restate each transaction in post-action shares. A trade on the ex-date is already post-action. */
export function adjustTxns(txns: Txn[] = [], actions: CorporateAction[]): Txn[] {
  const active = activeActions(actions);
  if (!active.length) return txns;
  return txns.map((t) => {
    const factor = active.reduce((f, c) => (c.date > t.date ? f * c.ratio : f), 1);
    return factor === 1 ? t : { ...t, units: t.units * factor, price: t.price / factor };
  });
}

/** Convert Yahoo chart `events.splits` into actions. Yahoo reports bonus issues as splits too. */
export function parseYahooSplits(splits: Record<string, { date: number; numerator: number; denominator: number }> | undefined): CorporateAction[] {
  if (!splits) return [];
  return Object.values(splits)
    .filter((s) => s.numerator > 0 && s.denominator > 0)
    .map((s) => ({
      date: istDate(s.date),
      ratio: s.numerator / s.denominator,
      kind: 'split' as const,
      label: `${s.numerator}-for-${s.denominator} (split or bonus)`,
      source: 'auto' as const,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
