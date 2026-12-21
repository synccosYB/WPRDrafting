import {domesticRules} from './domestic.ts';
import type {Geometry,XY} from './trade-drawing.ts';
import type {domesticPlan} from './domestic.ts';
import type {copperReview} from './fabrication.ts';
type Plan=ReturnType<typeof domesticPlan>;
type Pipe=ReturnType<typeof copperReview>['pipes'][number];
const key=(p:XY)=>p.x+','+p.y;
const units=(n:number)=>Number((n/10).toFixed(1));
const tenths=(fu:number)=>Math.round(fu*10);
type Arrow={id:string;from:XY;to:XY;combined:number;basis:'branch'|'service'};

// Counts are for combined feeds only. Room labels cannot establish a pipe connection.
export function demandReview(plan:Plan,water:Pick<ReturnType<typeof copperReview>,'pipes'|'kitchenSleeves'>,marks:Geometry['marks'],trial?:{terminals:XY[];point?:XY}){
  const pipes=water.pipes;
  const branches=[...new Map(plan.kitchens.map(k=>[k.fixture,k])).values()];
  const kitchen=new Set(water.kitchenSleeves.map(k=>k.fixture)).size*tenths(domesticRules.kitchen.fixtureUnits);
  const traced=branches.reduce((sum,k)=>sum+tenths(k.fixtureUnits),0);
  const bath=plan.bathrooms.reduce((sum,b)=>sum+tenths(b.fixtureUnits),0);
  const single=plan.bathrooms.reduce((sum,b)=>sum+tenths(b.singleFU),0);
  const sources=marks.filter(m=>m.trade==='P'&&m.code==='WS'&&m.mode==='block');
  const graph=new Map<string,Pipe[]>(),byId=new Map(pipes.map(p=>[p.id,p]));
  for(const p of pipes)for(const end of [p.a,p.b]){
    const k=key(end),list=graph.get(k)??[];
    list.push(p);graph.set(k,list);
  }
  const arrows=new Map<string,Arrow>(),loads=new Map<string,number>();
  for(const b of branches){
    const fixture=marks.find(m=>m.trade==='P'&&m.handle===b.fixture);
    if(!fixture)continue;
    let at=fixture.point;
    for(const id of b.spans){
      const p=byId.get(id);
      if(!p||p.wallHold||![key(p.a),key(p.b)].includes(key(at)))break;
      const from=key(p.a)===key(at)?p.b:p.a;
      arrows.set(id,{id,from,to:at,combined:b.fixtureUnits,basis:'branch'});
      at=from;
    }
    loads.set(key(fixture.point),tenths(b.fixtureUnits));
  }
  // Only existing two-arm vertices are selectable. Exclude unchanged and
  // shifted fixture points, dedicated kitchen arms and all un-noded crossings.
  const options:{id:string;point:XY}[]=[];
  if(trial&&!sources.length&&pipes.length&&graph.size===pipes.length+1&&!pipes.some(p=>p.wallHold)){
    const seen=new Set<string>(),queue=[key(pipes[0]!.a)];
    for(const node of queue){
      if(seen.has(node))continue;
      seen.add(node);
      for(const p of graph.get(node)!)queue.push(key(p.a),key(p.b));
    }
    if(seen.size===graph.size){
      const excluded=new Set([...trial.terminals,...marks.map(m=>m.point)].map(key));
      for(const [node,arms] of graph){
        if(arms.length!==2||excluded.has(node)||arms.some(p=>arrows.has(p.id)))continue;
        const p=arms[0]!;
        options.push({id:'S'+(options.length+1),point:key(p.a)===node?p.a:p.b});
      }
    }
  }
  const selected=options.find(o=>trial?.point&&key(o.point)===key(trial.point));
  // A unique service can orient a connected tree. A drawing order, wall
  // hydrant or un-noded crossing cannot establish the supply.
  let status='No explicit domestic water entry';
  if(sources.length>1)status='Multiple entries - verify service zones';
  if(sources.length===1||selected){
    const root=selected?.point??sources[0]!.point;
    const seen=new Set([key(root)]),queue=[root],edges:Omit<Arrow,'combined'>[]=[];
    let blocked=false;
    for(const from of queue)for(const p of graph.get(key(from))??[]){
      if(p.wallHold)blocked=true;
      const to=key(from)===key(p.a)?p.b:p.a;
      if(seen.has(key(to)))continue;
      seen.add(key(to));queue.push(to);
      edges.push({id:p.id,from,to,basis:'service'});
    }
    status='Service disconnected, cyclic or blocked';
    if(edges.length&&edges.length===pipes.length&&!blocked){
      const conflict=edges.some(e=>arrows.has(e.id)&&key(arrows.get(e.id)!.to)!==key(e.to));
      if(conflict)status='Service conflicts with fixture branch';
      else{
        status=selected?'Trial supply '+selected.id+' - connection unverified':'Service candidate '+sources[0]!.handle+' - verify direction';
        for(const e of edges.reverse()){
          const subtotal=loads.get(key(e.to))??0;
          loads.set(key(e.from),(loads.get(key(e.from))??0)+subtotal);
          arrows.set(e.id,{...e,combined:units(subtotal)});
        }
      }
    }
  }
  const summary='COMBINED FU TRIAL / KITCHEN '+units(kitchen)+' / BATH LABELS '+units(bath)+' / POTENTIAL '+units(kitchen+bath)+' / '+status+' / HOLD';
  return {options,selected,summary,status,traced:units(traced),kitchen:units(kitchen),bath:units(bath),single:units(single),potential:units(kitchen+bath),
    arrows:[...arrows.values()],unknown:pipes.length-arrows.size,approved:false as const};
}
