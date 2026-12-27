import { describe, expect, it } from 'vitest';
import { fdValue, rdValue, xirr } from './finance';
import {
  createKeys,
  decryptJson,
  encryptJson,
  makeShareCode,
  newDeviceKey,
  newIdentityKeys,
  openFamilyFile,
  parseShareCode,
  portableHeader,
  sealFamilyFile,
  setPin,
  unlockWithPin,
  unlockWithRecovery,
  weakPinReason,
} from './crypto';
import { analyzeOverlap, normalizeName } from './overlap';
import { parseCasLines } from './import/cas';
import { parseBrokerCsv, parseHoldingsCsv } from './import/csv';
import { backfillSip } from './sip';
import { summarize, valueAsset } from './valuation';
import { buildInsights } from './insights';
import { actionsFor, adjustTxns, bonusRatio, parseYahooSplits, splitRatio } from './corporate';
import type { Asset, Prices } from '../types';

const now = '2026-01-01T00:00:00Z';
const mk = (a: Partial<Asset> & Pick<Asset, 'type'>): Asset => ({ id: Math.random().toString(), name: 'x', createdAt: now, updatedAt: now, ...a });

describe('finance', () => {
  it('xirr of a 10% one-year return', () => {
    const r = xirr([
      { date: '2025-01-01', amount: -1000 },
      { date: '2026-01-01', amount: 1100 },
    ]);
    expect(r).toBeCloseTo(10, 1);
  });
  it('xirr is undefined without both signs', () => {
    expect(xirr([{ date: '2025-01-01', amount: -1 }, { date: '2025-06-01', amount: -1 }])).toBeUndefined();
  });
  it('fd quarterly compounding for one year at 8%', () => {
    expect(fdValue(100000, 8, '2025-01-01', '2027-01-01', 'quarterly', '2026-01-01')).toBeCloseTo(108243, -1);
  });
  it('fd value stops growing after maturity', () => {
    const atMat = fdValue(100000, 7, '2024-01-01', '2025-01-01', 'yearly', '2025-01-01');
    expect(fdValue(100000, 7, '2024-01-01', '2025-01-01', 'yearly', '2026-06-01')).toBeCloseTo(atMat, 5);
  });
  it('rd counts instalments', () => {
    const { paid, value } = rdValue(1000, 7, '2025-01-01', undefined, '2025-12-15');
    expect(paid).toBe(12000);
    expect(value).toBeGreaterThan(12000);
  });
});

describe('crypto', () => {
  it('unlocks with PIN + device key or recovery code, and rejects a wrong PIN', async () => {
    const device = await newDeviceKey();
    const { dek, header, recoveryCode } = await createKeys('482915', device);
    const sealed = await encryptJson(dek, { hello: 'world' });
    expect(await decryptJson(await unlockWithPin(header, '482915', device), sealed)).toEqual({ hello: 'world' });
    expect(await decryptJson(await unlockWithRecovery(header, recoveryCode.toLowerCase()), sealed)).toEqual({ hello: 'world' });
    await expect(unlockWithPin(header, '482916', device)).rejects.toThrow();
    // The right PIN is useless without this device's key.
    await expect(unlockWithPin(header, '482915', await newDeviceKey())).rejects.toThrow();
    const h2 = await setPin(header, dek, '730164', device);
    expect(await decryptJson(await unlockWithPin(h2, '730164', device), sealed)).toEqual({ hello: 'world' });
  }, 30000);
  it('keeps the PIN out of portable backups', async () => {
    const { header } = await createKeys('482915', await newDeviceKey());
    const p = portableHeader(header);
    expect(p.byPin).toBeUndefined();
    expect(p.pinSalt).toBeUndefined();
    expect(p.byRecovery).toEqual(header.byRecovery);
  }, 30000);
  it('rejects weak PINs', () => {
    expect(weakPinReason('12345')).toBeDefined();
    expect(weakPinReason('111111')).toBeDefined();
    expect(weakPinReason('123456')).toBeDefined();
    expect(weakPinReason('654321')).toBeDefined();
    expect(weakPinReason('121212')).toBeDefined();
    expect(weakPinReason('482915')).toBeUndefined();
  });
  it('family files open only for approved recipients', async () => {
    const [a, b, c] = await Promise.all([newIdentityKeys(), newIdentityKeys(), newIdentityKeys()]);
    const owner = { profileId: 'a', name: 'A', email: 'a@x.com' };
    const onlyMe = await sealFamilyFile(owner, a, [], { secret: 1 });
    expect(await openFamilyFile(onlyMe, b)).toBeUndefined(); // requested, not approved yet
    const forB = await sealFamilyFile(owner, a, [b.publicKey], { secret: 1 });
    expect(await openFamilyFile(forB, b)).toEqual({ secret: 1 });
    expect(await openFamilyFile(forB, c)).toBeUndefined();
    // B's reply, encrypted for A using A's key from A's file
    const reply = await sealFamilyFile({ profileId: 'b', name: 'B', email: 'b@x.com' }, b, [forB.publicKey], { mine: 2 });
    expect(await openFamilyFile(reply, a)).toEqual({ mine: 2 });
  });
  it('share codes round-trip and reject junk', () => {
    const code = makeShareCode('priya@example.com', '1AbCdEfGhIjKlMnOpQrStUvWxYz012345');
    expect(parseShareCode(` ${code} `)).toEqual({ email: 'priya@example.com', fileId: '1AbCdEfGhIjKlMnOpQrStUvWxYz012345' });
    expect(() => parseShareCode('hello')).toThrow();
    expect(() => parseShareCode(code.slice(0, 12))).toThrow();
  });
});

