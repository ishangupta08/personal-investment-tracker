// Google Drive sync and the partner-linking handshake.
//
//   1. Each person has a family file in their own Drive and a share code (email + file id).
//   2. B enters A's code  -> B shares B's family file with A (Google emails A).        B: requested
//   3. A "Check requests"  -> picks B's file in Google Picker, confirms                 A: approved
//      A's file is re-encrypted to include B, and shared with B (Google emails B).
//   4. B "Complete link"   -> picks A's file, reads A's key, re-encrypts B's file for A. B: linked
//   5. A's next refresh can decrypt B's file.                                            A: linked
//
// Nobody can read anyone's data without the owner's approval: files are shared per person by
// Drive *and* encrypted per approved person.

import { useStore } from '../store';
import type { FamilySnapshot, LinkedMember } from '../types';
import {
  fileOwnerEmail,
  findFile,
  googleConfig,
  isSignedIn,
  pickSharedFiles,
  readFile,
  saveFile,
  shareFile,
  signIn,
  signInWithRedirect,
  trashFile,
  unshareFile,
  whoAmI,
  DriveError,
  PopupError,
} from './drive';
import { BACKUP_FILE_NAME, familyFileName, makeSnapshot } from './family';
import { makeShareCode, newIdentityKeys, openFamilyFile, parseShareCode, sealFamilyFile, type FamilyFile, type VaultFile } from './crypto';

const vault = () => {
  const v = useStore.getState().vault;
  if (!v) throw new Error('Vault is locked');
  return v;
};
const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** Popup sign-in didn't work; the UI can offer `redirectSignIn(action)` to sign in in this window. */
export class NeedsRedirect extends Error {
  constructor(
    message: string,
    public action: string,
  ) {
    super(message);
  }
}

async function popupSignIn(clientId: string, action: string, hint?: string) {
  try {
    await signIn(clientId, hint);
  } catch (e) {
    if (e instanceof PopupError) throw new NeedsRedirect(`${e.message} You can sign in in this window instead.`, action);
    throw e;
  }
}

/** Sign in by leaving the page for Google. Saves the vault first; `action` resumes on return. */
export async function redirectSignIn(action: string): Promise<void> {
  const st = useStore.getState();
  const clientId = googleConfig(st.vault?.settings).clientId;
  if (!clientId) throw new Error('Google isn’t configured for this app yet.');
  if (st.vault) await st.persist();
  signInWithRedirect(clientId, action, st.vault?.identity?.email);
}

/** Sign in and make sure this vault has a Google identity and a family key pair. */
export async function connectGoogle(action = 'connect'): Promise<void> {
  const v = vault();
  const cfg = googleConfig(v.settings);
  if (!cfg.clientId) throw new Error('Google isn’t configured for this app yet (see README → Google Drive setup).');
  if (!isSignedIn()) await popupSignIn(cfg.clientId, action, v.identity?.email);
  const me = await whoAmI();
  if (v.identity && !same(v.identity.email, me.email))
    throw new Error(`This vault belongs to ${v.identity.email}. You signed in as ${me.email}.`);
  const keys = v.keys ?? (await newIdentityKeys());
  useStore.getState().updateQuiet((d) => {
    d.identity = me;
    d.keys = keys;
  });
}

async function ensureConnected() {
  if (!isSignedIn() || !vault().identity) await connectGoogle();
}

/** Publish my family file, encrypted for every member I've approved or linked with. */
export async function publishFamilyFile(): Promise<string> {
  await ensureConnected();
  const v = vault();
  const recipients = v.family.members.filter((m) => m.publicKey && m.status !== 'requested').map((m) => m.publicKey!);
  const file = await sealFamilyFile({ profileId: v.profile.id, name: v.profile.name, email: v.identity!.email }, v.keys!, recipients, makeSnapshot(v));
  const id = await saveFile(familyFileName(v), file, v.sync.snapshotFileId ?? (await findFile(familyFileName(v))));
  if (id !== v.sync.snapshotFileId) useStore.getState().updateQuiet((d) => void (d.sync.snapshotFileId = id));
  return id;
}

