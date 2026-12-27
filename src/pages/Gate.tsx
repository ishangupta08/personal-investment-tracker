import { useEffect, useState } from 'react';
import { PinError, PIN_FREE_TRIES, PIN_MAX_TRIES, useStore } from '../store';
import { newIdentityKeys, weakPinReason, type VaultFile } from '../lib/crypto';
import { googleConfig, isSignedIn, takePendingAction, takeRedirectError } from '../lib/drive';
import { errorMsg, Notice, type Msg } from '../components/Notice';
import { backupToDrive, signInForSetup } from '../lib/sync';
import { Field } from '../components/ui';

function Brand() {
  return (
    <div className="brand" style={{ padding: '0 0 18px' }}>
      <span className="brand-mark">₹</span> Personal Investment Tracker
    </div>
  );
}

export function PinInput({ value, onChange, autoFocus, label }: { value: string; onChange: (v: string) => void; autoFocus?: boolean; label: string }) {
  return (
    <input
      className="pin-input"
      type="password"
      inputMode="numeric"
      autoComplete="off"
      pattern="\d{6}"
      maxLength={6}
      aria-label={label}
      placeholder="••••••"
      value={value}
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
    />
  );
}

/** Choose + confirm a PIN. Used at setup, after recovery, and when changing the PIN. */
export function NewPinFields({ onValid }: { onValid: (pin: string | undefined) => void }) {
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const weak = p1.length === 6 ? weakPinReason(p1) : undefined;
  const mismatch = p2.length === 6 && p1 !== p2;
  useEffect(() => onValid(p1.length === 6 && !weak && p1 === p2 ? p1 : undefined), [p1, p2, weak, onValid]);
  return (
    <>
      <Field label="6-digit PIN">
        <PinInput value={p1} onChange={setP1} label="New PIN" />
      </Field>
      {weak && <div className="small neg">{weak}</div>}
      <Field label="Confirm PIN">
        <PinInput value={p2} onChange={setP2} label="Confirm PIN" />
      </Field>
      {mismatch && <div className="small neg">PINs don’t match</div>}
    </>
  );
}

const RECOVERY_HINT = 'Your recovery code was shown when you created the vault (format XXXX-XXXX-…).';

export function Setup() {
  const cfg = googleConfig();
  const [path, setPath] = useState<'start' | 'local'>(cfg.clientId ? 'start' : 'local');
  return path === 'start' ? <GoogleStart onLocal={() => setPath('local')} /> : <LocalSetup onGoogle={cfg.clientId ? () => setPath('start') : undefined} />;
}

/** Default onboarding: sign in with Google, then restore the existing vault or create a new one. */
function GoogleStart({ onLocal }: { onLocal: () => void }) {
  const setup = useStore((s) => s.setup);
  const restore = useStore((s) => s.restore);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [found, setFound] = useState<Awaited<ReturnType<typeof signInForSetup>>>();
  const [fresh, setFresh] = useState(false);
  const [backupOn, setBackupOn] = useState(false);
  const [name, setName] = useState('');
  const [pin, setPin] = useState<string>();
  const [code, setCode] = useState('');

  const [gErr, setGErr] = useState<Msg | undefined>(() => {
    const e = takeRedirectError();
    return e ? { kind: 'err', text: e } : undefined;
  });

  const go = async () => {
    setBusy(true);
    setGErr(undefined);
    try {
      const r = await signInForSetup();
      setFound(r);
      setName(r.identity.name.split(' ')[0] ?? '');
    } catch (e) {
      setGErr(errorMsg(e));
    }
    setBusy(false);
  };

  // Back from a same-window Google sign-in: carry on where we left off.
  useEffect(() => {
    if (takePendingAction() === 'setup' && isSignedIn()) void go();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!found)
    return (
      <div className="gate">
        <div className="card stack">
          <Brand />
          <h1>Your family’s investments, privately</h1>
          <p className="muted small" style={{ margin: 0 }}>Your data is encrypted and stays on this device. Google is optional.</p>
          <button className="primary" onClick={onLocal} style={{ justifyContent: 'center', minHeight: 44 }}>
            Start on this device
          </button>
          <button onClick={() => void go()} disabled={busy} style={{ justifyContent: 'center', minHeight: 44 }}>
            {busy ? 'Waiting for Google…' : 'Continue with Google'}
          </button>
          <p className="small muted" style={{ margin: 0 }}>
            Google lets you link with your partner and, if you choose, keep an encrypted backup in your own Drive. You can also connect later from Settings or Family.
          </p>
          {gErr && <Notice msg={gErr} />}
        </div>
      </div>
    );

  if (found.backup && !fresh)
    return (
      <div className="gate">
        <form
          className="card stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr(undefined);
            try {
              await restore(found.backup!, code);
              // Restoring from Drive means this vault uses Drive backup (older backups predate the setting).
              useStore.getState().updateQuiet((d) => void (d.settings.driveBackup ??= true));
            } catch {
              setErr('That recovery code does not open your backup.');
              setBusy(false);
            }
          }}
        >
          <Brand />
          <h1>Welcome back, {found.identity.name.split(' ')[0]}</h1>
          <p className="muted small" style={{ margin: 0 }}>
            Found your encrypted backup in Google Drive (saved {new Date(found.backup.updatedAt).toLocaleString()}). Enter your recovery code to open it on this device. You’ll set a PIN next.
          </p>
          <Field label="Recovery code">
            <input value={code} onChange={(e) => setCode(e.target.value)} autoFocus autoComplete="off" placeholder="XXXX-XXXX-…" />
          </Field>
          {err && <div className="notice err">{err}</div>}
          <button className="primary" disabled={!code || busy}>
            {busy ? 'Unlocking…' : 'Restore'}
          </button>
          <button
            type="button"
            className="ghost small danger"
            onClick={() => confirm('Start a new, empty vault? Your next backup will replace the one in Drive.') && setFresh(true)}
          >
            Lost the code? Start fresh instead
          </button>
        </form>
      </div>
    );

  return (
    <div className="gate">
      <form
        className="card stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim() || !pin) return;
          setBusy(true);
          await setup(name.trim(), pin, { identity: found.identity, keys: await newIdentityKeys() });
          if (backupOn) {
            useStore.getState().update((d) => void (d.settings.driveBackup = true));
            void backupToDrive().catch(() => undefined); // token is fresh, so this needs no popup
          }
        }}
      >
        <Brand />
        <div className="small muted">Signed in as {found.identity.email}</div>
        <Field label="Your name (shown to your partner)">
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <NewPinFields onValid={setPin} />
        <div className="small muted">The PIN unlocks the app on this device. You’ll also get a recovery code for new devices.</div>
        <label className="row small" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
          <input type="checkbox" style={{ marginTop: 3 }} checked={backupOn} onChange={(e) => setBackupOn(e.target.checked)} />
          <span>
            Also back up my encrypted vault to Google Drive <span className="muted">(optional; lets you restore on a new device. You can change this in Settings.)</span>
          </span>
        </label>
        <button className="primary" disabled={!name.trim() || !pin || busy}>
          {busy ? 'Creating…' : 'Create my vault'}
        </button>
      </form>
    </div>
  );
}

