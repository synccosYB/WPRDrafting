import {useEffect,useState,type ReactNode} from 'react';
import {disciplines,trades} from '../../../src/domain/architecture.ts';
import type {GeneratedDetail} from '../../../src/domain/generated-review.ts';
import type {FlowDraft,FlowFacts} from '../../../src/domain/project-flow.ts';
import {compareFloorNames} from '../../../src/domain/sheet-order.ts';
import {api,useLoad,type Account} from './api.ts';
import {draftKey,useAutoDraw,type AutoDraw,type FloorWork} from './auto-draw.ts';
import {confirmFloor,type FloorRow} from './confirm-floors.tsx';
import {Approvers,type DraftSheet} from './draft-review.tsx';
import {DropDwg} from './drop-dwg.tsx';
import {floorQueue,FloorQuestions,questionPins,tradeName,type Choice} from './floor-questions.tsx';
import {LoadState,type ProjectDetails} from './projects.tsx';
import {Icon} from './shell.tsx';
import {SheetView} from './sheet-view.tsx';
import './one-screen.css';

type Saved={approvers:string[];title:string;sheets:DraftSheet[];missing:string[]};
const floors=(n:number)=>n===1?'1 floor':n===2?'both floors':'all '+n+' floors';
const count=(n:number,one:string)=>n+' '+one+(n===1?'':'s');
const post=<T,>(path:string,body:object)=>api<T>(path,{method:'POST',headers:{'X-WPR-Request':'1','Content-Type':'application/json'},body:JSON.stringify({...body,requestId:crypto.randomUUID()})});
const detailsUrl=(id:string,at?:{sheetId:string;viewport?:string})=>'/projects/'+id+'?'+new URLSearchParams({tab:'drafting',...(at?.sheetId&&at.viewport?{sheet:at.sheetId,viewport:at.viewport}:{})});
const plumbing=disciplines[0]!;

/** What keeps a drawn floor from being sent, in the order a person can fix it. */
function openWork(work:FloorWork|undefined){
  if(!work)return {questions:0,held:0,missing:[] as string[]};
  const q=floorQueue(work);
  return {questions:q.ready.length,held:q.waiting.length+q.blocked.length+q.deferred,missing:disciplines.filter((_,i)=>!work.set.drawings[i])};
}

/** The whole project on one screen: floors, trades, the drawing, and only what needs a person. */
export function OneScreen({details,facts,actor,reload,focus}:{details:ProjectDetails;facts:FlowFacts;actor:Account;reload:()=>void;focus:string|undefined}){
  const {project}=details,auto=useAutoDraw({details,facts,reload});
  const drafts=[...facts.drafts].sort((a,b)=>compareFloorNames({name:a.title},{name:b.title}));
  const [picked,pick]=useState(focus),[trade,showTrade]=useState<string>(trades[0]),[choice,choose]=useState<Choice>();
  const [dry,sayDry]=useState<Record<string,string>>({});
  const reviews=useReviews(drafts.filter(d=>d.status!=='draft'));
  const current=drafts.find(d=>draftKey(d)===picked||d.submissionId===picked)??drafts.find(d=>d.status==='rejected')??drafts.find(d=>openWork(auto.work[draftKey(d)]).questions)??drafts[0];
  if(!facts.sheets.length&&!facts.plans.length)return <main id="main-content" className="start-page"><DropDwg projectId={project.id} title={'Drop in the architect’s DWG for '+project.name}/></main>;

  const key=current&&draftKey(current),work=key?auto.work[key]:undefined;
  const go=(d:FlowDraft)=>{pick(draftKey(d));choose(undefined)};
  const state=(d:FlowDraft):[string,string]=>{
    if(d.status==='approved')return ['Approved','success'];
    if(d.status==='rejected')return ['Sent back','danger'];
    if(d.status==='submitted')return [reviews.of(d)?.canDecide?'To approve':'Waiting for approval','info'];
    const w=auto.work[draftKey(d)],o=openWork(w);
    return !w?[auto.running?'Drawn':auto.unread[draftKey(d)]?'Needs a look':'Checking…','']:o.questions?[count(o.questions,'question'),'warning']:o.held||o.missing.some(m=>m!==plumbing||!dry[draftKey(d)])?['Needs a look','warning']:['Ready','success'];
  };
  const busy=auto.running&&!drafts.length;
  return <main id="main-content" className={'one-screen'+(drafts.length?'':' no-floors-yet')}>
    {!!drafts.length&&<nav className="floor-list" aria-label="Floors"><h2>Floors</h2><ul>{[...drafts].reverse().map(d=>{const [label,tone]=state(d);
      return <li key={draftKey(d)}><button type="button" aria-current={d===current?'true':undefined} onClick={()=>go(d)}><b>{d.title}</b><small className={tone&&'is-'+tone}>{label}</small></button></li>;})}</ul></nav>}
    <section className="plan-area" aria-label="Drawing">
      {current?<Plan key={key} projectId={project.id} draft={current} drafts={drafts} work={work} trade={trade} showTrade={showTrade} choice={choice} choose={choose}/>:
        <div className="plan-empty">{busy?<><span className="spinner" aria-hidden="true"/><h1>Drawing your floors</h1><p>The first finished floor shows here.</p></>:auto.questions.length?<><h1>Almost there</h1><p>Say which floor each sheet shows. WPR then draws them.</p></>:<><h1>Nothing is drawn yet</h1><p>{auto.undrawn?'WPR has the plans. Press Draw to start.':'WPR found no floor plan in these files. The architect’s DWG needs a page for each floor.'}</p></>}</div>}
    </section>
    <aside className="to-do" aria-label="What to do">
      <Panel {...{details,drafts,actor,auto,reviews,dry,sayDry,choice,current,go,reload}}
        choose={(c,q)=>{choose(c);if(q)showTrade(q.trade)}}/>
    </aside>
  </main>;
}

