import {useState} from 'react';
import {disciplines,trades} from '../../../src/domain/architecture.ts';
import {draftHref,type FlowDraft} from '../../../src/domain/project-flow.ts';
import {reviewLabels} from '../../../src/domain/review.ts';
import {api,useLoad,useWrite} from './api.ts';
import {generatedUrl} from './generated-review.tsx';
import {LoadState} from './projects.tsx';

const tone={draft:'',submitted:' info',approved:' success',rejected:' danger'} as const;
export type DraftSheet={id:string;trade:string;svg:string};

/** The drawn trades in sheet order, then what is missing. */
function drawnTrades(drawn:readonly string[]){
  const names=(has:boolean)=>disciplines.filter((_,i)=>drawn.includes(trades[i]!)===has).join(', ').toLowerCase();
  const have=names(true),missing=names(false);
  const text=missing?(have?have+' · ':'')+'missing '+missing:have;
  return text.charAt(0).toUpperCase()+text.slice(1);
}

/** One generated floor, one discipline at a time. */
export function SheetTabs({sheets,title}:{sheets:readonly DraftSheet[];title:string}){
  const [index,show]=useState(0);
  const current=sheets[index]??sheets[0];
  const name=(trade:string)=>disciplines[trades.findIndex(t=>t===trade)]??trade;
  return <div className="revision-drawing">
    <div className="actions generated-tabs" role="group" aria-label="Discipline">{sheets.map((s,i)=>
      <button key={s.id} type="button" aria-pressed={s===current} onClick={()=>show(i)}>{name(s.trade)}</button>)}</div>
    {current&&<div className="generated-sheet"><img src={'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(current.svg)} alt={name(current.trade)+' sheet for '+title}/></div>}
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
/** Saved drawings that nobody has sent yet. */
export function DraftPreview({projectId,draft}:{projectId:string;draft:FlowDraft}){
  const base='/projects/'+projectId;
  const load=useLoad<{title:string;number:string|null;sheets:DraftSheet[];missing:string[]}>(base+'/drafts/'+draft.sheetId+'?'+new URLSearchParams({viewport:draft.viewport}));
  const write=useWrite();
  const [reading,read]=useState(false),[problem,explain]=useState('');
  const [dry,confirm]=useState(false),[reason,because]=useState('');
  const generate=base+'?'+new URLSearchParams({tab:'drafting',sheet:draft.sheetId,viewport:draft.viewport});
  async function send(){
    explain('');read(true);
    try{
      // The server checks these against the saved drawings, so an outdated floor is never sent.
      const now=await api<Manifest>(base+'/architecture/'+draft.sheetId+'?manifest=1',{cache:'no-store'});
      const primary=now.views.find(v=>v.viewport===draft.viewport)?.primary;
      await write.run<{id:string}>(base+'/generated-reviews',{sheetId:draft.sheetId,viewport:draft.viewport,source:now.source,version:primary?now.version:0,...(dry?{noPlumbing:reason.trim()}:{})},
        ({id})=>location.assign(generatedUrl(projectId,id)));
    }catch(e){explain(e instanceof Error?e.message:'Could not read the plan. Try again.')}
    finally{read(false)}
  }
  if(!load.data)return <section className="revision-history"><LoadState {...load}/></section>;
  const {sheets,missing,number}=load.data,busy=reading||write.busy,error=problem||write.error;
  const onlyPlumbing=missing.length===1&&missing[0]===disciplines[0];
  const sendButton=<div className="actions"><button type="button" disabled={busy||onlyPlumbing&&!reason.trim()} onClick={()=>void send()}>{busy?'Checking and sending…':'Send for review'}</button></div>;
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
