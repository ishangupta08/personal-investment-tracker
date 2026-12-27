import { useEffect, useMemo, useState } from 'react';
import { usePortfolio, type OwnedAsset } from '../hooks';
import { useStore } from '../store';
import { benchmarkXirr, holdingCagr, type Point } from '../lib/metrics';
import { NIFTY50, stockHistory } from '../lib/history';
import { effectiveTxns, holdingReturns, isRecent } from '../lib/holdingStats';
import { txnXirr } from '../lib/finance';
import { money, signedPct, date as fmtDate } from '../lib/format';
import { HoldingDetail, hasDetail } from '../components/HoldingDetail';
import { Stat } from '../components/ui';

/** Your returns at a glance. Click a fund or stock for its full analysis and peer percentiles. */
export function Performance() {
  const p = usePortfolio();
  const settings = useStore((s) => s.vault!.settings);
  const [bench, setBench] = useState<Point[]>();
  const [benchErr, setBenchErr] = useState<string>();
  const [detail, setDetail] = useState<OwnedAsset>();

  useEffect(() => {
    stockHistory(settings, NIFTY50).then(setBench, (e) => setBenchErr((e as Error).message));
  }, [settings]);

  const rows = useMemo(
    () =>
      p.summary.rows
        .filter(({ asset }) => asset.txns?.length)
        .map(({ asset, v }) => ({ asset: asset as OwnedAsset, v, r: holdingReturns(asset, p.prices, v.invested, v.current, p.asOf, bench) })),
    [p.summary.rows, p.prices, p.asOf, bench],
  );

  // The whole portfolio as one holding: every transaction together, valued at today's total.
  const portfolio = useMemo(() => {
    const txns = rows.flatMap(({ asset }) => effectiveTxns(asset, p.prices));
    const invested = rows.reduce((s, { v }) => s + v.invested, 0);
    const current = rows.reduce((s, { v }) => s + v.current, 0);
    const first = txns.map((t) => t.date).sort()[0];
    const annualised = !!first && !isRecent(first, p.asOf);
    return {
      invested,
      current,
      first,
      abs: invested ? ((current - invested) / invested) * 100 : undefined,
      xirr: annualised ? txnXirr(txns, current, p.asOf) : undefined,
      cagr: annualised ? holdingCagr(invested, current, first, p.asOf) : undefined,
      benchXirr: annualised && bench?.length ? benchmarkXirr(txns, bench, p.asOf) : undefined,
    };
  }, [rows, p.prices, p.asOf, bench]);

  if (!rows.length)
    return (
      <>
        <div className="page-head">
          <h1>Performance</h1>
        </div>
        <div className="card empty">Add funds, stocks or other holdings with transactions to see performance.</div>
      </>
    );

  const allNew = rows.every((x) => x.r.isNew);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Performance</h1>
          <div className="muted small">Click a fund or stock for its track record, fundamentals and how it ranks among peers.</div>
        </div>
      </div>
      {benchErr && <div className="notice warn small" style={{ marginBottom: 12 }}>Nifty 50 history unavailable ({benchErr}), so benchmark comparisons are skipped.</div>}
      {allNew && (
        <div className="notice warn small" style={{ marginBottom: 12 }}>
          Your holdings are dated today (imported from a holdings screenshot or CSV), so XIRR, CAGR and the Nifty comparison can’t be worked out yet. Add your real purchase dates on each holding, or import a CAS / broker tradebook.
        </div>
      )}

      <div className="card hero" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        <Stat label="Invested" value={money(portfolio.invested, true)} />
        <Stat label="Current" value={money(portfolio.current, true)} />
        <Stat label="Absolute return" value={portfolio.abs !== undefined ? signedPct(portfolio.abs, 2) : '—'} tone={portfolio.abs} />
        <Stat label="XIRR" value={portfolio.xirr !== undefined ? signedPct(portfolio.xirr, 2) : '—'} tone={portfolio.xirr} help="Annualised return that accounts for when each rupee went in." />
        <Stat
          label="CAGR"
          value={portfolio.cagr !== undefined ? signedPct(portfolio.cagr, 2) : '—'}
          tone={portfolio.cagr}
          help={`Growth rate from total invested to current value since your first investment${portfolio.first ? ` (${fmtDate(portfolio.first)})` : ''}. Treats all money as invested on day one, so it understates SIP returns; XIRR is the better measure.`}
        />
        <Stat
          label="Same money in Nifty 50"
          value={portfolio.benchXirr !== undefined ? signedPct(portfolio.benchXirr, 2) : '—'}
          sub={portfolio.xirr !== undefined && portfolio.benchXirr !== undefined ? `You ${portfolio.xirr >= portfolio.benchXirr ? 'beat' : 'trail'} it by ${Math.abs(portfolio.xirr - portfolio.benchXirr).toFixed(2)} pts` : undefined}
          help="XIRR if every purchase and sale had gone into the Nifty 50 on the same dates instead."
        />
      </div>

      <div className="card">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Holding</th>
                <th className="r hide-sm">Invested</th>
                <th className="r">Current</th>
                <th className="r">Abs. return</th>
                <th className="r" title="Your annualised return, from your transaction dates">XIRR</th>
                <th className="r hide-sm" title="Your XIRR minus the XIRR of the same cash flows in Nifty 50">vs Nifty</th>
                <th className="r hide-sm" title="Growth rate since your first purchase">CAGR</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map(({ asset, v, r }) => {
                const openable = hasDetail(asset);
                return (
                  <tr
                    key={asset.ownerId + asset.id}
                    className={openable ? 'click' : ''}
                    tabIndex={openable ? 0 : undefined}
                    onClick={() => openable && setDetail(asset)}
                    onKeyDown={(e) => openable && e.key === 'Enter' && setDetail(asset)}
                  >
                    <td style={{ maxWidth: 'min(320px, 45vw)' }}>
                      <div className="ellipsis">{asset.name}</div>
                      <div className="small muted">
                        {p.family && `${asset.ownerName} · `}
                        {r.firstDate ? `since ${fmtDate(r.firstDate)}` : ''}
                      </div>
                    </td>
                    <td className="r hide-sm">{money(v.invested, true)}</td>
                    <td className="r">{money(v.current, true)}</td>
                    <td className="r">{r.absPct !== undefined ? <span className={r.absPct >= 0 ? 'pos' : 'neg'}>{signedPct(r.absPct, 2)}</span> : '—'}</td>
                    {r.isNew ? (
                      <td className="r small muted" colSpan={3} title="Bought less than a month ago, or imported with today’s date. Add real purchase dates for XIRR.">
                        Needs buy dates
                      </td>
                    ) : (
                      <>
                        <td className="r">{r.xirr !== undefined ? <span className={r.xirr >= 0 ? 'pos' : 'neg'}>{signedPct(r.xirr, 2)}</span> : '—'}</td>
                        <td className="r hide-sm">
                          {r.xirr !== undefined && r.benchXirr !== undefined ? (
                            <span className={r.xirr >= r.benchXirr ? 'pos' : 'neg'} title={`Same cash flows in Nifty 50: ${signedPct(r.benchXirr, 2)}`}>
                              {r.xirr - r.benchXirr >= 0 ? '+' : ''}
                              {(r.xirr - r.benchXirr).toFixed(1)} pts
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="r hide-sm">{r.cagr !== undefined ? signedPct(r.cagr, 2) : '—'}</td>
                      </>
                    )}
                    <td className="r chev" aria-hidden>
                      {openable ? '›' : ''}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {detail && <HoldingDetail asset={detail} prices={p.prices} onClose={() => setDetail(undefined)} />}
    </>
  );
}
