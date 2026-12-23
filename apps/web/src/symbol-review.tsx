import {useState} from 'react';
import {symbolCatalog,type Recognition} from '../../../src/domain/symbol-recognition.ts';
import type {Geometry} from '../../../src/domain/trade-drawing.ts';
import {useWrite} from './api.ts';

export function SymbolReview({path,viewport,data,g,canEdit,refresh,pdf}:{pdf?:{preview:string;width:number;height:number;world?:{x:number;y:number}[]};path:string;viewport:string;data:Recognition;
  g:Geometry;canEdit:boolean;refresh:()=>void}){
  const write=useWrite();
  const [filter,choose]=useState('pending');
  const [selected,select]=useState('');
  const [override,setCode]=useState('');
  const rows=data.rows.filter(r=>filter==='all'||(filter==='pending'?!['Confirmed','Excluded','Duplicate'].includes(r.status):r.trade===filter));
  const row=rows.find(r=>r.handle===selected)??rows[0];
  const world=row&&pdf?.world?.[data.rows.indexOf(row)];
  const code=override||row?.code||'';
  const radius=1200/g.mmPerPoint;
  const save=(value:string)=>{
    if(row)void write.run(path+'/symbol-review',{viewport,pin:data.pin,handle:row.handle,version:row.version,code:value},refresh);
  };
  return <details open={!!pdf} className="panel" style={{overflowWrap:'anywhere'}}>
    <summary>Symbol recognition · {data.native} native matches · {data.pending} to check</summary>
    <p>{data.state==='succeeded'?'AI reviewed unmatched symbols.':data.state==='running'?'Recognition is in progress. Refresh to load the results.':
      data.state==='available'?'AI recognition has not run.':data.state==='failed'?'AI response unavailable. Review the source symbols.':'AI unavailable. Review the source symbols.'}
      {' '}Suggestions use source positions. A type decision alone cannot release a position hold.</p>
    {!!data.overflow&&<p>Scan limit reached. {data.overflow} strokes or candidates omitted. Narrow the source area.</p>}
    <label className="form-field">Show
      <select value={filter} disabled={write.busy} onChange={e=>{choose(e.target.value);select('');setCode('')}}>
        <option value="pending">Needs review</option><option value="all">All unmatched symbols</option>
        <option value="P">Plumbing</option><option value="M">Mechanical</option><option value="E">Electrical</option><option value="FP">Sprinkler</option>
      </select>
    </label>
    {row?<><label className="form-field">Source symbol
      <select style={{maxWidth:'100%'}} disabled={write.busy} value={row.handle} onChange={e=>{select(e.target.value);setCode('');write.clearError()}}>
        {rows.map((r,i)=><option key={i} value={r.handle}>{r.handle} · {r.name} · {r.trade??"?"} · {r.status}</option>)}
      </select></label>
      <p>{row.layer} · {row.status} · {world?'World':'Sheet'} X {(world?.x??row.point.x*g.mmPerPoint).toFixed(3)} Y {(world?.y??-row.point.y*g.mmPerPoint).toFixed(3)} mm</p>
      {row.held&&<p role="status">Position held · {row.error==null?'Scan accuracy is unknown.': 'Combined position error exceeds 2 mm.'} Use a verified CAD anchor for routing.</p>}
      {data.images[row.kind]&&<img width="96" height="96" alt="Source symbol strokes" src={'data:image/png;base64,'+data.images[row.kind]}/>}
      <svg aria-label="Source location and surrounding walls" width="100%" height="200" style={{background:'#eff4fa'}}
        viewBox={[row.point.x-radius,row.point.y-radius,2*radius,2*radius].join(' ')}>
        {pdf&&<image href={'data:image/png;base64,'+pdf.preview} width={pdf.width} height={pdf.height}/>}
        <path stroke="#64748b" strokeWidth={radius/90} d={g.walls.map(([a,b])=>'M'+a.x+' '+a.y+'L'+b.x+' '+b.y).join('')}/>
        <circle cx={row.point.x} cy={row.point.y} r={radius/12} fill="none" stroke="#ad4b05" strokeWidth={radius/35}/>
      </svg>
      {canEdit&&row.status!=='Invalid anchor'&&<>
        <label className="form-field">Symbol type
          <select value={Object.hasOwn(symbolCatalog,code)?code:''} disabled={write.busy} onChange={e=>setCode(e.target.value)}>
            <option value="" disabled>Choose a type</option>
            {Object.entries(symbolCatalog).map(([k,v])=><option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <div className="trade-progress">
          <button type="button" disabled={write.busy||!Object.hasOwn(symbolCatalog,code)} onClick={()=>save(code)}>{row.held?'Save type only':pdf?'Confirm symbol':'Confirm and regenerate'}</button>
          <button type="button" className="secondary" disabled={write.busy||row.status==='Excluded'} onClick={()=>save('IGNORE')}>Exclude</button>
        </div>
      </>}
    </>:<p>No symbols in this filter.</p>}
    {write.error&&<p role="alert">{write.error}</p>}
  </details>;
}
