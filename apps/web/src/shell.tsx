import {useEffect,useRef} from 'react';
import type {ReactNode} from 'react';
import type {Account} from './api.ts';
import {AppFooter,Wordmark} from './brand.tsx';
import './shell.css';

export type Props={actor:Account;signOut:()=>void;signingOut:boolean;error?:string|null};
export type Section='projects'|'reviews'|'usage'|'settings';
const paths={undo:'M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3',redo:'m16 5 4 4-4 4M20 9H10a5 5 0 0 0 0 10h3',select:'m5 3 14 8-6 2-3 6z',hand:'M7 12V6a1.5 1.5 0 0 1 3 0v5V4.5a1.5 1.5 0 0 1 3 0V11V6a1.5 1.5 0 0 1 3 0v6V9a1.5 1.5 0 0 1 3 0v6a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-5-2.6L3.6 14a1.5 1.5 0 0 1 2.5-1.6L7 13.5',pipe:'M4 18V9a3 3 0 0 1 3-3h13M4 18h4M20 4v4',duct:'M3 7h18v10H3zM3 7l18 10',fixture:'M7 4h10v5H7zM6 11h12a6 6 0 0 1-12 0M12 17v4',head:'M12 3v7M7 10h10M12 10l-6 8M12 10v9M12 10l6 8',note:'M5 4h14v11l-5 5H5zM14 20v-5h5',riser:'M12 21V7M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8',measure:'M3 16 16 3l5 5L8 21zM7 12l2 2M10 9l2 2M13 6l2 2',left:'m15 6-6 6 6 6',tick:'m5 12.5 4.5 4.5L19 7.5',download:'M12 4v12m-5-5 5 5 5-5M4 20h16',upload:'M12 16V4M7 9l5-5 5 5M4 15v5h16v-5',grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',chart:'M4 20V10M11 20V4M18 20v-7M2 20h20',check:'M6 5H4v16h16V5h-3M8 3h8v4H8zM8 14l3 3 5-6',settings:'M3 6h5m4 0h9M3 17h10m4 0h4M8 3h4v6H8zM13 14h4v6h-4z',exit:'M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5',menu:'M3 5h18M3 12h18M3 19h18',down:'m6 9 6 6 6-6',calendar:'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18',search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',folder:'M2 6h8l2 2h10v12H2zM2 10h20',plus:'M12 4v16M4 12h16',x:'M5 5l14 14M19 5 5 19',layers:'m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',building:'M4 21V3h11v18M15 9h5v12M2 21h20M8 7h3M8 11h3M8 15h3',arrow:'M5 12h14m-5-5 5 5-5 5',right:'m9 6 6 6-6 6',up:'m6 15 6-6 6 6',sort:'M8 5v14m-4-4 4 4 4-4M16 19V5m-4 4 4-4 4 4',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',alert:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v6m0 4v-.4'};
export function Icon({k}:{k:keyof typeof paths}){
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[k]}/></svg>;
}

const role=(actor:Account)=>actor.isSuperAdmin?'SyncCOS Super Admin':actor.role==='admin'?'Administrator':'Drafter';
const initials=(name:string)=>name.trim().split(/\s+/).slice(0,2).map(t=>t[0]).join('').toUpperCase();

function WorkspaceLinks({actor,section}:{actor:Account;section:Section}){
  const links:[Section,string,string,boolean][]=[
    ['projects','Projects','/projects',true],['reviews','Reviews','/reviews',!!actor.canReviewDrawings],
    ['usage','AI usage','/ai-usage',true],['settings','Settings','/settings',actor.role==='admin'],
  ];
  return <nav aria-label="Workspace">{links.filter(l=>l[3]).map(([key,label,href])=>
    <a key={key} href={href} aria-current={section===key?'page':undefined}>{label}</a>)}</nav>;
}