function LocalSetup({ onGoogle }: { onGoogle?: () => void }) {
  const setup = useStore((s) => s.setup);
  const restore = useStore((s) => s.restore);
  const [name, setName] = useState('');
  const [pin, setPin] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'new' | 'restore'>('new');
  const [file, setFile] = useState<VaultFile>();
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string>();

  return (
    <div className="gate">
      <div className="card stack">
        <Brand />
        {onGoogle ? (
          <button className="ghost small" onClick={onGoogle}>
            ← Sign in with Google instead
          </button>
        ) : (
          <div className="notice small">Google sign-in isn’t configured for this app, so data stays on this device. See README → Google Drive setup.</div>
        )}
        <div className="seg">
          <button className={mode === 'new' ? 'on' : ''} onClick={() => setMode('new')}>
            New vault
          </button>
          <button className={mode === 'restore' ? 'on' : ''} onClick={() => setMode('restore')}>
            Restore backup
          </button>
        </div>
        {mode === 'new' ? (
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!name.trim() || !pin) return;
              setBusy(true);
              await setup(name.trim(), pin);
            }}
          >
            <p className="muted small" style={{ margin: 0 }}>
              Your data is encrypted on this device. The PIN unlocks it on this device only. Backups are protected by a recovery code you’ll get next.
            </p>
            <Field label="Your name">
              <input value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="e.g. Priya" />
            </Field>
            <NewPinFields onValid={setPin} />
            <button className="primary" disabled={!name.trim() || !pin || busy}>
              {busy ? 'Creating…' : 'Create vault'}
            </button>
          </form>
        ) : (
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!file) return;
              setBusy(true);
              setErr(undefined);
              try {
                await restore(file, code);
              } catch {
                setErr('That recovery code does not open this backup.');
              }
              setBusy(false);
            }}
          >
            <p className="muted small" style={{ margin: 0 }}>
              Choose a backup file you exported, or download <code>wealth-vault-backup.json</code> from your Google Drive first. You’ll set a PIN for this device next.
            </p>
            <Field label="Backup file">
              <input
                type="file"
                accept=".json,application/json"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  try {
                    const j = JSON.parse(await f.text());
                    if (j.format !== 'wealth-vault') throw new Error();
                    setFile(j);
                    setErr(undefined);
                  } catch {
                    setErr('That is not a Personal Investment Tracker backup file.');
                  }
                }}
              />
            </Field>
            <Field label="Recovery code">
              <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" placeholder="XXXX-XXXX-…" />
            </Field>
            <div className="small muted">{RECOVERY_HINT}</div>
            {err && <div className="notice err">{err}</div>}
            <button className="primary" disabled={!file || !code || busy}>
              {busy ? 'Unlocking…' : 'Restore'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

/** Shown once after setup. The vault is already unlocked; this blocks the app until the code is saved. */
export function RecoveryCode({ code }: { code: string }) {
  const clear = useStore((s) => s.clearRecovery);
  const [saved, setSaved] = useState(false);
  return (
    <div className="gate">
      <div className="card stack">
        <Brand />
        <h1>Save your recovery code</h1>
        <p className="muted" style={{ margin: 0 }}>
          You need this code to restore a backup on a new phone or computer, or if you forget your PIN. Nobody else, including the app, can recover your data without it. Write it down or keep it in a password manager.
        </p>
        <div className="code-box">{code}</div>
        <label className="row small">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          I have saved my recovery code somewhere safe
        </label>
        <button className="primary" disabled={!saved} onClick={clear}>
          Continue
        </button>
      </div>
    </div>
  );
}

/** After unlocking with the recovery code (or a legacy passphrase), choose a PIN for this device. */
export function SetPinGate() {
  const setNewPin = useStore((s) => s.setNewPin);
  const [pin, setPin] = useState<string>();
  const [busy, setBusy] = useState(false);
  return (
    <div className="gate">
      <form
        className="card stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!pin) return;
          setBusy(true);
          await setNewPin(pin);
        }}
      >
        <Brand />
        <h1>Set a PIN for this device</h1>
        <p className="muted small" style={{ margin: 0 }}>
          You’ll use this 6-digit PIN to open the app here. Your recovery code stays the same.
        </p>
        <NewPinFields onValid={setPin} />
        <button className="primary" disabled={!pin || busy}>
          {busy ? 'Saving…' : 'Set PIN'}
        </button>
      </form>
    </div>
  );
}

