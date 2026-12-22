import '@fontsource-variable/ibm-plex-sans/wght.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-mono/latin-600.css';
import './styles.css';
import './dashboard.css';
import './shell.css';
import { createRoot } from 'react-dom/client';
import { ApiError, useLoad, useWrite } from './api.ts';
import type { Account } from './api.ts';
import { AuthPage } from './auth.tsx';
import { LoadState } from './projects.tsx';
import { ProjectHome } from './project-detail.tsx';
import type { ProjectView } from './project-detail.tsx';
import { ReviewQueue } from './review-queue.tsx';
import { Shell } from './shell.tsx';
import { AiUsage } from './ai-usage.tsx';
import { SyncCosAgents } from './synccos-agents.tsx';
import { Settings } from './settings.tsx';
import { WprRules } from './wpr-rules.tsx';
import { Dashboard } from './dashboard.tsx';

function Workspace({ path }: { path: string }) {
  const session = useLoad<Account>('/auth/session');
  const write = useWrite();
  if (session.error instanceof ApiError && session.error.status === 401) return <AuthPage mode="sign-in" />;
  if (!session.data) return <main className="loading"><h1>WPR Drafting</h1><LoadState {...session} /></main>;
  const actor = session.data;
  const adminUsage = path === '/settings/ai-usage';
  const adminRules = path === '/settings/rules';
  const privateAgents=path==='/settings/synccos-agents';
  const privateUsage=path==='/settings/synccos-agents/usage';
  const isSettings = path === '/settings' || adminUsage || adminRules || privateAgents || privateUsage;
  const isUsage = path === '/ai-usage';
  const isReviews = path === '/reviews';
  const projectId = path.startsWith('/projects/') ? path.split('/')[2] : undefined;
  const floorRoute = /^\/projects\/[^/]+\/floors\/([^/]+)\/(setup|draft|revisions)$/.exec(path);
  const frame = {
    actor, signingOut: write.busy, error: write.error,
    signOut: () => { void write.run('/auth/sign-out', {}, () => window.location.assign('/sign-in')); },
  };
  if (projectId) return <ProjectHome {...frame} id={projectId} floorId={floorRoute?.[1]}
    view={floorRoute ? floorRoute[2] as ProjectView : path.endsWith('/plans') ? 'plans' : undefined} />;
  if (adminRules && actor.role === 'admin') return <WprRules {...frame} />;
  if (path === '/settings' && actor.role === 'admin') return <Settings {...frame} />;
  if (!isSettings && !isUsage && !isReviews) return <Dashboard {...frame} />;
  return <Shell {...frame} section={isSettings ? 'settings' : isUsage ? 'usage' : 'reviews'} className="page">
    <main id="main-content">
      {write.error && <p className="error" role="alert">{write.error}</p>}
      {isUsage ? <AiUsage /> : isReviews ? <ReviewQueue /> :
        actor.role !== 'admin' ? <p className="error" role="alert">Only administrators can open settings.</p> :
        adminUsage ? <AiUsage admin superAdmin={actor.isSuperAdmin} /> :
        !actor.isSuperAdmin ? <p role="alert">Only the SyncCOS Super Admin can access this page.</p> :
        privateAgents ? <SyncCosAgents /> : <AiUsage admin internal superAdmin />}
    </main>
  </Shell>;
}

const container = document.getElementById('root');
if (!container) throw new Error('Missing application root');
const path = window.location.pathname;
const mode = path.slice(1);
const auth = mode === 'sign-in' || mode === 'setup' || mode === 'forgot' || mode === 'reset';
createRoot(container).render(auth ? <AuthPage mode={mode} /> : <Workspace path={path} />);