describe('valuation', () => {
  const prices: Prices = {
    mf: { '100': { nav: 20, date: '2026-01-01', fetchedAt: now, category: 'Equity Scheme - Large Cap Fund' } },
    quotes: { 'HDFCBANK.NS': { price: 1800, prevClose: 1790, fetchedAt: now } },
    gold: { perGram24: 8000, fetchedAt: now, source: 'manual' },
  };
  it('values funds, stocks and gold from transactions', () => {
    const mf = mk({ type: 'mf', schemeCode: '100', txns: [{ id: '1', date: '2025-01-01', kind: 'buy', units: 100, price: 10 }] });
    expect(valueAsset(mf, prices, '2026-01-01')).toMatchObject({ invested: 1000, current: 2000 });
    const st = mk({ type: 'stock', symbol: 'HDFCBANK.NS', txns: [{ id: '1', date: '2025-01-01', kind: 'buy', units: 10, price: 1500 }, { id: '2', date: '2025-06-01', kind: 'sell', units: 5, price: 1700 }] });
    const v = valueAsset(st, prices, '2026-01-01');
    expect(v.units).toBe(5);
    expect(v.invested).toBe(7500);
    expect(v.dayChange).toBe(50);
    const g = mk({ type: 'gold', purity: 22, txns: [{ id: '1', date: '2025-01-01', kind: 'buy', units: 10, price: 7000 }] });
    expect(valueAsset(g, prices, '2026-01-01').current).toBeCloseTo((8000 * 22) / 24 * 10, 3);
  });
  it('summarises by class', () => {
    const s = summarize([mk({ type: 'bank', balance: 1000 }), mk({ type: 'nps', balance: 1000, equityPct: 60 })], prices, '2026-01-01');
    expect(s.byClass).toMatchObject({ cash: 1000, equity: 600, debt: 400 });
  });
});

