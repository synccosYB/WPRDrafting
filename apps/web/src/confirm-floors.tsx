import {useEffect,useState} from 'react';
import {floorLabel} from '../../../src/domain/building-generation.ts';
import {detectedFloors} from '../../../src/domain/detected-floors.ts';
import type {Sheet} from '../../../src/domain/architecture.ts';
import {api} from './api.ts';
import type {PlanIndex} from './plans.tsx';
import type {ProjectDetails} from './projects.tsx';
import './confirm-floors.css';

type Floor=ProjectDetails['floors'][number];
type Page=PlanIndex['sheets'][number];
export type FloorRow={sheet:Pick<Sheet,'id'|'setId'|'number'|'page'>;page:Page;path:string;plot:string|null|undefined;linked:Floor[];/** Several floors that share this sheet. */shared:string[];suggested:string;/** The name was printed on the sheet, so nobody has to check it. */certain:boolean};

const post=<T,>(path:string,body:object)=>api<T>(path,{method:'POST',headers:{'X-WPR-Request':'1','Content-Type':'application/json'},
  body:JSON.stringify({...body,requestId:crypto.randomUUID()})});
export const tidy=(name:string)=>name.replace(/[A-Z]+/g,w=>w.charAt(0)+w.slice(1).toLowerCase());

/** The current plan index of every set that holds one of these sheets. */
export async function readRows(base:string,sheets:readonly Sheet[],floors:readonly Floor[]):Promise<FloorRow[]>{
  const sets=[...new Set(sheets.map(s=>s.setId!))];
  const indexes=new Map(await Promise.all(sets.map(async id=>[id,await api<PlanIndex>(base+'/plan-sets/'+id+'/sheets')] as const)));
  return sheets.flatMap(sheet=>{
    const index=indexes.get(sheet.setId!),page=index?.sheets.find(p=>p.id===sheet.id);
    if(!page)return [];
    const text=page.floorRange||page.title||'',found=detectedFloors(text).map(tidy),linked=floors.filter(f=>f.linkedSheet===sheet.id);
    return [{sheet,page,path:base+'/plan-sets/'+sheet.setId+'/sheets/'+sheet.page,plot:index?.plotVersionId,linked,
      shared:linked.length?[]:found.length>1?found:[],suggested:linked[0]?.name??found[0]??text.replace(/\s+plan$/i,''),certain:!!linked.length||!!found.length}];
  });
}

export async function confirmFloor(base:string,row:FloorRow,name:string,floors:readonly Floor[]){
  const {page,path,linked,shared,sheet}=row;
  const fields={reviewVersion:page.reviewVersion,purpose:'floor_plan',sheetNumber:page.sheetNumber,title:page.title};
  if(linked.length)return post(path,{...fields,floorRange:page.floorRange||linked.map(f=>f.name).join(', '),createFloor:false});
  if(shared.length)return post(path,{...fields,floorRange:page.floorRange||shared.join(' and '),createFloor:false,linkDetected:true});
  const existing=floors.find(f=>floorLabel(f.name)===floorLabel(name));
  if(existing?.linkedSheet)throw Error('Another sheet already shows '+existing.name+'. Change the name, or untick this sheet.');
  // The range takes the confirmed name, because generation matches the two.
  await post(path,{...fields,floorRange:name,...(existing?{createFloor:false}:{createFloor:true,floorName:name})});
  if(existing)await post(base+'/floors/'+existing.id+'/page',{sourcePageId:sheet.id,mappingVersion:existing.mappingVersion??1});
}

