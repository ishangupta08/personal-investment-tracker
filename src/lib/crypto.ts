// Envelope encryption: a random data key (DEK) encrypts the vault with AES-256-GCM.
// The DEK is wrapped two ways:
//  - by a random recovery code (high entropy). This is the only wrap included in backups
//    and Drive files, so a stolen backup cannot be brute-forced through the short PIN.
//  - on this device only, by the 6-digit PIN *and* a non-extractable device key that the
//    browser keeps in IndexedDB. A 6-digit PIN alone has just a million combinations, so it
//    must never be the only thing protecting data that could leave the device.

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const PBKDF2_ITERATIONS = 600_000;

export interface Sealed {
  iv: string;
  ct: string;
}
export interface KeyHeader {
  v: 1 | 2;
  iter: number;
  recoverySalt: string;
  byRecovery: Sealed;
  /** Device-only PIN wrap: PIN-derived key, then the device key. Stripped from backups. */
  pinSalt?: string;
  byPin?: Sealed;
  /** Legacy (v1) passphrase wrap, kept only until the user sets a PIN. */
  passSalt?: string;
  byPass?: Sealed;
}
export interface VaultFile {
  format: 'wealth-vault';
  header: KeyHeader;
  payload: Sealed;
  updatedAt: string;
}
export function toB64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64(s: string): Uint8Array {
  const norm = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(norm + '='.repeat((4 - (norm.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const rand = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));

async function deriveKey(secret: string, salt: Uint8Array, iter: number): Promise<CryptoKey> {
  const base = await subtle.importKey('raw', enc.encode(secret.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function seal(key: CryptoKey, data: Uint8Array): Promise<Sealed> {
  const iv = rand(12);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
  return { iv: toB64(iv), ct: toB64(ct) };
}
async function open(key: CryptoKey, s: Sealed): Promise<Uint8Array> {
  return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(s.iv) }, key, fromB64(s.ct)));
}

async function importDek(raw: Uint8Array): Promise<CryptoKey> {
  return subtle.importKey('raw', raw, 'AES-GCM', true, ['encrypt', 'decrypt']);
}

/** Recovery code: 24 random bytes as 8 groups of base32-ish characters. */
function makeRecoveryCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = rand(32);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  return chars.match(/.{4}/g)!.join('-');
}
const normRecovery = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export const PIN_RE = /^\d{6}$/;

/** Reject PINs that are trivially guessable. Returns an error message, or undefined if fine. */
export function weakPinReason(pin: string): string | undefined {
  if (!PIN_RE.test(pin)) return 'Enter exactly 6 digits';
  if (/^(\d)\1{5}$/.test(pin)) return 'Avoid repeating one digit';
  const d = [...pin].map(Number);
  const steps = d.slice(1).map((x, i) => x - d[i]);
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) return 'Avoid sequences like 123456';
  if (/^(\d\d)\1\1$/.test(pin) || /^(\d{3})\1$/.test(pin)) return 'Avoid repeating patterns';
  return undefined;
}

/** Non-extractable AES key bound to this browser profile. Stored as a CryptoKey object, never as bytes. */
export function newDeviceKey(): Promise<CryptoKey> {
  return subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']) as Promise<CryptoKey>;
}

async function wrapForPin(rawDek: Uint8Array, pin: string, deviceKey: CryptoKey, iter: number) {
  const pinSalt = rand(16);
  const inner = await seal(await deriveKey(pin, pinSalt, iter), rawDek);
  const byPin = await seal(deviceKey, enc.encode(JSON.stringify(inner)));
  return { pinSalt: toB64(pinSalt), byPin };
}

export async function createKeys(pin: string, deviceKey: CryptoKey): Promise<{ dek: CryptoKey; header: KeyHeader; recoveryCode: string }> {
  const rawDek = rand(32);
  const dek = await importDek(rawDek);
  const recoverySalt = rand(16);
  const recoveryCode = makeRecoveryCode();
  const header: KeyHeader = {
    v: 2,
    iter: PBKDF2_ITERATIONS,
    recoverySalt: toB64(recoverySalt),
    byRecovery: await seal(await deriveKey(normRecovery(recoveryCode), recoverySalt, PBKDF2_ITERATIONS), rawDek),
    ...(await wrapForPin(rawDek, pin, deviceKey, PBKDF2_ITERATIONS)),
  };
  return { dek, header, recoveryCode };
}

export async function unlockWithPin(header: KeyHeader, pin: string, deviceKey: CryptoKey): Promise<CryptoKey> {
  if (!header.byPin || !header.pinSalt) throw new Error('No PIN set on this device');
  const inner = JSON.parse(dec.decode(await open(deviceKey, header.byPin))) as Sealed;
  const kek = await deriveKey(pin, fromB64(header.pinSalt), header.iter);
  return importDek(await open(kek, inner));
}

/** Legacy v1 vaults only. */
export async function unlockWithPassphrase(header: KeyHeader, passphrase: string): Promise<CryptoKey> {
  if (!header.byPass || !header.passSalt) throw new Error('No passphrase on this vault');
  const kek = await deriveKey(passphrase, fromB64(header.passSalt), header.iter);
  return importDek(await open(kek, header.byPass));
}

export async function unlockWithRecovery(header: KeyHeader, code: string): Promise<CryptoKey> {
  const kek = await deriveKey(normRecovery(code), fromB64(header.recoverySalt), header.iter);
  return importDek(await open(kek, header.byRecovery));
}

/** Set or change the device PIN. Also drops any legacy passphrase wrap. */
export async function setPin(header: KeyHeader, dek: CryptoKey, pin: string, deviceKey: CryptoKey): Promise<KeyHeader> {
  const raw = new Uint8Array(await subtle.exportKey('raw', dek));
  const { passSalt: _s, byPass: _p, ...rest } = header;
  return { ...rest, v: 2, ...(await wrapForPin(raw, pin, deviceKey, header.iter)) };
}

/** Header for anything that leaves the device (backups, Drive): recovery-code wrap only. */
export function portableHeader(header: KeyHeader): KeyHeader {
  const { pinSalt: _a, byPin: _b, passSalt: _c, byPass: _d, ...rest } = header;
  return { ...rest, v: 2 };
}

/** Drop the PIN wrap (after too many wrong attempts). */
export function withoutPin(header: KeyHeader): KeyHeader {
  const { pinSalt: _a, byPin: _b, ...rest } = header;
  return rest;
}

export async function encryptJson(key: CryptoKey, value: unknown): Promise<Sealed> {
  return seal(key, enc.encode(JSON.stringify(value)));
}
export async function decryptJson<T>(key: CryptoKey, s: Sealed): Promise<T> {
  return JSON.parse(dec.decode(await open(key, s))) as T;
}

// ---------------------------------------------------------------------------------------------
// Family sharing. Each person has an ECDH P-256 key pair (private half lives inside their
// encrypted vault). A family file's content is encrypted once with a random content key, and
// that key is wrapped separately for every approved member using an ECDH-derived pair key.
// Only people the owner approved can decrypt it, even if the Drive file itself leaks.

export interface IdentityKeys {
  publicKey: string; // raw uncompressed point, base64url
  privateKey: JsonWebKey;
}

export interface FamilyFile {
  format: 'wealth-family';
  v: 2;
  owner: { profileId: string; name: string; email: string };
  publicKey: string;
  recipients: Record<string, Sealed>; // recipient fingerprint -> wrapped content key
  payload: Sealed;
  updatedAt: string;
}

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;

export async function newIdentityKeys(): Promise<IdentityKeys> {
  const kp = (await subtle.generateKey(ECDH, true, ['deriveBits'])) as CryptoKeyPair;
  return {
    publicKey: toB64(new Uint8Array(await subtle.exportKey('raw', kp.publicKey))),
    privateKey: await subtle.exportKey('jwk', kp.privateKey),
  };
}

/** Short, stable id for a public key. */
export async function fingerprint(publicKey: string): Promise<string> {
  return toB64(new Uint8Array(await subtle.digest('SHA-256', fromB64(publicKey)))).slice(0, 22);
}

async function pairKey(mine: IdentityKeys, theirPublicKey: string): Promise<CryptoKey> {
  const priv = await subtle.importKey('jwk', mine.privateKey, ECDH, false, ['deriveBits']);
  const pub = await subtle.importKey('raw', fromB64(theirPublicKey), ECDH, false, []);
  const shared = await subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const [a, b] = [await fingerprint(mine.publicKey), await fingerprint(theirPublicKey)].sort();
  const hkdf = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(`wealth-family-v2|${a}|${b}`) },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function sealFamilyFile(owner: FamilyFile['owner'], keys: IdentityKeys, recipientKeys: string[], data: unknown): Promise<FamilyFile> {
  const raw = rand(32);
  const contentKey = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const recipients: Record<string, Sealed> = {};
  for (const pk of new Set(recipientKeys)) recipients[await fingerprint(pk)] = await seal(await pairKey(keys, pk), raw);
  return {
    format: 'wealth-family',
    v: 2,
    owner,
    publicKey: keys.publicKey,
    recipients,
    payload: await seal(contentKey, enc.encode(JSON.stringify(data))),
    updatedAt: new Date().toISOString(),
  };
}

/** Decrypt a family file addressed to me. Returns undefined when the owner hasn't added me (yet). */
export async function openFamilyFile<T>(file: FamilyFile, keys: IdentityKeys): Promise<T | undefined> {
  if (file?.format !== 'wealth-family' || file.v !== 2) throw new Error('Not a Personal Investment Tracker family file');
  const wrapped = file.recipients[await fingerprint(keys.publicKey)];
  if (!wrapped) return undefined;
  const raw = await open(await pairKey(keys, file.publicKey), wrapped);
  const contentKey = await subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  return JSON.parse(dec.decode(await open(contentKey, file.payload))) as T;
}

// Share code: who I am and where my family file lives. Not secret: it only lets someone *ask*.
export function makeShareCode(email: string, fileId: string): string {
  return 'WV-' + toB64(enc.encode(`${email}|${fileId}`));
}
export function parseShareCode(code: string): { email: string; fileId: string } {
  const c = code.trim().replace(/\s+/g, '');
  if (!c.startsWith('WV-')) throw new Error('That isn’t a Personal Investment Tracker code. It starts with WV-');
  let text: string;
  try {
    text = dec.decode(fromB64(c.slice(3)));
  } catch {
    throw new Error('The code looks incomplete. Copy the whole code.');
  }
  const [email, fileId] = text.split('|');
  if (!email?.includes('@') || !fileId || fileId.length < 10) throw new Error('The code looks incomplete. Copy the whole code.');
  return { email, fileId };
}
