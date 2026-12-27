import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../store';
import type { Asset } from '../types';
import { CasPasswordError, matchScheme, parseCasPdf, type CasScheme } from '../lib/import/cas';
import { parseBrokerCsv, parseHoldingsCsv, type BrokerRow } from '../lib/import/csv';
import type { MfSearchResult } from '../lib/prices';
import { FundPicker, SmartImport } from './SmartImport';import { Field } from '../components/ui';
import { money, today, uid, units } from '../lib/format';
import { usePriceRefresh } from '../hooks';

export function Import() {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Import</h1>
          <div className="muted small">Files are read on this device only. Nothing is uploaded.</div>
        </div>
      </div>
      <SmartImport />
      <CasImport />
      <BrokerImport />
      <HoldingsImport />
    </>
  );
}

interface CasRow {
  s: CasScheme;
  candidates: MfSearchResult[];
  code?: string;
  include: boolean;
}

function CasImport() {
  const vault = useStore((s) => s.vault!);
  const update = useStore((s) => s.update);
  const refresh = usePriceRefresh();
  const nav = useNavigate();
  const [file, setFile] = useState<File>();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [rows, setRows] = useState<CasRow[]>();

  const parse = async () => {
    if (!file) return;
    setBusy(true);
    setErr(undefined);
    try {
      const schemes = await parseCasPdf(await file.arrayBuffer(), password || undefined);
      if (!schemes.length) throw new Error('No mutual fund schemes found. Use the “Detailed” CAS from CAMS or KFintech (not the summary, and not the NSDL/CDSL demat CAS).');
      const matched = await Promise.all(
        schemes.map(async (s) => {
          const m = await matchScheme(s.name);
          return { s, candidates: m.candidates, code: m.best ? String(m.best.schemeCode) : undefined, include: true };
        }),
      );
      setRows(matched);
    } catch (e) {
      setErr(e instanceof CasPasswordError ? `${e.message}. The CAS password is the one you chose when requesting the statement.` : String((e as Error).message ?? e));
    }
    setBusy(false);
  };

  const commit = () => {
    if (!rows) return;
    const now = new Date().toISOString();
    update((v) => {
      for (const r of rows.filter((x) => x.include && x.code)) {
        const name = r.candidates.find((c) => String(c.schemeCode) === r.code)?.schemeName ?? r.s.name;
        // Re-importing the same folio replaces its transactions instead of duplicating them.
        const existing = v.assets.find((a) => a.type === 'mf' && a.schemeCode === r.code && (a.folio ?? '') === (r.s.folio ?? ''));
        if (existing) {
          existing.txns = r.s.txns;
          existing.isin ??= r.s.isin;
          existing.updatedAt = now;
        } else {
          const asset: Asset = {
            id: uid(),
            type: 'mf',
            name,
            schemeCode: r.code,
            isin: r.s.isin,
            folio: r.s.folio,
            plan: r.s.plan ?? (/direct/i.test(name) ? 'direct' : /regular/i.test(name) ? 'regular' : undefined),
            txns: r.s.txns,
            createdAt: now,
            updatedAt: now,
          };
          v.assets.push(asset);
        }
      }
    });
    void refresh();
    nav('/holdings');
  };

  return (
    <div className="card stack">
      <div>
        <h2>Mutual funds: CAS statement (PDF)</h2>
        <p className="small muted" style={{ margin: '4px 0 0' }}>
          Request a <strong>Detailed</strong> Consolidated Account Statement from{' '}
          <a href="https://www.camsonline.com/Investors/Statements/Consolidated-Account-Statement" target="_blank" rel="noreferrer">
            CAMS
          </a>{' '}
          or{' '}
          <a href="https://mfs.kfintech.com/investor/General/ConsolidatedAccountStatement" target="_blank" rel="noreferrer">
            KFintech
          </a>{' '}
          for the period since your first investment. It covers all fund houses and every SIP instalment.
        </p>
      </div>
      <div className="form-grid">
        <Field label="CAS PDF">
          <input type="file" accept="application/pdf" onChange={(e) => setFile(e.target.files?.[0])} />
        </Field>
        <Field label="PDF password">
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
        </Field>
      </div>
      <div className="row">
        <button className="primary" disabled={!file || busy} onClick={() => void parse()}>
          {busy ? 'Reading statement…' : 'Read statement'}
        </button>
      </div>
      {err && <div className="notice err">{err}</div>}
      {rows && (
        <>
          <div className="notice small">
            Found {rows.length} schemes. Check each one is matched to the right fund (Direct/Regular and Growth/IDCW matter for the NAV), then import.
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th />
                  <th>In statement</th>
                  <th>Matched fund</th>
                  <th className="r">Txns</th>
                  <th className="r">Units</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td>
                      <input
                        type="checkbox"
                        checked={r.include}
                        onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, include: e.target.checked } : x)))}
                      />
                    </td>
                    <td style={{ maxWidth: 260 }}>
                      <div className="small">{r.s.name}</div>
                      <div className="small muted">
                        Folio {r.s.folio} · {r.s.isin}
                      </div>
                    </td>
                    <td style={{ minWidth: 240 }}>
                      <FundPicker
                        value={r.code}
                        candidates={r.candidates}
                        onChange={(code, cands) => setRows(rows.map((x, j) => (j === i ? { ...x, code, candidates: cands ?? x.candidates } : x)))}
                      />
                    </td>
                    <td className="r">{r.s.txns.length}</td>
                    <td className="r">
                      {units(r.s.txns.reduce((t, x) => t + (x.kind === 'buy' ? x.units : -x.units), 0))}
                      {r.s.closingUnits !== undefined && <div className="small muted">CAS: {units(r.s.closingUnits)}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row">
            <button className="primary" onClick={commit} disabled={!rows.some((r) => r.include && r.code)}>
              Import {rows.filter((r) => r.include && r.code).length} funds
            </button>
            <span className="small muted">Existing funds with the same folio are updated, not duplicated. You have {vault.assets.filter((a) => a.type === 'mf').length} funds now.</span>
          </div>
        </>
      )}
    </div>
  );
}


