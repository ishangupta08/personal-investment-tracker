import { get, set, del } from 'idb-keyval';
import type { VaultFile } from './crypto';

const KEY = 'wealth-vault-v1';
const DEVICE_KEY = 'wealth-device-key';
const ATTEMPTS_KEY = 'wealth-pin-attempts';

export const loadVaultFile = () => get<VaultFile>(KEY);
export const saveVaultFile = (f: VaultFile) => set(KEY, f);
export async function wipeVaultFile() {
  await Promise.all([del(KEY), del(DEVICE_KEY), del(ATTEMPTS_KEY)]);
}

/** The non-extractable device key. IndexedDB stores CryptoKey objects without exposing their bytes to scripts. */
export const loadDeviceKey = () => get<CryptoKey>(DEVICE_KEY);
export const saveDeviceKey = (k: CryptoKey) => set(DEVICE_KEY, k);

export interface PinAttempts {
  failures: number;
  lockedUntil?: number; // epoch ms
}
export const loadAttempts = async (): Promise<PinAttempts> => (await get<PinAttempts>(ATTEMPTS_KEY)) ?? { failures: 0 };
export const saveAttempts = (a: PinAttempts) => set(ATTEMPTS_KEY, a);
export const resetAttempts = () => del(ATTEMPTS_KEY);

export function downloadJson(filename: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
