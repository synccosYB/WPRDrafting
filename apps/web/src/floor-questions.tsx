import {useState,type FormEvent} from 'react';
import {disciplines,trades,type Sheet} from '../../../src/domain/architecture.ts';
import {clarificationQueue,suggestPoint,validateDecision,type Question,type Register} from '../../../src/domain/clarifications.ts';
import {names,type DraftPackage,type Geometry,type XY} from '../../../src/domain/trade-drawing.ts';
import {openingRoute} from '../../../src/domain/trade-routing.ts';
import {useLoad,useWrite} from './api.ts';
import type {FloorWork} from './auto-draw.ts';
import type {Pin} from './sheet-view.tsx';

export const floorQueue=(work:FloorWork)=>clarificationQueue(work.set.activeQuestions,work.register);
export const tradeName=(trade:string)=>disciplines[trades.findIndex(t=>t===trade)]??trade;

/** The question in everyday words. The engineering title stays in the details. */
export function plainQuestion(q:Question,set:DraftPackage){
  const code=set.recognizedMarks?.find(m=>q.paths.includes(m.handle)||q.key.endsWith('/'+m.handle))?.code;
  const thing=(code&&names[code]||'part').toLowerCase();
  if(q.sources)return 'Which '+(/Which (.+) serves /.exec(q.title)?.[1]?.toLowerCase()??'source')+' feeds this '+thing+'?';
  if(q.key.includes('/inlet/'))return 'Where does the pipe meet this '+thing+'?';
  return 'Where does this '+tradeName(q.trade).toLowerCase()+' line go through the wall?';
}

/** A click is never exact to 2 mm, so move it onto the nearest wall the question is about. */
export function ontoWall(q:Question,g:Geometry,p:XY):XY{
  let best=p,least=400/g.mmPerPoint;
  g.walls.forEach(([a,b],i)=>{
    if(!q.walls.includes(g.wallHandles?.[i]??''))return;
    const x=b.x-a.x,y=b.y-a.y,t=Math.min(1,Math.max(0,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1)));
    const near={x:a.x+t*x,y:a.y+t*y},gap=Math.hypot(near.x-p.x,near.y-p.y);
    if(gap<least){least=gap;best=near}
  });
  return best;
}

export type Choice={key:string;point?:XY;picking:boolean};
/** Numbered spots for the open questions, and lettered ones for the choices of the question in hand. */
export function questionPins(queue:readonly Question[],choice:Choice|undefined,trade:string):Pin[]{
  const pins:Pin[]=[];
  queue.forEach((q,i)=>{if(q.trade===trade)pins.push({label:String(i+1),point:q.origin})});
  const q=queue.find(x=>x.key===choice?.key);
  if(q?.trade===trade){
    q.sources?.forEach((s,i)=>pins.push({label:String.fromCharCode(65+i),point:s.point,chosen:s.point===choice?.point}));
    if(choice?.point&&!q.sources)pins.push({label:'✓',point:choice.point,chosen:true});
  }
  return pins;
}