/** Floor name, trades and the drawing, with the downloads under it. */
function Plan({projectId,draft,drafts,work,trade,showTrade,choice,choose}:{projectId:string;draft:FlowDraft;drafts:readonly FlowDraft[];work:FloorWork|undefined;trade:string;showTrade:(t:string)=>void;choice:Choice|undefined;choose:(c:Choice)=>void}){
  const saved=useLoad<Saved>('/projects/'+projectId+'/drafts/'+draft.sheetId+'?'+new URLSearchParams({viewport:draft.viewport}),true);
  const sheets:DraftSheet[]=work?work.set.drawings.flatMap(s=>s?[{id:s.plan.sheetId,trade:s.plan.trade,svg:s.plan.svg}]:[]):saved.data?.sheets??[];
  const sheet=sheets.find(s=>s.trade===trade)??sheets[0];
  const queue=work&&draft.status==='draft'?floorQueue(work).ready:[];
  const approved=drafts.filter(d=>d.status==='approved'),every=approved.length===drafts.length;
  const file=(format:string)=>approved.length>1&&every?'/api/projects/'+projectId+'/approved/'+format:'/api/generated-reviews/'+draft.submissionId+'/'+format;
  const ready=draft.status==='approved';
  return <>
    <header className="plan-head"><h1>{draft.title}</h1><div className="trade-pills" role="group" aria-label="Trade">{trades.map((t,i)=>
      <button key={t} type="button" aria-pressed={sheet?.trade===t} disabled={!sheets.some(s=>s.trade===t)} onClick={()=>showTrade(t)}>{disciplines[i]}</button>)}</div></header>
    {sheet?<SheetView svg={sheet.svg} alt={tradeName(sheet.trade)+' drawing of '+draft.title} pins={questionPins(queue,choice,sheet.trade)}
      pick={choice?.picking?point=>choose({key:choice.key,picking:false,point}):undefined}>
      <div className="downloads">{ready?<><a className="button-link primary" href={file('pdf')}>Download PDF</a><a className="button-link" href={file('cad')}>Download CAD</a></>:
        <><span>After approval</span><button type="button" disabled>Download PDF</button><button type="button" disabled>Download CAD</button></>}</div>
    </SheetView>:<div className="plan-empty"><LoadState {...saved}/></div>}
  </>;
}

type PanelProps={details:ProjectDetails;drafts:FlowDraft[];actor:Account;auto:AutoDraw;reviews:Reviews;dry:Record<string,string>;sayDry:(d:Record<string,string>)=>void;
  choice:Choice|undefined;choose:(c:Choice|undefined,q?:{trade:string})=>void;current:FlowDraft|undefined;go:(d:FlowDraft)=>void;reload:()=>void};

