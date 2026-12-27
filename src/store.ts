import { create } from 'zustand';
import type { Asset, Vault } from './types';
import {
  createKeys,
  decryptJson,
  encryptJson,
  newDeviceKey,
  portableHeader,
  setPin,
  unlockWithPassphrase,
  unlockWithPin,
  unlockWithRecovery,
  withoutPin,
  type KeyHeader,
  type VaultFile,
} from './lib/crypto';
import { loadAttempts, loadDeviceKey, loadVaultFile, resetAttempts, saveAttempts, saveDeviceKey, saveVaultFile, wipeVaultFile } from './lib/storage';
import { setMasked, uid } from './lib/format';

export function emptyVault(name: string): Vault {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    profile: {
      id: uid(),
      name,
      targetAllocation: { equity: 60, debt: 25, gold: 10, real_estate: 0, cash: 5 },
    },
    assets: [],
    prices: { mf: {}, quotes: {} },
    settings: { goldDutyPct: 6, autoLockMinutes: 10 },
    family: { members: [] },
    fundHoldings: {},
    sync: {},
  };
}

/** Wrong-PIN policy: 4 free tries, then growing waits, and after 10 the PIN is disabled. */
export const PIN_FREE_TRIES = 4;
export const PIN_MAX_TRIES = 10;
const lockoutMs = (failures: number) => (failures > PIN_FREE_TRIES ? 30_000 * 2 ** (failures - PIN_FREE_TRIES - 1) : 0);

export class PinError extends Error {
  constructor(
    message: string,
    public lockedUntil?: number,
    public disabled = false,
  ) {
    super(message);
  }
}

type Status = 'loading' | 'new' | 'locked' | 'unlocked';
export type UnlockMode = 'pin' | 'passphrase' | 'recovery';

interface State {
  status: Status;
  vault?: Vault;
  dek?: CryptoKey;
  header?: KeyHeader;
  /** How the locked vault can be opened on this device. */
  unlockMode: UnlockMode;
  /** True after unlocking by recovery code or legacy passphrase, until a PIN is set. */
  needsPin: boolean;
  masked: boolean;
  /** 'me' = only my holdings; 'family' = me plus linked members. */
  scope: 'me' | 'family';
  setScope: (s: 'me' | 'family') => void;
  refreshing: boolean;
  priceErrors: string[];
  setRefreshing: (r: boolean, errors?: string[]) => void;
  /** Set right after setup until the user confirms they saved it. */
  recoveryCode?: string;
  clearRecovery: () => void;
  init: () => Promise<void>;
  setup: (name: string, pin: string, extras?: Pick<Vault, 'identity' | 'keys'>) => Promise<string>;
  unlock: (secret: string, mode: UnlockMode) => Promise<void>;
  /** Open an encrypted backup (e.g. from Drive) with its recovery code and make it the local vault. */
  restore: (file: VaultFile, recoveryCode: string) => Promise<void>;
  setNewPin: (pin: string) => Promise<void>;
  lock: () => void;
  /** Save to IndexedDB now (e.g. before leaving the page for a Google redirect). */
  persist: () => Promise<void>;
  update: (fn: (v: Vault) => void) => void;
  /** Like update, but doesn't count as a user change (no auto-sync trigger). For sync bookkeeping. */
  updateQuiet: (fn: (v: Vault) => void) => void;
  upsertAsset: (a: Asset) => void;
  removeAsset: (id: string) => void;
  sealedFile: () => Promise<VaultFile>;
  wipe: () => Promise<void>;
  toggleMask: () => void;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;

async function deviceKey(): Promise<CryptoKey> {
  const existing = await loadDeviceKey();
  if (existing) return existing;
  const k = await newDeviceKey();
  await saveDeviceKey(k);
  return k;
}

function modeFor(header: KeyHeader | undefined, hasDeviceKey: boolean): UnlockMode {
  if (header?.byPin && hasDeviceKey) return 'pin';
  if (header?.byPass) return 'passphrase';
  return 'recovery';
}

export const useStore = create<State>((set, get) => {
  async function persistNow() {
    const { vault, dek, header } = get();
    if (!vault || !dek || !header) return;
    await saveVaultFile({ format: 'wealth-vault', header, payload: await encryptJson(dek, vault), updatedAt: vault.updatedAt });
  }
  function persistSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void persistNow(), 400);
  }
  async function saveHeaderOnly(header: KeyHeader) {
    const file = await loadVaultFile();
    if (file) await saveVaultFile({ ...file, header });
    set({ header, unlockMode: modeFor(header, !!(await loadDeviceKey())) });
  }

