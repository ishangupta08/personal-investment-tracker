import { useEffect, useState } from 'react';
import { hasLinkedFamily } from './lib/family';
import { backupToDrive, connectGoogle, redirectSignIn } from './lib/sync';
import { takePendingAction, takeRedirectError } from './lib/drive';
import { errorMsg, Notice, type Msg } from './components/Notice';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useStore } from './store';
import { RecoveryCode, SetPinGate, Setup, Unlock } from './pages/Gate';
import { Dashboard } from './pages/Dashboard';
import { Holdings } from './pages/Holdings';
import { Performance } from './pages/Performance';
import { Overlap } from './pages/Overlap';
import { Insights } from './pages/Insights';
import { Family } from './pages/Family';
import { Settings } from './pages/Settings';
import { Import } from './pages/Import';
import { Icon } from './components/ui';
import { useAutoLock, useAutoRefresh, useDriveAutoSync, usePriceRefresh } from './hooks';
import { ago } from './lib/format';

const NAV = [
  { to: '/', label: 'Overview', icon: 'home' },
  { to: '/holdings', label: 'Holdings', icon: 'list' },
  { to: '/performance', label: 'Performance', icon: 'chart' },
  { to: '/overlap', label: 'Overlap', icon: 'layers' },
  { to: '/insights', label: 'Insights', icon: 'bulb' },
  { to: '/family', label: 'Family', icon: 'users' },
  { to: '/settings', label: 'Settings', icon: 'cog' },
];

export function App() {
  const status = useStore((s) => s.status);
  const init = useStore((s) => s.init);
  const recoveryCode = useStore((s) => s.recoveryCode);
  const needsPin = useStore((s) => s.needsPin);
  useEffect(() => {
    void init();
  }, [init]);

  if (status === 'loading') return null;
  if (status === 'new') return <Setup />;
  if (status === 'locked') return <Unlock />;
  if (recoveryCode) return <RecoveryCode code={recoveryCode} />;
  if (needsPin) return <SetPinGate />;
  return <Shell />;
}

function Shell() {
  useAutoRefresh();
  useAutoLock();
  const refresh = usePriceRefresh();
  const { refreshing, priceErrors, masked, toggleMask, lock, scope, setScope } = useStore();
  const vault = useStore((s) => s.vault!);
  const hasFamily = hasLinkedFamily(vault);
  const sync = useDriveAutoSync();
  const [connectErr, setConnectErr] = useState<Msg>();
  const [notice, setNotice] = useState<Msg | undefined>(() => {
    const e = takeRedirectError();
    return e ? { kind: 'err', text: e } : undefined;
  });

  // Back from a same-window Google sign-in: finish what was started before leaving.
  useEffect(() => {
    const action = takePendingAction();
    if (!action || action === 'setup') return;
    (async () => {
      await connectGoogle(action);
      if (action === 'enable-backup') {
        useStore.getState().update((d) => void (d.settings.driveBackup = true));
        await backupToDrive();
        return 'Drive backup is on. Changes are backed up automatically while you’re connected to Google.';
      }
      return `Connected to Google as ${useStore.getState().vault?.identity?.email}.`;
    })().then(
      (text) => setNotice({ kind: 'ok', text }),
      (e) => setNotice(errorMsg(e)),
    );
  }, []);
  const lastPrice = Object.values(vault.prices.mf)
    .map((p) => p.fetchedAt)
    .concat(Object.values(vault.prices.quotes).map((q) => q.fetchedAt))
    .sort()
    .pop();

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">
          <span className="brand-mark">₹</span> Personal Investment Tracker
        </div>
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'} className="nav-link">
            <Icon name={n.icon} /> {n.label}
          </NavLink>
        ))}
        <div style={{ flex: 1 }} />
        <NavLink to="/import" className="nav-link">
          <Icon name="upload" /> Import
        </NavLink>
      </aside>
      <div className="main">
        <header className="topbar">
          {hasFamily ? (
            <div className="seg" role="group" aria-label="Scope">
              <button className={scope === 'me' ? 'on' : ''} onClick={() => setScope('me')}>
                {vault.profile.name}
              </button>
              <button className={scope === 'family' ? 'on' : ''} onClick={() => setScope('family')}>
                Family
              </button>
            </div>
          ) : (
            <strong>{vault.profile.name}</strong>
          )}
          <div className="spacer" />
          {sync.hasIdentity &&
            sync.uses &&
            (sync.signedIn ? (
              <span className="small muted row sync-chip" style={{ gap: 4 }} title={sync.status.message ?? `Google Drive: ${vault.identity!.email}`}>
                <Icon name="cloud" />
                {sync.status.state === 'syncing'
                  ? 'Syncing…'
                  : sync.status.state === 'error'
                    ? <span className="neg">Sync failed</span>
                    : sync.backupOn
                      ? `Backed up ${ago(vault.sync.lastPush)}`
                      : 'Family sync on'}
              </span>
            ) : (
              <button
                className="small"
                title={connectErr?.text ?? 'Google access expires after an hour. Reconnect to back up and see family updates.'}
                onClick={() =>
                  connectErr?.redirect
                    ? void redirectSignIn(connectErr.redirect)
                    : void connectGoogle().then(() => setConnectErr(undefined), (e) => setConnectErr(errorMsg(e)))
                }
              >
                <Icon name="cloud" /> {connectErr?.redirect ? 'Sign in to Google here' : connectErr ? 'Retry Google' : 'Connect Google'}
              </button>
            ))}
          <span className="small muted" title={priceErrors.join('\n')}>
            {refreshing ? 'Updating prices…' : `Prices ${ago(lastPrice)}`}
            {priceErrors.length > 0 && !refreshing && <span className="badge medium" style={{ marginLeft: 6 }}>{priceErrors.length} issue{priceErrors.length > 1 ? 's' : ''}</span>}
          </span>
          <button className="icon" onClick={() => void refresh()} disabled={refreshing} aria-label="Refresh prices" title="Refresh prices">
            <Icon name="refresh" />
          </button>
          <button className="icon" onClick={toggleMask} aria-label={masked ? 'Show amounts' : 'Hide amounts'} title={masked ? 'Show amounts' : 'Hide amounts'}>
            <Icon name={masked ? 'eyeOff' : 'eye'} />
          </button>
          <button className="icon" onClick={lock} aria-label="Lock" title="Lock">
            <Icon name="lock" />
          </button>
        </header>
        <main className="content">
          {notice && (
            <div style={{ marginBottom: 16 }} onClick={() => notice.kind === 'ok' && setNotice(undefined)}>
              <Notice msg={notice} />
            </div>
          )}
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/holdings" element={<Holdings />} />
            <Route path="/performance" element={<Performance />} />
            <Route path="/overlap" element={<Overlap />} />
            <Route path="/insights" element={<Insights />} />
            <Route path="/family" element={<Family />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/import" element={<Import />} />
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </main>
      </div>
      <nav className="bottom-nav">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'} className="nav-link">
            <Icon name={n.icon} /> {n.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