/** One thing at a time: what WPR is doing, or the one thing it needs from this person. */
function Panel(props:PanelProps){
  const {details,drafts,auto,reviews,current,go}=props,id=details.project.id;
  if(auto.running)return <><h2>What WPR is doing</h2><ol className="doing">{auto.steps.map((s,i)=><li key={i} className={s.state}><i aria-hidden="true">{s.state==='done'&&<Icon k="tick"/>}</i><span><b>{s.name}</b>{s.detail&&<small>{s.detail}</small>}</span></li>)}</ol>
    <p className="to-do-foot" role="status">Keep this page open. If you close it, WPR carries on from here when you come back.</p></>;
  const parts:ReactNode[]=[];
  if(auto.questions.length)parts.push(<NameFloors key="names" {...props} rows={auto.questions}/>);
  if(auto.failures.length)parts.push(<section key="failed" className="notes"><h2>{auto.failures.length===1?'One thing went wrong':count(auto.failures.length,'thing')+' went wrong'}</h2>
    {auto.failures.map((f,i)=><div className="note" key={i}><b>{f.label} was not drawn</b><p>{f.reason}</p>{f.sheetId&&<a href={detailsUrl(id,f)}>See details</a>}</div>)}
    <div className="actions"><button type="button" onClick={()=>void auto.draw()}>Try again</button></div></section>);
  else if(!auto.questions.length&&(auto.waiting||auto.undrawn))parts.push(<section key="draw"><h2>{drafts.length?'Some floors are not drawn yet':'Ready to draw'}</h2>
    <p>WPR draws plumbing, mechanical, electrical and sprinkler for {auto.undrawn===1?'this floor':'every floor'}.</p><button type="button" className="primary wide" onClick={()=>void auto.draw()}>Draw {drafts.length?'the rest':floors(auto.undrawn)}</button></section>);
  const mine=drafts.filter(d=>d.status==='submitted'&&reviews.of(d)?.canDecide);
  const back=drafts.filter(d=>d.status==='rejected'),open=drafts.filter(d=>d.status==='draft'),sent=drafts.filter(d=>d.status==='submitted'&&!mine.includes(d));
  if(mine.length)parts.push(<Decide key="decide" {...props} mine={mine}/>);
  if(back.length)parts.push(<SentBack key="back" {...props} back={current&&back.includes(current)?current:back[0]!}/>);
  if(open.length)parts.push(<Finish key="finish" {...props} open={open}/>);
  if(!parts.length&&sent.length)parts.push(<section key="sent"><h2>Waiting for approval</h2><p>{count(sent.length,'floor')} sent. The downloads open once {sent.length===1?'it is':'they are'} approved.</p>
    <Approvers names={reviews.of(sent[0]!)?.approvers??[]}/></section>);
  if(!parts.length&&drafts.length)parts.push(<section key="done"><h2>Approved</h2><p>{drafts.length===1?'This floor is':(drafts.length===2?'Both':'All '+drafts.length)+' floors are'} approved. Download the drawings under the plan.</p>
    {drafts.map(d=>{const r=reviews.of(d);return r?.reviewer&&<div className="note calm" key={draftKey(d)}><b>{d.title}</b><p>Approved by {r.reviewer}.{r.reason?' “'+r.reason+'”':''}</p></div>;})}</section>);
  const approved=drafts.filter(d=>d.status==='approved').length;
  return <>{parts}{!!approved&&approved<drafts.length&&<p className="to-do-foot">{approved} of {drafts.length} floors approved. {drafts.find(d=>d.status==='approved')&&<button type="button" className="text" onClick={()=>go(drafts.find(d=>d.status==='approved')!)}>Open an approved floor</button>}</p>}</>;
}

