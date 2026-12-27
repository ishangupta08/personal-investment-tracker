import type { FamilySnapshot, Vault } from '../types';
import type { Person } from './overlap';

/** What a partner sees: holdings, prices and fund portfolios. Settings, keys and sync state stay private. */
export function makeSnapshot(v: Vault): FamilySnapshot {
  const codes = new Set(v.assets.filter((a) => a.schemeCode).map((a) => a.schemeCode!));
  return {
    format: 'wealth-family-snapshot',
    profileId: v.profile.id,
    name: v.profile.name,
    exportedAt: new Date().toISOString(),
    assets: v.assets,
    prices: v.prices,
    fundHoldings: Object.fromEntries(Object.entries(v.fundHoldings).filter(([k]) => codes.has(k))),
  };
}

export const familyFileName = (v: Vault) => `wealth-family-${v.profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;
export const BACKUP_FILE_NAME = 'wealth-vault-backup.json';

/** Everyone in scope: me plus linked members. */
export function familyPeople(v: Vault, includeMembers: boolean): Person[] {
  const me: Person = { id: v.profile.id, name: v.profile.name, assets: v.assets, prices: v.prices };
  if (!includeMembers) return [me];
  const others = v.family.members
    .filter((m) => m.status === 'linked' && m.snapshot)
    .map((m) => ({ id: m.snapshot!.profileId, name: m.name, assets: m.snapshot!.assets, prices: mergePrices(m.snapshot!.prices, v.prices) }));
  return [me, ...others];
}

/** Use whichever price is newer, so a partner's holdings get my fresher quotes when we hold the same thing. */
function mergePrices(theirs: Vault['prices'], mine: Vault['prices']): Vault['prices'] {
  const out = structuredClone(theirs);
  for (const [k, p] of Object.entries(mine.mf)) if (!out.mf[k] || out.mf[k].date < p.date) out.mf[k] = p;
  for (const [k, q] of Object.entries(mine.quotes)) if (!out.quotes[k] || out.quotes[k].fetchedAt < q.fetchedAt) out.quotes[k] = q;
  if (mine.gold && (!out.gold || out.gold.fetchedAt < mine.gold.fetchedAt)) out.gold = mine.gold;
  for (const [k, s] of Object.entries(mine.splits ?? {})) if (!out.splits?.[k] || out.splits[k].fetchedAt < s.fetchedAt) (out.splits ??= {})[k] = s;
  return out;
}

export function allFundHoldings(v: Vault) {
  const merged = { ...v.fundHoldings };
  for (const m of v.family.members) for (const [k, fh] of Object.entries(m.snapshot?.fundHoldings ?? {})) if (!merged[k] || merged[k].asOf < fh.asOf) merged[k] = fh;
  return merged;
}

export const hasLinkedFamily = (v: Vault) => v.family.members.some((m) => m.status === 'linked' && m.snapshot);
