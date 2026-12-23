import {useMemo,useState} from 'react';
import type {assemble} from '../../../src/domain/dwg-building.ts';
import {buildingIntelligence} from '../../../src/domain/building-intelligence.ts';
import {disciplines} from '../../../src/domain/architecture.ts';
import {names,type DraftPackage} from '../../../src/domain/trade-drawing.ts';

type Model=ReturnType<typeof assemble>;
export function BuildingIntelligence({model,level,set,progress,failed,retry}:{
  model:Model;level:Model['levels'][number];set?:DraftPackage;
  progress:string;failed:string[];retry:()=>void;
}){
  const report=useMemo(()=>buildingIntelligence(model,level),[model,level]);
  const [query,search]=useState('');
  const [trade,choose]=useState('');
  const [all,showAll]=useState(false);
  const [limit,more]=useState(25);
  const rows=report.rooms.flatMap((room,index)=>{
    const checks=room.checks.filter(c=>!trade||c.trade===trade);
    if(!all&&!room.flags.length&&!checks.some(c=>c.gaps.length||c.candidates.length||c.concepts.length))return [];
    const tokens=[room.key,room.area,room.number,room.name,...checks.flatMap(c=>[
      ...c.assigned.map(a=>a.handle+' '+names[a.code]),...c.gaps.map(code=>names[code]),...c.concepts,...c.candidates])];
    return tokens.join(' ').toLowerCase().includes(query.trim().toLowerCase())?[{room,checks,index}]:[];
  });
  return <section className="panel" aria-label="Building intelligence" style={{minWidth:0,overflowWrap:'anywhere'}}>
    <h3>Building intelligence · {level.title}</h3>
    <p>{report.rooms.length} spaces · {level.apartments.length} apartments · {level.geometry.walls.length} walls · {report.doors} doors ({report.uncertainDoors} uncertain) · {level.structural.size} structural references</p>
    <p role="status">{progress||model.floors.length+' floor views read'} · {report.missing} potential symbol gaps · {level.unassigned.length} unassigned symbols</p>
    {failed.length>0&&<p role="alert">Incomplete floor comparison · {failed.join(', ')} <button disabled={!!progress} onClick={retry}>Retry floor scan</button></p>}
    <details>
      <summary>Structure and door evidence</summary>
      <p>{level.geometry.frame} · {level.geometry.zMm===null?'Floor elevation unresolved':'Elevation candidate '+level.geometry.zMm+' mm'}</p>
      {[...new Set([...level.structural.values()].map(r=>r.kind))].map(kind=><details key={kind}>
        <summary>{kind} · CAD handles</summary>
        <p>{[...level.structural].filter(([,r])=>r.kind===kind).map(([id])=>id).join(', ')}</p>
      </details>)}
      <p>Door counts use unique CAD handles. Check flagged boundaries before relying on room assignments.</p>
    </details>
    <details>
      <summary>Rooms and equipment · check potential gaps</summary>
      <p>Check highlighted gaps against the source. Room use suggests what to look for. Concepts and uncertain placements do not count as confirmed devices.</p>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,190px),1fr))',gap:8}}>
        <label>Find room, unit or CAD handle<input type="search" value={query} onChange={e=>{search(e.target.value);more(25)}}/></label>
        <label>Discipline<select value={trade} onChange={e=>{choose(e.target.value);more(25)}}>
          <option value="">All four</option>
          {report.rooms[0]?.checks.map(c=><option key={c.trade} value={c.trade}>{c.discipline}</option>)}
        </select></label>
      </div>
      <label className="inline"><input type="checkbox" checked={all} onChange={e=>showAll(e.target.checked)}/>Include rooms without flags</label>
      {!rows.length&&<p>No matching rooms in this view.</p>}
      {rows.slice(0,limit).map(({room,checks,index})=><details key={room.key+index}>
        <summary>{room.number} {room.name} · {room.area} · CAD {room.key}</summary>
        {!!room.flags.length&&<p>{room.flags.join(' · ')}</p>}
        {checks.map(c=><div key={c.trade} style={{marginBlock:8}}>
          <strong>{c.discipline}</strong>
          {c.assigned.map(a=><div key={a.handle}>{names[a.code]??a.code} · {a.handle} · {a.method}</div>)}
          {!!c.gaps.length&&<div>Check for {c.gaps.map(code=>names[code]).join(', ')}</div>}
          {!!c.candidates.length&&<div>Verify ownership · {c.candidates.join(', ')}</div>}
          {!!c.concepts.length&&<div>Proposed only · {c.concepts.join(', ')}</div>}
          {!c.assigned.length&&!c.gaps.length&&!c.candidates.length&&!c.concepts.length&&<span> · No mapped devices</span>}
        </div>)}
      </details>)}
      {rows.length>limit&&<button onClick={()=>more(n=>n+25)}>Show more rooms</button>}
    </details>
    {set&&<details><summary>Connections · review sources and route gaps</summary>
      <p>Paths are preliminary. Only physical endpoints within 2 mm count. Verify every supply and connection before approval.</p>
      {set.drawings.map((d,i)=>{
        if(!d)return <p key={i}>{disciplines[i]} · Sheet withheld</p>;
        const c=d.connections, missing=c.terminals.filter(t=>!t.linked);
        return <div key={i}><strong>{disciplines[i]} · {c.terminals.length-missing.length} of {c.terminals.length} terminals traced</strong>
          <p>{c.source} · {c.roots.join(', ')||'No source found'}</p>
          {!!missing.length&&<p>Check path to source · {missing.map(t=>t.code+' '+t.handle).join(', ')}</p>}
          {!!c.outside.length&&<p>Outside this network · {c.outside.join(', ')}</p>}
        </div>;
      })}
    </details>}
    <details><summary>Floor relationships · {report.links.filter(l=>l.checked).length} checked pairs · {report.shafts.length} openings</summary>
      {!report.links.length&&<p>Add another architectural floor and confirm its building grid to compare levels.</p>}
      {report.links.map(l=><details key={l.fromId+l.toId}><summary>{l.from} ↔ {l.to} · {l.checked?'Shared grid and dimension checks passed':'Confirm both grids and dimensions'} · {l.pairs.length} opening matches · {l.unmatched} unmatched · {l.repeats.length} potential repeated units</summary>
        <p>{l.roomPairs.length} uniquely aligned rooms. Compare assigned CAD counts in floor order. Differences need review before copying work.</p>
        {l.roomPairs.filter(r=>r.differences.length).map(r=><p key={r.from}>CAD {r.from} ↔ {r.to} · {r.differences.map(d=>d.code+' '+d.left+' vs '+d.right).join(' · ')}</p>)}
        {l.pairs.map(pair=><p key={pair}>Opening · {pair}</p>)}
      </details>)}
      {report.shafts.map(s=><p key={s.source.join('/')}>CAD {s.source.join(', ')} · {s.aligned&&!progress&&!failed.length?'XY aligned across scanned floors':'Verify shaft alignment'} · {s.hasLevels?'Check elevations':'Missing or duplicate elevations'}</p>)}
    </details>
  </section>;
}
