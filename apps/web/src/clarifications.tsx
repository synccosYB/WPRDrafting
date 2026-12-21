import {useMemo,useState} from 'react';
import type {Geometry,XY} from '../../../src/domain/trade-drawing.ts';
import type {Question,Register} from '../../../src/domain/clarifications.ts';
import type {Decision} from '../../../src/domain/trade-routing.ts';
import {validateDecision,suggestPoint} from '../../../src/domain/clarifications.ts';
import {useWrite} from './api.ts';
import {proposeRoutes} from '../../../src/domain/trade-routing.ts';

export function Clarifications({path,g,prompts,register,onSave}:{path:string;g:Geometry;prompts:Question[];register:Register;onSave:(r:Register,trade:string)=>void}){
  const writer=useWrite();
  const [selected,setSelected]=useState('');
  const [message,notify]=useState('');
  const [error,fail]=useState('');
  const q=prompts.find(p=>p.key===selected)??prompts[0];
  if(!q)return null;
  const answer=register.answers[q.key];
  function submit(question:Question,decision:Decision|null){
    notify('');fail('');
    const problem=decision&&validateDecision(question,decision,g);
    if(problem){fail(problem);return;}
    void writer.run<Register>(path+'/clarifications',{source:register.source,version:register.version,question:question.key,decision},updated=>{
      onSave(updated,question.trade);
      notify('Revision '+updated.version+' saved. '+question.trade+' drawing regenerated for review.');
    });
  }
  return <details>
    <summary>Engineering clarifications · {prompts.filter(p=>register.answers[p.key]).length} of {prompts.length} answered</summary>
    <p>Answers update review drawings only. Independent 2 mm checks and engineering approval remain required.</p>
    <label className="form-field">Question
      <select style={{maxWidth:"100%"}} value={q.key} disabled={writer.busy} onChange={e=>{setSelected(e.target.value);fail('');notify('');writer.clearError();}}>
        {prompts.map(p=><option key={p.key} value={p.key}>{register.answers[p.key]?'Answered':'Open'} · {p.trade} · {p.title}</option>)}
      </select>
    </label>
    <p><strong>{q.title}</strong> {q.paths.length} affected paths · {q.paths.join(', ')}</p>
    <p>{q.walls.length?'Wall handles '+q.walls.join(', ')+'. First contact':'Block origin'} · X {(q.origin.x*g.mmPerPoint).toFixed(3)} · Y {(-q.origin.y*g.mmPerPoint).toFixed(3)} mm.</p>
    <p>Use absolute sheet coordinates in mm from the upper left, X right and Y up. Z is the center height above the floor. Cite the detail or field measurement.</p>
    <form key={register.source+q.key+':'+register.version} onSubmit={e=>{
      e.preventDefault();const data=new FormData(e.currentTarget);
      submit(q,{xMm:Number(data.get('x')),yMm:Number(data.get('y')),zMm:Number(data.get('z')),reference:String(data.get('ref')).trim()});
    }}>
      <fieldset disabled={!register.canEdit||writer.busy} style={{minWidth:0}}>
        <PointPicker g={g} q={q} answers={register.answers} disabled={!register.canEdit||writer.busy}/>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(120px,1fr))',gap:8}}>
          <label className="form-field">Z mm<input name="z" required type="number" step="any" defaultValue={answer?.zMm}/></label>
        </div>
        <label className="form-field">Evidence reference<input required name="ref" maxLength={500} defaultValue={answer?.reference}/></label>
        {register.canEdit&&<button type="submit">{writer.busy?'Checking source…':'Save and regenerate'}</button>}
        {register.canEdit&&answer&&<button type="button" onClick={()=>submit(q,null)}>Reopen and regenerate</button>}
      </fieldset>
    </form>
    {!register.canEdit&&<p>Drawing reviewer access is required to answer.</p>}
    {(error||writer.error)&&<p role="alert">{error||writer.error}</p>}
    {message&&<p role="status">{message}</p>}
  </details>;
}

