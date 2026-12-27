import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { usePortfolio, type OwnedAsset } from '../hooks';
import { TYPE_LABEL, type AssetType } from '../types';
import { date, money, moneyShort, pct, units } from '../lib/format';
import { Gain, Icon } from '../components/ui';
import { AssetEditor, TypePicker } from './AssetEditor';
import { HoldingDetail, hasDetail } from '../components/HoldingDetail';

const ORDER: AssetType[] = ['mf', 'stock', 'gold', 'epf', 'ppf', 'nps', 'fd', 'rd', 'bond', 'bank', 'real_estate', 'other'];

export function Holdings() {
  const p = usePortfolio();
  const [params, setParams] = useSearchParams();
  const [picking, setPicking] = useState(params.get('add') === '1');
  const [editing, setEditing] = useState<{ asset?: OwnedAsset; type?: AssetType }>();
  const [detail, setDetail] = useState<OwnedAsset>();
  // Funds and stocks open the detail pop-up (with an Edit button); other holdings go straight to the editor.
  const open = (a: OwnedAsset) => (hasDetail(a) ? setDetail(a) : setEditing({ asset: a }));
  const [filter, setFilter] = useState('');

  const rows = p.summary.rows.filter(({ asset }) => !filter || asset.name.toLowerCase().includes(filter.toLowerCase()));
  const groups = ORDER.map((t) => ({ t, rows: rows.filter((r) => r.asset.type === t) })).filter((g) => g.rows.length);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Holdings</h1>
          <div className="muted small">
            {p.owned.length} holdings · {money(p.summary.current)}
          </div>
        </div>
        <div className="row">
          <input placeholder="Search" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 180 }} />
          <Link to="/import" className="btn">
            <Icon name="upload" /> Import
          </Link>
          <button className="primary" onClick={() => setPicking(true)}>
            <Icon name="plus" /> Add
          </button>
        </div>
      </div>

      {!groups.length && <div className="card empty">No holdings yet. Add one or import a statement.</div>}

      {groups.map((g) => {
        const total = g.rows.reduce((t, r) => t + r.v.current, 0);
        const inv = g.rows.reduce((t, r) => t + r.v.invested, 0);
        const market = ['mf', 'stock', 'gold', 'bond'].includes(g.t);
        return (
          <div className="card" key={g.t}>
            <div className="card-head">
              <h2>{TYPE_LABEL[g.t]}</h2>
              <div className="num">
                {money(total, true)} <span className="small">{<Gain value={total - inv} base={inv} showPct={!!inv} precise />}</span>
              </div>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    {market && <th className="r hide-sm">Units</th>}
                    {market && <th className="r hide-sm">Avg cost</th>}
                    {market && <th className="r hide-sm">Price</th>}
                    <th className="r hide-sm">Invested</th>
                    <th className="r">Current</th>
                    <th className="r">Gain</th>
                    <th className="r hide-sm">{market ? 'XIRR' : 'Rate'}</th>
                  </tr>
                </thead>
                <tbody>
                  {g.rows.map(({ asset, v }) => {
                    const a = asset as OwnedAsset;
                    return (
                      <tr
                        key={a.ownerId + a.id}
                        className="click"
                        tabIndex={0}
                        onClick={() => open(a)}
                        onKeyDown={(e) => e.key === 'Enter' && open(a)}
                        title={market ? 'Open details' : 'Edit'}
                      >
                        <td style={{ maxWidth: 'min(340px, 50vw)' }}>
                          <div className="ellipsis">{a.name}</div>
                          <div className="row small muted" style={{ gap: 6 }}>
                            {p.family && <span className="badge accent">{a.ownerName}</span>}
                            {a.sip?.active && <span className="badge">SIP {moneyShort(a.sip.amount)}/mo</span>}
                            {a.plan === 'regular' && <span className="badge medium">Regular</span>}
                            {a.maturityDate && <span>Matures {date(a.maturityDate)}</span>}
                            {a.institution && <span>{a.institution}</span>}
                            {v.stale && market && <span className="badge medium">No live price</span>}
                            {!!v.actionsApplied && <span className="badge">Split/bonus adjusted</span>}                          </div>
                        </td>
                        {market && <td className="r hide-sm">{units(v.units)}</td>}
                        {market && <td className="r hide-sm">{v.units ? money(v.invested / v.units, true) : '—'}</td>}
                        {market && <td className="r hide-sm">{v.price ? money(v.price, true) : '—'}</td>}
                        <td className="r hide-sm">{money(v.invested, true)}</td>
                        <td className="r">{money(v.current, true)}</td>
                        <td className="r">
                          <Gain value={v.current - v.invested} showPct={false} precise />
                          <div className="small muted">{v.invested ? pct(((v.current - v.invested) / v.invested) * 100) : ''}</div>
                        </td>
                        <td className="r hide-sm">{v.xirr !== undefined ? pct(v.xirr) : a.rate ? pct(a.rate, 2) : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}

      {picking && (
        <TypePicker
          onClose={() => {
            setPicking(false);
            if (params.has('add')) setParams({});
          }}
          onPick={(t) => {
            setPicking(false);
            setEditing({ type: t });
          }}
        />
      )}
      {detail && (
        <HoldingDetail
          asset={detail}
          prices={p.prices}
          onClose={() => setDetail(undefined)}
          onEdit={() => {
            setEditing({ asset: detail });
            setDetail(undefined);
          }}
        />
      )}
      {editing && <AssetEditor initial={editing.asset} type={editing.type} readOnly={editing.asset?.readOnly} onClose={() => setEditing(undefined)} />}
    </>
  );
}
