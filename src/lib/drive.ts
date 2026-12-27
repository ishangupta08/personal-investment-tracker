// Google Drive storage using the narrow `drive.file` scope: the app can only see files it
// created or files the user explicitly picks in Google Picker. Everything uploaded is already encrypted.

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    google?: any;
    gapi?: any;
  }
}

import type { Settings } from '../types';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

export interface GoogleConfig {
  clientId?: string;
  apiKey?: string;
  appId?: string;
}

/** Build-time config (.env.local) wins; Settings values are a fallback for self-hosters. */
export function googleConfig(settings?: Settings): GoogleConfig {
  const env = import.meta.env;
  return {
    clientId: env.VITE_GOOGLE_CLIENT_ID || settings?.googleClientId,
    apiKey: env.VITE_GOOGLE_API_KEY || settings?.googleApiKey,
    appId: env.VITE_GOOGLE_APP_ID || settings?.googleAppId,
  };
}

let token: { value: string; expires: number } | undefined;
const listeners = new Set<() => void>();
export const onAuthChange = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
const notify = () => listeners.forEach((f) => f());

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.appendChild(s);
  });
}

/** Ask Google for an access token. Opens a popup, so call it from a click. */
export async function signIn(clientId: string, loginHint?: string): Promise<string> {
  if (token && token.expires > Date.now() + 60_000) return token.value;
  await loadScript('https://accounts.google.com/gsi/client');
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      login_hint: loginHint,
      callback: (resp: any) => {
        if (resp.error) return reject(new Error(resp.error_description || resp.error));
        token = { value: resp.access_token, expires: Date.now() + resp.expires_in * 1000 };
        notify();
        resolve(resp.access_token);
      },
      error_callback: (err: any) =>
        reject(
          new PopupError(
            err?.type === 'popup_failed_to_open'
              ? 'The Google window was blocked.'
              : 'The Google window closed before sign-in finished.',
          ),
        ),
    });
    client.requestAccessToken({ prompt: '' });
  });
}

/** Popup sign-in failed (blocked, closed, or the browser cut the link back to this page). */
export class PopupError extends Error {}

// ---- Same-window sign-in (redirect). Used when popups don't work: some embedded browsers and
// installed mobile apps. The page navigates to Google and comes back with the token in the URL.

const PENDING_KEY = 'wv-google-pending';
let pendingAction: string | undefined;

/** Leave for Google's sign-in page. `action` is resumed after coming back (see takePendingAction). */
export function signInWithRedirect(clientId: string, action: string, loginHint?: string) {
  const state = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const returnTo = location.hash.replace(/^#/, '') || '/';
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state, action, returnTo }));
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: location.origin + '/',
    response_type: 'token',
    scope: SCOPE,
    include_granted_scopes: 'true',
    state,
  });
  if (loginHint) params.set('login_hint', loginHint);
  location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
}

/**
 * Call once at startup, before the router reads the URL. Picks up a token Google put in the URL
 * hash, checks it belongs to the sign-in we started (state), and restores the app's route.
 * Returns an error message if Google reported one.
 */
let redirectError: string | undefined;
/** Error from a redirect sign-in that just returned, once. */
export function takeRedirectError(): string | undefined {
  const e = redirectError;
  redirectError = undefined;
  return e;
}

export function consumeRedirect(): void {
  redirectError = parseRedirect();
}

function parseRedirect(): string | undefined {
  const hash = location.hash.slice(1);
  if (!/(^|&)(access_token|error)=/.test(hash)) return;
  const p = new URLSearchParams(hash);
  let pending: { state: string; action: string; returnTo: string } | undefined;
  try {
    pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') ?? undefined;
  } catch {
    /* ignore */
  }
  sessionStorage.removeItem(PENDING_KEY);
  history.replaceState(null, '', location.pathname + '#' + (pending?.returnTo ?? '/'));
  if (!pending || p.get('state') !== pending.state) return 'Google sign-in could not be verified. Please try again.';
  if (p.get('error')) return p.get('error') === 'access_denied' ? 'Google sign-in was cancelled or not allowed.' : `Google sign-in failed: ${p.get('error')}`;
  token = { value: p.get('access_token')!, expires: Date.now() + Number(p.get('expires_in') ?? 3600) * 1000 };
  pendingAction = pending.action;
  notify();
}

/** The action that started a redirect sign-in, once. */
export function takePendingAction(): string | undefined {
  const a = pendingAction;
  pendingAction = undefined;
  return a;
}

export function signOut() {
  if (token && window.google) window.google.accounts.oauth2.revoke(token.value, () => {});
  token = undefined;
  notify();
}

export const isSignedIn = () => !!token && token.expires > Date.now();

