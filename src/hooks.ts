import { useCallback, useEffect, useMemo, useState } from 'react';
import { isSignedIn, onAuthChange } from './lib/drive';
import { refreshFamily, syncToDrive } from './lib/sync';
import { useStore } from './store';
import { refreshPrices } from './lib/prices';
import { summarize } from './lib/valuation';
import { analyzeOverlap } from './lib/overlap';
import { buildInsights } from './lib/insights';
import { allFundHoldings, familyPeople, hasLinkedFamily } from './lib/family';
import { today } from './lib/format';
import type { Asset } from './types';

export interface OwnedAsset extends Asset {
  ownerId: string;
  ownerName: string;
  readOnly: boolean;
}

/** Everything the screens need for the current scope (me or family), computed once per change. */
export function usePortfolio() {
  const vault = useStore((s) => s.vault!);
  const scope = useStore((s) => s.scope);
  return useMemo(() => {
    const asOf = today();
    const family = scope === 'family' && hasLinkedFamily(vault);
    const people = familyPeople(vault, family);
    const owned: OwnedAsset[] = people.flatMap((p) =>
      p.assets.map((a) => ({ ...a, ownerId: p.id, ownerName: p.name, readOnly: p.id !== vault.profile.id })),
    );
    // Valuation needs each person's prices; merge them, preferring mine (fresher).
    const prices = people.reduceRight(
      (acc, p) => ({
        mf: { ...acc.mf, ...p.prices.mf },
        quotes: { ...acc.quotes, ...p.prices.quotes },
        gold: p.prices.gold ?? acc.gold,
        splits: { ...acc.splits, ...p.prices.splits },
      }),
      { mf: {}, quotes: {} } as typeof vault.prices,
    );
    const summary = summarize(owned, prices, asOf);
    const perPerson = people.map((p) => ({ person: p, summary: summarize(p.assets, p.prices, asOf) }));
    const overlap = analyzeOverlap(people, allFundHoldings(vault), asOf);
    const insights = buildInsights(owned, prices, vault.profile, overlap, asOf);
    return { family, people, owned, prices, summary, perPerson, overlap, insights, asOf };
  }, [vault, scope]);
}

export function usePriceRefresh() {
  const setRefreshing = useStore((s) => s.setRefreshing);
  const update = useStore((s) => s.update);
  const refresh = useCallback(async () => {
    const v = useStore.getState().vault;
    if (!v || useStore.getState().refreshing) return;
    setRefreshing(true);
    const people = familyPeople(v, true);
    const { prices, errors } = await refreshPrices(people.flatMap((p) => p.assets), v.prices, v.settings);
    update((draft) => {
      draft.prices = prices;
      // One net-worth point per day for the trend chart.
      if (draft.assets.length) {
        const s = summarize(draft.assets, prices, today());
        const h = (draft.history ??= []);
        const point = { date: today(), value: Math.round(s.current), invested: Math.round(s.invested) };
        if (h.length && h[h.length - 1].date === point.date) h[h.length - 1] = point;
        else h.push(point);
      }
    });
    setRefreshing(false, errors);
  }, [setRefreshing, update]);
  return refresh;
}

/** Refresh on unlock, then every 5 minutes while the tab is visible. */
export function useAutoRefresh() {
  const refresh = usePriceRefresh();
  useEffect(() => {
    void refresh();
    const id = setInterval(() => document.visibilityState === 'visible' && void refresh(), 5 * 60_000);
    return () => clearInterval(id);
  }, [refresh]);
}

export function useGoogleSignedIn() {
  const [signedIn, setSignedIn] = useState(isSignedIn());
  useEffect(() => {
    const off = onAuthChange(() => setSignedIn(isSignedIn()));
    // Tokens expire after an hour; re-check now and then.
    const id = setInterval(() => setSignedIn(isSignedIn()), 60_000);
    return () => {
      off();
      clearInterval(id);
    };
  }, []);
  return signedIn;
}

/**
 * While connected to Google, and only for what the user opted into: back up ~20 s after the
 * last change (Drive backup on), publish the family file (linking started), and refresh linked
 * family members on connect and every 15 minutes.
 */
export function useDriveAutoSync() {
  const signedIn = useGoogleSignedIn();
  const updatedAt = useStore((s) => s.vault?.updatedAt);
  const hasIdentity = useStore((s) => !!s.vault?.identity);
  const backupOn = useStore((s) => !!s.vault?.settings.driveBackup);
  const familyOn = useStore((s) => !!s.vault && (!!s.vault.sync.snapshotFileId || s.vault.family.members.length > 0));
  const [status, setStatus] = useState<{ state: 'idle' | 'syncing' | 'error'; message?: string }>({ state: 'idle' });
  const active = signedIn && hasIdentity;
  const uses = backupOn || familyOn;

  useEffect(() => {
    if (!active || !uses) return;
    const t = setTimeout(() => {
      setStatus({ state: 'syncing' });
      syncToDrive().then(
        () => setStatus({ state: 'idle' }),
        (e) => setStatus({ state: 'error', message: (e as Error).message }),
      );
    }, 20_000);
    return () => clearTimeout(t);
  }, [active, uses, updatedAt]);

  useEffect(() => {
    if (!active || !familyOn) return;
    const run = () => void refreshFamily().catch(() => undefined);
    run();
    const id = setInterval(run, 15 * 60_000);
    return () => clearInterval(id);
  }, [active, familyOn]);

  return { signedIn, hasIdentity, uses, backupOn, status };
}

/** Lock after N idle minutes, and when the app is hidden for that long. */
export function useAutoLock() {
  const minutes = useStore((s) => s.vault?.settings.autoLockMinutes ?? 10);
  const lock = useStore((s) => s.lock);
  useEffect(() => {
    if (!minutes) return;
    let last = Date.now();
    const bump = () => (last = Date.now());
    const events = ['pointerdown', 'keydown', 'scroll', 'touchstart'];
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const id = setInterval(() => Date.now() - last > minutes * 60_000 && lock(), 15_000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, bump));
      clearInterval(id);
    };
  }, [minutes, lock]);
}
