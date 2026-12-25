import {useEffect,useRef,useState} from 'react';
import {disciplines,trades} from '../../../src/domain/architecture.ts';
import {draftHref,type FlowDraft} from '../../../src/domain/project-flow.ts';
import {reviewLabels} from '../../../src/domain/review.ts';
import {api,useLoad,useWrite} from './api.ts';
import {generatedUrl} from './generated-review.tsx';
import {LoadState} from './projects.tsx';
import {Icon} from './shell.tsx';

const tone={draft:'',submitted:' info',approved:' success',rejected:' danger'} as const;
export type DraftSheet={id:string;trade:string;svg:string};

/** The drawn trades in sheet order, then what is missing. */
function drawnTrades(drawn:readonly string[]){
  const names=(has:boolean)=>disciplines.filter((_,i)=>drawn.includes(trades[i]!)===has).join(', ').toLowerCase();
  const have=names(true),missing=names(false);
  const text=missing?(have?have+' · ':'')+'missing '+missing:have;
  return text.charAt(0).toUpperCase()+text.slice(1);
}

const zooms=[1,1.5,2,3,4,6];
/** One generated floor, one discipline at a time. */
export function SheetTabs({sheets,title}:{sheets:readonly DraftSheet[];title:string}){
  const [index,show]=useState(0);
  const current=sheets[index]??sheets[0];
  const [zoom,scale]=useState(1),[large,expand]=useState(false);
  const sheet=useRef<HTMLDivElement>(null),drag=useRef<{x:number;y:number;left:number;top:number}>(undefined);
  useEffect(()=>{
    if(!large)return;
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')expand(false)};
    window.addEventListener('keydown',escape);
    return ()=>window.removeEventListener('keydown',escape);
  },[large]);
  /** Keep the middle of the view in place. */
  function keepMiddle(change:()=>void){
    const box=sheet.current,x=box?(box.scrollLeft+box.clientWidth/2)/box.scrollWidth:0,y=box?(box.scrollTop+box.clientHeight/2)/box.scrollHeight:0;
    change();
    requestAnimationFrame(()=>{if(box)box.scrollTo(x*box.scrollWidth-box.clientWidth/2,y*box.scrollHeight-box.clientHeight/2)});
  }
  const zoomTo=(next:number)=>keepMiddle(()=>scale(next));
  const at=zooms.indexOf(zoom);
  const name=(trade:string)=>disciplines[trades.findIndex(t=>t===trade)]??trade;
  return <div className={'revision-drawing'+(large?' sheet-large':'')}>
    <div className="sheet-bar"><div className="actions generated-tabs" role="group" aria-label="Discipline">{sheets.map((s,i)=>
      <button key={s.id} type="button" aria-pressed={s===current} onClick={()=>show(i)}>{name(s.trade)}</button>)}</div>
      <div className="actions sheet-zoom" role="group" aria-label="Zoom"><button type="button" aria-label="Zoom out" disabled={at===0} onClick={()=>zoomTo(zooms[at-1]!)}>−</button>
        <button type="button" onClick={()=>zoomTo(1)}>{zoom===1?'Fit':Math.round(zoom*100)+'%'}</button>
        <button type="button" aria-label="Zoom in" disabled={at===zooms.length-1} onClick={()=>zoomTo(zooms[at+1]!)}>+</button>
        <button type="button" aria-label={large?'Close full screen':'Full screen'} aria-pressed={large} onClick={()=>keepMiddle(()=>expand(!large))}><Icon k={large?'x':'full'}/></button></div></div>
    {current&&<div ref={sheet} className={'generated-sheet'+(zoom>1?' zoomed':'')} tabIndex={0} role="region" aria-label={name(current.trade)+' drawing'}
      onPointerDown={e=>{if(zoom>1&&e.pointerType==='mouse'&&e.button===0){e.preventDefault();const b=e.currentTarget;drag.current={x:e.clientX,y:e.clientY,left:b.scrollLeft,top:b.scrollTop};b.setPointerCapture(e.pointerId)}}}
      onPointerMove={e=>{const d=drag.current;if(d)e.currentTarget.scrollTo(d.left+d.x-e.clientX,d.top+d.y-e.clientY)}}
      onPointerUp={()=>{drag.current=undefined}} onPointerCancel={()=>{drag.current=undefined}}><img style={zoom>1?{width:zoom*100+'%'}:undefined} draggable={false} src={'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(current.svg)} alt={name(current.trade)+' sheet for '+title}/></div>}
  </div>;
}

/** Every floor with saved generated drawings, sent or not. */
export function DraftList({projectId,drafts,open}:{projectId:string;drafts:readonly FlowDraft[];open:FlowDraft|undefined}){
  return <section className="saved-drawings generated-list" aria-label="Generated drawings">
    <ul>{drafts.map(d=><li key={d.sheetId+d.viewport} aria-current={open===d?'true':undefined}><div>
      <a href={draftHref(projectId,d)}><b>{d.title}</b><small>{drawnTrades(d.trades)}</small></a>
      <span className={'chip'+tone[d.status]}>{d.status==='draft'?'Not sent':reviewLabels[d.status]}</span></div></li>)}</ul>
  </section>;
}

type Manifest={source:string;version:number;views:{viewport?:string;primary?:boolean}[]};
/** Sends the saved drawings of one floor, new or returned. */
export function useSendDraft(projectId:string,sheetId:string,viewport:string){
  const base='/projects/'+projectId,write=useWrite();
  const [reading,read]=useState(false),[problem,explain]=useState('');
  async function send(extra:{noPlumbing?:string;reply?:string}={}){
    explain('');read(true);
    try{
      // The server checks these against the saved drawings, so an outdated floor is never sent.
      const now=await api<Manifest>(base+'/architecture/'+sheetId+'?manifest=1',{cache:'no-store'});
      const primary=now.views.find(v=>v.viewport===viewport)?.primary;
      await write.run<{id:string}>(base+'/generated-reviews',{sheetId,viewport,source:now.source,version:primary?now.version:0,...extra},
        ({id})=>location.assign(generatedUrl(projectId,id)));
    }catch(e){explain(e instanceof Error?e.message:'Could not read the plan. Try again.')}
    finally{read(false)}
  }
  return {send,busy:reading||write.busy,error:problem||write.error};
}
export const generateUrl=(projectId:string,sheetId:string,viewport:string)=>'/projects/'+projectId+'?'+new URLSearchParams({tab:'drafting',sheet:sheetId,viewport});

/** Who can approve, or a warning that nobody can. */
export function Approvers({names}:{names:readonly string[]}){
  return names.length?<p>Can approve: {names.join(', ')}.</p>:
    <p role="note" className="nobody"><strong>Nobody else on this project can approve drawings yet.</strong> Ask an administrator to add a reviewer to the project and tick “Approve” for them in Settings.</p>;
}

/** Saved drawings that nobody has sent yet. */
export function DraftPreview({projectId,draft}:{projectId:string;draft:FlowDraft}){
  const base='/projects/'+projectId;
  const load=useLoad<{approvers:string[];title:string;number:string|null;sheets:DraftSheet[];missing:string[]}>(base+'/drafts/'+draft.sheetId+'?'+new URLSearchParams({viewport:draft.viewport}));
  const {send,busy,error}=useSendDraft(projectId,draft.sheetId,draft.viewport);
  const [dry,confirm]=useState(false),[reason,because]=useState('');
  const generate=generateUrl(projectId,draft.sheetId,draft.viewport);
  if(!load.data)return <section className="revision-history"><LoadState {...load}/></section>;
  const {sheets,missing,number,approvers}=load.data;
  const onlyPlumbing=missing.length===1&&missing[0]===disciplines[0];
  const sendButton=<><Approvers names={approvers}/><div className="actions"><button type="button" disabled={busy||onlyPlumbing&&!reason.trim()} onClick={()=>void send(dry?{noPlumbing:reason.trim()}:{})}>{busy?'Checking and sending…':'Send for review'}</button></div></>;
  return <section className="revision-history" aria-label={draft.title+' generated drawings'}>
    <header className="revision-bar"><div><h2>{draft.title}</h2><p>Generated{number?' from sheet '+number:''}. Not sent for review yet.</p></div></header>
    <div className="revision-grid">
      <SheetTabs sheets={sheets} title={draft.title}/>
      <aside className="revision-checks" aria-label="Send for review">
        <h2>{missing.length?'Not complete yet':'Ready to send?'}</h2>
        {missing.length?<><p>Missing: {missing.join(', ')}. This usually means no symbols were recognized for it. Open the floor and check its symbols, then generate again.</p>
          <a className={'button-link'+(dry?'':' primary')} href={generate}>Open this floor</a>
          {onlyPlumbing&&<div className="form-stack">
            <label className="confirm-row"><input type="checkbox" checked={dry} onChange={e=>confirm(e.target.checked)}/> This floor has no plumbing</label>
            {dry&&<><label className="form-field">How do you know?<textarea rows={3} maxLength={500} value={reason} onChange={e=>because(e.target.value)}/></label>
              <p>The reviewer sees this before approving.</p>{sendButton}</>}
          </div>}
          {error&&<p role="alert" className="error">{error}</p>}</>:
        <><p>Look through the four drawings. If they look right, send them to a reviewer.</p>
          {sendButton}
          {error&&<><p role="alert" className="error">{error}</p><a className="button-link" href={generate}>Open this floor</a></>}</>}
      </aside>
    </div>
  </section>;
}
