import { useState } from 'react';
import type { FormEvent } from 'react';
import { useLoad, useWrite } from './api.ts';
import type { Account } from './api.ts';
import { dateFormat, LoadState } from './projects.tsx';
import { SettingsTabs } from './settings-tabs.tsx';

type User = Account & { canReviewDrawings: boolean; version: number; invited: boolean };
type Change = { id: string; actor: string; oldValue: Record<string, unknown>; newValue: Record<string, unknown>; createdAt: string };

export function Settings({ actor }: { actor: Account }) {
  const directory = useLoad<User[]>('/users');
  const write = useWrite();
  const [invited, setInvited] = useState(false);
  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setInvited(false);
    void write.run('/users', Object.fromEntries(new FormData(form)), () => {
      form.reset();
      setInvited(true);
      directory.reload();
    });
  }
  return <>
    <div className="page-title"><h1>Settings</h1></div>
    <SettingsTabs active="users" superAdmin={actor.isSuperAdmin} />
    <section className="panel">
      <h2>Invite a drafter</h2>
      <form onSubmit={invite} className="invite-form">
        <label>Name<input name="name" required maxLength={120} /></label>
        <label>Email<input name="email" type="email" required /></label>
        <button disabled={write.busy}>Send invitation</button>
        {write.error && <p className="error" role="alert">{write.error}</p>}
        {invited && <p role="status" className="success-message">Invitation sent.</p>}
      </form>
    </section>
    <section className="panel">
      <h2>Users</h2>
      {!directory.data ? <LoadState {...directory} /> :
        directory.data.map((user) => <UserItem key={user.id} user={user} actor={actor} reload={directory.reload} />)}
    </section>
  </>;
}

function UserItem({ user, actor, reload }: { user: User; actor: Account; reload: () => void }) {
  const write = useWrite();
  const [history, setHistory] = useState(false);
  const [resent, setResent] = useState(false);
  const userPath = `/users/${user.id}`;
  return <article className="user-row">
    <div><strong>{user.name}</strong>{user.isSuperAdmin&&<> <span className="status-chip">SyncCOS Super Admin</span></>}{(!user.active || user.invited) && <> <span className="status-chip status-warning">
      {user.active ? 'Invitation pending' : 'Inactive'}</span></>}<p>{user.email}</p></div>
    <div className="actions user-actions">
      <label className="user-role">Role<select aria-label={`Role for ${user.name}`} value={user.role} disabled={write.busy || actor.id === user.id || user.isSuperAdmin}
        onChange={(event) => { void write.run(userPath, { role: event.target.value, active: user.active }, reload); }}>
        <option value="drafter">Drafter</option><option value="admin">Administrator</option>
      </select></label>
      <label className="inline"><input type="checkbox" checked={user.canReviewDrawings} disabled={write.busy || (user.isSuperAdmin&&!actor.isSuperAdmin)}
        onChange={(event) => { void write.run(`${userPath}/permissions`, { canReviewDrawings: event.target.checked, version: user.version }, reload); }} />Review and approve drawings</label>
      {actor.id !== user.id && !user.isSuperAdmin && <button className="secondary" disabled={write.busy}
        onClick={() => { void write.run(userPath, { role: user.role, active: !user.active }, reload); }}>
        {user.active ? 'Deactivate' : 'Reactivate'}
      </button>}
      {user.invited && user.active && <button className="secondary" disabled={write.busy}
        onClick={() => { setResent(false); void write.run(`${userPath}/invite`, {}, () => setResent(true)); }}>Resend invitation</button>}
      {resent && <span role="status" className="success-message">Invitation sent.</span>}
      <button className="secondary" onClick={() => setHistory(!history)} aria-expanded={history}>Change history</button>
    </div>
    {write.error && <p className="error" role="alert">{write.error}</p>}
    {history && <History path={userPath} />}
  </article>;
}

function History({ path }: { path: string }) {
  const state = useLoad<Change[]>(`${path}/changes`);
  if (!state.data) return <LoadState {...state} />;
  if (!state.data.length) return <p>No changes recorded.</p>;
  return <ul>{state.data.map((change) => <li key={change.id}>
    {dateFormat.format(new Date(change.createdAt))} · {change.actor}
    <ul>{Object.entries(change.newValue).filter(([key]) => key !== 'version').map(([key, value]) =>
      <li key={key}>{key === 'canReviewDrawings' ? 'Review permission' : key === 'role' ? 'Role' : 'Active'} changed from {String(change.oldValue[key])} to {String(value)}.</li>
    )}</ul>
  </li>)}</ul>;
}