/** Only the sheets whose floor name was not printed clearly. */
function NameFloors({details,auto,rows}:PanelProps&{rows:FloorRow[]}){
  const base='/projects/'+details.project.id;
  const [names,rename]=useState<Record<string,string>>({}),[busy,work]=useState(false),[error,fail]=useState('');
  const name=(r:FloorRow)=>(names[r.sheet.id]??(r.shared.length?r.shared.join(', '):r.suggested)).trim();
  async function save(){
    work(true);fail('');
    try{
      for(const row of rows){
        if(name(row))await confirmFloor(base,row,name(row),details.floors);
        else await post(row.path.replace(/\/sheets\/\d+$/,'/drafting-scope'),{changes:[{page:row.page.page,reviewVersion:row.page.reviewVersion,excluded:true}]});
      }
    }catch(e){fail(e instanceof Error?e.message:'Could not save. Try again.');work(false);return}
    work(false);void auto.draw();
  }
  return <section><h2>Which floor is this?</h2><p>WPR could not read {rows.length===1?'this name':'these names'} from the plan. Leave a box empty if the sheet is not a floor.</p>
    {rows.map(r=><label className="name-floor" key={r.sheet.id}><img alt={'Sheet '+r.sheet.number} src={'/api'+base+'/plan-sets/'+r.sheet.setId+'/pages/'+r.sheet.page+'/image?width=800&plot='+(r.plot??'original')}/>
      Sheet {r.page.sheetNumber||r.sheet.number}<input value={names[r.sheet.id]??r.suggested} maxLength={80} placeholder="Floor 1, Cellar or Roof" disabled={busy||!!r.shared.length} onChange={e=>rename({...names,[r.sheet.id]:e.target.value})}/></label>)}
    {error&&<p role="alert" className="error">{error}</p>}
    <button type="button" className="primary wide" disabled={busy} onClick={()=>void save()}>{busy?'Saving…':'Save and draw'}</button></section>;
}

/** Questions first. When none are left, one button sends every floor. */
function Finish({details,auto,open,dry,sayDry,choice,choose,current,go,reload}:PanelProps&{open:FlowDraft[]}){
  const id=details.project.id;
  const [busy,work]=useState(false),[error,fail]=useState('');
  const info=open.map(d=>({d,key:draftKey(d),work:auto.work[draftKey(d)],...openWork(auto.work[draftKey(d)])}));
  const asking=info.filter(i=>i.questions||i.held),total=asking.reduce((n,i)=>n+i.questions,0);
  const focus=asking.find(i=>i.d===current)??asking[0];
  const gaps=info.filter(i=>i.missing.length),stuck=info.filter(i=>auto.unread[i.key]);
  const only=(i:typeof info[number])=>i.missing.length===1&&i.missing[0]===plumbing;
  const ready=info.filter(i=>i.work&&!i.questions&&!i.held&&(!i.missing.length||only(i)&&!!dry[i.key]?.trim()));
  const warnings=info.filter(i=>i.work?.set.warning);
  const people=useLoad<Saved>('/projects/'+id+'/drafts/'+open[0]!.sheetId+'?'+new URLSearchParams({viewport:open[0]!.viewport}));
  const names=people.data?.approvers;
  async function send(){
    work(true);fail('');
    const wrong:string[]=[];
    for(const i of ready){
      try{await post('/projects/'+id+'/generated-reviews',{sheetId:i.d.sheetId,viewport:i.d.viewport,source:i.work!.source,version:i.work!.version,...(only(i)?{noPlumbing:dry[i.key]!.trim()}:{})})}
      catch(e){wrong.push(i.d.title+': '+(e instanceof Error?e.message:'could not be sent.'))}
    }
    work(false);fail(wrong.join(' '));reload();
  }
  return <section>
    <h2>{total?count(total,'question')+' for you':auto.reading?'Checking the drawings…':ready.length===open.length?'Ready for approval':'Almost ready'}</h2>
    {focus?.work&&<>{asking.length>1&&<p className="on-floor">On {focus.d.title}. {asking.filter(i=>i!==focus).map(i=><button type="button" className="text" key={i.key} onClick={()=>go(i.d)}>Go to {i.d.title}</button>)}</p>}
      <FloorQuestions projectId={id} sheetId={focus.d.sheetId} viewport={focus.d.viewport} work={focus.work} choice={choice}
        choose={(c,q)=>{if(focus.d!==current)go(focus.d);choose(c,q)}}
        saved={(register,set)=>{choose(undefined);if(set)auto.remember(focus.key,{...focus.work!,register,version:focus.work!.primary?register.version:0,set});else auto.forget(focus.key);reload()}}/>
      <p className="ask-note">Everything else on {focus.d.title} is drawn.</p></>}
    {gaps.map(i=><div className="note" key={i.key}><b>{i.d.title} has no {i.missing.map(m=>m.toLowerCase()).join(' or ')} drawing</b>
      {only(i)?<><p>WPR found no plumbing fixtures. If that is right, say how you know.</p><label className="form-field">How do you know?<input value={dry[i.key]??''} maxLength={500} placeholder="No fixtures on this floor" onChange={e=>sayDry({...dry,[i.key]:e.target.value})}/></label></>:
        <p>WPR did not recognize any symbols for it. <a href={detailsUrl(id,i.d)}>Show WPR the symbols</a></p>}</div>)}
    {stuck.map(i=><div className="note" key={i.key}><b>{i.d.title} could not be checked</b><p>{auto.unread[i.key]}</p><button type="button" onClick={()=>auto.forget(i.key)}>Try again</button></div>)}
    {!!warnings.length&&<div className="note"><b>Over the 2 mm rule</b><p>Some printed sizes do not match the drawing. Check them with the architect.</p>
      <details><summary>See which sizes</summary>{warnings.map(i=><div key={i.key}><b>{i.d.title}</b><p>{i.work!.set.warning!.text}</p><ul>{i.work!.set.warning!.details.map(line=><li key={line}>{line}</li>)}</ul></div>)}</details></div>}
    {!!ready.length&&<div className="finish">{!total&&<p>Look through the drawings. If they look right, send them.</p>}
      {names&&!names.length&&<Approvers names={names}/>}
      <button type="button" className={(total?'':'primary ')+'wide'} disabled={busy} onClick={()=>void send()}>{busy?'Sending…':'Send '+(ready.length<open.length?count(ready.length,'floor'):floors(ready.length))+(names?.length===1?' to '+names[0]:' for approval')}</button></div>}
    {error&&<p role="alert" className="error">{error}</p>}
  </section>;
}