/** Upload the encrypted vault backup. Only runs when the user turned on Drive backup. */
export async function backupToDrive(): Promise<void> {
  await ensureConnected();
  const st = useStore.getState();
  const v = vault();
  const backupFileId = await saveFile(BACKUP_FILE_NAME, await st.sealedFile(), v.sync.backupFileId ?? (await findFile(BACKUP_FILE_NAME)));
  st.updateQuiet((d) => {
    d.sync.backupFileId = backupFileId;
    d.sync.lastPush = new Date().toISOString();
  });
}

/** Whatever this vault has opted into: the backup (if enabled) and the family file (if linking was started). */
export async function syncToDrive(): Promise<void> {
  const v = vault();
  if (v.settings.driveBackup) await backupToDrive();
  if (v.sync.snapshotFileId || v.family.members.length) await publishFamilyFile();
}

/** Turn Drive backup off, optionally moving the existing backup file to Drive's trash. */
export async function disableDriveBackup(removeExisting: boolean): Promise<void> {
  if (removeExisting) {
    await ensureConnected();
    const id = vault().sync.backupFileId ?? (await findFile(BACKUP_FILE_NAME));
    if (id) await trashFile(id);
  }
  useStore.getState().update((d) => {
    d.settings.driveBackup = false;
    if (removeExisting) d.sync.backupFileId = undefined;
  });
}

export async function fetchDriveBackup(): Promise<VaultFile | undefined> {
  await ensureConnected();
  const id = await findFile(BACKUP_FILE_NAME);
  return id ? readFile<VaultFile>(id) : undefined;
}

/** For onboarding before a vault exists: sign in, and look for an existing backup. */
export async function signInForSetup(): Promise<{ identity: { email: string; name: string; picture?: string }; backup?: VaultFile }> {
  const cfg = googleConfig();
  if (!cfg.clientId) throw new Error('Google isn’t configured for this app yet (see README → Google Drive setup).');
  if (!isSignedIn()) await popupSignIn(cfg.clientId, 'setup');
  const identity = await whoAmI();
  const id = await findFile(BACKUP_FILE_NAME);
  return { identity, backup: id ? await readFile<VaultFile>(id) : undefined };
}

export async function myShareCode(): Promise<string> {
  const v = vault();
  const id = v.sync.snapshotFileId ?? (await publishFamilyFile());
  return makeShareCode(v.identity!.email, id);
}

// Quiet: membership changes are published explicitly, and refreshes shouldn't trigger a re-upload.
function upsertMember(m: LinkedMember) {
  useStore.getState().updateQuiet((d) => {
    const i = d.family.members.findIndex((x) => same(x.email, m.email));
    if (i >= 0) d.family.members[i] = { ...d.family.members[i], ...m };
    else d.family.members.push(m);
  });
}

/** Step 2: I entered my partner's code. */
export async function requestLink(code: string): Promise<string> {
  const { email, fileId } = parseShareCode(code);
  await ensureConnected();
  const v = vault();
  if (same(email, v.identity!.email)) throw new Error('That’s your own code. Enter your partner’s code.');
  const existing = v.family.members.find((m) => same(m.email, email));
  if (existing?.status === 'linked') return `You’re already linked with ${existing.name}.`;
  const myFile = await publishFamilyFile();
  await shareFile(myFile, email, `${v.profile.name} wants to link Personal Investment Tracker with you. Open Personal Investment Tracker → Family → Check requests to approve.`);
  upsertMember({ email, name: existing?.name ?? email.split('@')[0], fileId, status: existing?.status ?? 'requested', since: new Date().toISOString() });
  return `Request sent to ${email}. Google has emailed them. Once they approve, you’ll get an email from Google too. Then click “Complete link”.`;
}

export interface IncomingRequest {
  fileId: string;
  file: FamilyFile;
}

/** Step 3a: find requests (family files shared with me). Picking is the user's explicit choice. */
export async function checkRequests(): Promise<IncomingRequest[]> {
  await ensureConnected();
  const v = vault();
  const picked = await pickSharedFiles(googleConfig(v.settings), { title: 'Pick the Personal Investment Tracker request(s) to review', query: 'wealth-family' });
  const out: IncomingRequest[] = [];
  for (const p of picked) {
    const file = await readFile<FamilyFile>(p.id);
    if (file?.format !== 'wealth-family' || file.v !== 2) throw new Error(`${p.name} isn’t a Personal Investment Tracker family file.`);
    const owner = await fileOwnerEmail(p.id);
    if (!same(owner, file.owner.email)) throw new Error(`${p.name} claims to be from ${file.owner.email} but is owned by ${owner}. Ignored.`);
    if (same(owner, v.identity!.email)) continue;
    out.push({ fileId: p.id, file });
  }
  return out;
}

