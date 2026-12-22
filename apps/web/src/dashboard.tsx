import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {useLoad,type Account} from './api.ts';
import {ProgressNote,LoadState,ProjectForm,dateFormat,floorSetup,type ProjectDetails} from './projects.tsx';
import {reviewLabels} from '../../../src/domain/review.ts';
import {ProjectArchiveOpen} from './project-archive.tsx';
import {Wordmark,AppFooter} from './brand.tsx';
import './dashboard.css';

type Floor=ProjectDetails['floors'][number]&{lastSaved:string|null};
type Project=ProjectDetails['project']&{floors:Floor[];saved:number};
type Row=ProjectDetails['project']&{floor:Floor|null};
export type Props={actor:Account;signOut:()=>void;signingOut:boolean;error?:string|null};
const paths={grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',chart:'M4 20V10M11 20V4M18 20v-7M2 20h20',check:'M6 5H4v16h16V5h-3M8 3h8v4H8zM8 14l3 3 5-6',settings:'M3 6h5m4 0h9M3 17h10m4 0h4M8 3h4v6H8zM13 14h4v6h-4z',exit:'M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5',menu:'M3 5h18M3 12h18M3 19h18',down:'m6 9 6 6 6-6',calendar:'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18',search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',folder:'M2 6h8l2 2h10v12H2zM2 10h20',plus:'M12 4v16M4 12h16',x:'M5 5l14 14M19 5 5 19',layers:'m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',building:'M4 21V3h11v18M15 9h5v12M2 21h20M8 7h3M8 11h3M8 15h3',arrow:'M5 12h14m-5-5 5 5-5 5',right:'m9 6 6 6-6 6',up:'m6 15 6-6 6 6',sort:'M8 5v14m-4-4 4 4 4-4M16 19V5m-4 4 4-4 4 4',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',alert:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v6m0 4v-.4'};
export function Icon({k}:{k:keyof typeof paths}){
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[k]}/></svg>;
}
function group(rows:Row[]){
  const projects=new Map<string,Project>();
  for(const {floor,...project} of rows){
    const p:Project=projects.get(project.id)??{...project,floors:[],saved:0};
    if(floor?.id){
      p.floors.push(floor);
      if(floor.lastSaved)p.saved=Math.max(p.saved,Date.parse(floor.lastSaved));
    }
    projects.set(p.id,p);
  }
  return [...projects.values()];
}
const status=(p:Project)=>p.saved?'Drafting':'Setting up';
const cols={name:'Project / address',count:'Floors',date:'Last saved',status:'Status'};
type Column=keyof typeof cols;
function limit(){return innerWidth<=760?3:innerWidth<=1100?2:innerHeight>=1000?5:innerHeight>=820?4:innerHeight>=750?3:2}
export function Dashboard({actor,signOut,signingOut,error}:Props){
  const request=useLoad<Row[]>('/project-dashboard');
  const [query,search]=useState(''),[state,filter]=useState(''),[setup,byFloor]=useState('');
  const [chosen,select]=useState(''),[mobile,show]=useState(false),[create,creating]=useState(false);
  const [index,page]=useState(0),[offset,turn]=useState(0),[size,resize]=useState(limit);
  const [sort,order]=useState<Column>('date'),[dir,direction]=useState(-1);
  const menu=useRef<HTMLDialogElement>(null),main=useRef<HTMLElement>(null);
  const projects=group(request.data??[]),all=projects.flatMap(p=>p.floors);
  const recent=projects.filter(p=>p.saved).sort((a,b)=>b.saved-a.saved).slice(0,3);
  const value=(p:Project)=>sort==='count'?p.floors.length:sort==='date'?p.saved:sort==='status'?status(p):p.name;
  const filtered=projects.filter(p=>(!state||status(p)===state)&&(!setup||p.floors.some(f=>floorSetup(f)===setup))&&
    [p.code,p.name,p.address].join(' ').toLowerCase().includes(query.toLowerCase().trim()))
    .sort((a,b)=>dir*String(value(a)).localeCompare(String(value(b)),undefined,{numeric:true}));
  const rows=filtered.slice(index*20,index*20+20),p=rows.find(a=>a.id===chosen)??rows[0];
  const floors=p?.floors.filter(f=>!setup||floorSetup(f)===setup)??[];
  const start=Math.min(offset,Math.max(0,Math.ceil(floors.length/size)-1))*size;
  const shown=floors.slice(start,start+size);
  const url='/projects/'+p?.id;
  const floorUrl=(f:Floor)=>url+'/floors/'+f.id+'/draft';
  const reset=()=>{turn(0);page(0);show(false)};
  function clear(){search('');filter('');byFloor('');reset()}
  function choose(id:string){select(id);turn(0);show(true);menu.current?.close()}
  function change(k:Column){order(k);direction(k===sort?-dir:k==='date'||k==='count'?-1:1);reset()}
  useEffect(()=>{
    const handle=()=>{resize(limit());if(innerWidth>760){menu.current?.close();show(false)}};
    window.addEventListener('resize',handle);return ()=>window.removeEventListener('resize',handle);
  },[]);
  useLayoutEffect(()=>{
    const root=main.current;
    if(!root)return;
    function fit(){
      if(!root)return;
      root.style.removeProperty('--row-height');
      const detail=root.querySelector('#detail'),footer=root.parentElement?.querySelector('footer');
      if(!detail||!footer||innerWidth<=760)return;
      const gap=footer.getBoundingClientRect().top-detail.getBoundingClientRect().bottom-14;
      const n=root.querySelectorAll('tbody tr').length;
      if(n&&gap>0)root.style.setProperty('--row-height',Math.min(104,46+Math.floor(gap/n))+'px');
    }
    fit();window.addEventListener('resize',fit);
    return ()=>window.removeEventListener('resize',fit);
  });
  const stats=[
    ['folder',projects.length,'Projects'],['layers',all.length,'Total floors'],
    ['check',all.filter(f=>floorSetup(f)==='Needs review').length,'Floors to review'],
    ['alert',all.filter(f=>floorSetup(f)==='Needs calibration').length,'To calibrate']
  ] as const;
  return <><ProjectShell actor={actor} signOut={signOut} signingOut={signingOut} menu={menu} variant={mobile?' selectedMobile':''} crumb={p?.name.split(' ·')[0]??''} context={<>
    {!!recent.length&&<section><label>Recently saved</label>{recent.map(a=><button key={a.id} onClick={()=>{clear();order('date');direction(-1);choose(a.id)}}><Icon k="clock"/>{a.name.split(' ·')[0]?.replace(/^QA — /,'')}</button>)}</section>}
    {p&&<section><label>{p.code}</label>{shown.map(f=><a key={f.id} href={floorUrl(f)}><Icon k="layers"/>{f.name}</a>)}
    {floors.length>size&&<button onClick={()=>turn((start/size+1)%Math.ceil(floors.length/size))}>More floors <Icon k="arrow"/></button>}</section>}
  </>}>
    <main ref={main} id="main-content"><div className="row spread caption"><h1>Projects</h1><small><Icon k="calendar"/>{new Date().toLocaleDateString('en-US',{dateStyle:'long'})}</small></div>
    {error&&<p role="alert">{error}</p>}
    {!request.data?<LoadState {...request}/>:<>
    <ProgressNote>{projects.length?<><strong>Open a project by name</strong> to start drafting. Select the rest of its row to preview floors.</>:actor.role==='admin'?'Create a project, then add architectural plans.':'Ask your administrator to assign you to a project.'}</ProgressNote>
    <section className="panel stats">{stats.map(([k,n,t],i)=><div key={k} className="stat"><span className={'tile '+(i>=2?'warn':'')}><Icon k={k}/></span><div><b>{n}</b><small>{t}</small></div></div>)}</section>
    <section className="panel" aria-label="Project list">
      <div className="toolbar">
        <div className="search"><Icon k="search"/><input type="search" aria-label="Search projects" placeholder="Search projects, codes or addresses" value={query} onChange={e=>{search(e.target.value);reset()}}/></div>
        <select aria-label="Project status" value={state} onChange={e=>{filter(e.target.value);reset()}}><option value="">All statuses</option><option>Drafting</option><option>Setting up</option></select>
        <select aria-label="Floor setup" value={setup} onChange={e=>{byFloor(e.target.value);reset()}}><option value="">Floor setup</option>{['Needs review','Needs calibration','Ready','Sheet missing'].map(t=><option key={t}>{t}</option>)}</select>
        <select aria-label="Sort projects" className="mobile mobileSort" value={sort} onChange={e=>change(e.target.value as Column)}>{Object.entries(cols).map(([k,t])=><option key={k} value={k}>{t}</option>)}</select>
        <div className="actions"><ProjectArchiveOpen admin={actor.role==='admin'}/>{actor.role==='admin'&&<button className="primary" onClick={()=>creating(true)}><Icon k="plus"/>New project</button>}</div>
      </div>
      <table className="tbl"><thead><tr>{(Object.keys(cols) as Column[]).map(k=><th key={k} aria-sort={sort===k?dir===1?'ascending':'descending':'none'}><button onClick={()=>change(k)}>{cols[k]}<Icon k={k===sort?dir===1?'up':'down':'sort'}/></button></th>)}<th/></tr></thead>
      <tbody>{rows.map(a=><tr key={a.id} data-row="" tabIndex={0} className={a===p?'chosen':''} onClick={()=>choose(a.id)} onKeyDown={e=>{if(e.key==='Enter')choose(a.id)}}>
        <td><div className="row"><span className="tile project"><Icon k="building"/></span><div><a href={'/projects/'+a.id} onClick={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()}><strong>{a.name}</strong></a><small>{a.code}{a.address&&' · '+a.address}</small></div></div></td>
        <td data-label="Floors">{a.floors.length}</td><td data-label="Last saved">{a.saved?dateFormat.format(a.saved):'—'}</td><td data-label="Status"><span className="chip dot">{status(a)}</span></td><td><Icon k="right"/></td>
      </tr>)}</tbody></table>
      {!rows.length&&<p className="empty">{query||state||setup?'No projects match that search. Clear filters to see all projects.':'No projects yet.'}</p>}
      <div className="row spread footrow"><small>{rows.length?index*20+1:0}–{index*20+rows.length} of {filtered.length} projects</small>
        <div id="pager" hidden={filtered.length<=20}><button disabled={!index} onClick={()=>{page(index-1);turn(0)}}>Previous</button><button disabled={(index+1)*20>=filtered.length} onClick={()=>{page(index+1);turn(0)}}>Next</button></div>
        <button id="clear" className="text" hidden={!query&&!state&&!setup} onClick={clear}>Clear filters</button>
      </div>
    </section>
    {p&&<section id="detail" className="panel"><button className="mobile plain mobileBack" onClick={()=>show(false)}>← All projects</button>
      <div className="row subhead"><div><h2>Floors · {p.name.split(' ·')[0]}</h2><small>{p.code} · {floors.length} floors · {floors.filter(f=>floorSetup(f)==='Ready').length} set up</small></div>
      <div className="actions">{floors.length>size&&<><small>{start+1}–{start+shown.length} of {floors.length}</small>
        <button aria-label="Previous floors" disabled={!start} onClick={()=>turn(start/size-1)}>‹</button><button aria-label="Next floors" disabled={start+size>=floors.length} onClick={()=>turn(start/size+1)}>›</button></>}
        <a className="overviewLink" href={url}>Project overview <Icon k="arrow"/></a></div></div>
      {floors.length?<table className="tbl floors"><thead><tr><th>Floor</th><th>Revision</th><th>Setup</th><th>Status</th><th/></tr></thead>
      <tbody>{shown.map(f=><tr data-row="" key={f.id} onClick={e=>{if(!(e.target as Element).closest('a'))window.location.assign(floorUrl(f))}}>
        <td><div className="row"><span className="tile project"><Icon k="layers"/></span><a href={floorUrl(f)} aria-label={"Open drawing for "+f.name}><strong>{f.name}</strong></a></div></td>
        <td data-label="Revision">{f.number?<a href={url+'/floors/'+f.id+'/revisions?revision='+f.number}>R{f.number}</a>:'—'}</td>
        <td data-label="Setup"><a aria-label={"Set up "+f.name+" · "+floorSetup(f)} className={'chip dot '+(floorSetup(f)==='Ready'?'success':'warning')} href={url+'/floors/'+f.id+'/setup'}>{floorSetup(f)}</a></td>
        <td data-label="Status">{f.number?<span className="chip dot">{reviewLabels[f.reviewStatus]}</span>:'—'}</td><td><Icon k="right"/></td>
      </tr>)}</tbody></table>:<p>No floors yet.</p>}
    </section>}
    </>}
    </main></ProjectShell>{create&&<ProjectForm close={()=>creating(false)}/>}</>;
}

