import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import type { OwnedAsset } from '../hooks';
import type { Asset, Prices } from '../types';
import { Modal } from './ui';
import { PeerStat, type PeerGroup } from './PeerStat';
import { valueAsset } from '../lib/valuation';
import { instrumentMetrics, type InstrumentMetrics, type Point } from '../lib/metrics';
import { fundHistory, NIFTY50, PEER_KEY_NIFTY500, stockHistory, type PeerSet } from '../lib/history';
import { fetchDividends, fetchFundamentals, type Dividends, type Fundamentals, type FundamentalsSet } from '../lib/fundamentals';
import { ensureIndustryFundamentals, ensurePeerSet, peerKeyFor } from '../lib/peers';
import { holdingReturns } from '../lib/holdingStats';
import { date as fmtDate, daysAgo, money, moneyShort, pct, signedPct, today, units } from '../lib/format';

const pctS = (v: number) => signedPct(v, 1);
const pts = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} pts`;
const x2 = (v: number) => v.toFixed(2);
const crore = (v: number) => (v >= 1e7 ? `₹${(v / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 0 })} Cr` : moneyShort(v));

/** Funds and stocks with a scheme code / symbol have a detail pop-up; other holdings open the editor. */
export const hasDetail = (a: Asset) => (a.type === 'mf' && !!a.schemeCode) || (a.type === 'stock' && !!a.symbol);

/** Pop-up with everything about one fund or stock: your returns, its track record, fundamentals, and peer percentiles. */
export function HoldingDetail({ asset, prices, onClose, onEdit }: { asset: OwnedAsset; prices: Prices; onClose: () => void; onEdit?: () => void }) {
  const settings = useStore((s) => s.vault!.settings);
  const peerCache = useStore((s) => s.vault?.peerCache);
  const fundCache = useStore((s) => s.vault?.fundCache);
  const asOf = today();
  const v = useMemo(() => valueAsset(asset, prices, asOf), [asset, prices, asOf]);
  const isStock = asset.type === 'stock';
  const [series, setSeries] = useState<Point[]>();
  const [bench, setBench] = useState<Point[]>();
  const [fund, setFund] = useState<Fundamentals>();
  const [divs, setDivs] = useState<Dividends>();
  const [status, setStatus] = useState<string>();
  const [errors, setErrors] = useState<string[]>([]);
  const peerKey = peerKeyFor(asset, prices);
  const peers: PeerSet | undefined = peerKey ? peerCache?.[peerKey] : undefined;
  const industry = isStock && peerCache?.[PEER_KEY_NIFTY500] ? peerCache[PEER_KEY_NIFTY500].peers[asset.symbol!]?.industry : undefined;
  const indFund: FundamentalsSet | undefined = industry ? fundCache?.[`fund:industry:${industry}`] : undefined;

  useEffect(() => {
    let live = true;
    const fail = (e: unknown) => live && setErrors((x) => [...x, (e as Error).message]);
    (async () => {
      setStatus('Loading history…');
      const [s, b] = await Promise.all([
        (asset.type === 'mf' ? fundHistory(asset.schemeCode!) : stockHistory(settings, asset.symbol!)).catch((e) => (fail(e), undefined)),
        stockHistory(settings, NIFTY50).catch((e) => (fail(e), undefined)),
      ]);
      if (!live) return;
      setSeries(s);
      setBench(b);
      if (isStock) {
        setStatus('Loading company data…');
        await Promise.all([
          fetchFundamentals(settings, asset.symbol!).then((f) => live && setFund(f), fail),
          fetchDividends(settings, asset.symbol!).then((d) => live && setDivs(d), fail),
        ]);
      }
      if (peerKey && b) {
        try {
          const set = await ensurePeerSet(peerKey, settings, b, (m) => live && setStatus(m));
          const ind = isStock ? set.peers[asset.symbol!]?.industry : undefined;
          if (ind) await ensureIndustryFundamentals(settings, ind, set, (m) => live && setStatus(m));
        } catch (e) {
          fail(e);
        }
      }
      if (live) setStatus(undefined);
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id]);

  const inst: InstrumentMetrics | undefined = useMemo(() => (series ? instrumentMetrics(series, bench) : undefined), [series, bench]);
  const ret = useMemo(() => holdingReturns(asset, prices, v.invested, v.current, asOf, bench), [asset, prices, v, asOf, bench]);
  const price = v.price ?? divs?.price;

  // Peer groups for price-performance metrics: the whole universe, and (stocks) the same industry.
  const perfGroups = (k: keyof InstrumentMetrics): PeerGroup[] => {
    if (!peers) return [];
    const all = Object.values(peers.peers);
    const nums = (xs: typeof all) => xs.map((p) => p[k]).filter((x): x is number => typeof x === 'number');
    const g: PeerGroup[] = [{ label: peers.label, values: nums(all) }];
    if (industry) g.push({ label: `${industry} stocks`, values: nums(all.filter((p) => p.industry === industry)) });
    return g;
  };
  const fundGroups = (k: keyof Fundamentals): PeerGroup[] =>
    indFund ? [{ label: indFund.label, values: Object.values(indFund.peers).map((p) => p[k]).filter((x): x is number => typeof x === 'number' && Number.isFinite(x)) }] : [];

  // Range over the last 52 weeks: from the exchange for stocks, from NAV history for funds.
  const range = useMemo(() => {
    if (divs?.high52 && divs.low52) return { low: divs.low52, high: divs.high52 };
    if (!series?.length) return undefined;
    const from = daysAgo(365);
    const last = series.filter((p) => p.date >= from).map((p) => p.value);
    return last.length ? { low: Math.min(...last), high: Math.max(...last) } : undefined;
  }, [divs, series]);

  const livePe = price && fund?.epsTtm && fund.epsTtm > 0 ? price / fund.epsTtm : fund?.pe;
  const livePb = price && fund?.equity && fund.shares && fund.equity > 0 ? (price * fund.shares) / fund.equity : fund?.pb;
  const liveCap = price && fund?.shares ? price * fund.shares : fund?.marketCap;
  const divYield = price && divs ? (divs.ttm / price) * 100 : undefined;
  const category = asset.category ?? (asset.schemeCode ? prices.mf[asset.schemeCode]?.category : undefined);

  return (
    <Modal
      title={asset.name}
      onClose={onClose}
      wide
      footer={
        <>
          <span className="small muted" style={{ marginRight: 'auto' }}>
            {isStock ? 'Prices & company data: Yahoo Finance · Industry: Nifty 500 list (NSE)' : 'NAVs: AMFI via mfapi.in · Peers: AMFI scheme list'}
          </span>
          {onEdit && !asset.readOnly && <button onClick={onEdit}>Edit holding</button>}
          <button className="primary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 18 }}>
        <div className="row between" style={{ alignItems: 'flex-start' }}>
          <div className="row small muted" style={{ gap: 6 }}>
            {isStock ? <span className="badge">{asset.symbol}</span> : <span className="badge">Scheme {asset.schemeCode}</span>}
            {industry && <span className="badge accent">{industry}</span>}
            {category && <span className="badge accent">{category.replace(/^.*Scheme\s*-\s*/i, '')}</span>}
            {asset.plan && <span className="badge">{asset.plan === 'direct' ? 'Direct' : 'Regular'}</span>}
            {asset.readOnly && <span className="badge">{asset.ownerName}</span>}
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="num" style={{ fontSize: 22, fontWeight: 650 }}>{price ? money(price, true) : '—'}</div>
            {v.dayChange !== undefined && v.units ? (
              <div className={`small ${v.dayChange >= 0 ? 'pos' : 'neg'}`}>
                Today {v.dayChange >= 0 ? '+' : ''}
                {money(v.dayChange / v.units, true)}/share
              </div>
            ) : v.priceDate ? (
              <div className="small muted">{isStock ? '' : `NAV on ${fmtDate(v.priceDate)}`}</div>
            ) : null}
          </div>
        </div>

        {range && price && (
          <div>
            <div className="row between small muted">
              <span>52-week low {money(range.low, true)}</span>
              <span>{price >= range.high ? 'At 52-week high' : `${pct(((price - range.high) / range.high) * 100)} from high`}</span>
              <span>52-week high {money(range.high, true)}</span>
            </div>
            <div className="range-bar" aria-hidden>
              <span style={{ left: `${Math.min(100, Math.max(0, ((price - range.low) / (range.high - range.low || 1)) * 100))}%` }} />
            </div>
          </div>
        )}

        {status && <div className="notice small">{status}</div>}
        {errors.length > 0 && <div className="notice warn small">{[...new Set(errors)].join(' · ')}</div>}

        <section>
          <h3>Your holding</h3>
          {ret.isNew && (
            <p className="small muted" style={{ margin: '4px 0 0' }}>
              Dated today (imported from a holdings snapshot), so XIRR and the Nifty comparison need your real purchase dates. Use Edit holding to add them.
            </p>
          )}
          <div className="pgrid">
            <PeerStat label={isStock ? 'Shares' : 'Units'} value={v.units} fmt={(x) => units(x)} />
            <PeerStat label="Avg cost" value={v.units ? v.invested / v.units : undefined} fmt={(x) => money(x, true)} />
            <PeerStat label="Invested" value={v.invested} fmt={(x) => money(x, true)} />
            <PeerStat label="Current value" value={v.current} fmt={(x) => money(x, true)} />
            <PeerStat label="Gain" value={v.current - v.invested} fmt={(x) => `${x >= 0 ? '+' : ''}${money(x, true)}`} tone sub={ret.absPct !== undefined ? signedPct(ret.absPct, 2) : undefined} />
            <PeerStat label="Your XIRR" value={ret.isNew ? undefined : ret.xirr} fmt={(x) => signedPct(x, 2)} tone help="Annualised return from your actual purchase and sale dates." />
            <PeerStat label="Your CAGR" value={ret.isNew ? undefined : ret.cagr} fmt={(x) => signedPct(x, 2)} tone help={ret.firstDate ? `Growth rate from invested to current value since ${fmtDate(ret.firstDate)}.` : undefined} />
            <PeerStat
              label="vs Nifty 50"
              value={!ret.isNew && ret.xirr !== undefined && ret.benchXirr !== undefined ? ret.xirr - ret.benchXirr : undefined}
              fmt={pts}
              tone
              help={ret.benchXirr !== undefined ? `Your XIRR minus ${signedPct(ret.benchXirr, 2)}: what the same cash flows would have earned in the Nifty 50.` : 'Your XIRR minus what the same cash flows would have earned in the Nifty 50.'}
            />
          </div>
        </section>

        <section>
          <div className="row between">
            <h3>{isStock ? 'Price performance' : 'Fund performance'}</h3>
            <span className="small muted">Hover for percentile among {peers ? peers.label : 'peers'}{industry ? ` and ${industry}` : ''}</span>
          </div>
          {inst?.jump && (
            <div className="notice warn small" style={{ marginTop: 6 }}>
              ⚠ The price history falls {Math.abs(inst.jump.pct).toFixed(0)}% in one step on {fmtDate(inst.jump.date)}, usually a demerger or corporate action the data doesn’t adjust for. Returns and max fall around that date look worse than they really were.
            </div>
          )}
          <div className="pgrid">
            <PeerStat label="1Y return" value={inst?.r1y} fmt={pctS} tone groups={perfGroups('r1y')} />
            <PeerStat label="3Y CAGR" value={inst?.r3y} fmt={pctS} tone groups={perfGroups('r3y')} />
            <PeerStat label="5Y CAGR" value={inst?.r5y} fmt={pctS} tone groups={perfGroups('r5y')} />
            <PeerStat label="vs Nifty 3Y" value={inst?.alpha3y} fmt={pts} tone groups={perfGroups('alpha3y')} help="3-year CAGR minus Nifty 50’s 3-year CAGR." />
            <PeerStat label="Volatility" value={inst?.vol3y} fmt={(x) => pct(x)} higherIsBetter={false} groups={perfGroups('vol3y')} help="How much the price swings (3 years, annualised). Lower is steadier." />
            <PeerStat label="Max fall" value={inst?.maxDd3y} fmt={(x) => pct(x)} groups={perfGroups('maxDd3y')} help="Biggest fall from a peak in the last 3 years. Closer to 0 is better." />
            <PeerStat label="Beta" value={inst?.beta3y} fmt={x2} higherIsBetter={false} groups={perfGroups('beta3y')} help="How much it moves with the Nifty 50 (1.0 = in step; below 1 = less sensitive)." />
          </div>
        </section>

        {isStock && (
          <section>
            <div className="row between">
              <h3>Valuation & fundamentals</h3>
              <span className="small muted">
                {indFund ? `Hover to compare with ${Object.keys(indFund.peers).length} ${industry} companies` : industry ? '' : 'Not in the Nifty 500, so no industry comparison'}
                {fund?.asOf ? ` · Financials to ${fmtDate(fund.asOf)}` : ''}
              </span>
            </div>
            <div className="pgrid">
              <PeerStat label="Market cap" value={liveCap} fmt={crore} higherIsBetter={null} groups={fundGroups('marketCap')} />
              <PeerStat label="P/E (TTM)" value={livePe} fmt={(x) => x.toFixed(1)} higherIsBetter={false} groups={fundGroups('pe')} help="Price ÷ earnings per share over the last 12 months. Lower is cheaper relative to profits." />
              <PeerStat label="Forward P/E" value={fund?.forwardPe} fmt={(x) => x.toFixed(1)} higherIsBetter={false} groups={fundGroups('forwardPe')} help="Price ÷ analysts’ expected earnings for the next year." />
              <PeerStat label="P/B" value={livePb} fmt={(x) => x.toFixed(2)} higherIsBetter={false} groups={fundGroups('pb')} help="Price ÷ book value (net assets) per share." />
              <PeerStat label="PEG" value={fund?.peg} fmt={x2} higherIsBetter={false} groups={fundGroups('peg')} help="P/E ÷ expected earnings growth. Around 1 is often seen as fair." />
              <PeerStat label="EPS (TTM)" value={fund?.epsTtm} fmt={(x) => money(x, true)} help="Earnings per share over the last 12 months." />
              <PeerStat label="ROE" value={fund?.roe} fmt={(x) => pct(x)} groups={fundGroups('roe')} help="Net profit ÷ shareholders’ equity (last financial year). Higher means more profit per rupee of equity." />
              <PeerStat label="Debt / Equity" value={fund?.debtToEquity} fmt={x2} higherIsBetter={false} groups={fundGroups('debtToEquity')} help="Total debt ÷ shareholders’ equity. Lower is less leveraged. (Banks and NBFCs naturally run high.)" />
              <PeerStat label="Net margin" value={fund?.netMargin} fmt={(x) => pct(x)} groups={fundGroups('netMargin')} help="Net profit ÷ revenue (last financial year)." />
              <PeerStat label="Dividend yield" value={divYield} fmt={(x) => pct(x, 2)} help="Dividends paid in the last 12 months ÷ current price." />
              <PeerStat
                label="Last dividend"
                value={divs?.last?.amount}
                fmt={(x) => `${money(x, true)}/share`}
                sub={divs?.last ? `Ex-date ${fmtDate(divs.last.date)}` : divs ? 'None in 5 years' : undefined}
                help={divs?.history.length ? `Last few: ${divs.history.slice(-4).reverse().map((d) => `${money(d.amount, true)} (${fmtDate(d.date)})`).join(', ')}` : undefined}
              />
              <PeerStat
                label="Dividends (12 months)"
                value={divs?.ttm}
                fmt={(x) => `${money(x, true)}/share`}
                sub={divs && v.units ? `≈ ${money(divs.ttm * v.units, true)} on your shares` : undefined}
              />
            </div>
          </section>
        )}

        {!isStock && (
          <section>
            <h3>Fund details</h3>
            <div className="pgrid">
              <PeerStat label="NAV" value={price} fmt={(x) => money(x, true)} sub={v.priceDate ? fmtDate(v.priceDate) : undefined} />
              <PeerStat label="Category" value={undefined} fmt={String} sub={category ?? '—'} />
              {asset.folio && <PeerStat label="Folio" value={undefined} fmt={String} sub={asset.folio} />}
              {asset.isin && <PeerStat label="ISIN" value={undefined} fmt={String} sub={asset.isin} />}
            </div>
          </section>
        )}

        <p className="small muted" style={{ margin: 0 }}>
          Percentiles compare against market peers and describe the past, not the future. This is information, not investment advice.
        </p>
      </div>
    </Modal>
  );
}