describe('overlap', () => {
  it('normalizes company names', () => {
    expect(normalizeName('HDFC Bank Ltd.')).toBe(normalizeName('HDFC Bank Limited'));
    expect(normalizeName('Larsen & Toubro Ltd')).toBe('larsen and toubro');
  });
  it('combines direct and fund exposure, and fund pair overlap', () => {
    const prices: Prices = {
      mf: { A: { nav: 10, date: '2026-01-01', fetchedAt: now }, B: { nav: 10, date: '2026-01-01', fetchedAt: now } },
      quotes: { 'HDFCBANK.NS': { price: 100, fetchedAt: now } },
    };
    const assets = [
      mk({ type: 'mf', name: 'Fund A', schemeCode: 'A', txns: [{ id: '1', date: '2025-01-01', kind: 'buy', units: 100, price: 10 }] }),
      mk({ type: 'mf', name: 'Fund B', schemeCode: 'B', txns: [{ id: '1', date: '2025-01-01', kind: 'buy', units: 100, price: 10 }] }),
      mk({ type: 'stock', name: 'HDFC Bank Limited', symbol: 'HDFCBANK.NS', txns: [{ id: '1', date: '2025-01-01', kind: 'buy', units: 10, price: 100 }] }),
    ];
    const holdings = {
      A: { asOf: '2026-01-01', holdings: [{ name: 'HDFC Bank Ltd.', weight: 10 }, { name: 'Infosys Ltd', weight: 8 }] },
      B: { asOf: '2026-01-01', holdings: [{ name: 'HDFC Bank Ltd', weight: 6 }, { name: 'TCS Ltd', weight: 5 }] },
    };
    const r = analyzeOverlap([{ id: 'me', name: 'Me', assets, prices }], holdings, '2026-01-01');
    const hdfc = r.exposures.find((e) => e.key === 'hdfc bank')!;
    expect(hdfc.direct).toBe(1000);
    expect(hdfc.viaFunds).toBeCloseTo(160);
    expect(r.fundPairs[0].overlapPct).toBe(6);
    expect(r.equityTotal).toBe(3000);
  });
  it('flags the same fund held by two family members', () => {
    const prices: Prices = { mf: { A: { nav: 10, date: '2026-01-01', fetchedAt: now } }, quotes: {} };
    const a = () => mk({ type: 'mf', name: 'Fund A', schemeCode: 'A', txns: [{ id: '1', date: '2025-01-01', kind: 'buy', units: 1, price: 10 }] });
    const r = analyzeOverlap([{ id: '1', name: 'Me', assets: [a()], prices }, { id: '2', name: 'Partner', assets: [a()], prices }], {}, '2026-01-01');
    expect(r.sameFundAcrossMembers[0].people).toEqual(['Me', 'Partner']);
  });
});

describe('imports', () => {
  it('parses CAS transaction lines', () => {
    const lines = [
      'Folio No: 1234567 / 89 KYC : OK PAN : OK',
      'B205RG-Axis Bluechip Fund - Direct Growth - ISIN: INF846K01DP8(Advisor: DIRECT) Registrar : CAMS',
      'Opening Unit Balance: 0.000',
      '10-Jan-2024 Purchase - Systematic - Instalment No 1 4,999.75 98.765 50.62 98.765',
      '10-Jan-2024 *** Stamp Duty *** 0.25',
      '10-Feb-2024 Purchase - Systematic - Instalment No 2 4,999.75 97.001 51.54 195.766',
      '15-Mar-2024 Redemption (2,000.00) (38.000) 52.63 157.766',
      'Closing Unit Balance: 157.766 NAV on 20-Oct-2026: INR 60.12',
    ];
    const [s] = parseCasLines(lines);
    expect(s.name).toBe('Axis Bluechip Fund - Direct Growth');
    expect(s.isin).toBe('INF846K01DP8');
    expect(s.folio).toBe('1234567/89');
    expect(s.plan).toBe('direct');
    expect(s.txns).toHaveLength(3);
    expect(s.txns[0]).toMatchObject({ date: '2024-01-10', kind: 'buy', units: 98.765, price: 50.62 });
    expect(s.txns[2]).toMatchObject({ kind: 'sell', units: 38 });
    expect(s.closingUnits).toBe(157.766);
  });
  it('parses a Zerodha holdings CSV', () => {
    const csv = 'Instrument,Qty.,Avg. cost,LTP,Cur. val,P&L,Net chg.,Day chg.\nHDFCBANK,10,1500.5,1800,18000,2995,19.9,0.5\nNIFTYBEES,100,"250.00",270,27000,2000,8,0.1\n';
    const { rows } = parseBrokerCsv(csv);
    expect(rows).toEqual([
      { symbol: 'HDFCBANK', quantity: 10, avgPrice: 1500.5, name: undefined, isin: undefined },
      { symbol: 'NIFTYBEES', quantity: 100, avgPrice: 250, name: undefined, isin: undefined },
    ]);
  });
  it('parses fund holdings CSV', () => {
    const { data } = parseHoldingsCsv('scheme_code,stock_name,weight_pct\n120503,HDFC Bank Ltd,9.1\n120503,ICICI Bank Ltd,7.2\n');
    expect(data['120503'].holdings).toHaveLength(2);
  });
  it('back-fills SIP instalments, rolling past holidays', () => {
    const asset = mk({ type: 'mf', sip: { amount: 1000, day: 5, startDate: '2026-01-01', active: true }, txns: [] });
    const hist = [
      { date: '2026-01-05', nav: 10 },
      { date: '2026-02-06', nav: 20 }, // 5 Feb was a holiday
      { date: '2026-03-05', nav: 25 },
    ];
    const t = backfillSip(asset, hist, '2026-03-10');
    expect(t.map((x) => x.date)).toEqual(['2026-01-05', '2026-02-06', '2026-03-05']);
    expect(t[0].units).toBeCloseTo(99.995, 3);
  });
});