export function ProjectShell({actor,signOut,signingOut,menu,variant,crumb,context,children}:Props & {
  menu:React.RefObject<HTMLDialogElement|null>; variant:string; crumb:React.ReactNode; context:React.ReactNode; children:React.ReactNode
}){
  const settings=variant.includes('settings-users');
  const side=<>
    <a href="/projects" className="logo" aria-label="WPR Drafting Projects"><Wordmark/></a>
    <nav aria-label="Workspace"><label>Workspace</label>
    <a href="/projects" className={settings?undefined:'active'} aria-current={settings?undefined:'page'}><Icon k="grid"/>Projects</a>
    {actor.canReviewDrawings&&<a href="/reviews"><Icon k="check"/>Reviews</a>}
    <a href="/ai-usage"><Icon k="chart"/>AI Usage</a>
    {actor.role==='admin'&&<a href="/settings" className={settings?'active':undefined} aria-current={settings?'page':undefined}><Icon k="settings"/>Settings</a>}</nav>
    {context}
    <section className="sideFoot"><button disabled={signingOut} onClick={signOut}><Icon k="exit"/>Sign out</button></section>
  </>;
  return <div className={'project-dashboard'+variant}>
    <a className="skip" href="#main-content">Skip to content</a>
    <aside>{side}</aside>
    <dialog ref={menu} aria-label="Workspace menu" className="drawer" onClick={e=>{if(e.target===e.currentTarget)menu.current?.close()}}>
      <div className="mobile-sidebar"><button aria-label="Close menu" className="close" onClick={()=>menu.current?.close()}><Icon k="x"/></button>{side}</div>
    </dialog>
    <div id="shell"><header><div className="row bar">
      <button className="mobile plain" aria-label="Open workspace menu" onClick={()=>menu.current?.showModal()}><Icon k="menu"/></button>
      {settings?<b>Settings</b>:variant.includes("project-detail")?<a href="/projects">Projects</a>:<b>Projects</b>}<small id="crumb">{crumb&&<> / {crumb}</>}</small><div className="grow"/>
      <span className={actor.isSuperAdmin?'chip status-info':'chip'}>{actor.isSuperAdmin?'SyncCOS Super Admin':actor.role==='admin'?'Administrator':'Drafter'}</span>
      <button className="profile" aria-label={actor.name+' account'} onClick={()=>menu.current?.showModal()}>
        <span className="avatar">{actor.name.split(' ').slice(0,2).map(t=>t[0]).join('').toUpperCase()}</span><span className="who">{actor.name}</span><Icon k="down"/>
      </button>
    </div></header>
    {children}<AppFooter/></div>
  </div>;
}

