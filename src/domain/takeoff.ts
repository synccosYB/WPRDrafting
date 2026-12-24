import type {DraftPackage} from './trade-drawing.ts';
import type {CoordinatedBuilding} from './coordination.ts';
import type {Register} from './penetrations.ts';
import {minimumAcceptancePoints,checkpointPasses} from './plan-acceptance.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import {disciplines,trades} from './architecture.ts';

export type Item={id:string;basis:string;floor:string;trade:string;item:string;material:string;size:string;
  quantity:number|null;unit:'ea'|'m';state:string;reference:string};
export function planItems(set:DraftPackage,floor:string){
  if(!Number.isInteger(set.checked)||set.checked<minimumAcceptancePoints||!checkpointPasses(set.maxError))
    throw new RangeError('Confirm three independent dimensions within 2 mm before calculating quantities.');
  const items:Item[]=[];
  for(const stage of set.drawings){
    if(!stage)continue;
    const {plan,connections}=stage;
    const trade=disciplines[trades.indexOf(plan.trade)]??plan.trade;
    const reference=plan.sheetId+' R'+set.revision;
    const base={floor,trade,material:'',size:''};
    const gaps=new Set(connections.terminals.filter(t=>!t.linked).map(t=>t.cad));
    for(const d of plan.devices){
      const id=JSON.stringify(['equipment',set.sha,plan.sheetId,trade,d.handle]);
      if(![d.x,d.y].every(Number.isFinite))throw new RangeError('Invalid equipment coordinates.');
      items.push({...base,id,basis:'Equipment',item:d.description,quantity:1,unit:'ea',
        state:(d.mode==='block'?'CAD':'Concept')+(gaps.has(d.handle)||connections.outside.includes(d.handle)?' · Check connection':''),
        reference:reference+' / '+d.tag+' / '+d.handle+' / XY '+d.x.toFixed(2)+', '+d.y.toFixed(2)+' mm'});
    }
    // These fragments are already split at shared trunks by the drawing writer.
    for(const r of plan.dimensionRows){
      if(!Number.isFinite(r.length)||r.length<=0)throw new RangeError('Invalid route length.');
      const id=JSON.stringify(['plan',set.sha,plan.sheetId,r.service,r.endpoints??[r.start,r.end].sort()]);
      items.push({...base,id,basis:'Plan routes',item:r.service,quantity:r.length/1000,unit:'m',
        state:r.held||r.length<=gridToleranceMm||set.coordination.incomplete?'Held':'Preliminary',
        reference:reference+' / '+r.tag});
    }
  }
  return items;
}