/** Every DWG floor plan with the floor it shows, confirmed together. */
export function ConfirmFloors({projectId,sheets,floors,reload}:{projectId:string;sheets:readonly Sheet[];floors:readonly Floor[];reload:()=>void}){
  const base='/projects/'+projectId;
  const [rows,setRows]=useState<FloorRow[]>();
  const [names,rename]=useState<Record<string,string>>({}),[skipped,skip]=useState<Record<string,boolean>>({});
  const [errors,report]=useState<Record<string,string>>({}),[problem,explain]=useState(''),[busy,work]=useState(false);
  const [attempt,again]=useState(0);
  const key=sheets.map(s=>s.id).join();
  useEffect(()=>{
    let current=true;
    readRows(base,sheets,floors).then(list=>{if(current){setRows(list);explain('')}},(e:Error)=>{if(current)explain(e.message)});
    return ()=>{current=false};
    // The sheet list decides what to show. Floors are read again when the list changes.
  },[base,key,attempt]);
  if(!rows)return <section className="confirm-floors" aria-label="Confirm the floors"><p role={problem?'alert':'status'}>{problem||'Reading the sheets…'}{problem&&<> <button type="button" onClick={()=>again(n=>n+1)}>Try again</button></>}</p></section>;
  const nameOf=(r:FloorRow)=>(names[r.sheet.id]??r.suggested).trim();
  const kept=rows.filter(r=>!skipped[r.sheet.id]);
  const single=kept.filter(r=>!r.linked.length&&!r.shared.length);
  const repeated=(r:FloorRow)=>single.some(o=>o!==r&&!!nameOf(r)&&floorLabel(nameOf(o))===floorLabel(nameOf(r)));
  const blocked=single.some(r=>!nameOf(r)||repeated(r));
  async function save(){
    if(busy||blocked)return;
    work(true);report({});explain('');
    const failed:Record<string,string>={};
    for(const row of rows!){
      try{
        if(skipped[row.sheet.id])await post(row.path.replace(/\/sheets\/\d+$/,'/drafting-scope'),{changes:[{page:row.page.page,reviewVersion:row.page.reviewVersion,excluded:true}]});
        else await confirmFloor(base,row,nameOf(row),floors);
      }catch(e){failed[row.sheet.id]=e instanceof Error?e.message:'Could not save. Try again.'}
    }
    report(failed);work(false);
    // A saved sheet has a new version, so read the rest again before another try.
    if(Object.keys(failed).length)again(n=>n+1);
    reload();
  }
  return <section className="confirm-floors" aria-label="Confirm the floors">
    <header><div><h2>Which floor does each sheet show?</h2><p>The names were read from the DWG. Correct any that are wrong, then confirm them all at once.</p></div>
      <button type="button" className="primary" disabled={busy||blocked||!rows.length} onClick={()=>void save()}>{busy?'Saving…':kept.length===1?'Confirm floor':'Confirm '+kept.length+' floors'}</button></header>
    <ul>{rows.map(r=>{
      const id=r.sheet.id,off=!!skipped[id],label=r.page.sheetNumber||r.sheet.number;
      return <li key={id} className={off?'off':undefined}>
        <input type="checkbox" aria-label={'Use '+label} checked={!off} disabled={busy||!!r.linked.length} title={r.linked.length?'This sheet is already linked to a floor.':'Untick to leave this sheet out of drafting'} onChange={e=>skip({...skipped,[id]:!e.target.checked})}/>
        <a href={base+'/plans?set='+r.sheet.setId+'&page='+r.sheet.page} aria-label={'Open '+label}><img alt="" loading="lazy" src={'/api'+base+'/plan-sets/'+r.sheet.setId+'/pages/'+r.sheet.page+'/image?width=200&plot='+(r.plot??'original')}/></a>
        <div className="sheet-name"><b className="mono">{label}</b><small>{r.page.title||'No title'}</small></div>
        {r.linked.length||r.shared.length?<p className="fixed-name">{(r.linked.length?r.linked.map(f=>f.name):r.shared).join(', ')}</p>:
          <label>Floor name<input value={names[id]??r.suggested} maxLength={80} disabled={busy||off} onChange={e=>rename({...names,[id]:e.target.value})}/></label>}
        {!off&&(errors[id]||repeated(r))&&<p role="alert" className="error">{errors[id]||'Two sheets have this floor name. Change one, or untick the sheet you don’t need.'}</p>}
      </li>;
    })}</ul>
  </section>;
}
