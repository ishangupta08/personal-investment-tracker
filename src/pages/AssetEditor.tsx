import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store';
import { ASSET_CLASSES, CLASS_LABEL, TYPE_LABEL, type Asset, type AssetType, type CorporateAction, type Txn } from '../types';
import { actionsFor, bonusRatio, describeAction, splitRatio } from '../lib/corporate';
import { Field, Icon, Modal, NumInput } from '../components/ui';
import { date, money, today, uid, units as fmtUnits } from '../lib/format';
import { fetchMfHistory, fetchMfLatest, relayBase, searchMf, searchStocks, type MfSearchResult, type StockSearchResult } from '../lib/prices';
import { backfillSip } from '../lib/sip';
import { valueAsset } from '../lib/valuation';
import { usePriceRefresh } from '../hooks';

const TYPE_HINT: Record<AssetType, string> = {
  mf: 'SIPs and lump sums, live NAV',
  stock: 'NSE/BSE shares and ETFs',
  gold: 'Jewellery, coins, digital, SGB',
  epf: 'Provident fund balance',
  ppf: 'Public Provident Fund',
  nps: 'National Pension System',
  bank: 'Savings / current balance',
  fd: 'Fixed deposits',
  rd: 'Recurring deposits',
  bond: 'Corporate, govt, tax-free bonds',
  real_estate: 'Property, land',
  other: 'Anything else',
};