describe('corporate actions', () => {
  const buy = (date: string, units: number, price: number) => ({ id: date, date, kind: 'buy' as const, units, price });
  it('restates pre-bonus purchases and keeps cost unchanged', () => {
    const txns = [buy('2024-06-03', 20, 1500), buy('2025-08-26', 10, 960)];
    const adj = adjustTxns(txns, [{ date: '2025-08-26', ratio: 2, kind: 'bonus', source: 'auto' }]);
    expect(adj[0]).toMatchObject({ units: 40, price: 750 });
    expect(adj[1]).toMatchObject({ units: 10, price: 960 }); // bought on ex-date: already post-bonus
  });
  it('values HDFC Bank correctly after a 1:1 bonus', () => {
    const prices: Prices = {
      mf: {},
      quotes: { 'HDFCBANK.NS': { price: 1000, fetchedAt: now } },
      splits: { 'HDFCBANK.NS': { fetchedAt: now, events: parseYahooSplits({ '1756180800': { date: 1756180800, numerator: 2, denominator: 1 } }) } },
    };
    const a = mk({ type: 'stock', symbol: 'HDFCBANK.NS', txns: [buy('2024-06-03', 20, 1500)] });
    const v = valueAsset(a, prices, '2026-01-01');
    expect(v.units).toBe(40);
    expect(v.invested).toBe(30000);
    expect(v.current).toBe(40000);
    expect(v.actionsApplied).toBe(1);
  });
  it('lets a manual override ignore an auto action', () => {
    const prices: Prices = { mf: {}, quotes: {}, splits: { X: { fetchedAt: now, events: [{ date: '2025-01-01', ratio: 5, kind: 'split', source: 'auto' }] } } };
    const acts = actionsFor({ symbol: 'X', corporateActions: [{ date: '2025-01-01', ratio: 5, kind: 'split', source: 'auto', ignored: true }] }, prices);
    expect(adjustTxns([buy('2024-01-01', 1, 100)], acts)[0].units).toBe(1);
  });
  it('computes bonus and split ratios', () => {
    expect(bonusRatio(1, 1)).toBe(2);
    expect(bonusRatio(1, 2)).toBe(1.5);
    expect(splitRatio(10, 2)).toBe(5);
  });
  it('parses Yahoo split dates in IST', () => {
    expect(parseYahooSplits({ a: { date: 1756180800, numerator: 2, denominator: 1 } })[0]).toMatchObject({ date: '2025-08-26', ratio: 2 });
  });
});

describe('insights', () => {
  it('flags low emergency fund, DICGC limit and regular plans', () => {
    const prices: Prices = { mf: { A: { nav: 10, date: '2026-01-01', fetchedAt: now } }, quotes: {} };
    const assets = [
      mk({ type: 'bank', balance: 50_000, institution: 'Big Bank' }),
      mk({ type: 'fd', principal: 600_000, rate: 7, startDate: '2025-06-01', maturityDate: '2028-06-01', compounding: 'quarterly', institution: 'big bank ' }),
      mk({ type: 'mf', name: 'Some Fund - Regular Plan - Growth', schemeCode: 'A', txns: [{ id: '1', date: '2025-01-01', kind: 'buy', units: 100, price: 10 }] }),
    ];
    const ids = buildInsights(assets, prices, { monthlyExpenses: 50_000, targetAllocation: { equity: 60, debt: 25, gold: 10, real_estate: 0, cash: 5 } }, undefined, '2026-01-01').map((i) => i.id);
    expect(ids).toContain('emergency');
    expect(ids).toContain('dicgc-big bank');
    expect(ids).toContain('regular-plans');
  });
});
