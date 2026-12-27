import { Link } from 'react-router-dom';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { usePortfolio } from '../hooks';
import { useStore } from '../store';
import { ASSET_CLASSES, CLASS_LABEL, TYPE_LABEL, type AssetType } from '../types';
import { date, money, moneyShort, pct, signedPct } from '../lib/format';
import { CLASS_COLOR, Gain, Stat } from '../components/ui';
import { daysBetween } from '../lib/finance';

export function Dashboard() {
  const p = usePortfolio();
  const vault = useStore((s) => s.vault!);
  const { summary: s } = p;
  const gain = s.current - s.invested;

  if (!p.owned.length)
    return (
      <div className="card empty stack" style={{ alignItems: 'center' }}>
        <h1 style={{ color: 'var(--text)' }}>Let’s add your first investment</h1>
        <p>Add holdings by hand, or import your mutual fund statement (CAS) and broker holdings in one go.</p>
        <div className="row" style={{ justifyContent: 'center' }}>
          <Link to="/holdings?add=1" className="btn primary">
            Add holding
          </Link>
          <Link to="/import" className="btn">
            Import statements
          </Link>
        </div>
      </div>
    );

  const types = (Object.entries(s.byType) as [AssetType, number][]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const upcoming = s.rows
    .filter(({ asset }) => asset.maturityDate && daysBetween(p.asOf, asset.maturityDate) >= 0 && daysBetween(p.asOf, asset.maturityDate) <= 180)
    .sort((a, b) => a.asset.maturityDate!.localeCompare(b.asset.maturityDate!))
    .slice(0, 5);

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="card hero">
        <Stat
          big
          label={p.family ? 'Family net worth' : 'Net worth'}
          value={money(s.current, true)}
          sub={s.dayChange !== 0 && <>Today <Gain value={s.dayChange} showPct={false} /> (stocks)</>}
        />
        <Stat label="Invested" value={money(s.invested, true)} />
        <Stat label="Total gain" value={money(gain, true)} tone={gain} sub={s.invested ? signedPct((gain / s.invested) * 100) : undefined} />
        <Stat
          label="XIRR (market-linked)"
          value={s.xirr !== undefined ? pct(s.xirr) : '—'}
          help="Annualised return on market-linked holdings, from your transaction dates"
        />
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <h2>Asset allocation</h2>
            <Link to="/settings" className="small">
              Edit targets
            </Link>
          </div>
          <AllocationBar label="Actual" values={s.byClass} total={s.current} />
          <div style={{ height: 8 }} />
          <AllocationBar label="Target" values={vault.profile.targetAllocation} total={100} />
          <table style={{ marginTop: 12 }}>
            <thead>
              <tr>
                <th>Class</th>
                <th className="r">Value</th>
                <th className="r">Actual</th>
                <th className="r">Target</th>
              </tr>
            </thead>
            <tbody>
              {ASSET_CLASSES.map((c) => {
                const share = s.current ? (s.byClass[c] / s.current) * 100 : 0;
                return (
                  <tr key={c}>
                    <td>
                      <span className="row" style={{ gap: 8 }}>
                        <span className="dot" style={{ background: CLASS_COLOR[c] }} />
                        {CLASS_LABEL[c]}
                      </span>
                    </td>
                    <td className="r">{moneyShort(s.byClass[c])}</td>
                    <td className="r">{pct(share)}</td>
                    <td className="r muted">{pct(vault.profile.targetAllocation[c], 0)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>By investment type</h2>
            <Link to="/holdings" className="small">
              All holdings
            </Link>
          </div>
          {types.map(([t, v]) => (
            <div key={t} className="list-item">
              <div className="grow">
                <div>{TYPE_LABEL[t]}</div>
                <div className="bar" style={{ marginTop: 6 }}>
                  <span style={{ width: `${(v / s.current) * 100}%`, background: 'var(--accent)', borderRadius: 4 }} />
                </div>
              </div>
              <div className="num" style={{ textAlign: 'right', minWidth: 90 }}>
                <div>{moneyShort(v)}</div>
                <div className="small muted">{pct((v / s.current) * 100)}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {p.family && (
        <div className="card">
          <div className="card-head">
            <h2>By family member</h2>
          </div>
          {p.perPerson.map(({ person, summary }) => (
            <div key={person.id} className="list-item">
              <div className="grow">
                <div>{person.name}</div>
                <div className="bar" style={{ marginTop: 6 }}>
                  <span style={{ width: `${s.current ? (summary.current / s.current) * 100 : 0}%`, background: 'var(--accent)', borderRadius: 4 }} />
                </div>
              </div>
              <div className="num" style={{ textAlign: 'right', minWidth: 110 }}>
                <div>{moneyShort(summary.current)}</div>
                <div className="small">
                  <Gain value={summary.current - summary.invested} base={summary.invested} showPct={false} />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {!p.family && (vault.history?.length ?? 0) > 1 && <HistoryChart data={vault.history!} />}

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <h2>Top insights</h2>
            <Link to="/insights" className="small">
              See all {p.insights.length}
            </Link>
          </div>
          {p.insights.slice(0, 4).map((i) => (
            <div key={i.id} className="insight">
              <span className={`sev ${i.severity}`} />
              <strong>{i.title}</strong>
              <span className="small muted">{i.detail}</span>
            </div>
          ))}
          {!p.insights.length && <p className="muted">Nothing to flag right now.</p>}
        </div>
        <div className="card">
          <div className="card-head">
            <h2>Maturing in 6 months</h2>
          </div>
          {upcoming.map(({ asset, v }) => (
            <div key={asset.id} className="list-item">
              <div className="grow">
                <div className="ellipsis">{asset.name}</div>
                <div className="small muted">{date(asset.maturityDate)}</div>
              </div>
              <div className="num">{moneyShort(v.current)}</div>
            </div>
          ))}
          {!upcoming.length && <p className="muted">No FDs, RDs or bonds maturing soon.</p>}
        </div>
      </div>
    </div>
  );
}

function AllocationBar({ label, values, total }: { label: string; values: Record<string, number>; total: number }) {
  return (
    <div className="row" style={{ flexWrap: 'nowrap' }}>
      <span className="small muted" style={{ width: 52 }}>
        {label}
      </span>
      <div className="bar" style={{ flex: 1, height: 14, gap: 2, background: 'transparent' }}>
        {ASSET_CLASSES.filter((c) => values[c] > 0).map((c) => (
          <span
            key={c}
            title={`${CLASS_LABEL[c]}: ${pct((values[c] / total) * 100)}`}
            style={{ width: `${(values[c] / total) * 100}%`, background: CLASS_COLOR[c], borderRadius: 4 }}
          />
        ))}
      </div>
    </div>
  );
}

function HistoryChart({ data }: { data: { date: string; value: number; invested: number }[] }) {
  return (
    <div className="card">
      <div className="card-head">
        <h2>Net worth over time</h2>
        <span className="small muted">Recorded each day you open the app</span>
      </div>
      <div style={{ height: 220 }}>
        <ResponsiveContainer>
          <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis dataKey="date" tickFormatter={(d) => date(d).replace(/ \d{4}$/, '')} stroke="var(--muted)" fontSize={12} tickLine={false} axisLine={false} minTickGap={40} />
            <YAxis tickFormatter={(v) => moneyShort(v)} stroke="var(--muted)" fontSize={12} tickLine={false} axisLine={false} width={70} />
            <Tooltip
              formatter={(v: number, k: string) => [money(v), k === 'value' ? 'Value' : 'Invested']}
              labelFormatter={(d) => date(d)}
              contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' }}
            />
            <Area type="monotone" dataKey="invested" stroke="var(--muted)" strokeWidth={2} strokeDasharray="4 4" fill="none" />
            <Area type="monotone" dataKey="value" stroke="var(--c-equity)" strokeWidth={2} fill="var(--c-equity)" fillOpacity={0.12} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="row small muted" style={{ marginTop: 8 }}>
        <span className="row" style={{ gap: 6 }}>
          <span className="dot" style={{ background: 'var(--c-equity)' }} /> Value
        </span>
        <span className="row" style={{ gap: 6 }}>
          <span className="dot" style={{ background: 'var(--muted)' }} /> Invested
        </span>
      </div>
    </div>
  );
}