export function modelItems(model:CoordinatedBuilding,register:Register){
  const items:Item[]=[];
  const names=new Map(model.floors.map(f=>[f.floorId,f.name]));
  const valid=model.gridStatus==='confirmed'&&model.coordination.status==='current';
  const records=new Map(model.schedule.map(r=>[r.key,r]));
  const paths=new Map<string,Item>();
  function addPath(row:Item,points:readonly unknown[]|null){
    if(points?.length){
      const key=JSON.stringify([row.trade,[JSON.stringify(points),JSON.stringify([...points].reverse())].sort()[0]]);
      const other=paths.get(key);
      if(other){
        other.state='Coincident paths · reconcile';other.quantity=null;
        other.reference+=' / '+row.reference;
        return;
      }
      paths.set(key,row);
    }
    items.push(row);
  }
  for(const f of model.floors)for(const o of f.objects){
    const r=records.get(o.key);
    if(!r||!['pipe','duct'].includes(r.kind))continue;
    const measured=valid&&f.status==='registered'&&!r.needsReview&&r.lengthMm!==null&&r.lengthMm>gridToleranceMm;
    addPath({id:r.key,basis:'Saved model',floor:f.name,trade:r.discipline,item:r.kind,
      material:r.material??'',size:r.nominalSize??'',unit:'m',quantity:measured?r.lengthMm!/1000:null,
      state:!measured?'Verify geometry':!r.material||!r.nominalSize?'Specify material and size':'Measured',
      reference:r.label+' / '+o.object.id+' R'+r.revisionNumber},measured?o.points:null);
  }
  for(const l of model.links){
    const a=records.get(l.from.key),b=records.get(l.to.key);
    if(!a||!b)continue;
    const material=a.material===b.material?a.material??'':'';
    const size=a.nominalSize===b.nominalSize?a.nominalSize??'':'';
    const ok=valid&&checkpointPasses(l.horizontalErrorMm)&&Number.isFinite(l.lengthMm);
    addPath({id:JSON.stringify(['link',...[l.from,l.to].map(p=>[p.key,p.vertex]).sort()]),
      basis:'Saved risers',trade:l.discipline,floor:names.get(a.floorId)+' → '+names.get(b.floorId),
      item:a.kind,material,size,quantity:ok?l.lengthMm/1000:null,unit:'m',
      state:!ok||l.conflicts.length?'Held':!material||!size?'Verify specification':'Measured',
      reference:a.label+' → '+b.label+' / coordination R'+model.coordination.version},l.points);
  }
  for(const r of register.rows){
    const d=r.decision;
    const accepted=valid&&!register.holds.length&&!r.holds.length&&d?.state==='accepted';
    const base={floor:r.floor,trade:r.service.split(' / ')[0]!,material:'',unit:'ea' as const,
      quantity:accepted?1:null,state:accepted?'Detail accepted':'Held',
      reference:r.host+' / '+r.service+' / '+(d?.detail??'Detail required')+' / '+[r.center.x,r.center.y,r.center.z].join(', ')};
    // A sleeved penetration requires one opening and one sleeve, in separate scopes.
    items.push({...base,id:'opening/'+r.key,basis:'Openings',item:'Host opening',
      size:d?d.opening.map(e=>e.valueMm).join(' × ')+' mm':''});
    if(r.kind==='Sleeve')items.push({...base,id:'sleeve/'+r.key,basis:'Sleeves',item:'Sleeve',
      size:d?.sleeve?'ID / OD '+d.sleeve.map(e=>e.valueMm).join(' / ')+' mm':''});
  }
  return items;
}

export function summarize(items:Item[],combineFloors=false){
  const seen=new Map<string,Item>(),groups=new Map<string,Item>();
  for(const r of items){
    const prior=seen.get(r.id);
    if(prior){
      if(JSON.stringify(prior)!==JSON.stringify(r))throw new RangeError('Conflicting duplicate takeoff. Review '+r.reference);
      continue;
    }
    seen.set(r.id,r);
    const floor=combineFloors?'All floors':r.floor;
    const key=JSON.stringify([r.basis,floor,r.trade,r.item,r.material,r.size,r.state,r.unit,r.quantity===null]);
    const current=groups.get(key);
    if(current){
      if(current.quantity!==null&&r.quantity!==null)current.quantity+=r.quantity;
      current.reference+=' | '+r.reference;
    }else groups.set(key,{...r,floor,id:key});
  }
  return {details:[...seen.values()],totals:[...groups.values()]};
}
export const takeoffNote='Preliminary quantities. Plan routes and saved 3D paths are alternative measures. Never add them together. Blank quantities need review. Excludes waste, fittings and purchase allowances.';
const headings=['Basis','Floor','Discipline','Item','Material','Size','Quantity','Unit','Status','References'];
const fields=(r:Item)=>[r.basis,r.floor,r.trade,r.item,r.material,r.size,r.quantity===null?'':r.quantity.toFixed(r.unit==='m'?6:0),r.unit,r.state,r.reference];
export function takeoffCsv(rows:Item[]){
  const cell=(v:string)=>'"'+(/^[\s]*[=+@-]/.test(v)?"'":'')+v.replaceAll('"','""')+'"';
  return '\uFEFF'+[headings,...rows.map(fields)].map(row=>row.map(cell).join(',')).join('\r\n');
}

export function takeoffPages(report:ReturnType<typeof summarize>,partial:boolean){
  const escape=(v:string)=>v.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const pages:string[]=[];
  for(const basis of new Set(report.totals.map(r=>r.basis))){
    const rows=report.totals.filter(r=>r.basis===basis);
    pages.push('<article><header><b>WPR · '+escape(basis)+'</b><strong>'+(partial?'PARTIAL SET':'PRELIMINARY')+'</strong></header>'+
      '<p>'+takeoffNote+'</p><table><thead><tr>'+headings.slice(1).map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+
      rows.map(r=>'<tr>'+fields(r).slice(1).map(v=>'<td>'+escape(v)+'</td>').join('')+'</tr>').join('')+
      '</tbody></table></article>');
  }
  return pages.join('');
}
