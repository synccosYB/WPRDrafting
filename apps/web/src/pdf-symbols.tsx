import {useState} from 'react';
import {useLoad,useWrite} from './api.ts';
import {SymbolReview} from './symbol-review.tsx';
import type {Recognition} from '../../../src/domain/symbol-recognition.ts';
import type {Geometry,XY} from '../../../src/domain/trade-drawing.ts';

type Result={viewport:string;canEdit:boolean;report?:Recognition;g:Geometry;preview:string;width:number;height:number;world?:XY[]};
export function PdfSymbols({base}:{base:string}){
  const path=base+'/pdf-symbols';
  const list=useLoad<{id:string;name:string;sheet:string|null;page:number}[]>(path);
  const [selected,choose]=useState('');
  const floor=list.data?.find(f=>f.id===selected)??list.data?.[0];
  if(list.error)return <p role="alert">{list.error.message} <button onClick={list.reload}>Retry PDF index</button></p>;
  if(!floor)return list.data&&location.hash==='#pdf-symbols'?<p id="pdf-symbols">Link a PDF floor plan in <a href={base+'/plans'}>Plans</a> before scanning.</p>:null;
  return <section className="panel" id="pdf-symbols" style={{minWidth:0,overflowWrap:'anywhere'}}>
    <h2>PDF and scanned plans · Four disciplines</h2>
    <label className="form-field">Linked floor
      <select style={{maxWidth:'100%'}} value={floor.id} onChange={e=>choose(e.target.value)}>
        {list.data?.map(f=><option key={f.id} value={f.id}>{f.name} · {f.sheet||'PDF'} · Page {f.page}</option>)}
      </select>
    </label>
    <PdfScan key={floor.id} path={path+'/'+floor.id} setup={base+'/floors/'+floor.id+'/setup'}/>
  </section>;
}
function PdfScan({path,setup}:{path:string;setup:string}){
  const write=useWrite();
  const [result,show]=useState<Result>();
  function scan(recognize:boolean){
    show(undefined);
    void write.run<Result>(path+'/scan',{recognize},data=>show(data));
  }
  return <>
    <p>Review symbols on the original plan. Scanned positions stay on hold. This step does not create routes or edit your draft.</p>
    <button disabled={write.busy} onClick={()=>scan(false)}>{write.busy?'Reading plan…':'Find symbols'}</button>
    {write.error&&<p role="alert">{write.error} <a href={setup}>Open floor setup</a></p>}
    {result&&(!result.report?<p role="status">No isolated symbols found. Check the floor area or use a clearer source.</p>:<>
      {result.canEdit&&result.report.state==='available'&&<button disabled={write.busy} onClick={()=>scan(true)}>Classify with AI · billable</button>}
      <SymbolReview path={path} viewport={result.viewport} data={result.report} g={result.g} canEdit={result.canEdit}
        pdf={result} refresh={()=>scan(false)}/>
    </>)}
  </>;
}
