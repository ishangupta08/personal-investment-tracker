// Core data model. Everything in `Vault` is encrypted at rest (on device and in Drive).

export type AssetType =
  | 'mf'
  | 'stock'
  | 'gold'
  | 'epf'
  | 'ppf'
  | 'nps'
  | 'bank'
  | 'fd'
  | 'rd'
  | 'bond'
  | 'real_estate'
  | 'other';

export type AssetClass ='equity' | 'debt' | 'gold' | 'real_estate' | 'cash';

// Order matches the chart palette slots (validated for colour-blind separation in this order).
export const ASSET_CLASSES: AssetClass[] = ['equity', 'real_estate', 'debt', 'gold', 'cash'];

export interface Txn {
  id: string;
  date: string; // yyyy-mm-dd
  kind: 'buy' | 'sell';
  units: number; // units, shares or grams
  price: number; // per unit, INR
}

/** Stock split or bonus issue. `ratio` = shares after ÷ shares before (2:1 split → 2, 1:1 bonus → 2). */
export interface CorporateAction {
  date: string; // ex-date, yyyy-mm-dd
  ratio: number;
  kind: 'split' | 'bonus';
  label?: string; // e.g. "1:1 bonus", "10 → 1 face value"
  source: 'auto' | 'manual';
  ignored?: boolean; // user marked an auto-detected action as wrong
}

export interface SipPlan {
  amount: number;
  day: number; // 1-28
  startDate: string;
  endDate?: string;
  active: boolean;
}

export interface Asset {
  id: string;
  type: AssetType;
  name: string;
  notes?: string;
  nominee?: string;
  createdAt: string;
  updatedAt: string;
  // Market-linked (mf, stock, gold, bond)
  txns?: Txn[];

  // Mutual funds
  schemeCode?: string; // mfapi.in / AMFI scheme code
  isin?: string;
  folio?: string;
  category?: string; // e.g. "Equity Scheme - Large Cap Fund"
  plan?: 'direct' | 'regular';
  sip?: SipPlan;

  // Stocks / ETFs
  symbol?: string; // Yahoo symbol, e.g. RELIANCE.NS
  corporateActions?: CorporateAction[]; // manual entries, plus overrides of auto-detected ones

  // Gold
  goldForm?: 'physical' | 'digital' | 'sgb';
  purity?: 24 | 22 | 18;

  // Balance-based (epf, ppf, nps, bank, real_estate, other)
  balance?: number;
  asOf?: string;
  invested?: number;
  monthlyContribution?: number;
  equityPct?: number; // NPS equity share, 0-100
  assetClass?: AssetClass; // for 'other' / real estate override

  // Deposits and bonds
  institution?: string;
  principal?: number;
  rate?: number; // annual %, also used for EPF/PPF/bank accrual
  startDate?: string;
  maturityDate?: string;
  compounding?: 'monthly' | 'quarterly' | 'yearly' | 'payout';
  monthlyDeposit?: number; // RD
  faceValue?: number; // bond, per unit
  currentPrice?: number; // bond, manual per unit
}

export interface Profile {
  id: string;
  name: string;
  monthlyExpenses?: number;
  targetAllocation: Record<AssetClass, number>; // percentages, sum 100
}

export interface MfPrice {
  nav: number;
  date: string;
  fetchedAt: string;
  name?: string;
  category?: string;
}
export interface Quote {
  price: number;
  prevClose?: number;
  fetchedAt: string;
}
export interface Prices {
  mf: Record<string, MfPrice>;
  quotes: Record<string, Quote>;
  gold?: { perGram24: number; fetchedAt: string; source: 'market' | 'manual' };
  /** Split/bonus history per Yahoo symbol, refreshed daily. */
  splits?: Record<string, { fetchedAt: string; events: CorporateAction[] }>;
}

export interface FundHolding {
  name: string;
  isin?: string;
  symbol?: string;
  weight: number; // % of fund
}
export interface FundHoldings {
  asOf: string;
  holdings: FundHolding[];
}

export interface FamilySnapshot {
  format: 'wealth-family-snapshot';
  profileId: string;
  name: string;
  exportedAt: string;
  assets: Asset[];
  prices: Prices;
  fundHoldings?: Record<string, FundHoldings>;
}

/**
 * A partner link. Statuses:
 *  - requested: I entered their code and shared my file with them; they haven't approved yet
 *  - approved:  I approved their request; waiting for them to finish ("Complete link")
 *  - linked:    both sides can read each other
 */
export interface LinkedMember {
  email: string;
  name: string;
  fileId: string; // their family file in their Drive
  publicKey?: string;
  profileId?: string;
  status: 'requested' | 'approved' | 'linked';
  since: string;
  lastFetched?: string;
  snapshot?: FamilySnapshot;
}

export interface GoogleIdentity {
  email: string;
  name: string;
  picture?: string;
}

export interface Settings {
  relayUrl?: string;
  goldDutyPct: number; // import duty used to convert international to Indian spot
  manualGoldPerGram?: number;
  googleClientId?: string;
  googleApiKey?: string;
  googleAppId?: string; // Cloud project number, needed by Google Picker
  driveBackup?: boolean; // opt-in: keep an encrypted copy of the whole vault in Google Drive
  autoLockMinutes: number;
}

export interface SyncState {
  backupFileId?: string;
  snapshotFileId?: string; // my family file; its id is part of my share code
  lastPush?: string;
}

export interface Vault {
  version: 1;
  updatedAt: string;
  profile: Profile;
  assets: Asset[];
  prices: Prices;
  settings: Settings;
  family: { members: LinkedMember[] };
  identity?: GoogleIdentity; // set when the vault is connected to Google Drive
  keys?: import('./lib/crypto').IdentityKeys; // family-sharing key pair
  fundHoldings: Record<string, FundHoldings>; // by schemeCode
  sync: SyncState;
  history?: { date: string; value: number; invested: number }[]; // one point per day, my holdings only
  /** Market peer metrics for percentile ranks (public data), refreshed every few days. */
  peerCache?: Record<string, import('./lib/history').PeerSet>;
  /** Company fundamentals of industry peers (public data), refreshed weekly. */
  fundCache?: Record<string, import('./lib/fundamentals').FundamentalsSet>;
}

export const TYPE_LABEL: Record<AssetType, string> = {
  mf: 'Mutual fund / SIP',
  stock: 'Stock / ETF',
  gold: 'Gold',
  epf: 'EPF',
  ppf: 'PPF',
  nps: 'NPS',
  bank: 'Bank account',
  fd: 'Fixed deposit',
  rd: 'Recurring deposit',
  bond: 'Bond',
  real_estate: 'Real estate',
  other: 'Other',
};

export const CLASS_LABEL: Record<AssetClass, string> = {
  equity: 'Equity',
  debt: 'Debt',
  gold: 'Gold',
  real_estate: 'Real estate',
  cash: 'Cash',
};