/** The reviewer's side of the same screen. */
function Decide({mine,reviews,reload,current}:PanelProps&{mine:FlowDraft[]}){
  const [note,write]=useState(''),[returning,giveBack]=useState(false),[one,just]=useState(false),[busy,work]=useState(false),[error,fail]=useState('');
  const chosen=one&&current&&mine.includes(current)?[current]:mine,all=chosen.map(d=>reviews.of(d)!),items=all.reduce((n,r)=>n+r.openItems,0);
  const shown=mine.map(d=>reviews.of(d)!),crossings=shown.reduce((n,r)=>n+r.crossings,0);
  const from=[...new Set(mine.map(d=>reviews.of(d)!.submittedBy))].join(' and ');
  async function decide(decision:'approved'|'rejected'){
    work(true);fail('');
    const wrong:string[]=[];
    for(const r of all){try{await post('/generated-reviews/'+r.id+'/decision',{decision,reason:note.trim()})}catch(e){wrong.push(r.title+': '+(e instanceof Error?e.message:'could not be saved.'))}}
    work(false);fail(wrong.join(' '));if(!wrong.length)write('');reviews.reload();reload();
  }
  return <section><h2>{from} sent you {count(mine.length,'floor')}</h2><p>Look through the drawings, then approve them or send them back with a note.</p>
    {shown.filter(r=>r.noPlumbing).map(r=><div className="note" key={r.id}><b>{r.title} has no plumbing drawing</b><p>{r.submittedBy} says: {r.noPlumbing}</p></div>)}
    {shown.filter(r=>r.reply).map(r=><div className="note calm" key={r.id}><b>{r.title} was sent again</b><p>{r.submittedBy} says: {r.reply}</p></div>)}
    {shown.some(r=>r.warning)&&<div className="note"><b>Over the 2 mm rule</b>{shown.filter(r=>r.warning).map(r=><p key={r.id}>{r.title}: {r.warning}</p>)}</div>}
    {shown.some(r=>r.openItems)&&<div className="note"><b>{count(shown.reduce((n,r)=>n+r.openItems,0),'thing')} to check before building</b>
      {crossings>0&&<p>{count(crossings,'place')} where pipes, ducts or wires cross. Check their heights.</p>}
      <details><summary>See the list</summary>{shown.map(r=><details key={r.id}><summary>{r.title} ({r.openItems})</summary>{r.items.map(g=><details key={g.name}><summary>{g.name} ({g.details.length})</summary><ul>{g.details.map(line=><li key={line}>{line}</li>)}</ul></details>)}</details>)}</details></div>}
    <div className="finish">
    {mine.length>1&&current&&mine.includes(current)&&<label className="only-this"><input type="checkbox" checked={one} onChange={e=>just(e.target.checked)}/> Only {current.title}</label>}
    {(returning||!!items)&&<label className="form-field">{returning?'What has to change?':'How are the open things covered?'}<textarea rows={3} maxLength={2000} value={note} onChange={e=>write(e.target.value)}/>{!returning&&<small>Your note is kept with the drawings.</small>}</label>}
    {returning?<><button type="button" className="primary wide" disabled={busy||!note.trim()} onClick={()=>void decide('rejected')}>{busy?'Sending…':'Send back '+floors(chosen.length)}</button><button type="button" className="wide" disabled={busy} onClick={()=>giveBack(false)}>Cancel</button></>:
      <><button type="button" className="primary wide" disabled={busy||!!items&&!note.trim()} onClick={()=>void decide('approved')}>{busy?'Saving…':'Approve '+floors(chosen.length)}</button><button type="button" className="wide" disabled={busy} onClick={()=>giveBack(true)}>Send back with a note</button></>}
    </div>
    {error&&<p role="alert" className="error">{error}</p>}
  </section>;
}

