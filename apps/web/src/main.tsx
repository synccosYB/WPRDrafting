import { createRoot } from 'react-dom/client';
import { ApiError, useLoad, useWrite } from './api.ts';
import type { Account } from './api.ts';
import { AuthPage } from './auth.tsx';
import { LoadState, ProjectHome, ProjectList } from './projects.tsx';
import { PlanSets } from './plans.tsx';
import { Settings } from './settings.tsx';
import './styles.css';

function Workspace({ path }: { path: string }) {
  const session = useLoad<Account>('/auth/session');
  const write = useWrite();
  if (session.error instanceof ApiError && session.error.status === 401) return <AuthPage mode="sign-in" />;
  if (!session.data) return <main className="loading"><h1>WPR Drafting</h1><LoadState {...session} /></main>;
  const actor = session.data;
  const isSettings = path === '/settings';
  const projectId = path.startsWith('/projects/') ? path.split('/')[2] : undefined;
  return <div className="workspace">
    <a className="skip" href="#main-content">Skip to content</a>
    <header className="topbar">
      <a className="brand" href="/projects"><span className="brand-mark" aria-hidden="true">W</span>WPR Drafting</a>
      <div className="actions"><span>{actor.name}</span><button className="secondary" disabled={write.busy}
        onClick={() => { void write.run('/auth/sign-out', {}, () => window.location.assign('/sign-in')); }}>Sign out</button></div>
    </header>
    <aside><nav aria-label="Workspace">
      <a href="/projects" aria-current={!isSettings ? 'page' : undefined}>Projects</a>
      {actor.role === 'admin' && <a href="/settings" aria-current={isSettings ? 'page' : undefined}>Settings</a>}
    </nav></aside>
    <main id="main-content">
      {write.error && <p className="error" role="alert">{write.error}</p>}
      {isSettings ? actor.role === 'admin' ? <Settings actor={actor} /> :
        <p role="alert">Only administrators can open settings.</p> :
        projectId ? path.endsWith('/plans') ? <PlanSets id={projectId} /> : <ProjectHome id={projectId} actor={actor} /> : <ProjectList actor={actor} />}
    </main>
    <footer>WPR Drafting</footer>
  </div>;
}

const container = document.getElementById('root');
if (!container) throw new Error('Missing application root');
const path = window.location.pathname;
const mode = path.slice(1);
const auth = mode === 'sign-in' || mode === 'setup' || mode === 'forgot' || mode === 'reset';
createRoot(container).render(auth ? <AuthPage mode={mode} /> : <Workspace path={path} />);
