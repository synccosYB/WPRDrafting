import { useState } from 'react';
import type { FormEvent } from 'react';
import { useLoad, useWrite } from './api.ts';
import { AppFooter, Wordmark } from './brand.tsx';

type Mode = 'sign-in' | 'setup' | 'forgot' | 'reset';
const titles: Record<Mode, string> = {
  'sign-in': 'Sign in', setup: 'Create the first administrator', forgot: 'Reset your password', reset: 'Choose a new password',
};

export function AuthPage({ mode }: { mode: Mode }) {
  const setup = useLoad<{ available: boolean }>('/auth/setup');
  const write = useWrite();
  const [visible, setVisible] = useState(false);
  const [sent, setSent] = useState(false);
  const fragment=new URLSearchParams(window.location.hash.slice(1));
  const token=fragment.get('token');
  const invite=mode==='reset'&&fragment.get('kind')==='invite';
  const title=invite?'Set your password':titles[mode];
  const [mismatch,setMismatch]=useState(false);
  const done=mode==='sign-in'?new URLSearchParams(window.location.search).get('completed'):null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const payload = Object.fromEntries(new FormData(event.currentTarget));
    if(mode==='reset'){
      if(payload.password!==payload.confirm){setMismatch(true);return;}
      delete payload.confirm;
      Object.assign(payload,{token});
    }
    void write.run(`/auth/${mode}`, payload, () => {
      if (mode === 'forgot') setSent(true);
      else if(mode==='reset')window.location.replace('/sign-in?completed='+(invite?'activation':'reset'));
      else window.location.assign(mode === 'sign-in' ? '/projects' : '/sign-in');
    });
  }

  return <div className="auth-page">
    <main className="auth-layout">
      <h1 className="auth-brand"><Wordmark /></h1>
      <section className="panel auth-panel">
        <h2 className={mode === 'sign-in' ? 'auth-title sign-in-title' : 'auth-title'}>{title}</h2>
        {mode==='sign-in'&&!done&&<p>Sign in to open your projects. New here? Activate your account from your invitation email first.</p>}
        {done==='activation'&&<p role="status">Account activated. Sign in with your invitation email and password.</p>}
        {done==='reset'&&<p role="status">Password updated. Sign in with your new password.</p>}
        {mode==='reset'&&token&&<p>{invite?'Welcome to WPR Drafting. ':''}Use 12 to 128 characters.</p>}
        {sent ? <p role="status">If an account exists for that address, a reset link will arrive by email.</p> :
          mode === 'reset' && !token ? <p role="alert">Open the one-time link from your email.</p> :
          mode === 'setup' && !setup.data?.available ? (
            setup.error ? <p role="alert">Setup could not be loaded. <button onClick={setup.reload}>Retry</button></p> :
            <p role="status">{setup.data ? 'First-time setup is unavailable.' : 'Checking setup…'}</p>
          ) :
            <form className="form-stack" onSubmit={submit}>
              {mode === 'setup' && <label>Name<input name="name" autoComplete="name" maxLength={120} required /></label>}
              {mode !== 'reset' && <label>Email<input name="email" type="email" autoComplete="email" required /></label>}
              {mode !== 'forgot' && <div className="form-field">
                <label htmlFor="auth-password">Password</label>
                <span className="password-field">
                  <input id="auth-password" name="password" type={visible ? 'text' : 'password'} autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'} minLength={mode === 'sign-in' ? 1 : 12} maxLength={128} required />
                  <button type="button" className="secondary" onClick={() => setVisible(!visible)} aria-pressed={visible}>{visible ? 'Hide' : 'Show'}</button>
                </span>
              </div>}
              {mode === 'setup' && <label>Setup token<input name="token" type="password" autoComplete="off" required /></label>}
              {mode==='reset'&&<label>Confirm password<input type={visible?'text':'password'} name="confirm" autoComplete="new-password" required minLength={12} maxLength={128} onChange={()=>setMismatch(false)}/></label>}
              {mismatch&&<p role="alert">Passwords do not match. Enter the same password twice.</p>}
              {write.error && <p className="error" role="alert">{write.error}</p>}
              <button disabled={write.busy}>{write.busy ? 'Submitting…' : mode === 'forgot' ? 'Send reset link' : invite?'Activate account':title}</button>
            </form>}
        <div className="auth-links">
          {mode==='reset'&&(!token||write.error)&&(invite?<p>Use your latest invitation or ask your administrator to resend it.</p>:<a href="/forgot">Request a new reset link</a>)}
          {mode === 'sign-in' ? <>
            <a href="/forgot">Forgot password?</a>
            {setup.data?.available && <a href="/setup">First-time setup</a>}
          </> : <a href="/sign-in">Back to sign in</a>}
        </div>
      </section>
    </main>
    <AppFooter />
  </div>;
}