function BrokerImport() {
  const update = useStore((s) => s.update);
  const refresh = usePriceRefresh();
  const nav = useNavigate();
  const [rows, setRows] = useState<BrokerRow[]>();
  const [exchange, setExchange] = useState<'NS' | 'BO'>('NS');
  const [asOf, setAsOf] = useState(today());
  const [warn, setWarn] = useState<string[]>([]);

  const commit = () => {
    if (!rows) return;
    const now = new Date().toISOString();
    update((v) => {
      for (const r of rows) {
        const symbol = `${r.symbol}.${exchange}`;
        // A holdings export is a snapshot: replace the position with one purchase at average cost.
        const txn = { id: uid(), date: asOf, kind: 'buy' as const, units: r.quantity, price: r.avgPrice };
        const existing = v.assets.find((a) => a.type === 'stock' && a.symbol === symbol);
        if (existing) {
          existing.txns = [txn];
          existing.updatedAt = now;
        } else v.assets.push({ id: uid(), type: 'stock', name: r.name || r.symbol, symbol, isin: r.isin, txns: [txn], createdAt: now, updatedAt: now });
      }
    });
    void refresh();
    nav('/holdings');
  };

  return (
    <div className="card stack">
      <div>
        <h2>Stocks: broker holdings (CSV)</h2>
        <p className="small muted" style={{ margin: '4px 0 0' }}>
          Export holdings as CSV from Zerodha Console, Groww, Upstox, Angel One, etc. (Excel files: open and “Save as CSV” first.) Columns for symbol, quantity and average price are detected automatically.
        </p>
      </div>
      <div className="form-grid">
        <Field label="Holdings CSV">
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const { rows, warnings } = parseBrokerCsv(await f.text());
              setRows(rows);
              setWarn(warnings);
            }}
          />
        </Field>
        <div className="form-grid">
          <Field label="Exchange">
            <select value={exchange} onChange={(e) => setExchange(e.target.value as 'NS' | 'BO')}>
              <option value="NS">NSE</option>
              <option value="BO">BSE</option>
            </select>
          </Field>
          <Field label="Purchase date to record">
            <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          </Field>
        </div>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Holdings exports only have average cost, so XIRR uses the date above. For accurate XIRR, add individual buys on the holding afterwards.
      </p>
      {warn.map((w) => (
        <div key={w} className="notice warn small">
          {w}
        </div>
      ))}
      {rows && rows.length > 0 && (
        <>
          <div className="table-wrap" style={{ maxHeight: 300, overflowY: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th className="r">Qty</th>
                  <th className="r">Avg price</th>
                  <th className="r">Cost</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.symbol}>
                    <td>{r.symbol}</td>
                    <td className="r">{units(r.quantity)}</td>
                    <td className="r">{money(r.avgPrice, true)}</td>
                    <td className="r">{money(r.quantity * r.avgPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row">
            <button className="primary" onClick={commit}>
              Import {rows.length} stocks
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function HoldingsImport() {
  const update = useStore((s) => s.update);
  const count = useStore((s) => Object.keys(s.vault!.fundHoldings).length);
  const [msg, setMsg] = useState<string>();
  return (
    <div className="card stack">
      <div>
        <h2>Fund portfolios (for overlap analysis)</h2>
        <p className="small muted" style={{ margin: '4px 0 0' }}>
          Overlap needs to know which stocks each fund holds. Fund houses publish this monthly (“portfolio disclosure”) and in factsheets. Load a CSV with columns{' '}
          <code>scheme_code, stock_name, weight_pct</code> and optionally <code>isin, symbol, as_of</code>. You have portfolios for {count} fund(s).
        </p>
      </div>
      <Field label="Portfolio CSV">
        <input
          type="file"
          accept=".csv,text/csv"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const { data, warnings } = parseHoldingsCsv(await f.text());
            const n = Object.keys(data).length;
            if (n)
              update((v) => {
                Object.assign(v.fundHoldings, data);
              });
            setMsg(n ? `Loaded portfolios for ${n} fund(s).` : warnings.join(' '));
          }}
        />
      </Field>
      <a href="./sample-fund-holdings.csv" download className="small">
        Download a template CSV
      </a>
      {msg && <div className="notice small">{msg}</div>}
    </div>
  );
}
