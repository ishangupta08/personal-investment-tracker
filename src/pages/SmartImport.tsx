import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../store';
import type { Asset, Txn } from '../types';
import { extractLines, PdfPasswordError } from '../lib/import/extract';
import { investedAgrees, parseStatement } from '../lib/import/statement';
import { matchScheme } from '../lib/import/cas';
import { fetchMfLatest, relayBase, searchMf, searchStocks, type MfSearchResult } from '../lib/prices';
import { Field, NumInput } from '../components/ui';
import { today, uid, units as fmtUnits } from '../lib/format';
import { usePriceRefresh } from '../hooks';

interface StockRow {
  include: boolean;
  symbol: string;
  name?: string;
  qty?: number;
  avgPrice?: number;
  invested?: number; // exact total cost, when the statement shows it
  unknownSymbol?: boolean; // symbol not found on NSE/BSE (likely an OCR misread)
  suggestion?: string;
  source: string;
}
interface FundRow {
  include: boolean;
  name: string;
  code?: string;
  candidates: MfSearchResult[];
  units?: number;
  invested?: number;
  current?: number;
  avgNav?: number;
  txns?: Txn[]; // from a CAS statement
  folio?: string;
  isin?: string;
  source: string;
}
interface FdRow {
  include: boolean;
  institution?: string;
  principal?: number;
  rate?: number;
  startDate?: string;
  maturityDate?: string;
  source: string;
}
interface FileText {
  name: string;
  method: string;
  lines: string[];
}