export function Unlock() {
  const unlock = useStore((s) => s.unlock);
  const wipe = useStore((s) => s.wipe);
  const deviceMode = useStore((s) => s.unlockMode);
  const [useRecovery, setUseRecovery] = useState(false);
  const mode = useRecovery ? 'recovery' : deviceMode;
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [lockedUntil, setLockedUntil] = useState<number>();
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!lockedUntil) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [lockedUntil]);
  const waitS = lockedUntil ? Math.max(0, Math.ceil((lockedUntil - now) / 1000)) : 0;

  const submit = async (value: string) => {
    if (busy || waitS > 0) return;
    setBusy(true);
    setErr(undefined);
    try {
      await unlock(value, mode);
    } catch (e) {
      if (e instanceof PinError) {
        setErr(e.message);
        setLockedUntil(e.lockedUntil);
        if (e.disabled) setUseRecovery(true);
      } else setErr(mode === 'recovery' ? 'That recovery code did not work.' : 'Wrong passphrase.');
      setSecret('');
    }
    setBusy(false);
  };

  return (
    <div className="gate">
      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(secret);
        }}
      >
        <Brand />
        <h1>Welcome back</h1>
        {mode === 'pin' ? (
          <Field label="Enter your PIN">
            <PinInput
              value={secret}
              autoFocus
              label="PIN"
              onChange={(v) => {
                setSecret(v);
                if (v.length === 6) void submit(v);
              }}
            />
          </Field>
        ) : mode === 'passphrase' ? (
          <>
            <div className="notice small">This vault still uses a passphrase. Unlock once with it, then you’ll switch to a 6-digit PIN.</div>
            <Field label="Passphrase">
              <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoFocus autoComplete="current-password" />
            </Field>
          </>
        ) : (
          <>
            {deviceMode === 'recovery' && !useRecovery && <div className="notice small warn">PIN unlock isn’t available on this device. Use your recovery code, then set a new PIN.</div>}
            <Field label="Recovery code">
              <input value={secret} onChange={(e) => setSecret(e.target.value)} autoFocus autoComplete="off" placeholder="XXXX-XXXX-…" />
            </Field>
          </>
        )}
        {err && <div className="notice err">{err}</div>}
        {waitS > 0 && <div className="small muted">Try again in {waitS >= 60 ? `${Math.ceil(waitS / 60)} min` : `${waitS} s`}.</div>}
        {mode !== 'pin' && (
          <button className="primary" disabled={!secret || busy}>
            {busy ? 'Unlocking…' : 'Unlock'}
          </button>
        )}
        {mode === 'pin' && busy && <div className="small muted">Unlocking…</div>}
        {mode === 'pin' && <div className="small muted">After {PIN_FREE_TRIES} wrong tries you’ll have to wait; after {PIN_MAX_TRIES}, PIN unlock is turned off on this device.</div>}
        <div className="row between small">
          {deviceMode !== 'recovery' ? (
            <button type="button" className="ghost" onClick={() => (setUseRecovery(!useRecovery), setSecret(''), setErr(undefined))}>
              {useRecovery ? (deviceMode === 'pin' ? 'Use PIN' : 'Use passphrase') : 'Forgot PIN? Use recovery code'}
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            className="ghost danger"
            onClick={() => {
              if (confirm('Erase the vault on this device? Your Drive backup, if any, is not affected. This cannot be undone.')) void wipe();
            }}
          >
            Erase this device
          </button>
        </div>
      </form>
    </div>
  );
}
