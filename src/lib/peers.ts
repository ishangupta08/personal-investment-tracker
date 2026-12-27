// Loading and caching market peer groups. Results live in the vault (public data, small),
// so a peer group is computed at most every few days.

import { useStore } from '../store';
import type { Asset, Prices, Settings } from '../types';
import { computeFundPeers, computeNifty500Peers, peerKeyFund, PEER_KEY_NIFTY500, PEER_VERSION, type PeerSet } from './history';
import { computeIndustryFundamentals, industryKey, type FundamentalsSet } from './fundamentals';
import type { Point } from './metrics';

const PEER_TTL_DAYS = 3;
const FUND_TTL_DAYS = 7;
const ageDays = (iso: string) => (Date.now() - Date.parse(iso)) / 86_400_000;

/** Which peer group a holding belongs to, if any. */
export function peerKeyFor(a: Asset, prices: Prices): string | undefined {
  if (a.type === 'mf' && a.schemeCode) {
    const category = a.category ?? prices.mf[a.schemeCode]?.category;
    return category ? peerKeyFund(category, a.plan === 'direct' || /direct/i.test(a.name)) : undefined;
  }
  if (a.type === 'stock' && a.symbol && /\.(NS|BO)$/.test(a.symbol)) return PEER_KEY_NIFTY500;
  return undefined;
}

const usable = (s: PeerSet | undefined): s is PeerSet => !!s && s.version === PEER_VERSION && ageDays(s.computedAt) < PEER_TTL_DAYS;

const inflight = new Map<string, Promise<PeerSet>>();

/** The cached peer group, computing it if missing or stale. */
export function ensurePeerSet(key: string, settings: Settings, bench: Point[], onProgress: (m: string) => void, force = false): Promise<PeerSet> {
  const cached = useStore.getState().vault?.peerCache?.[key];
  if (!force && usable(cached)) return Promise.resolve(cached);
  if (!inflight.has(key)) {
    const p = (async () => {
      let set: PeerSet;
      if (key === PEER_KEY_NIFTY500) set = await computeNifty500Peers(settings, bench, onProgress);
      else {
        const [, category, plan] = key.match(/^mf:(.+):(direct|regular)$/)!;
        set = await computeFundPeers(settings, category, plan === 'direct', bench, onProgress);
      }
      useStore.getState().updateQuiet((d) => void ((d.peerCache ??= {})[key] = set));
      return set;
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return inflight.get(key)!;
}

const inflightF = new Map<string, Promise<FundamentalsSet>>();

/** Fundamentals of all Nifty 500 companies in `industry`, cached for a week. */
export function ensureIndustryFundamentals(settings: Settings, industry: string, nifty500: PeerSet, onProgress: (m: string) => void): Promise<FundamentalsSet> {
  const key = industryKey(industry);
  const cached = useStore.getState().vault?.fundCache?.[key];
  if (cached && ageDays(cached.computedAt) < FUND_TTL_DAYS) return Promise.resolve(cached);
  if (!inflightF.has(key)) {
    const symbols = Object.entries(nifty500.peers)
      .filter(([, p]) => p.industry === industry)
      .map(([s]) => s);
    const p = computeIndustryFundamentals(settings, industry, symbols, onProgress)
      .then((set) => {
        useStore.getState().updateQuiet((d) => void ((d.fundCache ??= {})[key] = set));
        return set;
      })
      .finally(() => inflightF.delete(key));
    inflightF.set(key, p);
  }
  return inflightF.get(key)!;
}