/** Step 3b: approve a request. Shares my data with them, encrypted to their key. */
export async function approveRequest(req: IncomingRequest): Promise<string> {
  const { file, fileId } = req;
  upsertMember({
    email: file.owner.email,
    name: file.owner.name,
    fileId,
    publicKey: file.publicKey,
    profileId: file.owner.profileId,
    status: 'approved',
    since: new Date().toISOString(),
  });
  const myFile = await publishFamilyFile();
  const v = vault();
  await shareFile(myFile, file.owner.email, `${v.profile.name} approved your Personal Investment Tracker link. Open Personal Investment Tracker → Family → Complete link.`);
  await refreshMember(file.owner.email);
  return `Approved ${file.owner.name}. They’ll see your investments after they click “Complete link”; you’ll see theirs then too.`;
}

/** Step 4: after my partner approved, open their file (one Picker click grants access) and finish. */
export async function completeLink(email: string): Promise<string> {
  await ensureConnected();
  const v = vault();
  const m = v.family.members.find((x) => same(x.email, email));
  if (!m) throw new Error('Unknown member');
  const picked = await pickSharedFiles(googleConfig(v.settings), { title: `Open ${m.name}’s Personal Investment Tracker file`, fileIds: [m.fileId] });
  if (!picked.length) return '';
  const res = await refreshMember(email);
  if (res === 'not-shared') throw new Error(`${m.name} hasn’t approved yet. Ask them to open Family → Check requests.`);
  return res === 'linked' ? `Linked with ${vault().family.members.find((x) => same(x.email, email))!.name}.` : 'Almost there: they need to refresh once on their side.';
}

/** Read one member's family file. Learns their key, and re-publishes mine for them the first time. */
async function refreshMember(email: string): Promise<'linked' | 'waiting' | 'not-shared'> {
  const v = vault();
  const m = v.family.members.find((x) => same(x.email, email));
  if (!m) return 'waiting';
  let file: FamilyFile;
  try {
    file = await readFile<FamilyFile>(m.fileId);
  } catch (e) {
    if (e instanceof DriveError && (e.status === 404 || e.status === 403)) return 'not-shared';
    throw e;
  }
  const owner = await fileOwnerEmail(m.fileId);
  if (!same(owner, m.email) || !same(file.owner.email, m.email)) throw new Error(`The file for ${m.email} is owned by ${owner}. Not trusted.`);
  const learnedKey = !m.publicKey;
  const snapshot = await openFamilyFile<FamilySnapshot>(file, v.keys!);
  upsertMember({
    ...m,
    name: file.owner.name,
    profileId: file.owner.profileId,
    publicKey: file.publicKey,
    // I can read them, and (since I know their key) my file includes them: linked both ways.
    status: snapshot ? 'linked' : m.status === 'requested' ? 'approved' : m.status,
    snapshot: snapshot ?? m.snapshot,
    lastFetched: new Date().toISOString(),
  });
  if (learnedKey || m.status === 'requested') await publishFamilyFile();
  return snapshot ? 'linked' : 'waiting';
}

/** Refresh everyone I can read. Returns per-member problems. */
export async function refreshFamily(): Promise<string[]> {
  await ensureConnected();
  const errors: string[] = [];
  for (const m of vault().family.members) {
    if (m.status === 'requested') continue; // needs "Complete link" (a Picker click) first
    try {
      await refreshMember(m.email);
    } catch (e) {
      errors.push(`${m.name}: ${(e as Error).message}`);
    }
  }
  return errors;
}

/** Stop sharing with a member and re-encrypt my file without them. */
export async function unlinkMember(email: string): Promise<void> {
  await ensureConnected();
  const v = vault();
  if (v.sync.snapshotFileId) await unshareFile(v.sync.snapshotFileId, email).catch(() => undefined);
  useStore.getState().update((d) => {
    d.family.members = d.family.members.filter((m) => !same(m.email, email));
  });
  await publishFamilyFile();
}
