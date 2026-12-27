import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useStore } from '../store';
import { googleConfig } from '../lib/drive';
import { approveRequest, checkRequests, completeLink, connectGoogle, myShareCode, refreshFamily, requestLink, unlinkMember, type IncomingRequest } from '../lib/sync';
import { ago, moneyShort, today } from '../lib/format';
import { summarize } from '../lib/valuation';
import { Field, Icon, Modal } from '../components/ui';
import { useGoogleSignedIn } from '../hooks';
import { Notice, useAction } from '../components/Notice';
import type { LinkedMember } from '../types';

const STATUS: Record<LinkedMember['status'], { label: string; cls: string }> = {
  requested: { label: 'Waiting for their approval', cls: 'medium' },
  approved: { label: 'Approved, waiting for them', cls: 'medium' },
  linked: { label: 'Linked', cls: 'accent' },
};

export function Family() {
  const v = useStore((s) => s.vault!);
  const setScope = useStore((s) => s.setScope);
  const signedIn = useGoogleSignedIn();
  const [code, setCode] = useState<string>();
  const [partnerCode, setPartnerCode] = useState('');
  const { busy, msg, setMsg, run } = useAction();
  const [requests, setRequests] = useState<IncomingRequest[]>([]);
  const cfg = googleConfig(v.settings);

  useEffect(() => {
    if (signedIn && v.identity) myShareCode().then(setCode, () => undefined);
  }, [signedIn, v.identity, v.sync.snapshotFileId]);

  if (!cfg.clientId)
    return (
      <>
        <div className="page-head">
          <h1>Family</h1>
        </div>
        <div className="card notice">Linking with your partner uses Google Drive, which isn’t configured for this app yet. See README → Google Drive setup.</div>
      </>
    );

  if (!v.identity || !signedIn)
    return (
      <>
        <div className="page-head">
          <h1>Family</h1>
        </div>
        <div className="card stack" style={{ alignItems: 'flex-start' }}>
          <h2>{v.identity ? 'Reconnect Google Drive' : 'Connect Google Drive'}</h2>
          <p className="muted small" style={{ margin: 0 }}>
            Linking works through your own Google Drive. You get a code to share with your partner; they enter it, you approve, and you both see each other’s investments. Only an encrypted copy for approved members is stored; this doesn’t turn on Drive backup of your vault.
          </p>
          <button className="primary" disabled={!!busy} onClick={() => void run('connect', async () => connectGoogle())}>
            <Icon name="cloud" /> {busy ? 'Waiting for Google…' : 'Continue with Google'}
          </button>
          {msg && <Notice msg={msg} />}
        </div>
      </>
    );

  const linked = v.family.members.filter((m) => m.status === 'linked');

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Family</h1>
          <div className="muted small">Signed in as {v.identity.email}. Each of you keeps your own data; linking shares an encrypted, read-only copy.</div>
        </div>
        {v.family.members.some((m) => m.status !== 'requested') && (
          <button
            disabled={!!busy}
            onClick={() =>
              void run('refresh', async () => {
                const errs = await refreshFamily();
                if (errs.length) throw new Error(errs.join('; '));
                return 'Family updated.';
              })
            }
          >
            <Icon name="refresh" /> {busy === 'refresh' ? 'Refreshing…' : 'Refresh'}
          </button>
        )}
      </div>
      {msg && <Notice msg={msg} style={{ marginBottom: 16 }} />}

      <div className="grid grid-2">
        <div className="card stack">
          <h2>Your code</h2>
          <p className="small muted" style={{ margin: 0 }}>
            Send this to your partner. It only lets them <em>ask</em> to link; nothing is shared until you approve.
          </p>
          <div className="code-box small">{code ?? 'Creating your code…'}</div>
          <div className="row">
            <button disabled={!code} onClick={() => void navigator.clipboard.writeText(code!).then(() => setMsg({ kind: 'ok', text: 'Code copied.' }))}>
              Copy
            </button>
            {'share' in navigator && (
              <button disabled={!code} onClick={() => void navigator.share({ title: 'My Personal Investment Tracker code', text: `Link with me on Personal Investment Tracker. My code: ${code}` }).catch(() => undefined)}>
                Share…
              </button>
            )}
          </div>
        </div>

        <div className="card stack">
          <h2>Enter your partner’s code</h2>
          <Field label="Partner’s code">
            <input value={partnerCode} onChange={(e) => setPartnerCode(e.target.value)} placeholder="WV-…" autoComplete="off" />
          </Field>
          <div className="row">
            <button
              className="primary"
              disabled={!partnerCode.trim() || !!busy}
              onClick={() =>
                void run('request', async () => {
                  const r = await requestLink(partnerCode);
                  setPartnerCode('');
                  return r;
                })
              }
            >
              {busy === 'request' ? 'Sending…' : 'Send request'}
            </button>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            This shares your encrypted family file with them in Google Drive. They can’t read it until they approve and you finish linking.
          </p>
        </div>
      </div>

      <div className="card stack">
        <div className="card-head" style={{ marginBottom: 0 }}>
          <h2>Requests to you</h2>
          <button disabled={!!busy} onClick={() => void run('check', async () => {
            const r = await checkRequests();
            setRequests(r);
            if (!r.length) return 'No requests picked. Requests appear after your partner enters your code; Google also emails you when they do.';
          })}>
            {busy === 'check' ? 'Opening Google…' : 'Check requests'}
          </button>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          A Google window lists Personal Investment Tracker files shared with you. Select your partner’s file to review it. Selecting only lets this app open that one file.
        </p>
      </div>

      <div className="card stack">
        <h2>Members</h2>
        {!v.family.members.length && <p className="muted small" style={{ margin: 0 }}>No one yet. Share your code or enter your partner’s.</p>}
        {v.family.members.map((m) => {
          const s = m.snapshot ? summarize(m.snapshot.assets, m.snapshot.prices, today()) : undefined;
          return (
            <div key={m.email} className="list-item">
              <div className="grow">
                <div className="row" style={{ gap: 8 }}>
                  <strong>{m.name}</strong>
                  <span className={`badge ${STATUS[m.status].cls}`}>{STATUS[m.status].label}</span>
                </div>
                <div className="small muted">
                  {m.email}
                  {m.status === 'linked' && ` · ${m.snapshot?.assets.length ?? 0} holdings · updated ${ago(m.snapshot?.exportedAt)}`}
                </div>
                {m.status === 'requested' && <div className="small muted">When they approve, Google emails you. Then click Complete link.</div>}
                {m.status === 'approved' && <div className="small muted">They need to click Complete link on their side. Then press Refresh.</div>}
              </div>
              {m.status === 'linked' && <div className="num">{moneyShort(s?.current)}</div>}
              {m.status === 'requested' && (
                <button className="primary" disabled={!!busy} onClick={() => void run('complete', async () => {
                  const r = await completeLink(m.email);
                  if (r.startsWith('Linked')) setScope('family');
                  return r;
                })}>
                  Complete link
                </button>
              )}
              <button
                className="icon ghost danger"
                aria-label={`Unlink ${m.name}`}
                onClick={() =>
                  confirm(`Unlink ${m.name}? They lose access to your future updates, and their data is removed from this device.`) &&
                  void run('unlink', async () => (await unlinkMember(m.email), `Unlinked ${m.name}.`))
                }
              >
                <Icon name="trash" />
              </button>
            </div>
          );
        })}
        {linked.length > 0 && (
          <p className="small muted" style={{ margin: 0 }}>
            Use the <strong>Family</strong> switch at the top for combined totals, or see <Link to="/overlap">overlap across the family</Link>.
          </p>
        )}
      </div>

      {requests.map((r) => (
        <Modal
          key={r.fileId}
          title="Approve link request?"
          onClose={() => setRequests((x) => x.filter((y) => y.fileId !== r.fileId))}
          footer={
            <>
              <button onClick={() => setRequests((x) => x.filter((y) => y.fileId !== r.fileId))}>Not now</button>
              <button
                className="primary"
                disabled={!!busy}
                onClick={() =>
                  void run('approve', async () => {
                    const t = await approveRequest(r);
                    setRequests((x) => x.filter((y) => y.fileId !== r.fileId));
                    return t;
                  })
                }
              >
                Approve
              </button>
            </>
          }
        >
          <div className="stack">
            <p style={{ margin: 0 }}>
              <strong>{r.file.owner.name}</strong> ({r.file.owner.email}) wants to link with you.
            </p>
            <p className="small muted" style={{ margin: 0 }}>
              Google confirms this file is owned by {r.file.owner.email}. If you approve, they’ll see all your holdings and values (read-only), and you’ll see theirs. You can unlink at any time.
            </p>
          </div>
        </Modal>
      ))}
    </>
  );
}