export class DriveError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function api(path: string, init: RequestInit & { base?: string } = {}) {
  if (!isSignedIn()) throw new Error('Connect Google Drive first');
  const r = await fetch(`${init.base ?? API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token!.value}`, ...(init.headers ?? {}) },
  });
  if (!r.ok) {
    const body = await r.text();
    throw new DriveError(r.status, `Google Drive error ${r.status}: ${body.slice(0, 200)}`);
  }
  return r;
}

export async function whoAmI(): Promise<{ email: string; name: string; picture?: string }> {
  const r = await api('/about?fields=user(displayName,emailAddress,photoLink)');
  const u = (await r.json()).user;
  return { email: u.emailAddress, name: u.displayName, picture: u.photoLink };
}

export async function findFile(name: string): Promise<string | undefined> {
  const q = encodeURIComponent(`name='${name.replace(/'/g, "\\'")}' and trashed=false and 'me' in owners`);
  const r = await api(`/files?q=${q}&fields=files(id,modifiedTime)&orderBy=modifiedTime desc`);
  const j = await r.json();
  return j.files?.[0]?.id;
}

/** Create or overwrite a JSON file. Returns its id. */
export async function saveFile(name: string, content: unknown, fileId?: string): Promise<string> {
  const body = JSON.stringify(content);
  if (fileId) {
    try {
      await api(`/files/${fileId}?uploadType=media`, { base: UPLOAD, method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
      return fileId;
    } catch (e) {
      if (!(e instanceof DriveError && e.status === 404)) throw e; // deleted in Drive: create a new one
    }
  }
  const boundary = 'wv' + Math.random().toString(36).slice(2);
  const multipart =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    JSON.stringify({ name, mimeType: 'application/json', description: 'Encrypted Personal Investment Tracker data' }) +
    `\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
  const r = await api(`/files?uploadType=multipart&fields=id`, {
    base: UPLOAD,
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipart,
  });
  return (await r.json()).id;
}

/** Move a file to Drive's trash (recoverable there for 30 days). */
export async function trashFile(fileId: string) {
  await api(`/files/${fileId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
}

export async function readFile<T>(fileId: string): Promise<T> {
  const r = await api(`/files/${fileId}?alt=media`);
  return r.json();
}

/** Google's record of who owns a file. Used to check a family file really comes from the claimed person. */
export async function fileOwnerEmail(fileId: string): Promise<string | undefined> {
  const r = await api(`/files/${fileId}?fields=owners(emailAddress)`);
  return (await r.json()).owners?.[0]?.emailAddress;
}

/** Give a person read-only access to my file. Google emails them, with `message` included. */
export async function shareFile(fileId: string, email: string, message: string) {
  const q = `sendNotificationEmail=true&emailMessage=${encodeURIComponent(message)}`;
  await api(`/files/${fileId}/permissions?${q}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'reader', type: 'user', emailAddress: email }),
  });
}

export async function unshareFile(fileId: string, email: string) {
  const r = await api(`/files/${fileId}/permissions?fields=permissions(id,emailAddress,role)`);
  const perms: { id: string; emailAddress?: string; role: string }[] = (await r.json()).permissions ?? [];
  for (const p of perms) if (p.role !== 'owner' && p.emailAddress?.toLowerCase() === email.toLowerCase()) await api(`/files/${fileId}/permissions/${p.id}`, { method: 'DELETE' });
}

/**
 * Let the user pick files shared with them. Picking is what grants this app access under drive.file,
 * so it doubles as the user's explicit approval. `fileIds` narrows the picker to known files.
 */
export async function pickSharedFiles(cfg: GoogleConfig, opts: { title: string; fileIds?: string[]; query?: string }): Promise<{ id: string; name: string }[]> {
  if (!isSignedIn()) throw new Error('Connect Google Drive first');
  if (!cfg.apiKey || !cfg.appId) throw new Error('Google API key and project number are missing (see README).');
  await loadScript('https://apis.google.com/js/api.js');
  await new Promise<void>((res) => window.gapi.load('picker', () => res()));
  const g = window.google.picker;
  return new Promise((resolve) => {
    const view = new g.DocsView(g.ViewId.DOCS).setIncludeFolders(false).setMode(g.DocsViewMode.LIST);
    if (opts.fileIds?.length) view.setFileIds(opts.fileIds.join(','));
    else {
      view.setOwnedByMe(false);
      if (opts.query) view.setQuery(opts.query);
    }
    const picker = new g.PickerBuilder()
      .setTitle(opts.title)
      .addView(view)
      .enableFeature(g.Feature.MULTISELECT_ENABLED)
      .setOAuthToken(token!.value)
      .setDeveloperKey(cfg.apiKey)
      .setAppId(cfg.appId)
      .setCallback((data: any) => {
        if (data.action === g.Action.PICKED) resolve(data.docs.map((d: any) => ({ id: d.id, name: d.name })));
        else if (data.action === g.Action.CANCEL) resolve([]);
      })
      .build();
    picker.setVisible(true);
  });
}