export function TypePicker({ onPick, onClose }: { onPick: (t: AssetType) => void; onClose: () => void }) {
  return (
    <Modal title="What are you adding?" onClose={onClose}>
      <div className="type-grid">
        {(Object.keys(TYPE_LABEL) as AssetType[]).map((t) => (
          <button key={t} onClick={() => onPick(t)}>
            <strong>{TYPE_LABEL[t]}</strong>
            <span className="small muted" style={{ fontWeight: 400 }}>
              {TYPE_HINT[t]}
            </span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

function blank(type: AssetType): Asset {
  const now = new Date().toISOString();
  const base: Asset = { id: uid(), type, name: '', createdAt: now, updatedAt: now };
  switch (type) {
    case 'mf':
    case 'stock':
    case 'bond':
      return { ...base, txns: [] };
    case 'gold':
      return { ...base, txns: [], goldForm: 'physical', purity: 22, name: 'Gold jewellery' };
    case 'epf':
      return { ...base, name: 'EPF', rate: 8.25, asOf: today() };
    case 'ppf':
      return { ...base, name: 'PPF', rate: 7.1, asOf: today() };
    case 'nps':
      return { ...base, name: 'NPS Tier I', equityPct: 50, asOf: today() };
    case 'bank':
      return { ...base, asOf: today() };
    case 'fd':
      return { ...base, compounding: 'quarterly', startDate: today() };
    case 'rd':
      return { ...base, startDate: today() };
    default:
      return { ...base, asOf: today(), assetClass: type === 'real_estate' ? 'real_estate' : 'debt' };
  }
}

export function AssetEditor({ initial, type, readOnly, onClose }: { initial?: Asset; type?: AssetType; readOnly?: boolean; onClose: () => void }) {
  const upsert = useStore((s) => s.upsertAsset);
  const remove = useStore((s) => s.removeAsset);
  const prices = useStore((s) => s.vault!.prices);
  const refresh = usePriceRefresh();
  const [a, setA] = useState<Asset>(() => structuredClone(initial ?? blank(type!)));
  const set = (patch: Partial<Asset>) => setA((x) => ({ ...x, ...patch }));
  const v = useMemo(() => valueAsset(a, prices, today()), [a, prices]);

  const canSave = !readOnly && a.name.trim() && (a.type !== 'mf' || a.schemeCode) && (a.type !== 'stock' || a.symbol);

  const save = () => {
    upsert({ ...a, name: a.name.trim() });
    onClose();
    // New fund or stock: fetch its price straight away.
    if (!initial && (a.type === 'mf' || a.type === 'stock' || a.type === 'gold')) setTimeout(() => void refresh(), 500);
  };

  return (
    <Modal
      title={readOnly ? a.name : `${initial ? 'Edit' : 'Add'}: ${TYPE_LABEL[a.type]}`}
      onClose={onClose}
      footer={
        readOnly ? (
          <span className="small muted">This belongs to a linked family member and is read-only here.</span>
        ) : (
          <>
            {initial && (
              <button
                className="danger"
                style={{ marginRight: 'auto' }}
                onClick={() => {
                  if (confirm(`Delete ${a.name}?`)) {
                    remove(a.id);
                    onClose();
                  }
                }}
              >
                <Icon name="trash" /> Delete
              </button>
            )}
            <button onClick={onClose}>Cancel</button>
            <button className="primary" disabled={!canSave} onClick={save}>
              Save
            </button>
          </>
        )
      }
    >
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
        {initial && (
          <div className="row small muted" style={{ gap: 16 }}>
            <span>
              Current value <strong className="num" style={{ color: 'var(--text)' }}>{money(v.current, true)}</strong>
            </span>
            <span>Invested {money(v.invested, true)}</span>
            {!!v.units && <span>Avg cost {money(v.invested / v.units, true)}</span>}
            {v.units !== undefined && <span>Units {fmtUnits(v.units)}</span>}
          </div>
        )}

        {a.type === 'mf' && <MfFields a={a} set={set} />}
        {a.type === 'stock' && <StockFields a={a} set={set} />}
        {a.type === 'gold' && <GoldFields a={a} set={set} />}
        {!['mf', 'stock', 'gold'].includes(a.type) && <PlainFields a={a} set={set} />}

        {a.type === 'stock' && a.symbol && <CorporateActions a={a} set={set} />}

        {(a.type === 'mf' || a.type === 'stock' || a.type === 'gold' || a.type === 'bond') && (
          <TxnEditor
            txns={a.txns ?? []}
            onChange={(txns) => set({ txns })}
            unitLabel={a.type === 'gold' ? 'Grams' : a.type === 'mf' ? 'Units' : 'Qty'}
            priceLabel={a.type === 'gold' ? 'Price / gram (incl. making, GST)' : a.type === 'mf' ? 'NAV' : 'Price'}
            schemeCode={a.type === 'mf' ? a.schemeCode : undefined}
          />
        )}

        <div className="form-grid">
          <Field label="Nominee">
            <input value={a.nominee ?? ''} onChange={(e) => set({ nominee: e.target.value || undefined })} />
          </Field>
          <Field label="Notes">
            <input value={a.notes ?? ''} onChange={(e) => set({ notes: e.target.value || undefined })} />
          </Field>
        </div>
      </fieldset>
    </Modal>
  );
}

type FieldsProps = { a: Asset; set: (p: Partial<Asset>) => void };

function useDebounced<T>(value: T, ms = 350) {
  const [d, setD] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setD(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return d;
}

function MfFields({ a, set }: FieldsProps) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [results, setResults] = useState<MfSearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  useEffect(() => {
    let live = true;
    searchMf(dq).then((r) => live && setResults(r.slice(0, 30)), () => live && setErr('Fund search is unavailable right now.'));
    return () => {
      live = false;
    };
  }, [dq]);

  const pick = async (r: MfSearchResult) => {
    setQ('');
    setResults([]);
    const name = r.schemeName;
    set({ schemeCode: String(r.schemeCode), name, plan: /direct/i.test(name) ? 'direct' : /regular/i.test(name) ? 'regular' : undefined });
    try {
      const l = await fetchMfLatest(String(r.schemeCode));
      set({ category: l.category, isin: l.isin });
    } catch {
      /* category is optional */
    }
  };

  const backfill = async () => {
    if (!a.schemeCode || !a.sip) return;
    setBusy(true);
    setErr(undefined);
    try {
      const hist = await fetchMfHistory(a.schemeCode);
      const added = backfillSip(a, hist, today());
      set({ txns: [...(a.txns ?? []), ...added] });
      if (!added.length) setErr('No missing instalments found.');
    } catch (e) {
      setErr(String((e as Error).message));
    }
    setBusy(false);
  };

  return (
    <>
      <Field label="Fund">
        {a.schemeCode ? (
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <div className="grow" style={{ flex: 1 }}>
              <div style={{ color: 'var(--text)', fontWeight: 500 }}>{a.name}</div>
              <div className="small">
                Scheme {a.schemeCode} {a.category && `· ${a.category}`}
              </div>
            </div>
            <button type="button" onClick={() => set({ schemeCode: undefined, name: '' })}>
              Change
            </button>
          </div>
        ) : (
          <>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search, e.g. parag parikh flexi cap direct" autoFocus />
            {results.length > 0 && (
              <div className="suggest">
                {results.map((r) => (
                  <button type="button" key={r.schemeCode} onClick={() => void pick(r)}>
                    {r.schemeName}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </Field>
      <div className="form-grid">
        <Field label="Folio number">
          <input value={a.folio ?? ''} onChange={(e) => set({ folio: e.target.value || undefined })} />
        </Field>
        <Field label="Plan">
          <select value={a.plan ?? ''} onChange={(e) => set({ plan: (e.target.value || undefined) as Asset['plan'] })}>
            <option value="">Unknown</option>
            <option value="direct">Direct</option>
            <option value="regular">Regular</option>
          </select>
        </Field>
      </div>

      <div className="card" style={{ background: 'var(--surface-2)', boxShadow: 'none' }}>
        <div className="card-head" style={{ marginBottom: 10 }}>
          <h3>SIP</h3>
          <label className="row small" style={{ gap: 6 }}>
            <input
              type="checkbox"
              checked={!!a.sip}
              onChange={(e) => set({ sip: e.target.checked ? { amount: 5000, day: 5, startDate: today(), active: true } : undefined })}
            />
            This fund has a SIP
          </label>
        </div>
        {a.sip && (
          <div className="stack">
            <div className="form-grid">
              <Field label="Monthly amount (₹)">
                <NumInput value={a.sip.amount} onChange={(n) => set({ sip: { ...a.sip!, amount: n ?? 0 } })} />
              </Field>
              <Field label="SIP day of month">
                <NumInput value={a.sip.day} min={1} max={28} onChange={(n) => set({ sip: { ...a.sip!, day: Math.min(28, Math.max(1, n ?? 1)) } })} />
              </Field>
              <Field label="Started on">
                <input type="date" value={a.sip.startDate} onChange={(e) => set({ sip: { ...a.sip!, startDate: e.target.value } })} />
              </Field>
              <Field label="Stopped on (optional)">
                <input type="date" value={a.sip.endDate ?? ''} onChange={(e) => set({ sip: { ...a.sip!, endDate: e.target.value || undefined, active: !e.target.value } })} />
              </Field>
            </div>
            <div className="row">
              <button type="button" onClick={() => void backfill()} disabled={!a.schemeCode || busy}>
                {busy ? 'Fetching NAVs…' : 'Add SIP instalments from NAV history'}
              </button>
              <span className="small muted">Creates one purchase per month at that day’s NAV. Skips months already entered.</span>
            </div>
          </div>
        )}
      </div>
      {err && <div className="notice warn">{err}</div>}
    </>
  );
}

function StockFields({ a, set }: FieldsProps) {
  const settings = useStore((s) => s.vault!.settings);
  const base = relayBase(settings);
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [results, setResults] = useState<StockSearchResult[]>([]);
  useEffect(() => {
    if (base === undefined) return;
    let live = true;
    searchStocks(base, dq).then((r) => live && setResults(r), () => live && setResults([]));
    return () => {
      live = false;
    };
  }, [dq, base]);

  return (
    <>
      {a.symbol ? (
        <Field label="Stock / ETF">
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <div style={{ flex: 1 }}>
              <div style={{ color: 'var(--text)', fontWeight: 500 }}>{a.name}</div>
              <div className="small">{a.symbol}</div>
            </div>
            <button type="button" onClick={() => set({ symbol: undefined })}>
              Change
            </button>
          </div>
        </Field>
      ) : base !== undefined ? (
        <Field label="Search stock or ETF">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. HDFC Bank, NIFTYBEES" autoFocus />
          {results.length > 0 && (
            <div className="suggest">
              {results.map((r) => (
                <button
                  type="button"
                  key={r.symbol}
                  onClick={() => {
                    set({ symbol: r.symbol, name: r.name });
                    setQ('');
                    setResults([]);
                  }}
                >
                  {r.name} <span className="muted small">· {r.symbol} · {r.exchange}</span>
                </button>
              ))}
            </div>
          )}
        </Field>
      ) : (
        <div className="form-grid">
          <Field label="Company name">
            <input value={a.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="NSE symbol">
            <input
              placeholder="e.g. HDFCBANK"
              onBlur={(e) => e.target.value && set({ symbol: e.target.value.trim().toUpperCase().replace(/\.(NS|BO)$/, '') + '.NS' })}
            />
          </Field>
          <div className="notice full small">Live prices and search need the price relay. Set it up in Settings → Live prices.</div>
        </div>
      )}
    </>
  );
}

function CorporateActions({ a, set }: FieldsProps) {
  const prices = useStore((s) => s.vault!.prices);
  const [d, setD] = useState('');
  const [kind, setKind] = useState<'bonus' | 'split'>('bonus');
  const [x, setX] = useState<number>();
  const [y, setY] = useState<number>();
  const list = actionsFor(a, prices);
  const checked = a.symbol ? prices.splits?.[a.symbol]?.fetchedAt : undefined;
  const manual = a.corporateActions ?? [];
  const firstBuy = (a.txns ?? []).map((t) => t.date).sort()[0];

  const setOverride = (c: CorporateAction | undefined, date: string) =>
    set({ corporateActions: [...manual.filter((m) => m.date !== date), ...(c ? [c] : [])] });

  const add = () => {
    if (!d || !x || !y) return;
    const ratio = kind === 'bonus' ? bonusRatio(x, y) : splitRatio(x, y);
    const label = kind === 'bonus' ? `${x}:${y} bonus` : `Split, face value ₹${x} → ₹${y}`;
    setOverride({ date: d, ratio, kind, label, source: 'manual' }, d);
    setD('');
    setX(undefined);
    setY(undefined);
  };

  return (
    <div className="card" style={{ background: 'var(--surface-2)', boxShadow: 'none' }}>
      <div className="card-head" style={{ marginBottom: 8 }}>
        <h3>Splits & bonus issues</h3>
        <span className="small muted">{checked ? `Checked ${date(checked)}` : 'Checked on next price refresh'}</span>
      </div>
      {list.length === 0 && <p className="small muted" style={{ margin: 0 }}>None found for {a.symbol}.</p>}
      {list.map((c) => {
        const applies = !c.ignored && !!firstBuy && firstBuy < c.date;
        return (
          <div key={c.date} className="list-item" style={{ padding: '8px 0' }}>
            <div className="grow">
              <div style={{ textDecoration: c.ignored ? 'line-through' : undefined }}>
                {date(c.date)} · {describeAction(c)}
              </div>
              <div className="small muted">
                {c.ignored ? 'Ignored' : applies ? `Shares bought before this date × ${Math.round(c.ratio * 1000) / 1000}` : 'Before your first purchase, no effect'}
              </div>
            </div>
            <span className={`badge ${c.source === 'auto' ? 'accent' : ''}`}>{c.source === 'auto' ? 'Auto' : 'Manual'}</span>
            {c.source === 'auto' && !c.ignored ? (
              <button type="button" className="ghost small" onClick={() => setOverride({ ...c, ignored: true }, c.date)}>
                Ignore
              </button>
            ) : (
              <button type="button" className="ghost small" onClick={() => setOverride(undefined, c.date)}>
                {c.ignored ? 'Restore' : 'Remove'}
              </button>
            )}
          </div>
        );
      })}
      <div className="txn-grid" style={{ marginTop: 10 }}>
        <Field label="Ex-date">
          <input type="date" value={d} onChange={(e) => setD(e.target.value)} />
        </Field>
        <Field label="Type">
          <select value={kind} onChange={(e) => setKind(e.target.value as 'bonus' | 'split')}>
            <option value="bonus">Bonus a:b</option>
            <option value="split">Split (face value)</option>
          </select>
        </Field>
        <Field label={kind === 'bonus' ? 'New shares (a)' : 'Old face value ₹'}>
          <NumInput value={x} onChange={setX} placeholder={kind === 'bonus' ? '1' : '10'} />
        </Field>
        <Field label={kind === 'bonus' ? 'For every held (b)' : 'New face value ₹'}>
          <NumInput value={y} onChange={setY} placeholder={kind === 'bonus' ? '1' : '2'} />
        </Field>
        <button type="button" onClick={add} disabled={!d || !x || !y}>
          <Icon name="plus" /> Add
        </button>
      </div>
      <p className="small muted" style={{ margin: '8px 0 0' }}>
        Detected automatically from market data. Enter your transactions as they happened; quantities are adjusted for you.
      </p>
    </div>
  );
}

function GoldFields({ a, set }: FieldsProps) {
  return (
    <div className="form-grid">
      <Field label="Name">
        <input value={a.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Wedding jewellery, SGB 2023-24 Series III" />
      </Field>
      <Field label="Form">
        <select value={a.goldForm} onChange={(e) => set({ goldForm: e.target.value as Asset['goldForm'], purity: e.target.value === 'physical' ? a.purity : 24 })}>
          <option value="physical">Physical (jewellery, coins, bars)</option>
          <option value="digital">Digital gold</option>
          <option value="sgb">Sovereign Gold Bond</option>
        </select>
      </Field>
      <Field label="Purity">
        <select value={a.purity} onChange={(e) => set({ purity: Number(e.target.value) as Asset['purity'] })}>
          <option value={24}>24K (99.9%)</option>
          <option value={22}>22K (91.6%)</option>
          <option value={18}>18K (75%)</option>
        </select>
      </Field>
      {a.goldForm === 'sgb' && (
        <Field label="Maturity date">
          <input type="date" value={a.maturityDate ?? ''} onChange={(e) => set({ maturityDate: e.target.value || undefined })} />
        </Field>
      )}
      <p className="small muted full" style={{ margin: 0 }}>
        Value uses today’s Indian spot price × grams × purity. Making charges and GST are part of what you paid, not resale value.
      </p>
    </div>
  );
}

function PlainFields({ a, set }: FieldsProps) {
  const t = a.type;
  const numF = (label: string, key: keyof Asset, placeholder?: string) => (
    <Field label={label}>
      <NumInput value={a[key] as number | undefined} onChange={(n) => set({ [key]: n } as Partial<Asset>)} placeholder={placeholder} />
    </Field>
  );
  const dateF = (label: string, key: keyof Asset) => (
    <Field label={label}>
      <input type="date" value={(a[key] as string) ?? ''} onChange={(e) => set({ [key]: e.target.value || undefined } as Partial<Asset>)} />
    </Field>
  );
  return (
    <div className="form-grid">
      <Field label="Name" full>
        <input
          value={a.name}
          onChange={(e) => set({ name: e.target.value })}
          autoFocus
          placeholder={t === 'fd' ? 'e.g. SBI FD 2 years' : t === 'bank' ? 'e.g. HDFC savings' : t === 'bond' ? 'e.g. REC 5.75% 2031' : ''}
        />
      </Field>
      {['fd', 'rd', 'bank', 'bond'].includes(t) && (
        <Field label={t === 'bond' ? 'Issuer' : 'Bank / institution'}>
          <input value={a.institution ?? ''} onChange={(e) => set({ institution: e.target.value || undefined })} />
        </Field>
      )}
      {t === 'fd' && (
        <>
          {numF('Principal (₹)', 'principal')}
          {numF('Interest rate (% a year)', 'rate')}
          <Field label="Interest">
            <select value={a.compounding} onChange={(e) => set({ compounding: e.target.value as Asset['compounding'] })}>
              <option value="quarterly">Compounded quarterly (cumulative)</option>
              <option value="monthly">Compounded monthly</option>
              <option value="yearly">Compounded yearly</option>
              <option value="payout">Paid out (non-cumulative)</option>
            </select>
          </Field>
          {dateF('Start date', 'startDate')}
          {dateF('Maturity date', 'maturityDate')}
        </>
      )}
      {t === 'rd' && (
        <>
          {numF('Monthly deposit (₹)', 'monthlyDeposit')}
          {numF('Interest rate (% a year)', 'rate')}
          {dateF('Start date', 'startDate')}
          {dateF('Maturity date', 'maturityDate')}
        </>
      )}
      {t === 'bond' && (
        <>
          {numF('Face value per unit (₹)', 'faceValue')}
          {numF('Coupon (% a year)', 'rate')}
          {dateF('Maturity date', 'maturityDate')}
          {numF('Current market price per unit (optional)', 'currentPrice', 'defaults to face value')}
        </>
      )}
      {(t === 'epf' || t === 'ppf' || t === 'nps' || t === 'bank') && (
        <>
          {numF(t === 'nps' ? 'Current value (₹)' : 'Balance (₹)', 'balance')}
          {dateF('As of', 'asOf')}
          {t !== 'bank' && numF('Total contributed so far (₹, optional)', 'invested')}
          {(t === 'epf' || t === 'ppf') && numF('Interest rate (% a year)', 'rate')}
          {t !== 'bank' && numF('Monthly contribution (₹)', 'monthlyContribution')}
          {t === 'nps' && numF('Equity share (%)', 'equityPct')}
        </>
      )}
      {(t === 'real_estate' || t === 'other') && (
        <>
          {numF('Current value (₹)', 'balance')}
          {numF('Amount invested (₹)', 'invested')}
          {dateF('Value as of', 'asOf')}
          {t === 'other' && (
            <Field label="Asset class">
              <select value={a.assetClass} onChange={(e) => set({ assetClass: e.target.value as Asset['assetClass'] })}>
                {ASSET_CLASSES.map((c) => (
                  <option key={c} value={c}>
                    {CLASS_LABEL[c]}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </>
      )}
    </div>
  );
}

function TxnEditor({
  txns,
  onChange,
  unitLabel,
  priceLabel,
  schemeCode,
}: {
  txns: Txn[];
  onChange: (t: Txn[]) => void;
  unitLabel: string;
  priceLabel: string;
  schemeCode?: string;
}) {
  const [d, setD] = useState(today());
  const [kind, setKind] = useState<'buy' | 'sell'>('buy');
  const [u, setU] = useState<number>();
  const [p, setP] = useState<number>();
  const [amount, setAmount] = useState<number>();
  const [err, setErr] = useState<string>();
  const history = useRef<{ date: string; nav: number }[]>();
  const sorted = [...txns].sort((a, b) => b.date.localeCompare(a.date));

  const add = async () => {
    setErr(undefined);
    let units = u;
    let price = p;
    // For funds, the amount is usually what people know; look up that day's NAV.
    if (schemeCode && amount && !units) {
      try {
        history.current ??= await fetchMfHistory(schemeCode);
        const nav = history.current.find((h) => h.date >= d);
        if (!nav) throw new Error('No NAV on or after that date');
        price = nav.nav;
        units = Math.round((amount / nav.nav) * 1000) / 1000;
      } catch (e) {
        setErr(String((e as Error).message));
        return;
      }
    }
    if (!units || !price) {
      setErr(schemeCode ? 'Enter the amount, or units and NAV.' : `Enter ${unitLabel.toLowerCase()} and price.`);
      return;
    }
    onChange([...txns, { id: uid(), date: d, kind, units, price }]);
    setU(undefined);
    setP(undefined);
    setAmount(undefined);
  };

  return (
    <div className="stack">
      <h3>Transactions</h3>
      <div className="txn-grid">
        <Field label="Date">
          <input type="date" value={d} max={today()} onChange={(e) => setD(e.target.value)} />
        </Field>
        <Field label="Type">
          <select value={kind} onChange={(e) => setKind(e.target.value as 'buy' | 'sell')}>
            <option value="buy">Buy</option>
            <option value="sell">Sell</option>
          </select>
        </Field>
        {schemeCode && (
          <Field label="Amount (₹)">
            <NumInput value={amount} onChange={setAmount} />
          </Field>
        )}
        <Field label={unitLabel}>
          <NumInput value={u} onChange={setU} placeholder={schemeCode ? 'or units' : ''} />
        </Field>
        <Field label={priceLabel}>
          <NumInput value={p} onChange={setP} />
        </Field>
        <button type="button" onClick={() => void add()}>
          <Icon name="plus" /> Add
        </button>
      </div>
      {err && <div className="small neg">{err}</div>}
      {sorted.length > 0 && (
        <div className="table-wrap" style={{ maxHeight: 260, overflowY: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Type</th>
                <th className="r">{unitLabel}</th>
                <th className="r">Price</th>
                <th className="r">Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sorted.map((t) => (
                <tr key={t.id}>
                  <td>{date(t.date)}</td>
                  <td>{t.kind === 'buy' ? 'Buy' : 'Sell'}</td>
                  <td className="r">{fmtUnits(t.units)}</td>
                  <td className="r">{money(t.price, true)}</td>
                  <td className="r">{money(t.units * t.price)}</td>
                  <td className="r">
                    <button type="button" className="icon ghost" aria-label="Remove transaction" onClick={() => onChange(txns.filter((x) => x.id !== t.id))}>
                      <Icon name="x" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
