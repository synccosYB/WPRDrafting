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
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const payload = Object.fromEntries(new FormData(event.currentTarget));
    if (mode === 'reset') Object.assign(payload, { token });
    void write.run(`/auth/${mode}`, payload, () => {
      if (mode === 'forgot') setSent(true);
      else window.location.assign(mode === 'sign-in' ? '/projects' : '/sign-in');
    });
  }

  return <div className="auth-page">
    <main className="auth-layout">
      <h1 className="auth-brand"><Wordmark /></h1>
      <section className="panel auth-panel">
        <h2 className={mode === 'sign-in' ? 'auth-title sign-in-title' : 'auth-title'}>{titles[mode]}</h2>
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
              {write.error && <p className="error" role="alert">{write.error}</p>}
              <button disabled={write.busy}>{write.busy ? 'Submitting…' : mode === 'forgot' ? 'Send reset link' : titles[mode]}</button>
            </form>}
        <div className="auth-links">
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