function SentBack({details,back,reviews,reload,auto}:PanelProps&{back:FlowDraft}){
  const r=reviews.of(back),id=details.project.id;
  const [reply,answer]=useState(''),[busy,work]=useState(false),[error,fail]=useState('');
  if(!r)return <section><h2>{back.title} was sent back</h2><p role="status">Reading the note…</p></section>;
  async function again(){
    work(true);fail('');
    try{
      const now=await api<{source:string;version:number;views:{viewport?:string;primary?:boolean}[]}>('/projects/'+id+'/architecture/'+back.sheetId+'?manifest=1',{cache:'no-store'});
      await post('/projects/'+id+'/generated-reviews',{sheetId:back.sheetId,viewport:back.viewport,source:now.source,version:now.views.find(v=>v.viewport===back.viewport)?.primary?now.version:0,reply:reply.trim(),...(r?.noPlumbing?{noPlumbing:r.noPlumbing}:{})});
      answer('');reviews.reload();reload();
    }catch(e){fail(e instanceof Error?e.message:'Could not send. Try again.')}
    work(false);
  }
  return <section><h2>{back.title} was sent back</h2><div className="note"><b>{r.reviewer} says</b><p>{r.reason}</p></div>
    <p>To change the drawings, <a href={detailsUrl(id,back)}>open this floor</a> or <button type="button" className="text" onClick={()=>void auto.draw(back.sheetId)}>draw it again</button>.</p>
    {r.canResend&&<><label className="form-field">Or answer the note<textarea rows={3} maxLength={2000} value={reply} onChange={e=>answer(e.target.value)}/></label>
      <button type="button" className="primary wide" disabled={busy||!reply.trim()} onClick={()=>void again()}>{busy?'Sending…':'Send again'}</button></>}
    {error&&<p role="alert" className="error">{error}</p>}</section>;
}

/** The review record of every floor that was sent. */
function useReviews(sent:readonly FlowDraft[]){
  const ids=sent.flatMap(d=>d.submissionId?[d.submissionId]:[]);
  const [all,keep]=useState<Record<string,GeneratedDetail>>({}),[turn,next]=useState(0);
  const list=ids.map(id=>id+sent.find(d=>d.submissionId===id)?.status).join();
  useEffect(()=>{
    const controller=new AbortController();
    for(const id of ids)api<GeneratedDetail>('/generated-reviews/'+id,{signal:controller.signal}).then(detail=>keep(now=>({...now,[id]:detail})),()=>{});
    return ()=>controller.abort();
    // The list names every submission with its status.
  },[list,turn]);
  return {of:(d:FlowDraft)=>d.submissionId?all[d.submissionId]:undefined,reload:()=>next(n=>n+1)};
}
type Reviews=ReturnType<typeof useReviews>;
