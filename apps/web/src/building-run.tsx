import {setupGuide} from '../../../src/domain/guided-setup.ts';
import {coordinationAppendix} from '../../../src/domain/coordination-appendix.ts';
import {Takeoff} from './takeoff.tsx';
import {planItems,summarize,takeoffPages,type Item} from '../../../src/domain/takeoff.ts';
import {Penetrations} from './penetrations.tsx';
import {buildingReview} from '../../../src/domain/engineering-review.ts';
import {MeasurementReview} from './measurement-review.tsx';
import {clearanceLines,heldReview,reviewNotice} from '../../../src/domain/service-review.ts';
import {coordinateVertical,riserDiagram,spanLine,type VerticalContext,type VerticalInput} from '../../../src/domain/vertical-services.ts';
import {useEffect,useRef,useState} from 'react';
import {clarificationQueue,type Register} from '../../../src/domain/clarifications.ts';
import {api,useLoad,useWrite} from './api.ts';
import {SendForReview} from './generated-review.tsx';
import {generateView,recover} from './generate-view.ts';
import {buildingSources,describeDraft,floorLabel,sourceKey,type BuildingFloor,type ViewInfo} from '../../../src/domain/building-generation.ts';
import {disciplines,type Sheet} from '../../../src/domain/architecture.ts';
import {sheetIndex,sheetDirectory,buildingIndex,preliminaryDocument,preliminaryPages} from '../../../src/domain/trade-drawing.ts';

type Manifest={register:Register;sheet:Sheet;source:string;version:number;views:ViewInfo[]};
type Row={pin?:{sheetId:string;viewport:string;source:string;version:number};floorId?:string;label:string;sheet?:string;viewport?:string;reason?:string;questions?:number;waiting?:number;symbols?:number;result?:ReturnType<typeof describeDraft>};
type Props={path:string;sheets:Sheet[];floors:BuildingFloor[];review:(id:string,viewport:string)=>void};
const message=(e:unknown)=>e instanceof Error?e.message:'Could not read the DWG. Retry this run.';

export function TradeProgress({stages}:{stages:boolean[]}){
  return <div className="trade-progress">{disciplines.map((name,i)=><span key={name}
    className={stages[i]===false?'held':stages[i]?'drawn':''}>{name} · {stages[i]===false?'Blocked':stages[i]?'Drawn':i===stages.length?'Generating':'Queued'}</span>)}</div>;
}

export function BuildingLauncher({projectId,floors}:{projectId:string;floors:BuildingFloor[]}){
  const base='/projects/'+encodeURIComponent(projectId);
  const path=base+'/architecture';
  const list=useLoad<Sheet[]>(path);
  const plans=useLoad<{planSets:{id:string;name:string}[]}>(base+'/plan-sets');
 if(list.error||plans.error)return <p role="alert">Could not check saved plans. <button onClick={()=>{list.reload();plans.reload()}}>Retry setup</button></p>;
 if(!list.data||!plans.data)return <p role="status">Checking saved plans…</p>;
 const guide=setupGuide(list.data,floors,plans.data.planSets);
 return <section className="draft-guide" aria-label="AI drawing workflow">
 <div><small>AI drafting · Setup {guide.step} of 3</small><h2>{guide.title}</h2>
 <p>{guide.text}</p></div>
 <a className="button-link primary" href={base+guide.href}>{guide.step===1?'Start AI Drafting':guide.step===2?'Review plans':'Continue AI Drafting'}</a></section>;
}