type Saved=Register&{resumed?:DraftPackage;resumePending?:boolean};
export function FloorQuestions({projectId,sheetId,viewport,work,choice,choose,saved}:{projectId:string;sheetId:Sheet['id'];viewport:string;work:FloorWork;
  choice:Choice|undefined;choose:(c:Choice|undefined,q?:Question)=>void;saved:(register:Register,set?:DraftPackage)=>void}){
  const {ready,waiting,blocked,deferred}=floorQueue(work);
  const path='/projects/'+projectId+'/architecture/'+sheetId,details='/projects/'+projectId+'?'+new URLSearchParams({tab:'drafting',sheet:sheetId,viewport});
  const plan=useLoad<{geometry:Geometry|null}>(path);
  const g=plan.data?.geometry&&{...plan.data.geometry,marks:work.set.recognizedMarks??plan.data.geometry.marks};
  return <>
    {ready.map((q,i)=><div key={q.key} className={'ask'+(choice?.key===q.key?' open':'')}>
      <button type="button" className="ask-title" aria-expanded={choice?.key===q.key} onClick={()=>choose({key:q.key,picking:false},q)}><i aria-hidden="true">{i+1}</i><span><b>{plainQuestion(q,work.set)}</b><small>{tradeName(q.trade)}, at number {i+1} on the drawing</small></span></button>
      {choice?.key===q.key&&(!work.primary?<p>This view shares its DWG page with another floor, so it cannot be answered here. Ask for this floor as its own page in the DWG.</p>:
        !work.register.canEdit?<p>Someone who can approve drawings has to answer this one.</p>:
        !g?<p role={plan.error?'alert':'status'}>{plan.error?plan.error.message:'Reading the plan…'}</p>:
        work.register.answers[q.key]?.opening||q.key.includes('/entry/')&&openingRoute(g,q.trade,q.key)?<p>This one needs an engineer’s decision about the wall opening. <a href={details}>Open it</a></p>:
        <Answer key={q.key} q={q} number={i+1} g={g} work={work} path={path} choice={choice} choose={c=>choose(c,q)} saved={saved}/>)}
    </div>)}
    {!!deferred&&<p className="ask-note">{deferred} more {deferred===1?'question depends':'questions depend'} on these answers.</p>}
    {!!waiting.length&&<p className="ask-note">{waiting.length} wall {waiting.length===1?'opening is':'openings are'} waiting for another person to decide. <a href={details}>See details</a></p>}
    {!!blocked.length&&<p className="ask-note">{blocked.length} {blocked.length===1?'line crosses a wall':'lines cross walls'} that WPR cannot identify in the DWG. Ask the architect to check the file. <a href={details}>See details</a></p>}
  </>;
}

function Answer({q,number,g,work,path,choice,choose,saved}:{q:Question;number:number;g:Geometry;work:FloorWork;path:string;choice:Choice;choose:(c:Choice)=>void;saved:(register:Register,set?:DraftPackage)=>void}){
  const write=useWrite(),[problem,explain]=useState('');
  const hint=q.sources?null:suggestPoint(q,g),spot=hint&&{x:hint.xMm/g.mmPerPoint,y:-hint.yMm/g.mmPerPoint};
  const point=choice.point&&(q.key.includes('/entry/')?ontoWall(q,g,choice.point):choice.point),same=(a:XY|null|undefined)=>!!a&&!!point&&Math.hypot(a.x-point.x,a.y-point.y)*g.mmPerPoint<.01;
  const take=(p:XY)=>{explain('');choose({key:q.key,picking:false,point:p})};
  function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!point)return;
    const form=new FormData(e.currentTarget);
    const decision={xMm:point.x*g.mmPerPoint,yMm:-point.y*g.mmPerPoint,zMm:Number(form.get('height'))*25.4,reference:String(form.get('basis')).trim()};
    const wrong=validateDecision(q,decision,g);
    if(wrong){explain(q.key.includes('/entry/')?'That spot is not on the wall. Zoom in and click right on the wall line.':wrong);return}
    explain('');
    void write.run<Saved>(path+'/clarifications',{source:work.register.source,version:work.register.version,question:q.key,decision,includeDraft:true},({resumed,...register})=>saved(register,resumed));
  }
  return <div className="ask-body">
    <div className="actions">{q.sources?.map((s,i)=><button type="button" key={s.handle} aria-pressed={same(s.point)} onClick={()=>take(s.point)}>The one at {String.fromCharCode(65+i)}</button>)}
      {spot&&<button type="button" aria-pressed={same(spot)} onClick={()=>take(spot)}>At number {number}</button>}
      {!q.sources&&<button type="button" aria-pressed={choice.picking||!!point&&!same(spot)} onClick={()=>choose({key:q.key,picking:true})}>{spot?'Another place':'Show the place'}</button>}</div>
    {choice.picking&&<p role="status">Click the place on the drawing. Zoom in first to be exact.</p>}
    {point&&<form onSubmit={save}>
      <label className="form-field">Height above the floor, in inches<input name="height" type="number" step="any" min={0} required/></label>
      <label className="form-field">Where does this come from?<input name="basis" maxLength={500} required placeholder="Detail 3 on P-201, or measured on site"/></label>
      <button className="primary" disabled={write.busy}>{write.busy?'Drawing it again…':'Save answer'}</button></form>}
    {(problem||write.error)&&<p role="alert" className="error">{problem||write.error}</p>}
  </div>;
}
