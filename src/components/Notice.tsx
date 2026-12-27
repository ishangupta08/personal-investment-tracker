import { useState } from 'react';
import { NeedsRedirect, redirectSignIn } from '../lib/sync';

/** A status message shown after an action. */
export interface Msg {
  kind: 'ok' | 'err';
  text: string;
  /** Set when the Google popup failed; offers same-window sign-in that resumes this action. */
  redirect?: string;
}

export const errorMsg = (e: unknown): Msg => ({
  kind: 'err',
  text: String((e as Error)?.message ?? e),
  redirect: e instanceof NeedsRedirect ? e.action : undefined,
});

export function Notice({ msg, style }: { msg: Msg; style?: React.CSSProperties }) {
  return (
    <div className={`notice ${msg.kind === 'err' ? 'err' : ''}`} style={style}>
      {msg.text}
      {msg.redirect && (
        <div style={{ marginTop: 8 }}>
          <button className="primary" onClick={() => void redirectSignIn(msg.redirect!)}>
            Sign in with Google in this window
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Runs a labelled async action with a busy flag and a result message.
 * The action returns the success text (or nothing); thrown errors become an error message.
 * `last` is the label of the most recent action, so a page can show the message next to it.
 */
export function useAction() {
  const [busy, setBusy] = useState<string>();
  const [msg, setMsg] = useState<Msg>();
  const [last, setLast] = useState<string>();
  const run = async (label: string, fn: () => Promise<string | void>) => {
    setBusy(label);
    setLast(label);
    setMsg(undefined);
    try {
      const text = await fn();
      if (text) setMsg({ kind: 'ok', text });
    } catch (e) {
      setMsg(errorMsg(e));
    }
    setBusy(undefined);
  };
  return { busy, msg, setMsg, last, run };
}