export function BuildingRun({path,sheets,floors,review}:Props){
  const [vertical,showVertical]=useState<ReturnType<typeof coordinateVertical>>();
  const [rows,show]=useState<Row[]>([]);
  const [progress,report]=useState('');
  type ViewPin={sheetId:string;viewport:string;source:string;version:number};
  const [pins,setPins]=useState<ViewPin[]>([]);
  const [exporting,setExporting]=useState(false);
  const [notice,setNotice]=useState('');
  async function exportSet(pdfOnly:boolean){
    if(exporting||!pins.length)return;
    setExporting(true);setNotice('Checking saved sheets and preparing '+(pdfOnly?'PDF…':'CAD files…'));
    try{
      const response=await fetch('/api'+path.replace(/architecture$/,'drawing-package'),{
        method:'POST',headers:{'Content-Type':'application/json','X-WPR-Request':'1'},
        body:JSON.stringify({requestId:crypto.randomUUID(),views:pins,partial:takeoff?.partial??true,pdfOnly})
      });
      if(!response.ok)throw Error((await response.json().catch(()=>null))?.message??'Export failed. Please retry.');
      const link=document.createElement('a'),url=URL.createObjectURL(await response.blob());
      link.href=url;link.download='WPR-'+(takeoff?.partial?'partial-':'')+'preliminary.'+(pdfOnly?'pdf':'zip');
      document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
      const count=response.headers.get('X-Sheet-Count'),dwg=response.headers.get('X-DWG-Count');
      setNotice(pdfOnly?count+' PDF sheets prepared.':dwg+' of '+count+' DWG files passed conversion checks. '+(dwg!==count?'See manifest.json for withheld files. ':'')+'PDF and DXF included.');
    }catch(error){setNotice(message(error))}
    finally{setExporting(false)}
  }
  const [download,file]=useState('');
  const [takeoff,publishTakeoff]=useState<{report:ReturnType<typeof summarize>;partial:boolean}>();
  const [started,stamp]=useState('');
  const [elapsed,tick]=useState(0);
  useEffect(()=>{
    if(!started||!active.current)return;
    const begin=Date.now();
    const timer=setInterval(()=>{if(active.current)tick(Math.floor((Date.now()-begin)/1000));else clearInterval(timer)},1000);
    return ()=>clearInterval(timer);
  },[started]);
  const apply=useWrite();
  const [structural,struct]=useState(false);
  const [measuring,measure]=useState(false);
  const [savedVersion,saved]=useState<number>();
  const dialog=useRef<HTMLDialogElement>(null);
  const [stages,update]=useState<boolean[]>();
  const [position,advance]=useState(0);
  const active=useRef<AbortController|null>(null);
  const sources=buildingSources(sheets,floors);
  const duplicates=sources.reduce((sum,s)=>sum+s.copies,0);
  useEffect(()=>()=>active.current?.abort(),[]);
  useEffect(()=>()=>{if(download)URL.revokeObjectURL(download)},[download]);
  async function run(){
    if(apply.busy){dialog.current?.showModal();return}
    if(active.current)return;
    const controller=new AbortController();
    active.current=controller;
    const {signal}=controller;
    const levels:VerticalInput[]=[];
    const results:Row[]=[],pages:Blob[]=[];
    const materials:Item[]=[];
    let modelAvailable=false;
    const release:ViewPin[]=[];
    const entries:ReturnType<typeof sheetIndex>=[];
    const issued=new Set<string>();
    const seen=new Set<string>(),covered=new Set<string>(),names=new Set<string>();
    const add=(row:Row)=>{results.push(row);show([...results])};
    if(!dialog.current?.open)dialog.current?.showModal();
    saved(undefined);apply.clearError();
    advance(0);update(undefined);show([]);showVertical(undefined);file('');setPins([]);setNotice('');publishTakeoff(undefined);tick(0);stamp(new Date().toLocaleString());
    try{
      if(!sources.length){
        add({label:'No eligible architectural DWG',reason:'Open Plans, include an architectural DWG, mark it as a floor plan and confirm its A-series sheet number and floor title.'});
        return;
      }
      for(const [i,{sheet,ambiguous}] of sources.entries()){
        if(signal.aborted)return;
        const prefix='DWG '+(i+1)+' of '+sources.length+' · '+sheet.number;
        const url=path+'/'+encodeURIComponent(sheet.id);
        advance(i);update(undefined);report(prefix+' · Reading floor views');
        if(ambiguous){add({label:sheet.number,reason:'Resolve duplicate uploads linked to different floors.'});continue}
        let scan:Manifest;
        try{
          scan=await recover(signal,m=>report(prefix+' · '+m),attempt=>api<Manifest>(url+'?manifest=1',{signal:attempt,cache:'no-store'}));
          if(scan.sheet.id!==sheet.id||sourceKey(scan.sheet)!==sourceKey(sheet))throw Error('Source changed. Reload plans.');
        }catch(e){if(signal.aborted)return;add({label:sheet.number,reason:message(e)});continue}
        const linked=floors.filter(f=>f.linkedSheet===sheet.id);
        if(!scan.views.length)add({label:sheet.number,reason:'No floor views found. Check the layout and floor assignment in Plans.'});
        for(const [j,view] of scan.views.entries()){
          if(signal.aborted)return;
          const {viewport,title}=view;
          const label=sheet.number+' · '+(title||sheet.floor)+' · '+(viewport||'No view');
          const row={label,sheet:sheet.id,viewport};
          const id=JSON.stringify([sourceKey(sheet),viewport]);
          if(seen.has(id))continue;
          seen.add(id);
          if(!viewport||scan.views.filter(v=>v.viewport===viewport).length!==1){
            add({...row,reason:'Confirm a unique viewport in the DWG.'});continue;
          }
          if(!title){
            if(linked.length===1)covered.add(linked[0]!.id);
            add({...row,reason:'Unidentified view · '+view.walls+' wall segments · '+view.dimensions+' dimensions. Check the floor link and viewport title.'});continue
          }
          const matches=linked.length===1&&scan.views.length===1?linked:linked.filter(f=>floorLabel(f.name)===floorLabel(title));
          const repeated=scan.views.filter(v=>v.title&&floorLabel(v.title)===floorLabel(title)).length>1;
          if(repeated||matches.length>1||matches.some(f=>covered.has(f.id))||(linked.length>1&&!matches.length)){
            add({...row,reason:'Confirm which floor this shared view represents.'});continue;
          }
          const name=floorLabel(title);
          if(!matches.length&&(names.has(name)||floors.some(f=>f.linkedSheet&&floorLabel(f.name)===name&&f.linkedSheet!==sheet.id))){
            add({...row,reason:'Another source refers to this floor. Confirm its active plan.'});continue;
          }
          names.add(name);
          for(const floor of matches)covered.add(floor.id);
          const primary=view.primary??(j===0);
          const notify=(m:string)=>{if(!signal.aborted)report(prefix+' · '+title+' · '+viewport+' · '+m)};
          update(undefined);notify('Reading '+view.dimensions+' dimensions');
          try{
            const set=await generateView(url,scan.source,primary?scan.version:0,viewport,signal,update,notify,scan.register.canEdit);
            if(signal.aborted)return;
            if(set.sha!==sheet.sha)throw Error('Source changed. Refresh plans.');
            const result=describeDraft(set);
            const floor=matches[0];

            if(result.count){
              const ids=sheetIndex(set);
              if(ids.some(row=>issued.has(row.id))||new Set(ids.map(row=>row.id)).size!==ids.length)
                throw Error('Duplicate sheet identifiers. Review the viewport assignment.');
              const page=new Blob([preliminaryPages(set)]);
              const items=planItems(set,floor?.name??row.label);
              for(const item of items)materials.push(item);
              ids.forEach(row=>issued.add(row.id));
              release.push({sheetId:sheet.id,viewport,source:scan.source,version:primary?scan.version:0});
              entries.push(...ids);pages.push(page);
            }
            if(floor&&set.vertical)levels.push({...set.vertical,id:floor.id,name:floor.name,sheet:sheet.id,viewport});
            const q=clarificationQueue(primary?set.activeQuestions:[],scan.register);
            add({...row,pin:{sheetId:sheet.id,viewport,source:scan.source,version:primary?scan.version:0},floorId:floor?.id,result,symbols:set.recognition?.pending??0,questions:q.ready.length,waiting:q.waiting.length});
          }catch(e){if(signal.aborted)return;add({...row,reason:message(e)})}
        }
      }
      for(const f of floors)if(!covered.has(f.id))add({label:f.name,reason:'Link a unique architectural DWG view and confirm its title.'});
      if(pages.length){
        report('Coordinating vertical services across floors');
        let verticalRun:ReturnType<typeof coordinateVertical>;
        try{
          const context=await recover(signal,report,attempt=>api<VerticalContext>(
            path.replace(/architecture$/,'vertical-context'),{signal:attempt,cache:'no-store'}));
          if(signal.aborted)return;
          verticalRun=coordinateVertical(levels,context,results.some(r=>!r.result||r.result.missing.length>0)||levels.length!==results.length);
          for(const item of context.materials)materials.push(item);
          modelAvailable=context.status==='current'&&context.grid==='confirmed';
        }catch(e){
          if(signal.aborted)return;
          verticalRun={penetrations:{rows:[],holds:['Structural review unavailable']},review:heldReview('Refresh building measurements and retry.'),spans:[],checks:['Vertical review unavailable · '+message(e)],blocked:true,held:0};
        }
        showVertical(verticalRun);
        const reviewState=buildingReview(results,verticalRun);
        const index=buildingIndex([reviewState.status,reviewState.next,...results.map(r=>r.label+' · '+(r.reason??(r.result?
          r.result.count+' sheets · R'+r.result.revision+(r.result.missing.length?' · Missing '+r.result.missing.join(', '):''):'Held'))),
          'Vertical coordination · '+verticalRun.spans.length+' preliminary spans · floor elevations only. Verify penetrations and service heights.',
          ...clearanceLines(verticalRun.review),...verticalRun.checks,...verticalRun.spans.map(s=>spanLine(s,floors)+' · '+s.checks.join(' · ')+
            ' · XYZ mm '+[s.from,s.to].map(p=>[p.x,p.y,p.z].map(n=>n.toFixed(3)).join(', ')).join(' to '))]);
        const reportItems=summarize(materials);
        const partial=!modelAvailable||verticalRun.blocked||results.some(r=>!r.result||r.result.missing.length>0);
        const html=preliminaryDocument('Building · preliminary review',sheetDirectory(entries)+index+coordinationAppendix(verticalRun,floors)+takeoffPages(reportItems,partial));
        const start=html.lastIndexOf('</body>');
        file(URL.createObjectURL(new Blob([html.slice(0,start),...pages,html.slice(start)],{type:'text/html;charset=utf-8'})));
        setPins(release);
        publishTakeoff({report:reportItems,partial});
      }
    }catch(e){
      if(!signal.aborted)add({label:'Building package',reason:message(e)});
    }finally{
      active.current=null;
      if(!signal.aborted){
        update(undefined);advance(sources.length);report('');
        if(!dialog.current?.open)dialog.current?.showModal();
        dialog.current?.scrollTo(0,0);
      }
    }
  }
  function downloadHolds(){
    const lines=new Set<string>();
    for(const row of rows){
      const add=(group:string,detail:string)=>lines.add([row.label,group,detail].join(' · '));
      if(row.reason)add('Incomplete',row.reason);
      for(const trade of row.result?.missing??[])add('Missing drawing',trade);
      for(const group of row.result?.audit.groups??[])for(const detail of group.details)add(group.name,detail);
      if(row.questions)add('Open questions',String(row.questions));
      if(row.waiting)add('Pending review',String(row.waiting));
    }
    if(vertical){
      for(const item of [...vertical.review.holds,...vertical.checks])lines.add('Building · '+item);
      for(const span of vertical.spans)for(const issue of span.checks)lines.add(spanLine(span,floors)+' · '+issue);
    }
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([['Preliminary review · '+started,...lines].join('\n')],{type:'text/plain;charset=utf-8'}));
    a.download='WPR-engineering-review.txt';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
  }
  const engineering=buildingReview(rows,vertical);
  const count=rows.reduce((n,r)=>n+(r.result?.count??0),0);
  const holds=rows.filter(r=>!r.result||r.result.missing.length).length;
  const questions=rows.reduce((n,r)=>n+(r.questions??0),0);
  const status=progress?progress+' · '+elapsed+'s elapsed · Keep this page open.':'';
  const label=progress?'Building progress':count?'Generated drawings':'Generation blocked';
  const next=rows.find(r=>r.sheet&&r.viewport&&r.questions)??rows.find(r=>r.sheet&&r.viewport&&(r.reason||r.waiting||r.symbols||r.result?.engineering||r.result?.paths||r.result?.conflicts||r.result?.incomplete));
 const plans=path.replace(/architecture$/,'plans');
 const step=!sources.length?0:measuring||structural?1:progress||!rows.length?2:next||holds||questions||!download?3:4;
 const go=()=>{if(next?.sheet&&next.viewport){dialog.current?.close();review(next.sheet,next.viewport)}};
 return <section id="building-run" className="drafts panel" aria-label="Building generation" style={{overflowWrap:'anywhere',marginBottom:12,scrollMarginTop:85}}>
 <ol className="draft-steps" aria-label="Building workflow">{['Plans','Measurements','Generate','Resolve','Review & export'].map((text,i)=><li key={text} aria-current={step===i?'step':undefined}>{i+1} · {text}</li>)}</ol>
 <div className="draft-guide"><div><strong>{['Add a floor plan','Check floor measurements',progress?'Generating drawings':'Generate all floors','Review the building','Review preliminary exports'][step]}</strong>
 <p>{!sources.length?'In Plans, add an architectural DWG and confirm its floor plan type, sheet number and floor title.':measuring?'Verify against independent measurements within 2 mm. Close measurements when finished.':structural?'Close crossings to return to generation.':progress?status:rows.length?count+' preliminary sheets · '+questions+' questions · '+holds+' incomplete entries':sources.length+' DWG layouts · '+disciplines.join(' · ')+(duplicates?' · '+duplicates+' duplicate uploads grouped':'')}</p></div>
 {!sources.length?<a className="button-link primary" href={plans}>Open plans</a>:!measuring&&!structural&&(progress||rows.length?<button type="button" onClick={()=>dialog.current?.showModal()}>{progress?'View progress':'Review results'}</button>:<button type="button" disabled={exporting||apply.busy} onClick={()=>void run()}>Generate Complete Building</button>)}</div>
 {!!sources.length&&<div className="draft-tools">
 <button type="button" className="secondary" disabled={!!progress||apply.busy||structural} aria-expanded={measuring} onClick={()=>measure(!measuring)}>{measuring?'Close measurements':'Review measurements'}</button>
 {!measuring&&<details><summary>Advanced tools</summary><button type="button" className="secondary" disabled={!!progress||apply.busy} aria-expanded={structural} onClick={()=>struct(!structural)}>{structural?'Close crossings':'Sleeves & openings'}</button></details>}
 {!!rows.length&&!progress&&!structural&&!measuring&&<button type="button" className="secondary" disabled={exporting||apply.busy} onClick={()=>void run()}>Regenerate building</button>}
 </div>}
 {structural&&<Penetrations path={path.replace(/architecture$/,'building-model')} onSave={()=>{
      file('');setPins([]);setNotice('');publishTakeoff(undefined);showVertical(undefined);saved(undefined);show([]);update(undefined);
    }}/>}
    {measuring&&<MeasurementReview path={path.replace(/architecture$/,'building-model')} onSave={()=>{
      file('');setPins([]);setNotice('');publishTakeoff(undefined);showVertical(undefined);saved(undefined);show([]);update(undefined);
    }}/>}
    {!!sources.length&&<small>New symbol recognition may incur AI charges. Saved matches are reused. Orange proposals require review. For a single floor, use the preview below.</small>}
 <dialog className="building-results" ref={dialog} aria-label="Building progress and drawings">
      <div className="drafts-head"><h2>{label}</h2>
    {!progress&&!!rows.length&&<button type="button" className="secondary" onClick={downloadHolds}>Download review items</button>}
        {download&&<a className="button-link" download="WPR-building-preliminary.html" href={download}>Preview HTML · {count} sheets</a>}
        <button type="button" className="secondary" onClick={()=>dialog.current?.close()}>{progress?'Minimize':'Close'}</button>
      </div>
      <p role="status">{status||('Preliminary set · '+count+' sheets drawn · '+holds+' incomplete entries · '+questions+' questions')}</p>
      {progress&&<progress aria-label="DWG layouts processed" value={position} max={sources.length}/>}
      {!progress&&rows.length>0&&savedVersion===undefined&&<div role="status" style={{overflowWrap:'anywhere'}}>
        <strong>{engineering.status}</strong>
        <p>{engineering.next}</p>
      </div>}
      {!progress&&<div className="draft-guide"><div><strong>{next?'Next · '+next.label:holds?'Check incomplete entries':'Review before issue'}</strong><p>{next?.reason||(next?.questions?'Answer the next question on the floor, then regenerate the building.':holds?'Check the source and floor assignments below.':'These files are preliminary. Resolve engineering holds and obtain approval before issue.')}</p></div>
 {next?<button type="button" onClick={go}>{next.questions?'Answer questions':'Inspect floor'}</button>:holds?<a className="button-link" href={plans}>Check plans</a>:<a href={path.replace(/architecture$/,'?tab=export')}>Review and export</a>}</div>}
 {download&&pins.length>0&&!progress&&<section aria-label="Drawing exports">
        <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
          <button type="button" disabled={exporting||apply.busy} onClick={()=>void exportSet(true)}>Preliminary PDF</button>
          <button type="button" disabled={exporting||apply.busy} onClick={()=>void exportSet(false)}>Preliminary CAD &amp; PDF</button>
        </div>
        <small>Preliminary · ZIP includes coordinated HTML, risers and schedules. ZIP includes only DWGs that pass read-back checks.</small>
        <p role="status">{notice}</p>
      </section>}
      {download&&takeoff&&!progress&&<Takeoff {...takeoff}/>}
      {stages&&<TradeProgress stages={stages}/>}
      {savedVersion!==undefined&&<p role="status">Reroutes saved · Coordination revision {savedVersion}. Reload open editors and generate the building again for updated results.</p>}
      {vertical&&<details open style={{overflowWrap:'anywhere'}}>
        <summary>{vertical.review.summary}</summary>
        {!!vertical.review.holds.length&&!progress&&<button type="button" className="secondary" onClick={()=>{dialog.current?.close();measure(true)}}>Review measurements</button>}
        <p>{reviewNotice}</p>
        {(['holds','proposals','resolved'] as const).map(group=>{
          const rows=vertical.review[group];
          if(!rows.length)return null;
          const title={holds:'Needs review',proposals:'Proposed paths',resolved:'Clear in preview'}[group];
          return <details key={group} open={group==='holds'}>
            <summary>{title} · {rows.length}</summary>
            {rows.map((line,i)=><p key={i}>{line}</p>)}
          </details>;
        })}
      </details>}
      {vertical&&!progress&&vertical.review.changes.length>0&&(vertical.review.pin?
        <details key={vertical.review.pin}>
          <summary>Review and apply {vertical.review.changes.length} reroutes</summary>
          <p>Creates new floor revisions together. Enter independent XYZ measurements in mm for each interior point. Maximum difference 2 mm.</p>
          <form onSubmit={event=>{
            event.preventDefault();
            const form=new FormData(event.currentTarget);
            const checks=vertical.review.changes.map((change,i)=>change.points.slice(1,-1).map((_,j)=>
              ['X','Y','Z'].map(axis=>Number(form.get([i,j,axis].join('-'))))));
            void apply.run<{version:number}>(path.replace(/architecture$/,'apply-reroutes'),{
              pin:vertical.review.pin,checks,approve:true,reference:form.get('reference')
            },result=>{file('');setPins([]);setNotice('');publishTakeoff(undefined);showVertical(undefined);saved(result.version);});
          }}>
            <fieldset disabled={apply.busy} style={{minWidth:0,overflowWrap:'anywhere'}}>
              <legend>Independent review</legend>
              <label>Measurement source <input name="reference" required maxLength={400} style={{maxWidth:'100%'}}/></label>
              {vertical.review.changes.map((change,i)=><div key={change.key}>
                <strong>{change.label}</strong>
                {change.points.slice(1,-1).map((p,j)=><div key={j}>
                  <p>Bend {j+1} · Proposed {p.x}, {p.y}, {p.z} mm</p>
                  <div style={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:6}}>
                    {['X','Y','Z'].map(axis=><label key={axis}>{axis}
                      <input required type="number" step="any" name={[i,j,axis].join('-')}
                        style={{width:'100%',minWidth:0,boxSizing:'border-box'}}/>
                    </label>)}
                  </div>
                </div>)}
              </div>)}
              <p><label><input required type="checkbox"/> I reviewed all paths, grades, connections, fittings and floor limits.</label></p>
              <button type="submit">{apply.busy?'Saving…':'Approve and apply all reroutes'}</button>
              {apply.error&&<p role="alert">{apply.error}</p>}
            </fieldset>
          </form>
        </details>:<p>{vertical.review.holds.length?'Resolve the holds and regenerate before applying.':'A drawing reviewer must approve these paths.'}</p>)}
      {vertical&&!progress&&<button type="button" className="secondary" onClick={()=>{dialog.current?.close();struct(true)}}>
        Review sleeves & openings · {vertical.penetrations.rows.length} saved crossings
      </button>}
      {vertical&&<details open={vertical.blocked}>
        <summary>Vertical coordination · {vertical.spans.length} proposed spans · {vertical.held} held · {vertical.checks.length} setup checks</summary>
        <p>Floor elevations only. Verify actual service heights, sleeves and clearances. Saved risers stay unchanged.</p>
        {vertical.checks.map(c=><p key={c}>{c}</p>)}
        {vertical.blocked&&<a className="button-link" href={path.replace(/\/architecture$/,'')}>Review building alignment</a>}
        {disciplines.map(d=>{
          const items=vertical.spans.filter(s=>s.discipline===d);
          return items.length?<details key={d}>
            <summary>{d} · {items.length} spans · {items.filter(s=>s.checks.length).length} held</summary>
            <p>Diagram only · dashed spans need review.</p>
            <div style={{overflowX:'auto'}} dangerouslySetInnerHTML={{__html:riserDiagram(items,floors)}}/>
            {items.map((s,i)=><div key={i} style={{borderTop:'1px solid #cad8e1',paddingBlock:8}}>
              <strong>{spanLine(s,floors)}</strong>
              <p>{s.checks.join(' · ')||'Review proposed continuity'}</p>
              {[s.lower,s.upper].map(id=>{
                const f=floors.find(f=>f.id===id);
                const entry=rows.find(r=>r.floorId===id);
                return entry?.sheet&&entry.viewport?<button key={id} type="button" className="secondary"
                  onClick={()=>{dialog.current?.close();review(entry.sheet!,entry.viewport!)}}>Review {f?.name}</button>:null;
              })}
            </div>)}
          </details>:null;
        })}
      </details>}
      {rows.map(({pin,label,sheet,viewport,result,reason,questions,waiting,symbols},i)=><div key={i} style={{borderTop:'1px solid #cad8e1',paddingBlock:8,overflowWrap:'anywhere'}}>
        <strong>{label}</strong> {result&&<>· {result.count}/{disciplines.length} sheets · R{result.revision}</>}
        {reason&&<p>{reason}</p>}
        {result&&<><TradeProgress stages={disciplines.map(d=>!result.missing.includes(d))}/>
          <details>
            <summary>{result.audit.summary}</summary>
            {result.audit.groups.map(group=><details key={group.name}>
              <summary>{group.name} · {group.details.length}</summary>
              {group.details.map(detail=><p key={detail}>{detail}</p>)}
            </details>)}
          </details>
          {result.design&&<p>{result.design}</p>}
          <p>{symbols} symbols to check · {questions} questions · {waiting} awaiting review · {result.coordinationStatus} · {result.paths} path holds · {result.calculated} room calculations · {result.engineering} sizing holds</p></>}
        {sheet&&viewport&&<button type="button" className="secondary" disabled={!!progress} onClick={()=>{dialog.current?.close();review(sheet,viewport)}}>{reason?'Inspect view':questions?'Answer questions':'Review floor'}</button>}
        {pin&&result&&!progress&&!questions&&!waiting&&!result.missing.length&&<SendForReview projectId={path.split('/')[2]!} pin={pin} disabled={exporting||apply.busy}/>}
      </div>)}
      {download&&<iframe title="Generated building drawings" sandbox="" src={download}/>}
      <p>Run started {started}. {progress?'Saved stages are reusable.':'Review the details below. After correcting a source, generate again to reuse valid saved stages.'}</p>
      {!!holds&&<a className="button-link" href={path.replace(/\/architecture$/,'?tab=drafting#pdf-symbols')}>Review PDF symbols</a>}
      {!!holds&&<a className="button-link primary" href={path.replace(/architecture$/,'plans')}>Open plans and fix setup</a>}
      {!!holds&&<p>Check <a href={path.replace(/\/architecture$/,'/plans')}>Plans</a> for missing floor assignments or source geometry.</p>}

    </dialog>
  </section>;
}
