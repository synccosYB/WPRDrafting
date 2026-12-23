import {useEffect,useRef,useState} from 'react';
import {api} from './api.ts';
import {generateView} from './generate-view.ts';
import {buildingSources,describeDraft,floorLabel,sourceKey,type BuildingFloor,type ViewInfo} from '../../../src/domain/building-generation.ts';
import {disciplines,type Sheet} from '../../../src/domain/architecture.ts';
import {buildingIndex,preliminaryDocument,preliminaryPages} from '../../../src/domain/trade-drawing.ts';

type Manifest={sheet:Sheet;source:string;version:number;views:ViewInfo[]};
type Row={label:string;sheet?:string;viewport?:string;reason?:string;result?:ReturnType<typeof describeDraft>};
type Props={path:string;sheets:Sheet[];floors:BuildingFloor[];review:(id:string,viewport:string)=>void};
const message=(e:unknown)=>e instanceof Error?e.message:'Could not read the DWG. Retry this run.';

export function BuildingRun({path,sheets,floors,review}:Props){
  const [rows,show]=useState<Row[]>([]);
  const [progress,report]=useState('');
  const [download,file]=useState('');
  const [started,stamp]=useState('');
  const active=useRef<AbortController|null>(null);
  const sources=buildingSources(sheets,floors);
  const duplicates=sources.reduce((sum,s)=>sum+s.copies,0);
  useEffect(()=>()=>active.current?.abort(),[]);
  useEffect(()=>()=>{if(download)URL.revokeObjectURL(download)},[download]);
  async function run(){
    if(active.current)return;
    const controller=new AbortController();
    active.current=controller;
    const {signal}=controller;
    const results:Row[]=[],pages:Blob[]=[];
    const seen=new Set<string>(),covered=new Set<string>(),names=new Set<string>();
    const add=(row:Row)=>{results.push(row);show([...results])};
    show([]);file('');stamp(new Date().toLocaleString());
    try{
      for(const [i,{sheet,ambiguous}] of sources.entries()){
        if(signal.aborted)return;
        const prefix='DWG '+(i+1)+' of '+sources.length+' · '+sheet.number;
        const url=path+'/'+encodeURIComponent(sheet.id);
        report(prefix+' · Reading floor views');
        if(ambiguous){add({label:sheet.number,reason:'Resolve duplicate uploads linked to different floors.'});continue}
        let scan:Manifest;
        try{
          scan=await api<Manifest>(url+'?manifest=1',{signal,cache:'no-store'});
          if(scan.sheet.id!==sheet.id||sourceKey(scan.sheet)!==sourceKey(sheet))throw Error('Source changed. Reload plans.');
        }catch(e){if(signal.aborted)return;add({label:sheet.number,reason:message(e)});continue}
        const linked=floors.filter(f=>f.linkedSheet===sheet.id);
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
          if(!title){add({...row,reason:'Confirm the floor title in Plans.'});continue}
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
          report(prefix+' · '+title+' · Generating four disciplines');
          try{
            const set=await generateView(url,scan.source,j===0?scan.version:0,viewport,signal);
            if(signal.aborted)return;
            if(set.sha!==sheet.sha)throw Error('Source changed. Refresh plans.');
            const result=describeDraft(set);
            if(result.count)pages.push(new Blob([preliminaryPages(set)]));
            add({...row,result});
          }catch(e){if(signal.aborted)return;add({...row,reason:message(e)})}
        }
      }
      for(const f of floors)if(!covered.has(f.id))add({label:f.name,reason:'Link a unique architectural DWG view and confirm its title.'});
      if(pages.length){
        const index=buildingIndex(results.map(r=>r.label+' · '+(r.reason??(r.result?
          r.result.count+' sheets · R'+r.result.revision+(r.result.missing.length?' · Missing '+r.result.missing.join(', '):''):'Held'))));
        const html=preliminaryDocument('Building · preliminary review',index);
        const start=html.lastIndexOf('</body>');
        file(URL.createObjectURL(new Blob([html.slice(0,start),...pages,html.slice(start)],{type:'text/html;charset=utf-8'})));
      }
    }catch(e){
      if(!signal.aborted)add({label:'Building package',reason:message(e)});
    }finally{
      active.current=null;
      if(!signal.aborted)report('');
    }
  }
  const count=rows.reduce((n,r)=>n+(r.result?.count??0),0);
  const holds=rows.filter(r=>!r.result||r.result.missing.length).length;
  return <section className="drafts panel" aria-label="Building generation" style={{overflowWrap:'anywhere',marginBottom:12}}>
    <div className="drafts-head"><h2>All floors · four disciplines</h2>
      <button type="button" disabled={!!progress} onClick={()=>void run()}>{progress?'Generating…':rows.length?'Refresh building':'Generate complete building'}</button>
      {download&&<a className="button-link" download="WPR-building-preliminary.html" href={download}>Download {count} sheets</a>}
    </div>
    <p>{sources.length} DWG layouts · {disciplines.join(' · ')}{duplicates?' · '+duplicates+' duplicate uploads grouped':''}</p>
    <p role="status">{progress||(!rows.length?'Shared sheets are checked by viewport. Keep this page open while generating.':'Run finished · preliminary review only')}
      {!!rows.length&&<> · {count} sheets drawn · {holds} incomplete entries</>}</p>
    {!!rows.length&&<small>Run started {started}. Refresh after changes to include updated decisions.</small>}
    {!!rows.length&&<details open={!progress}><summary>Floor results · open a view to resolve holds</summary>
      {rows.map(({label,sheet,viewport,result,reason},i)=><div key={i} style={{borderTop:'1px solid #cad8e1',paddingBlock:8}}>
        <strong>{label}</strong> {result&&<>· {result.count}/{disciplines.length} sheets · R{result.revision}</>}
        {reason&&<p>{reason}</p>}
        {result&&<p>{result.missing.length?'Missing '+result.missing.join(', ')+' · ':''}{result.incomplete?'Check coordination · ':''}
          {result.conflicts} conflicts · {result.paths} path holds · {result.engineering} sizing holds</p>}
        {sheet&&viewport&&result&&<button type="button" className="secondary" disabled={!!progress} onClick={()=>review(sheet,viewport)}>Review floor</button>}
      </div>)}
    </details>}
    {!!holds&&<p>Held views remain outside the completed count. Check <a href={path.replace(/\/architecture$/,'/plans')}>Plans</a> and refresh to reuse saved stages.</p>}
  </section>;
}