function PointPicker({g,q,answers,disabled}:{g:Geometry;q:Question;answers:Register['answers'];disabled:boolean}){
  const saved=answers[q.key];
  const suggestion=useMemo(()=>suggestPoint(q,g),[q,g]);
  const [x,setX]=useState(saved?String(saved.xMm):'');
  const [y,setY]=useState(saved?String(saved.yMm):'');
  const [center,move]=useState(saved?{x:saved.xMm/g.mmPerPoint,y:-saved.yMm/g.mmPerPoint}:q.origin);
  const [span,zoom]=useState(2400);
  const mm=g.mmPerPoint;
  const point=x&&y?{x:Number(x)/mm,y:-Number(y)/mm}:null;
  const radius=span/2/mm;
  const routes=useMemo(()=>proposeRoutes(g,q.trade,answers).branches,[g,q.trade,answers]);
  const path=(pts:XY[])=>'M'+pts.map(p=>p.x+' '+p.y).join('L');
  const walls=useMemo(()=>g.walls.map(path).join(''),[g]);
  const entry=q.key.includes('/entry/');
  const issue=point&&validateDecision(q,{xMm:Number(x),yMm:Number(y),zMm:0,reference:'preview'},g);
  function pick(svg:SVGSVGElement,clientX:number,clientY:number){
    const matrix=svg.getScreenCTM();
    if(disabled||!matrix)return;
    const p=new DOMPoint(clientX,clientY).matrixTransform(matrix.inverse());
    setX((p.x*mm).toFixed(4));
    setY((-p.y*mm).toFixed(4));
  }
  return <>
    {suggestion&&!saved&&<div style={{background:'#ecf6ff',padding:10,borderRadius:6}}>
      <strong>DWG suggestion · Review only</strong> · X {suggestion.xMm} · Y {suggestion.yMm} mm
      <p>{suggestion.basis} Verify X, Y and height independently. The 2 mm check still applies.</p>
      {!disabled&&<button type="button" onClick={()=>{
        setX(String(suggestion.xMm));setY(String(suggestion.yMm));
        move({x:suggestion.xMm/mm,y:-suggestion.yMm/mm});zoom(1200);
      }}>Preview suggested point</button>}
    </div>}
    <p>Tap the drawing to set X and Y. Blue marks the original location, purple the affected routes and green your selection. {entry&&'Select on an orange wall.'} Zoom in centers on your selection. Partial DWG wall reference.</p>
    <div style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:6}}>
      <button type="button" disabled={span<=75} onClick={()=>{move(point??center);zoom(span/2);}}>Zoom in</button>
      <button type="button" disabled={span>=76800} onClick={()=>zoom(span*2)}>Zoom out</button>
      <button type="button" onClick={()=>{move(q.origin);zoom(2400);}}>Reset view</button>
      <small>View height ≥ {span} mm</small>
    </div>
    <svg aria-label={q.title+' Select location'} width="100%" height="320"
      style={{display:'block',width:'100%',height:320,minHeight:320,maxWidth:'100%',background:'#f4f7fa',cursor:disabled?'default':'crosshair',touchAction:'manipulation'}}
      viewBox={[center.x-radius,center.y-radius,2*radius,2*radius].join(' ')}
      onClick={e=>pick(e.currentTarget,e.clientX,e.clientY)}>
      <g fill="none">
        <path d={walls} stroke="#64748b" strokeWidth={radius/90}/>
        {routes.map((b,i)=><path key={i} d={path(b.points)} stroke={q.paths.includes(b.from+' → '+b.to)?'#7838ba':'#afbdd3'} strokeWidth={radius/65}/>)}
        {g.walls.map(([a,b],i)=>q.walls.includes(g.wallHandles?.[i]??'')&&
          <path key={i} d={path([a,b])} stroke="#c45308" strokeWidth={radius/55}/>)}
        {g.marks.filter(m=>m.trade===q.trade).map((m,i)=><circle key={i} cx={m.point.x} cy={m.point.y} r={radius/55} stroke="#51648c" strokeWidth={radius/100}/>)}
        <circle cx={q.origin.x} cy={q.origin.y} r={radius/17} stroke="#1464d2" strokeWidth={radius/60}/>
        {suggestion&&!saved&&!point&&<circle cx={suggestion.xMm/mm} cy={-suggestion.yMm/mm} r={radius/28} stroke="#007354" strokeWidth={radius/64} strokeDasharray={radius/48}/>}
        {point&&<g transform={'translate('+point.x+' '+point.y+') scale('+radius/160+')'} stroke={issue?'#bd2525':'#007354'} strokeWidth="2">
          <circle r="6"/><path d="M-12 0H12M0 -12V12"/>
        </g>}
      </g>
    </svg>
    {issue&&<p role="alert">{issue} Zoom in to refine the point.</p>}
    <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:8}}>
      <label className="form-field">X mm<input style={{minWidth:0,width:"100%",boxSizing:"border-box"}} name="x" required type="number" step="any" value={x} onChange={e=>setX(e.target.value)}/></label>
      <label className="form-field">Y mm<input style={{minWidth:0,width:"100%",boxSizing:"border-box"}} name="y" required type="number" step="any" value={y} onChange={e=>setY(e.target.value)}/></label>
    </div>
  </>;
}