/** Page frame: one navy bar, an optional project row, the page and the footer. The frame fills the window and only main scrolls. */
export function Shell({actor,signOut,signingOut,section,project,className='',footer=true,bare=false,children}:Props&{
  section:Section;project?:ReactNode;className?:string;footer?:boolean;bare?:boolean;children:ReactNode;
}){
  const menu=useRef<HTMLDialogElement>(null),account=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{
    const wide=window.matchMedia('(min-width: 761px)');
    const closeMenu=(e:MediaQueryListEvent)=>{if(e.matches)menu.current?.close()};
    const outside=(e:PointerEvent)=>{if(account.current&&e.target instanceof Node&&!account.current.contains(e.target))account.current.open=false};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&account.current?.open){account.current.open=false;account.current.querySelector('summary')?.focus()}};
    wide.addEventListener('change',closeMenu);document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    return ()=>{wide.removeEventListener('change',closeMenu);document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape)};
  },[]);
  return <div className="app">
    <a className="skip" href="#main-content">Skip to content</a>
    {!bare&&<header className="appbar">
      <a href="/projects" className="appbar-logo" aria-label="WPR Drafting, all projects"><Wordmark/></a>
      <WorkspaceLinks actor={actor} section={section}/>
      <details ref={account} className="account">
        <summary aria-label={'Account, '+actor.name}><span className="avatar" aria-hidden="true">{initials(actor.name)}</span><span className="who">{actor.name}</span><Icon k="down"/></summary>
        <div className="account-menu"><b>{actor.name}</b><span>{role(actor)}</span>
          <button type="button" disabled={signingOut} onClick={signOut}>Sign out</button></div>
      </details>
      <button type="button" className="appbar-menu" aria-label="Open workspace menu" onClick={()=>menu.current?.showModal()}><Icon k="menu"/></button>
    </header>}
    {!bare&&<dialog ref={menu} className="app-drawer" aria-label="Workspace menu" onClick={e=>{if(e.target===e.currentTarget)menu.current?.close()}}>
      <div className="mobile-sidebar">
        <div className="drawer-top"><Wordmark/><button type="button" aria-label="Close menu" onClick={()=>menu.current?.close()}><Icon k="x"/></button></div>
        <WorkspaceLinks actor={actor} section={section}/>
        <div className="drawer-account"><b>{actor.name}</b><span>{role(actor)}</span>
          <button type="button" disabled={signingOut} onClick={signOut}>Sign out</button></div>
      </div>
    </dialog>}
    {project}
    <div className={'app-body '+className}><div id="shell">{children}{footer&&<AppFooter/>}</div></div>
  </div>;
}

export const projectTabs=['Building','Plans','Auto drafting','Riser schedule','Review and export'] as const;
export type ProjectTab=typeof projectTabs[number];
/** On a phone the tabs scroll sideways, so bring the open one into view. */
function showTab(tab:HTMLAnchorElement|null){
  const row=tab?.parentElement;
  if(tab&&row)row.scrollLeft=tab.offsetLeft-row.offsetLeft-(row.clientWidth-tab.offsetWidth)/2;
}
export function projectUrl(id:string,tab:ProjectTab='Building'){
  const base='/projects/'+encodeURIComponent(id);
  return {Building:base,Plans:base+'/plans','Auto drafting':base+'?tab=drafting','Riser schedule':base+'?tab=risers','Review and export':base+'?tab=export'}[tab];
}
/** Project name and the five places in a project. */
export function ProjectBar({id,name,code,current,children}:{id:string;name?:string;code?:string;current:ProjectTab;children?:ReactNode}){
  return <div className="projectbar">
    <a className="projectbar-name" href={projectUrl(id)}>{name??'Project'}{code&&<span className="mono">{code}</span>}</a>
    <nav aria-label="Project sections">{projectTabs.map(tab=>
      <a key={tab} href={projectUrl(id,tab)} aria-current={current===tab?'page':undefined}
        ref={current===tab?showTab:undefined}>{tab}</a>)}</nav>
    {children&&<div className="projectbar-actions">{children}</div>}
  </div>;
}
