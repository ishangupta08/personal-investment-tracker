import { Link } from 'react-router-dom';
import { usePortfolio } from '../hooks';
import { moneyShort, pct } from '../lib/format';

export function Overlap() {
  const { overlap: o, family } = usePortfolio();
  const top = o.exposures.slice(0, 25);
  const max = top[0]?.total ?? 1;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Overlap</h1>
          <div className="muted small">What you really own once fund portfolios are opened up{family ? ', across the family' : ''}.</div>
        </div>
      </div>

      {o.missingHoldings.length > 0 && (
        <div className="notice warn" style={{ marginBottom: 16 }}>
          {o.missingHoldings.length} fund(s) have no portfolio data yet, so their stocks are not counted:{' '}
          {o.missingHoldings
            .slice(0, 4)
            .map((m) => m.name)
            .join(', ')}
          {o.missingHoldings.length > 4 ? '…' : ''}. <Link to="/import">Load fund portfolios</Link>.
        </div>
      )}

      {family && (o.sharedAcrossMembers.length > 0 || o.sameFundAcrossMembers.length > 0) && (
        <div className="card">
          <div className="card-head">
            <h2>Shared across family members</h2>
          </div>
          {o.sameFundAcrossMembers.map((f) => (
            <div key={f.schemeCode} className="list-item">
              <div className="grow">
                <div className="ellipsis">{f.name}</div>
                <div className="small muted">Same fund held by {f.people.join(' and ')}</div>
              </div>
              <span className="badge medium">Same fund</span>
            </div>
          ))}
          {o.sharedAcrossMembers.slice(0, 15).map((e) => {
            const byPerson = new Map<string, number>();
            for (const s of e.sources) byPerson.set(s.personName, (byPerson.get(s.personName) ?? 0) + s.value);
            return (
              <div key={e.key} className="list-item">
                <div className="grow">
                  <div>{e.name}</div>
                  <div className="small muted">
                    {[...byPerson].map(([n, v]) => `${n} ${moneyShort(v)}`).join(' · ')}
                  </div>
                </div>
                <div className="num">{moneyShort(e.total)}</div>
              </div>
            );
          })}
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <h2>Top company exposure</h2>
          <div className="row small muted">
            <span className="row" style={{ gap: 6 }}>
              <span className="dot" style={{ background: 'var(--c-equity)' }} /> Direct
            </span>
            <span className="row" style={{ gap: 6 }}>
              <span className="dot" style={{ background: 'var(--c-real_estate)' }} /> Through funds
            </span>
          </div>
        </div>
        {!top.length && <p className="muted">Add stocks or funds (with portfolio data) to see exposure.</p>}
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Company</th>
                <th style={{ width: '35%' }} />
                <th className="r">Value</th>
                <th className="r">% of equity</th>
                <th className="r">Sources</th>
              </tr>
            </thead>
            <tbody>
              {top.map((e) => (
                <tr key={e.key}>
                  <td>{e.name}</td>
                  <td>
                    <div className="bar" style={{ gap: 2, background: 'transparent' }} title={`Direct ${moneyShort(e.direct)} · Funds ${moneyShort(e.viaFunds)}`}>
                      {e.direct > 0 && <span style={{ width: `${(e.direct / max) * 100}%`, background: 'var(--c-equity)', borderRadius: 4 }} />}
                      {e.viaFunds > 0 && <span style={{ width: `${(e.viaFunds / max) * 100}%`, background: 'var(--c-real_estate)', borderRadius: 4 }} />}
                    </div>
                  </td>
                  <td className="r">{moneyShort(e.total)}</td>
                  <td className="r">{o.equityTotal ? pct((e.total / o.equityTotal) * 100) : '—'}</td>
                  <td className="r small muted" title={e.sources.map((s) => `${s.personName}: ${s.label} ${moneyShort(s.value)}`).join('\n')}>
                    {e.sources.length}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Fund-to-fund overlap</h2>
          <span className="small muted">Share of portfolio the two funds have in common</span>
        </div>
        {!o.fundPairs.length && <p className="muted">Needs at least two funds with portfolio data.</p>}
        {o.fundPairs.slice(0, 20).map((p) => (
          <div key={p.a.schemeCode + p.b.schemeCode} className="list-item">
            <div className="grow">
              <div className="ellipsis">
                {p.a.name} <span className="muted">&</span> {p.b.name}
              </div>
              <div className="small muted ellipsis">
                {family && `${p.a.personName} / ${p.b.personName} · `}
                {p.commonCount} common stocks{p.topCommon.length ? `: ${p.topCommon.slice(0, 3).join(', ')}` : ''}
              </div>
            </div>
            <span className={`badge ${p.overlapPct >= 60 ? 'high' : p.overlapPct >= 40 ? 'medium' : ''}`}>{pct(p.overlapPct, 0)}</span>
          </div>
        ))}
      </div>
    </>
  );
}
