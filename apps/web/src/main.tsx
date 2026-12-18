import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiError, useLoad, useWrite } from './api.ts';
import type { Account } from './api.ts';
import { AuthPage } from './auth.tsx';
import { AppFooter, Wordmark } from './brand.tsx';
import { LoadState, ProjectHome, ProjectList } from './projects.tsx';
import { ReviewQueue } from './review-queue.tsx';
import { RevisionHistory } from './revision-history.tsx';
import { DrawingEditor } from './drawing-editor.tsx';
import { FloorSetup } from './floor-setup.tsx';
import { PlanSets } from './plans.tsx';
import { AiUsage } from './ai-usage.tsx';
import { SyncCosAgents } from './synccos-agents.tsx';
import { Settings } from './settings.tsx';
import { WprRules } from './wpr-rules.tsx';
import '@fontsource-variable/inter/wght.css';
import './styles.css';

type SidebarProps = { actor: Account; isSettings: boolean; isUsage: boolean; isReviews: boolean; signingOut: boolean; signOut: () => void };

function Sidebar({ actor, isSettings, isUsage, isReviews, signingOut, signOut }: SidebarProps) {
  return <>
    <a className="sidebar-brand" href="/projects" aria-label="WPR Drafting Projects"><Wordmark /></a>
    <nav className="sidebar-nav" aria-label="Workspace">
      <a href="/projects" aria-current={!isSettings && !isUsage && !isReviews ? 'page' : undefined}>Projects</a>
      {actor.canReviewDrawings && <a href="/reviews" aria-current={isReviews ? 'page' : undefined}>Reviews</a>}
      <a href="/ai-usage" aria-current={isUsage ? 'page' : undefined}>AI Usage</a>
      {actor.role === 'admin' && <a href="/settings" aria-current={isSettings ? 'page' : undefined}>Settings</a>}
    </nav>
    <div className="sidebar-account">
      <div><strong>{actor.name}</strong><span>{actor.isSuperAdmin ? 'SyncCOS Super Admin' : actor.role === 'admin' ? 'Administrator' : 'Drafter'}</span></div>
      <button className="sidebar-sign-out" disabled={signingOut} onClick={signOut}>Sign out</button>
    </div>
  </>;
}

function Workspace({ path }: { path: string }) {
  const session = useLoad<Account>('/auth/session');
  const write = useWrite();
  const [search, setSearch] = useState({ query: '', page: 1 });
  const [navigationOpen, setNavigationOpen] = useState(false);
  const mobileNavigation = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 761px)');
    function closeMenu(event: MediaQueryListEvent) {
      if (event.matches) mobileNavigation.current?.close();
    }
    desktop.addEventListener('change', closeMenu);
    return () => desktop.removeEventListener('change', closeMenu);
  }, []);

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
  const floorId = floorRoute?.[1];
  const isDraft = floorRoute?.[2] === 'draft';
  const isRevisions = floorRoute?.[2] === 'revisions';
  const isPlans = Boolean(projectId && path.endsWith('/plans'));
  const browsingProjects = !isSettings && !isUsage && !isReviews && !projectId;

  function openNavigation() {
    const dialog = mobileNavigation.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    setNavigationOpen(true);
  }

  const sidebar = {
    actor, isSettings, isUsage, isReviews, signingOut: write.busy,
    signOut: () => { void write.run('/auth/sign-out', {}, () => window.location.assign('/sign-in')); },
  };
  return <div className="workspace">
    <a className="skip" href="#main-content">Skip to content</a>
    <aside className="desktop-sidebar"><Sidebar {...sidebar} /></aside>
    <dialog id="mobile-navigation" className="mobile-navigation" aria-label="Workspace menu"
      ref={mobileNavigation} onClose={() => setNavigationOpen(false)} onClick={(event) => {
        if (event.target === event.currentTarget) mobileNavigation.current?.close();
      }}>
      <div className="mobile-sidebar">
        <button type="button" className="sidebar-close" aria-label="Close menu"
          onClick={() => mobileNavigation.current?.close()}>×</button>
        <Sidebar {...sidebar} />
        {write.error && <p className="error" role="alert">{write.error}</p>}
      </div>
    </dialog>
    <header className="topbar">
      <div className="topbar-location">
        <button type="button" className="secondary mobile-menu-button" aria-label="Open workspace menu"
          aria-controls="mobile-navigation" aria-expanded={navigationOpen} onClick={openNavigation}>
          <span className="menu-icon" aria-hidden="true"><i /><i /><i /></span>
        </button>
        <nav className="breadcrumb" aria-label="Breadcrumb">
          {projectId ? <><a href="/projects">Projects</a><span aria-hidden="true">/</span><span aria-current="page">{isPlans ? 'Plan Sets' : floorId ? isDraft ? 'Drawing editor' : isRevisions ? 'Revisions & output' : 'Floor setup' : 'Project overview'}</span></> :
            <span aria-current="page">{isUsage || adminUsage ? 'AI Usage' : privateAgents ? 'SyncCOS Agents' : privateUsage ? 'Internal AI Costs' : adminRules ? 'WPR Rules' : isSettings ? 'Settings' : isReviews ? 'Drawing reviews' : 'Projects'}</span>}
        </nav>
      </div>
      <div className="topbar-tools">
        {browsingProjects && <input className="topbar-search" type="search" value={search.query}
          aria-label="Search projects" placeholder="Search projects"
          onChange={(event) => setSearch({ query: event.target.value, page: 1 })} />}
        <span className="topbar-user" title={actor.name}>{actor.name}</span>
      </div>
    </header>
    <main id="main-content">
      {write.error && !navigationOpen && <p className="error" role="alert">{write.error}</p>}
      {isSettings ? actor.role === 'admin' ? (privateAgents||privateUsage ? (actor.isSuperAdmin ? privateAgents?<SyncCosAgents/>:<AiUsage admin internal superAdmin/>:<p role="alert">Only the SyncCOS Super Admin can access this page.</p>) : adminUsage ? <AiUsage admin superAdmin={actor.isSuperAdmin}/> : adminRules ? <WprRules superAdmin={actor.isSuperAdmin}/> : <Settings actor={actor} />) :
        <p className="error" role="alert">Only administrators can open settings.</p> :
        isUsage ? <AiUsage /> : isReviews ? <ReviewQueue /> : projectId ? (isPlans ? <PlanSets id={projectId} /> : floorId ? (isDraft ? <DrawingEditor projectId={projectId} floorId={floorId} /> : isRevisions ? <RevisionHistory projectId={projectId} floorId={floorId} /> : <FloorSetup projectId={projectId} floorId={floorId} />) : <ProjectHome id={projectId} actor={actor} />) : <ProjectList actor={actor} query={search.query}
          page={search.page} setPage={(page) => setSearch((value) => ({ ...value, page }))} />}
    </main>
    <AppFooter />
  </div>;
}

const container = document.getElementById('root');
if (!container) throw new Error('Missing application root');
const path = window.location.pathname;
const mode = path.slice(1);
const auth = mode === 'sign-in' || mode === 'setup' || mode === 'forgot' || mode === 'reset';
createRoot(container).render(auth ? <AuthPage mode={mode} /> : <Workspace path={path} />);
