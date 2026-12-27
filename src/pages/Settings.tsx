import { useState } from 'react';
import { useStore } from '../store';
import { ASSET_CLASSES, CLASS_LABEL } from '../types';
import { Field, Icon, NumInput } from '../components/ui';
import { ago, money } from '../lib/format';
import { downloadJson } from '../lib/storage';
import { backupToDrive, connectGoogle, disableDriveBackup, fetchDriveBackup } from '../lib/sync';
import { Notice, useAction } from '../components/Notice';
import { googleConfig, signOut } from '../lib/drive';
import { usePriceRefresh } from '../hooks';
import { NewPinFields } from './Gate';

export function Settings() {
  const v = useStore((s) => s.vault!);
  const update = useStore((s) => s.update);
  const sealedFile = useStore((s) => s.sealedFile);
  const restore = useStore((s) => s.restore);
  const setNewPin = useStore((s) => s.setNewPin);
  const wipe = useStore((s) => s.wipe);
  const refresh = usePriceRefresh();
  const { busy, msg, setMsg, last, run } = useAction();
  const [newPin, setNewPinValue] = useState<string>();
  const [pinFormKey, setPinFormKey] = useState(0);
  // Drive actions show their message inside the Drive card; everything else at the top.
  const driveMsg = msg && ['on', 'off', 'push', 'pull'].includes(last ?? '');

  const cfg = googleConfig(v.settings);
  const envConfigured = !!import.meta.env.VITE_GOOGLE_CLIENT_ID;
  const ta = v.profile.targetAllocation;
  const taSum = ASSET_CLASSES.reduce((t, c) => t + (ta[c] || 0), 0);

  return (
    <>
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      {msg && !driveMsg && <Notice msg={msg} style={{ marginBottom: 16 }} />}

      <div className="card stack">
        <h2>Profile</h2>
        <div className="form-grid">
          <Field label="Name (shown to family)">
            <input value={v.profile.name} onChange={(e) => update((d) => void (d.profile.name = e.target.value))} />
          </Field>
          <Field label="Monthly household expenses (₹)">
            <NumInput value={v.profile.monthlyExpenses} onChange={(n) => update((d) => void (d.profile.monthlyExpenses = n))} placeholder="Used for emergency-fund check" />
          </Field>
        </div>
        <div>
          <h3 style={{ marginBottom: 8 }}>Target allocation (%)</h3>
          <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))' }}>
            {ASSET_CLASSES.map((c) => (
              <Field key={c} label={CLASS_LABEL[c]}>
                <NumInput value={ta[c]} min={0} max={100} onChange={(n) => update((d) => void (d.profile.targetAllocation[c] = n ?? 0))} />
              </Field>
            ))}
          </div>
          <div className={`small ${taSum === 100 ? 'muted' : 'neg'}`} style={{ marginTop: 6 }}>
            Total {taSum}%{taSum !== 100 && ' (should add up to 100)'}
          </div>
        </div>
      </div>

      <div className="card stack">
        <h2>Live prices</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Mutual fund NAVs come from mfapi.in (AMFI data) and work out of the box. Stock, ETF and gold prices come from Yahoo Finance, which needs a small relay. It runs automatically in development. For the installed app, deploy <code>worker/price-relay.js</code> to Cloudflare Workers (free) and paste its URL here. The relay only ever sees ticker symbols.
        </p>
        <div className="form-grid">
          <Field label="Price relay URL" full>
            <input value={v.settings.relayUrl ?? ''} onChange={(e) => update((d) => void (d.settings.relayUrl = e.target.value.trim() || undefined))} placeholder="https://price-relay.<you>.workers.dev" />
          </Field>
          <Field label="Gold import duty used for Indian price (%)">
            <NumInput value={v.settings.goldDutyPct} onChange={(n) => update((d) => void (d.settings.goldDutyPct = n ?? 0))} />
          </Field>
          <Field label="Manual 24K gold rate per gram (₹, optional)">
            <NumInput value={v.settings.manualGoldPerGram} onChange={(n) => update((d) => void (d.settings.manualGoldPerGram = n))} placeholder="Overrides market price" />
          </Field>
        </div>
        <div className="row">
          <button onClick={() => void refresh()}>
            <Icon name="refresh" /> Refresh prices now
          </button>
          {v.prices.gold && (
            <span className="small muted">
              Gold 24K: {money(v.prices.gold.perGram24)}/g ({v.prices.gold.source}, {ago(v.prices.gold.fetchedAt)})
            </span>
          )}
        </div>
      </div>

      <div className="card stack">
        <h2>Google Drive backup (optional)</h2>
        <p className="small muted" style={{ margin: 0 }}>
          {v.identity ? `Google account: ${v.identity.email}. ` : ''}By default your data stays only on this device. Turn this on to keep an encrypted copy in your own Drive so you can restore on a new device. The app can only see files it creates (<code>drive.file</code>), not the rest of your Drive.
        </p>
        <label className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
          <input
            type="checkbox"
            style={{ marginTop: 4 }}
            checked={!!v.settings.driveBackup}
            disabled={!cfg.clientId || !!busy}
            onChange={(e) => {
              if (e.target.checked)
                void run('on', async () => {
                  await connectGoogle('enable-backup');
                  update((d) => void (d.settings.driveBackup = true));
                  try {
                    await backupToDrive();
                  } catch (err) {
                    update((d) => void (d.settings.driveBackup = false));
                    throw err;
                  }
                  return 'Drive backup is on. Changes are backed up automatically while you’re connected to Google.';
                });
              else {
                const remove = confirm('Turn off Drive backup.\n\nAlso move the backup already in your Drive to the trash?\nOK = remove it, Cancel = keep the existing copy.');
                void run('off', async () => (await disableDriveBackup(remove), remove ? 'Drive backup is off and the copy in Drive was moved to trash.' : 'Drive backup is off. The last copy is still in your Drive.'));
              }
            }}
          />
          <span>
            <strong>Back up my encrypted vault to Google Drive</strong>
            {v.settings.driveBackup && <span className="small muted"> · last backup {ago(v.sync.lastPush)}</span>}
          </span>
        </label>
        {driveMsg && <Notice msg={msg!} />}
        {!envConfigured && (
          <details>
            <summary className="small">Use your own Google Cloud keys</summary>
            <div className="form-grid" style={{ marginTop: 10 }}>
              <Field label="OAuth client ID" full>
                <input value={v.settings.googleClientId ?? ''} onChange={(e) => update((d) => void (d.settings.googleClientId = e.target.value.trim() || undefined))} placeholder="…apps.googleusercontent.com" />
              </Field>
              <Field label="API key">
                <input value={v.settings.googleApiKey ?? ''} onChange={(e) => update((d) => void (d.settings.googleApiKey = e.target.value.trim() || undefined))} />
              </Field>
              <Field label="Cloud project number">
                <input value={v.settings.googleAppId ?? ''} onChange={(e) => update((d) => void (d.settings.googleAppId = e.target.value.trim() || undefined))} />
              </Field>
            </div>
          </details>
        )}
        <div className="row">
          {v.settings.driveBackup && (
            <button className="primary" disabled={!!busy} onClick={() => void run('push', async () => (await backupToDrive(), 'Encrypted backup saved to Google Drive.'))}>
              <Icon name="cloud" /> {busy === 'push' ? 'Backing up…' : 'Back up now'}
            </button>
          )}
          <button
            disabled={!cfg.clientId || !!busy}
            onClick={() =>
              void run('pull', async () => {
                const file = await fetchDriveBackup();
                if (!file) throw new Error('No backup found in this Google account.');
                if (!confirm(`Replace everything on this device with the Drive backup from ${new Date(file.updatedAt).toLocaleString()}?`)) return;
                const code = prompt('Recovery code for that backup (XXXX-XXXX-…)');
                if (!code) return;
                await restore(file, code).catch(() => {
                  throw new Error('That recovery code does not open the Drive backup.');
                });
                return 'Restored from Google Drive.';
              })
            }
          >
            Restore from Drive
          </button>
          {v.identity && (
            <button className="ghost" onClick={() => (signOut(), setMsg({ kind: 'ok', text: 'Signed out of Google.' }))}>
              Sign out of Google
            </button>
          )}
        </div>
      </div>

      <div className="card stack">
        <h2>Security</h2>
        <div className="form-grid">
          <Field label="Auto-lock after (minutes, 0 = never)">
            <NumInput value={v.settings.autoLockMinutes} min={0} onChange={(n) => update((d) => void (d.settings.autoLockMinutes = n ?? 0))} />
          </Field>
          <div />
        </div>
        <div className="form-grid" key={pinFormKey}>
          <NewPinFields onValid={setNewPinValue} />
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          The PIN only unlocks this device. Backups and Drive files are protected by your recovery code, which doesn’t change.
        </p>
        <div className="row">
          <button
            disabled={!newPin || !!busy}
            onClick={() =>
              void run('pin', async () => {
                await setNewPin(newPin!);
                setPinFormKey((k) => k + 1);
                return 'PIN changed on this device.';
              })
            }
          >
            Change PIN
          </button>
          <button onClick={() => void run('export', async () => (downloadJson(`wealth-vault-${new Date().toISOString().slice(0, 10)}.json`, await sealedFile()), 'Encrypted backup file downloaded.'))}>
            Download encrypted backup
          </button>
          <button
            className="danger"
            onClick={() => {
              if (confirm('Erase all data on this device? Make sure you have a backup. This cannot be undone.') && confirm('Really erase?')) void wipe();
            }}
          >
            Erase this device
          </button>
        </div>
      </div>
    </>
  );
}
