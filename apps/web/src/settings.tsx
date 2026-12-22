import { useLayoutEffect,useRef,useState } from 'react';
import type { FormEvent } from 'react';
import { useLoad, useWrite } from './api.ts';
import {ProjectShell,Icon,type Props} from './dashboard.tsx';
import type { Account } from './api.ts';
import './settings-users.css';
import { dateFormat, LoadState } from './projects.tsx';
import { SettingsTabs } from './settings-tabs.tsx';

type User = Account & { canReviewDrawings: boolean; version: number; inviteDelivery?: string | null; invited: boolean };
type Change = { id: string; actor: string; oldValue: Record<string, unknown>; newValue: Record<string, unknown>; createdAt: string };

const states=['All statuses','Active','Invited','Inactive'];
function statusOf(u:User){return !u.active?'Inactive':u.invited?'Invited':'Active'}
type Panel={kind:'invite'}|{kind:'actions'|'edit'|'history';id:string};
export function Settings(props:Props){
  const {actor}=props;
  const menu=useRef<HTMLDialogElement>(null);
  const modal=useRef<HTMLDialogElement>(null);
  const list=useRef<HTMLDivElement>(null);
  const directory=useLoad<User[]>('/users');
  const write=useWrite();
  const [query,search]=useState('');
  const [role,filterRole]=useState('');
  const [state,filterState]=useState(states[0]);
  const [page,turn]=useState(0);
  const [size,resize]=useState(5);
  const [panel,open]=useState<Panel>();
  const [address,setAddress]=useState('');
  const [notice,notify]=useState('');
  const users=directory.data??[];
  const current=panel&&panel.kind!=='invite'?users.find(u=>u.id===panel.id):undefined;
  const rows=users.filter(u=>(!role||role===u.role)&&(state===states[0]||statusOf(u)===state)&&
    (u.name+' '+u.email).toLowerCase().includes(query.trim().toLowerCase()));
  const pages=Math.max(1,Math.ceil(rows.length/size));
  const index=Math.min(page,pages-1);
  const start=index*size;
  useLayoutEffect(()=>{
    const el=list.current;
    if(!el)return;
    function update(){
      const height=innerHeight<=600?Math.max(100,innerHeight-300):el!.clientHeight;
      resize(Math.max(1,Math.min(20,Math.floor(height/(innerWidth<=760?102:innerWidth<=1100?60:56)))));
    }
    const observer=new ResizeObserver(update);
    observer.observe(el);update();
    window.addEventListener('resize',update);
    return ()=>{observer.disconnect();window.removeEventListener('resize',update)};
  },[]);
  useLayoutEffect(()=>{if(panel)modal.current?.showModal()},[panel]);
  function reset(value=states[0]){
    menu.current?.close();search('');filterRole('');filterState(value);turn(0);
  }
  function present(p:Panel){write.clearError();notify('');open(p)}
  function save(path:string,data:Record<string,unknown>,message=''){
    notify('');
    void write.run(path,data,()=>{
      modal.current?.close();notify(message);
      if(panel?.kind==='invite')reset('Invited');
      directory.reload();
    });
  }
  function invite(e:FormEvent<HTMLFormElement>){
    e.preventDefault();save('/users',Object.fromEntries(new FormData(e.currentTarget)),'Invitation submitted.');
  }
  const shortcuts=<section><label>Quick filters</label><div className="shortcuts">
    {states.map((v,i)=><button key={v} className={v===state?'active':''} onClick={()=>reset(v)}>
      {i?v:'All users'}<b>{users.filter(u=>!i||statusOf(u)===v).length}</b>
    </button>)}</div></section>;
  return <ProjectShell {...props} menu={menu} variant=" settings-users" crumb="Users" context={shortcuts}>
    <main id="main-content">
      <div className="row spread"><h1>Settings</h1><button className="primary" disabled={write.busy} onClick={()=>present({kind:'invite'})}><Icon k="plus"/>Invite a drafter</button></div>
      <SettingsTabs active="users" superAdmin={actor.isSuperAdmin}/>
      {directory.data&&<div className="workflow-note"><strong>{users.filter(u=>statusOf(u)==='Active').length} active · {users.filter(u=>statusOf(u)==='Invited').length} awaiting activation</strong> · Invite a drafter or select a user to manage access. Email changes require reactivation.</div>}
      {props.error&&<p role="alert">{props.error}</p>}
      {!panel&&write.error&&<p role="alert" className="error">{write.error} <button onClick={()=>{write.clearError();directory.reload()}}>Reload users</button></p>}
      {notice&&<p role="status">{notice} <button className="plain" onClick={()=>notify('')}>Dismiss</button></p>}
      <section id="directory" aria-label="User directory">
        <div id="filters"><h2>Users <small id="count">{rows.length}</small></h2>
          <label id="lookup"><i><Icon k="search"/></i><input value={query} onChange={e=>{search(e.target.value);turn(0)}} type="search" placeholder="Search name or email" aria-label="Search name or email"/></label>
          <select aria-label="Role filter" value={role} onChange={e=>{filterRole(e.target.value);turn(0)}}><option value="">All roles</option><option value="admin">Administrator</option><option value="drafter">Drafter</option></select>
          <select aria-label="Status filter" value={state} onChange={e=>{filterState(e.target.value);turn(0)}}>{states.map(v=><option key={v}>{v}</option>)}</select>
        </div>
        <div className="user headings" aria-hidden="true"><span>Name</span><span>Email</span><span>Role</span><span title="Review and approve drawings">Can approve</span><span>Status</span><span>Actions</span></div>
        <div id="people" ref={list} style={{gridAutoRows:rows.length?100/size+'%':'1fr'}}>
          {!directory.data?<LoadState {...directory}/>:!rows.length?<div className="empty2"><p>No users match your filters.</p><button onClick={()=>reset()}>Clear filters</button></div>:rows.slice(start,start+size).map(u=>{
            const path='/users/'+u.id;
            const status=statusOf(u);
            return <article className="user" key={u.id} aria-label={u.name}>
              <div className="identity"><span className="avatar" aria-hidden="true">{u.name.trim().split(/\s+/).map(v=>v[0]).join('').slice(0,2).toUpperCase()}</span>
              <b title={u.name}>{u.name}{u.id===actor.id?<small> You</small>:u.isSuperAdmin?<small className="status-info"> SyncCOS Super Admin</small>:null}</b></div>
              <span className="email" title={u.email}>{u.email}</span>
              <select aria-label={'Role for '+u.name} value={u.role} disabled={write.busy||u.id===actor.id||u.isSuperAdmin} onChange={e=>save(path,{role:e.target.value,active:u.active})}>
                <option value="drafter">Drafter</option><option value="admin">Administrator</option></select>
              <label className="flag" title="Review and approve drawings"><input type="checkbox" aria-label={'Review and approve drawings for '+u.name} checked={u.canReviewDrawings} disabled={write.busy||!!u.isSuperAdmin&&!actor.isSuperAdmin}
                onChange={e=>save(path+'/permissions',{canReviewDrawings:e.target.checked,version:u.version})}/><span>Approve</span></label>
              <span className={'chip '+status}>{status==='Invited'?(u.inviteDelivery??'Pending'):status}</span>
              <div className="ops"><button disabled={write.busy} onClick={()=>present({kind:'history',id:u.id})}>History</button>
                <button disabled={write.busy} aria-label={'Actions for '+u.name} onClick={()=>present({kind:'actions',id:u.id})}>•••</button></div>
            </article>
          })}
        </div>
        <div id="pager"><small aria-live="polite">{rows.length?start+1:0}–{Math.min(start+size,rows.length)} of {rows.length} users</small>
          <div className="row"><button aria-label="Previous page" disabled={!index} onClick={()=>turn(index-1)}>‹</button><b>{index+1} / {pages}</b><button aria-label="Next page" disabled={index+1>=pages} onClick={()=>turn(index+1)}>›</button></div></div>
      </section>
      <dialog ref={modal} className="user-dialog" aria-labelledby="dialogTitle" onCancel={e=>{if(write.busy)e.preventDefault()}} onClose={()=>{open(undefined);write.clearError()}}>
        <div className="row spread"><h2 id="dialogTitle">{panel?.kind==='invite'?'Invite a drafter':panel?.kind==='edit'?'Edit user':panel?.kind==='history'?'Change history':current?.name}</h2>
        <button className="plain" aria-label="Close" disabled={write.busy} onClick={()=>modal.current?.close()}><Icon k="x"/></button></div>
        {panel?.kind==='invite'?<form className="choices2" onSubmit={invite}>
          <label>Name<input required name="name" maxLength={120}/></label><label>Email<input required name="email" type="email"/></label>
          <small>The drafter will receive a one-time link to create a password within 24 hours.</small>
          <button disabled={write.busy} className="primary">Send invitation</button></form>:current&&<>
          {panel?.kind==='edit'?<form className="choices2" onSubmit={e=>{
            e.preventDefault();
            const data=new FormData(e.currentTarget);
            const {name,email,role,active,invited,version}=current;
            void write.run<{message:string}>('/users/'+current.id+'/profile',{
              name:data.get('name'),email:address,role:data.get('role'),canReviewDrawings:data.has('review'),
              previous:{name,email,role,active,invited},version
            },result=>{modal.current?.close();notify(result.message);reset();directory.reload()});
          }}>
            <label>Name<input name="name" defaultValue={current.name} required maxLength={120}/></label>
            <label>Email<input type="email" value={address} onChange={e=>setAddress(e.target.value)} required maxLength={254}/></label>
            <label>Role<select name="role" defaultValue={current.role}><option value="drafter">Drafter</option><option value="admin">Administrator</option></select></label>
            <label className="flag"><input type="checkbox" name="review" defaultChecked={current.canReviewDrawings}/> Review and approve drawings</label>
            {address.trim().toLowerCase()!==current.email&&<small role="status">Changing email ends all sessions and invalidates the password and previous links. {current.active?'An activation link will go to the new address.':'This account stays inactive until reactivated and invited again.'}</small>}
            <button className="primary" disabled={write.busy}>{current.active&&address.trim().toLowerCase()!==current.email?'Save and send activation':'Save changes'}</button>
          </form>:<>
          {(current.invited||current.inviteDelivery)&&<small>Invitation email · {current.inviteDelivery??'Delivery unknown'} · {current.invited?'Awaiting activation':'Activated'}</small>}
          <p>{panel?.kind==='history'&&current.name+' · '}{current.email}</p>
          {panel?.kind==='history'?<History path={'/users/'+current.id}/>:<div className="choices2">
            <small>{current.isSuperAdmin?'SyncCOS Super Admin':current.role==='admin'?'Administrator':'Drafter'} · {statusOf(current)}</small>
            {current.id!==actor.id&&!current.isSuperAdmin&&<button onClick={()=>{setAddress(current.email);present({kind:'edit',id:current.id})}}>Edit user</button>}
            <button onClick={()=>open({kind:'history',id:current.id})}>Change history</button>
            {current.active&&!current.invited&&(!current.isSuperAdmin||actor.isSuperAdmin)&&
              <button disabled={write.busy} onClick={()=>save('/users/'+current.id+'/send-reset',{},'Password reset submitted. The link expires in 30 minutes.')}>Send password reset</button>}
            {current.active&&current.invited&&<button disabled={write.busy} onClick={()=>save('/users/'+current.id+'/invite',{},'New invitation submitted. Use the latest email.')}>Resend invitation</button>}
            {current.id!==actor.id&&!current.isSuperAdmin&&<button disabled={write.busy} onClick={()=>save('/users/'+current.id,{role:current.role,active:!current.active})}>{current.active?'Deactivate':'Reactivate'} account</button>}
          </div>}
          </>}
        </>}
        {write.error&&<p role="alert" className="error">{write.error}</p>}
      </dialog>
    </main>
  </ProjectShell>
}
function History({ path }: { path: string }) {
  const state = useLoad<Change[]>(`${path}/changes`);
  if (!state.data) return <LoadState {...state} />;
  if (!state.data.length) return <p>No changes recorded.</p>;
  return <ul>{state.data.map((change) => <li key={change.id}>
    {dateFormat.format(new Date(change.createdAt))} · {change.actor}
    <ul>{Object.entries(change.newValue).filter(([key]) => key !== 'version' && change.oldValue[key]!==change.newValue[key]).map(([key, value]) =>
      <li key={key}>{key === 'canReviewDrawings' ? 'Review permission' : key === 'role' ? 'Role' : key==='name'?'Name':key==='email'?'Email':'Active'} changed from {String(change.oldValue[key])} to {String(value)}.</li>
    )}</ul>
  </li>)}</ul>;
}