  return {
    status: 'loading',
    unlockMode: 'pin',
    needsPin: false,
    masked: false,
    scope: 'me',
    setScope: (scope) => set({ scope }),
    refreshing: false,
    priceErrors: [],
    setRefreshing: (refreshing, errors) => set(errors ? { refreshing, priceErrors: errors } : { refreshing }),
    clearRecovery: () => set({ recoveryCode: undefined }),

    async init() {
      const file = await loadVaultFile();
      const hasKey = !!(await loadDeviceKey());
      set({ status: file ? 'locked' : 'new', header: file?.header, unlockMode: modeFor(file?.header, hasKey) });
    },

    async setup(name, pin, extras) {
      const { dek, header, recoveryCode } = await createKeys(pin, await deviceKey());
      set({ vault: { ...emptyVault(name), ...extras }, dek, header, status: 'unlocked', recoveryCode, needsPin: false, unlockMode: 'pin' });
      await persistNow();
      await resetAttempts();
      return recoveryCode;
    },

    async unlock(secret, mode) {
      const file = await loadVaultFile();
      if (!file) throw new Error('No vault on this device');
      let dek: CryptoKey;
      if (mode === 'pin') {
        const attempts = await loadAttempts();
        if (attempts.lockedUntil && attempts.lockedUntil > Date.now()) throw new PinError('Too many wrong PINs. Wait, then try again.', attempts.lockedUntil);
        const key = await loadDeviceKey();
        if (!key) throw new PinError('This browser lost its device key. Use your recovery code.', undefined, true);
        try {
          dek = await unlockWithPin(file.header, secret, key);
        } catch {
          const failures = attempts.failures + 1;
          if (failures >= PIN_MAX_TRIES) {
            await saveHeaderOnly(withoutPin(file.header));
            await resetAttempts();
            throw new PinError(`${PIN_MAX_TRIES} wrong PINs. PIN unlock is now disabled on this device. Use your recovery code.`, undefined, true);
          }
          const wait = lockoutMs(failures);
          const lockedUntil = wait ? Date.now() + wait : undefined;
          await saveAttempts({ failures, lockedUntil });
          throw new PinError(`Wrong PIN. ${PIN_MAX_TRIES - failures} tries left before PIN unlock is disabled.`, lockedUntil);
        }
        await resetAttempts();
      } else if (mode === 'passphrase') {
        dek = await unlockWithPassphrase(file.header, secret);
      } else {
        dek = await unlockWithRecovery(file.header, secret);
      }
      const vault = await decryptJson<Vault>(dek, file.payload);
      set({ vault, dek, header: file.header, status: 'unlocked', needsPin: mode !== 'pin' });
    },

    async restore(file, recoveryCode) {
      const dek = await unlockWithRecovery(file.header, recoveryCode);
      const vault = await decryptJson<Vault>(dek, file.payload);
      set({ vault, dek, header: portableHeader(file.header), status: 'unlocked', needsPin: true });
      await persistNow();
    },

    async setNewPin(pin) {
      const { header, dek } = get();
      if (!header || !dek) return;
      set({ header: await setPin(header, dek, pin, await deviceKey()), needsPin: false, unlockMode: 'pin' });
      await persistNow();
      await resetAttempts();
    },

    async persist() {
      clearTimeout(saveTimer);
      await persistNow();
    },

    lock() {
      clearTimeout(saveTimer);
      void persistNow().finally(() => set({ vault: undefined, dek: undefined, status: 'locked' }));
    },

    update(fn) {
      const v = get().vault;
      if (!v) return;
      const next: Vault = structuredClone(v);
      fn(next);
      next.updatedAt = new Date().toISOString();
      set({ vault: next });
      persistSoon();
    },

    updateQuiet(fn) {
      const v = get().vault;
      if (!v) return;
      const next: Vault = structuredClone(v);
      fn(next);
      set({ vault: next });
      persistSoon();
    },

    upsertAsset(a) {
      get().update((v) => {
        const i = v.assets.findIndex((x) => x.id === a.id);
        const stamped = { ...a, updatedAt: new Date().toISOString() };
        if (i >= 0) v.assets[i] = stamped;
        else v.assets.push(stamped);
      });
    },

    removeAsset(id) {
      get().update((v) => {
        v.assets = v.assets.filter((x) => x.id !== id);
      });
    },

    async sealedFile() {
      const { vault, dek, header } = get();
      if (!vault || !dek || !header) throw new Error('Vault is locked');
      // Backups carry only the recovery-code wrap: the PIN never protects data off this device.
      return { format: 'wealth-vault', header: portableHeader(header), payload: await encryptJson(dek, vault), updatedAt: vault.updatedAt };
    },

    async wipe() {
      await wipeVaultFile();
      set({ vault: undefined, dek: undefined, header: undefined, status: 'new', needsPin: false });
    },

    toggleMask() {
      const m = !get().masked;
      setMasked(m);
      set({ masked: m });
    },
  };
});