export function SmartImport() {
  const settings = useStore((s) => s.vault!.settings);
  const update = useStore((s) => s.update);
  const refresh = usePriceRefresh();
  const nav = useNavigate();
  const [files, setFiles] = useState<File[]>([]);
  const [password, setPassword] = useState('');
  const [progress, setProgress] = useState<{ stage: string; fraction?: number }>();
  const [err, setErr] = useState<string>();
  const [texts, setTexts] = useState<FileText[]>([]);
  const [stocks, setStocks] = useState<StockRow[]>([]);
  const [funds, setFunds] = useState<FundRow[]>([]);
  const [fds, setFds] = useState<FdRow[]>([]);
  const [asOf, setAsOf] = useState(today());
  const [done, setDone] = useState(false);
  const busy = !!progress;

  const read = async () => {
    setErr(undefined);
    setDone(false);
    const t: FileText[] = [];
    const s: StockRow[] = [];
    const f: FundRow[] = [];
    const d: FdRow[] = [];
    try {
      for (const file of files) {
        const { lines, method } = await extractLines(file, password || undefined, (stage, fraction) => setProgress({ stage: `${file.name}: ${stage}`, fraction }));
        t.push({ name: file.name, method, lines });
        const r = parseStatement(lines);
        for (const c of r.cas)
          f.push({ include: true, name: c.name, candidates: [], txns: c.txns, folio: c.folio, isin: c.isin, units: c.closingUnits, source: file.name });
        for (const c of r.funds) f.push({ include: true, ...c, candidates: [], source: file.name });
        for (const c of r.stocks) s.push({ include: true, symbol: c.symbol ?? '', name: c.name, qty: c.qty, avgPrice: c.avgPrice, invested: c.invested, source: file.name });
        for (const c of r.fds) d.push({ include: true, ...c, source: file.name });
      }
      // Match fund names to AMFI schemes, and company names to NSE symbols (when the price relay is available).
      setProgress({ stage: 'Matching funds and stocks…' });
      await Promise.all(
        f.map(async (row) => {
          const m = await matchScheme(row.name).catch(() => ({ best: undefined, candidates: [] as MfSearchResult[] }));
          row.candidates = m.candidates;
          row.code = m.best ? String(m.best.schemeCode) : undefined;
        }),
      );
      const base = relayBase(settings);
      if (base !== undefined)
        await Promise.all(
          s.map(async (row) => {
            if (!row.symbol && row.name) {
              const hit = (await searchStocks(base, row.name).catch(() => [])).find((x) => x.exchange === 'NSE');
              if (hit) row.symbol = hit.symbol.replace(/\.NS$/, '');
              return;
            }
            // Check the symbol exists, so an OCR slip ("TCCS" for TCS) is flagged, not imported.
            const results = await searchStocks(base, row.symbol).catch(() => undefined);
            if (!results) return; // search unavailable: don't flag
            const exact = results.find((x) => x.symbol === `${row.symbol}.NS` || x.symbol === `${row.symbol}.BO`);
            if (exact) row.name ??= exact.name;
            else {
              row.unknownSymbol = true;
              row.suggestion = results.find((x) => x.exchange === 'NSE')?.symbol.replace(/\.NS$/, '');
            }
          }),
        );
    } catch (e) {
      setErr(e instanceof PdfPasswordError ? `${e.message}. Enter it above and read again.` : String((e as Error).message ?? e));
    }
    setTexts(t);
    setStocks(s);
    setFunds(f);
    setFds(d);
    setProgress(undefined);
  };

  const commit = async () => {
    setErr(undefined);
    setProgress({ stage: 'Importing…' });
    const now = new Date().toISOString();
    const skipped: string[] = [];
    // `match` finds an existing holding to update instead of adding a duplicate.
    const items: { asset: Asset; match?: (a: Asset) => boolean }[] = [];

    for (const r of stocks.filter((x) => x.include)) {
      if (!r.symbol || !r.qty || !r.avgPrice) {
        skipped.push(`${r.name ?? r.symbol ?? 'stock'} (needs symbol, quantity and average price)`);
        continue;
      }
      const symbol = r.symbol.includes('.') ? r.symbol.toUpperCase() : `${r.symbol.toUpperCase()}.NS`;
      // Use the exact Invested total for cost when it matches qty × avg (the avg shown is rounded).
      const price = exactPrice(r) ?? r.avgPrice;
      const txns: Txn[] = [{ id: uid(), date: asOf, kind: 'buy', units: r.qty, price }];
      items.push({
        asset: { id: uid(), type: 'stock', name: r.name || r.symbol.toUpperCase(), symbol, txns, createdAt: now, updatedAt: now },
        match: (a) => a.type === 'stock' && a.symbol === symbol,
      });
    }

    for (const r of funds.filter((x) => x.include)) {
      if (!r.code) {
        skipped.push(`${r.name} (no matching fund selected)`);
        continue;
      }
      const name = r.candidates.find((c) => String(c.schemeCode) === r.code)?.schemeName ?? r.name;
      let txns = r.txns;
      if (!txns?.length) {
        // A holdings snapshot: one purchase on the chosen date, at average cost.
        let units = r.units;
        if (!units && (r.current || r.invested)) {
          const nav = await fetchMfLatest(r.code).then((x) => x.nav, () => undefined);
          units = r.current && nav ? r.current / nav : r.invested && r.avgNav ? r.invested / r.avgNav : undefined;
        }
        const cost = r.invested ?? (r.avgNav && units ? r.avgNav * units : r.current);
        if (!units || !cost) {
          skipped.push(`${r.name} (needs units, or invested/current value)`);
          continue;
        }
        units = Math.round(units * 1000) / 1000;
        txns = [{ id: uid(), date: asOf, kind: 'buy', units, price: cost / units }];
      }
      const code = r.code;
      items.push({
        asset: {
          id: uid(),
          type: 'mf',
          name,
          schemeCode: code,
          isin: r.isin,
          folio: r.folio,
          plan: /direct/i.test(name) ? 'direct' : /regular/i.test(name) ? 'regular' : undefined,
          txns,
          createdAt: now,
          updatedAt: now,
        },
        match: (a) => a.type === 'mf' && a.schemeCode === code && (a.folio ?? '') === (r.folio ?? ''),
      });
    }

    for (const r of fds.filter((x) => x.include)) {
      if (!r.principal || !r.rate) {
        skipped.push(`${r.institution ?? 'FD'} (needs amount and rate)`);
        continue;
      }
      items.push({
        asset: {
          id: uid(),
          type: 'fd',
          name: `${r.institution ?? 'Bank'} FD${r.maturityDate ? ` till ${r.maturityDate}` : ''}`,
          institution: r.institution,
          principal: r.principal,
          rate: r.rate,
          startDate: r.startDate ?? asOf,
          maturityDate: r.maturityDate,
          compounding: 'quarterly',
          createdAt: now,
          updatedAt: now,
        },
      });
    }

    update((v) => {
      for (const { asset, match } of items) {
        const existing = match ? v.assets.find(match) : undefined;
        if (existing) Object.assign(existing, { txns: asset.txns, updatedAt: now });
        else v.assets.push(asset);
      }
    });
    setProgress(undefined);
    void refresh();
    if (skipped.length) {
      setErr(`Imported ${items.length} item(s). Skipped ${skipped.length}: ${skipped.join('; ')}.`);
      setDone(true);
      return;
    }
    nav('/holdings');
  };

  const found = stocks.length + funds.length + fds.length;
  const selected = stocks.filter((x) => x.include).length + funds.filter((x) => x.include).length + fds.filter((x) => x.include).length;

  return (
    <div className="card stack">
      <div>
        <h2>From screenshots or PDFs</h2>
        <p className="small muted" style={{ margin: '4px 0 0' }}>
          Add screenshots of your broker or fund app (Zerodha, Groww, Kuvera, Coin, INDmoney…), holdings or CAS PDFs, or an FD receipt. Text is read on this device; files are never uploaded. You’ll review everything before it’s added.
        </p>
      </div>
      <div className="form-grid">
        <Field label="Screenshots or PDFs">
          <input
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp,application/pdf"
            onChange={(e) => {
              setFiles([...(e.target.files ?? [])]);
              setTexts([]);
              setStocks([]);
              setFunds([]);
              setFds([]);
            }}
          />
        </Field>
        <Field label="PDF password (if any)">
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
        </Field>
      </div>
      <div className="row">
        <button className="primary" disabled={!files.length || busy} onClick={() => void read()}>
          {busy ? 'Working…' : `Read ${files.length || ''} file${files.length === 1 ? '' : 's'}`}
        </button>
        {progress && (
          <span className="small muted">
            {progress.stage}
            {progress.fraction !== undefined && ` ${Math.round(progress.fraction * 100)}%`}
          </span>
        )}
      </div>
      {progress?.fraction !== undefined && (
        <div className="bar">
          <span style={{ width: `${progress.fraction * 100}%`, background: 'var(--accent)' }} />
        </div>
      )}
      {err && <div className="notice warn small">{err}</div>}
      {done && <div className="notice small">Done. Check your Holdings.</div>}

      {texts.length > 0 && !found && !busy && (
        <div className="notice warn small">
          Couldn’t recognise holdings in {texts.length > 1 ? 'these files' : 'this file'}. Check the text below; a sharper or cropped screenshot of just the holdings list usually works better. You can also add holdings by hand.
        </div>
      )}

      {stocks.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <h3>Stocks & ETFs ({stocks.length})</h3>
          <div className="table-wrap review">
            <table>
              <thead>
                <tr>
                  <th />
                  <th>NSE symbol</th>
                  <th>Name</th>
                  <th className="r">Qty</th>
                  <th className="r">Avg price</th>
                  <th className="r">Invested ₹</th>
                </tr>
              </thead>
              <tbody>
                {stocks.map((r, i) => {
                  const set = (p: Partial<StockRow>) => setStocks(stocks.map((x, j) => (j === i ? { ...x, ...p } : x)));
                  return (
                    <tr key={i}>
                      <td>
                        <input type="checkbox" checked={r.include} onChange={(e) => set({ include: e.target.checked })} />
                      </td>
                      <td style={{ minWidth: 130 }}>
                        <input
                          value={r.symbol}
                          onChange={(e) => set({ symbol: e.target.value.toUpperCase().trim(), unknownSymbol: false, suggestion: undefined })}
                          placeholder="e.g. HDFCBANK"
                          style={r.unknownSymbol ? { borderColor: 'var(--warn)' } : undefined}
                        />
                        {r.unknownSymbol && (
                          <div className="small" style={{ color: 'var(--warn)', marginTop: 2 }}>
                            Not found on NSE/BSE.
                            {r.suggestion && (
                              <>
                                {' '}
                                <button type="button" className="ghost small" style={{ padding: 0, minHeight: 0 }} onClick={() => set({ symbol: r.suggestion!, unknownSymbol: false, suggestion: undefined })}>
                                  Use {r.suggestion}?
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="small">{r.name ?? '—'}</td>
                      <td>
                        <NumInput value={r.qty} onChange={(qty) => set({ qty })} />
                      </td>
                      <td>
                        <NumInput value={r.avgPrice} onChange={(avgPrice) => set({ avgPrice })} />
                      </td>
                      <td>
                        <NumInput
                          value={r.invested}
                          onChange={(invested) => set({ invested })}
                          placeholder={r.qty && r.avgPrice ? (r.qty * r.avgPrice).toFixed(2) : ''}
                          style={investedDiffers(r) ? { borderColor: 'var(--warn)' } : undefined}
                        />
                        {investedDiffers(r) && (
                          <div className="small" style={{ color: 'var(--warn)', marginTop: 2, whiteSpace: 'normal', maxWidth: 170 }}>
                            {exactPrice(r)
                              ? `Check: qty × avg is ₹${(r.qty! * r.avgPrice!).toFixed(2)}`
                              : `Doesn’t fit qty × avg (₹${(r.qty! * r.avgPrice!).toFixed(2)}); that will be used. Fix it if your statement differs.`}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {funds.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <h3>Mutual funds ({funds.length})</h3>
          <div className="table-wrap review">
            <table>
              <thead>
                <tr>
                  <th />
                  <th>Read as</th>
                  <th>Matched fund</th>
                  <th className="r">Units</th>
                  <th className="r">Invested ₹</th>
                  <th className="r">Current ₹</th>
                </tr>
              </thead>
              <tbody>
                {funds.map((r, i) => {
                  const set = (p: Partial<FundRow>) => setFunds(funds.map((x, j) => (j === i ? { ...x, ...p } : x)));
                  return (
                    <tr key={i}>
                      <td>
                        <input type="checkbox" checked={r.include} onChange={(e) => set({ include: e.target.checked })} />
                      </td>
                      <td className="small name">
                        {r.name}
                        {r.txns && <div className="muted">{r.txns.length} transactions from CAS</div>}
                      </td>
                      <td style={{ minWidth: 240 }}>
                        <FundPicker value={r.code} candidates={r.candidates} onChange={(code, candidates) => set({ code, candidates: candidates ?? r.candidates })} />
                      </td>
                      <td>{r.txns ? <span className="num small">{fmtUnits(r.units)}</span> : <NumInput value={r.units} onChange={(units) => set({ units })} />}</td>
                      <td>{r.txns ? '—' : <NumInput value={r.invested} onChange={(invested) => set({ invested })} />}</td>
                      <td>{r.txns ? '—' : <NumInput value={r.current} onChange={(current) => set({ current })} />}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            If units are missing, they’re worked out from the current value and today’s NAV. Invested amount becomes the cost.
          </p>
        </div>
      )}

      {fds.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <h3>Fixed deposits ({fds.length})</h3>
          {fds.map((r, i) => {
            const set = (p: Partial<FdRow>) => setFds(fds.map((x, j) => (j === i ? { ...x, ...p } : x)));
            return (
              <div key={i} className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', alignItems: 'end' }}>
                <label className="row small" style={{ alignSelf: 'center' }}>
                  <input type="checkbox" checked={r.include} onChange={(e) => set({ include: e.target.checked })} /> Import
                </label>
                <Field label="Bank">
                  <input value={r.institution ?? ''} onChange={(e) => set({ institution: e.target.value || undefined })} />
                </Field>
                <Field label="Amount ₹">
                  <NumInput value={r.principal} onChange={(principal) => set({ principal })} />
                </Field>
                <Field label="Rate %">
                  <NumInput value={r.rate} onChange={(rate) => set({ rate })} />
                </Field>
                <Field label="Start">
                  <input type="date" value={r.startDate ?? ''} onChange={(e) => set({ startDate: e.target.value || undefined })} />
                </Field>
                <Field label="Maturity">
                  <input type="date" value={r.maturityDate ?? ''} onChange={(e) => set({ maturityDate: e.target.value || undefined })} />
                </Field>
              </div>
            );
          })}
        </div>
      )}

      {found > 0 && (
        <div className="row">
          {(stocks.length > 0 || funds.some((f) => !f.txns)) && (
            <Field label="Purchase date to record">
              <input type="date" value={asOf} max={today()} onChange={(e) => setAsOf(e.target.value)} />
            </Field>
          )}
          <button className="primary" style={{ alignSelf: 'end' }} disabled={!selected || busy} onClick={() => void commit()}>
            Import {selected} item{selected === 1 ? '' : 's'}
          </button>
          <span className="small muted" style={{ alignSelf: 'end' }}>
            Holdings you already have (same symbol or fund + folio) are updated, not duplicated.
          </span>
        </div>
      )}

      {texts.map((t) => (
        <details key={t.name}>
          <summary className="small muted">
            Text read from {t.name} ({t.method === 'pdf-text' ? 'PDF text' : 'OCR'}, {t.lines.length} lines)
          </summary>
          <pre className="code-box small" style={{ whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto', marginTop: 8 }}>
            {t.lines.join('\n')}
          </pre>
        </details>
      ))}
    </div>
  );
}

/** Exact per-share cost from the Invested total, if it fits qty × avg price within paise rounding. */
function exactPrice(r: StockRow): number | undefined {
  if (!r.invested || !r.qty || !r.avgPrice) return undefined;
  return investedAgrees(r.invested, r.qty, r.avgPrice) ? r.invested / r.qty : undefined;
}

/** Invested differs from qty × avg (by more than a paisa): worth a glance against the statement. */
const investedDiffers = (r: StockRow) => !!(r.invested && r.qty && r.avgPrice && Math.abs(r.invested - r.qty * r.avgPrice) > 0.011);

export function FundPicker({ value, candidates, onChange }: { value?: string; candidates: MfSearchResult[]; onChange: (code: string | undefined, cands?: MfSearchResult[]) => void }) {
  const [q, setQ] = useState('');
  return (
    <div className="stack" style={{ gap: 4 }}>
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">— not matched —</option>
        {candidates.map((c) => (
          <option key={c.schemeCode} value={String(c.schemeCode)}>
            {c.schemeName}
          </option>
        ))}
      </select>
      <input
        placeholder="Search another fund, press Enter"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={async (e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          const r = await searchMf(q).catch(() => []);
          if (r.length) onChange(String(r[0].schemeCode), r.slice(0, 15));
        }}
      />
    </div>
  );
}
