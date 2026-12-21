import {domesticRules} from './domestic.ts';
import type {Geometry,XY} from './trade-drawing.ts';
import type {proposeRoutes} from './trade-routing.ts';

// WPR Drafting Manual, domestic water 1a–2c and underground piping 2a–2d.
// Only a verified catalogue can turn centerline spans into orderable cuts.
export const services={
  cold:{service:'Plumbing (Domestic) Cold Water',palette:'Copper',material:'Cerro Type L Hard Copper',
    zone:'Ceiling void',fall:0,stockMm:null},
  underground:{service:'MPI - Plumbing (DWV): Underground',palette:'No Hub',material:'Cast iron no-hub',
    zone:'Underground',fall:1/96,stockMm:3048}
} as const;

export function splitRun(kind:keyof typeof services,planMm:number){
  if(!Number.isFinite(planMm)||planMm<=0||planMm>1e6)throw Error('Invalid span');
  const profile=services[kind];
  const dropMm=planMm*profile.fall;
  const length=Math.hypot(planMm,dropMm);
  const stock=profile.stockMm??length;
  const pieces=Array.from({length:Math.ceil(length/stock)},(_,i)=>Math.min(stock,length-i*stock));
  return {dropMm,pieces,couplings:pieces.length-1};
}

type Pipe={a:XY;b:XY;refs:string[];wallHold:boolean;spanMm:number};
const key=(p:XY)=>p.x+','+p.y;
export function copperReview(route:ReturnType<typeof proposeRoutes>,scale:number,marks:Geometry["marks"]=[]){
  if(route.name!=='Cold water'||!Number.isFinite(scale)||scale<=0)throw Error('Expected domestic water geometry');
  const runs=route.branches.flatMap(b=>b.points.slice(1).map((q,i)=>({
    a:b.points[i]!,b:q,ref:b.from+'-'+b.to,wallHold:b.crossings.length>0||b.nearWallMm!==undefined
  })));
  const spans=new Map<string,Pipe>();
  const nodes=new Map<string,{point:XY;arms:Set<string>}>();
  const points=[...new Map(runs.flatMap(r=>[r.a,r.b]).map(p=>[key(p),p])).values()];
  const node=(p:XY,arm:string)=>{
    const n=nodes.get(key(p))??{point:p,arms:new Set<string>()};
    n.arms.add(arm);nodes.set(key(p),n);
  };
  // Split on authored vertices. A crossing without a node is not a tee.
  for(const run of runs){
    const horizontal=run.a.y===run.b.y;
    const axis=horizontal?'x':'y',fixed=horizontal?'y':'x';
    if(run.a[fixed]!==run.b[fixed])throw Error('Expected orthogonal pipe');
    const lo=Math.min(run.a[axis],run.b[axis]),hi=Math.max(run.a[axis],run.b[axis]);
    const cuts=points.filter(p=>p[fixed]===run.a[fixed]&&p[axis]>=lo&&p[axis]<=hi).sort((a,b)=>a[axis]-b[axis]);
    for(let i=1;i<cuts.length;i++){
      const a=cuts[i-1]!,b=cuts[i]!,id=key(a)+'/'+key(b);
      const previous=spans.get(id);
      if(previous){
        if(!previous.refs.includes(run.ref))previous.refs.push(run.ref);
        previous.wallHold||=run.wallHold;
      }else{
        spans.set(id,{a,b,refs:[run.ref],wallHold:run.wallHold,spanMm:(b[axis]-a[axis])*scale});
        node(a,axis+'+');node(b,axis+'-');
      }
    }
  }
  const pipes=[...spans.values()].map((p,i)=>({...p,id:'CW-'+(i+1),dropMm:splitRun('cold',p.spanMm).dropMm,cutLengthMm:null,diameterMm:null,shortReview:p.spanMm<25.4}));
  const fittings=[...nodes.values()].flatMap(({arms,point})=>{
    const kind=arms.size>3?'Review intersection':arms.size===3?'Tee':
      arms.size===2&&new Set([...arms].map(a=>a[0])).size===2?'90 elbow':'';
    return kind?[{kind,point}]:[];
  });
  // Schedule by node, with every arm traceable to a unique source span.
  const links=new Map<string,string[]>();
  for(const pipe of pipes)for(const end of [pipe.a,pipe.b]){
    const id=key(end);
    const ids=links.get(id)??[];ids.push(pipe.id);links.set(id,ids);
  }
  const schedule=fittings.map((f,i)=>({...f,id:'CF-'+(i+1),spanIds:links.get(key(f.point))!,
    catalogueId:null,takeoffMm:null,approved:false as const}));
  // Domestic water 7d. Identify the straight pair without guessing flow.
  const bySpan=new Map(pipes.map(p=>[p.id,p]));
  const tees=schedule.filter(f=>f.kind==='Tee').map(f=>{
    const axes=f.spanIds.map(id=>{
      const p=bySpan.get(id)!;
      return {id,horizontal:p.a.y===p.b.y};
    });
    const horizontal=axes.filter(a=>a.horizontal).length===2;
    const run=axes.filter(a=>a.horizontal===horizontal).map(a=>a.id);
    const branch=axes.find(a=>a.horizontal!==horizontal)!.id;
    return {fitting:f.id,run,branch,runIn:null,runOut:null,
      hold:'Confirm flow, then size run in, run out and branch in that order.'};
  });
  const byNode=new Map(schedule.map(f=>[key(f.point),f.id]));
  const byTee=new Map(tees.map(t=>[t.fitting,t]));
  // Trace each incident arm independently. A fixture used as a transit
  // node cannot establish supply direction, even when one arm reaches a tee.
  const terminals=new Map<string,Set<string>>();
  for(const b of route.branches){
    for(const [name,p] of [[b.from,b.points[0]!],[b.to,b.points.at(-1)!]] as const){
      const names=terminals.get(key(p))??new Set<string>();
      names.add(name);terminals.set(key(p),names);
    }
  }
  function trace(origin:string,first:string){
    let at=origin,id=first,spanMm=0,wallHold=false;
    const seen=new Set<string>();
    const finish=(stop:string,tee:string|null=null,port:string|null=null)=>({
      spanIds:[...seen],spanMm,wallHold,stop,tee,port
    });
    while(!seen.has(id)){
      seen.add(id);
      const pipe=bySpan.get(id)!;
      spanMm+=pipe.spanMm;
      wallHold||=pipe.wallHold;
      at=key(pipe.a)===at?key(pipe.b):key(pipe.a);
      if(at===origin)return finish('Loop');
      const fitting=byNode.get(at);
      const tee=fitting&&byTee.get(fitting);
      const fixtures=terminals.get(at);
      if(tee)return finish(fixtures?'Tee at fixture '+[...fixtures].join(', '):'Tee',tee.fitting,tee.branch===id?'branch':'run');
      if(fixtures)return finish('Fixture '+[...fixtures].join(', '));
      const next=links.get(at)!.filter(v=>v!==id);
      if(next.length!==1)return finish(next.length?'Unresolved intersection':'Open end');
      id=next[0]!;
    }
    return finish('Loop');
  }
  // Domestic Water 3f and 7a–7i. These are review references only.
  const kitchenBasis={...domesticRules.kitchen,insulationMm:domesticRules.insulationMm,
    slabOffsetMm:domesticRules.slabOffsetMm,approved:false as const};
  const kitchenSleeves=marks.filter(m=>m.trade==='P'&&m.mode==='block'&&m.code==='SK'&&
    /\b(?:KIT|KITCHEN) SINK\b/i.test(m.source.replace(/[^a-z0-9]+/gi,' '))).map(m=>{
      const at=key(m.point);
      const paths=terminals.get(at)?.has(m.handle)?(links.get(at)??[]).map(id=>trace(at,id)):[];
      const path=paths.length===1?paths[0]:undefined;
      const candidate=!!path&&path.stop==='Tee'&&path.port==='branch'&&!path.wallHold&&terminals.get(at)?.size===1;
      return {fixture:m.handle,locationMm:null,diameterMm:null,paths,candidate,
        hold:'Verify riser diagram and combined or separate hot and cold sleeves.'};
    });
  const review=pipes.map(p=>({...p,
    startFitting:byNode.get(key(p.a))??null,endFitting:byNode.get(key(p.b))??null,
    holdReasons:[...(p.wallHold?['Wall review']:[]),...(p.shortReview?['Short span']:[]),
      'WPR calculator size','Approved end allowances','Ceiling elevation']}));
  const wallTerminals=[...new Set(route.branches.flatMap(b=>b.wallEnds??[]))].map(handle=>{
    const paths=route.branches.filter(b=>b.wallEnds?.includes(handle)).map(b=>b.from+'-'+b.to);
    const spanIds=review.filter(p=>p.refs.some(ref=>paths.includes(ref))).map(p=>p.id);
    return {handle,paths,spanIds,verified:false as const,
      evidenceNeeded:'Confirm actual water connection, wall face and mounting offset independently of the block origin.'};
  });
  const reserveSleeves=marks.filter(m=>m.trade==='P'&&m.mode==='block'&&m.code==='WC'&&
    /\bWALL\s*HUNG\b/i.test(m.source.replace(/[^a-z0-9]+/gi,' '))).map(m=>({
      fixture:m.handle,source:m.source,required:true,locationMm:null,diameterMm:null,
      hold:'Confirm wall-hung type and spare riser set-out before sleeve placement.'
    }));
  const requirements=['Confirm domestic water supply and pressure zone','Confirm apartment sub-metering and riser allocation',
    'Confirm heater layout and hot supply / return scope','Verify cold water sizes from WPR sizing sheet',
    'Confirm insulation, elevation and sleeves','Check fitting codes and insertion depths'];
  return {topology:topology(pipes),profile:services.cold,tees,kitchenBasis,kitchenSleeves,reserveSleeves,wallTerminals,pipes:review,fittings:schedule,requirements,approved:false as const,
    hold:'No cutting or ordering. Spans under one inch flagged for QA. Verify source, diameters, ceiling heights, clearances, connection points and fitting catalogue with takeoffs.'};
}


// Only authored span endpoints connect. Interior plan crossings require Z evidence.
function topology(pipes:(Pipe & {id:string})[]){
  const parent=new Map<string,string>();
  function root(k:string){
    while(parent.has(k))k=parent.get(k)!;
    return k;
  }
  let loops=0;
  const crossings=[];
  const vertical=pipes.filter(p=>p.a.x===p.b.x);
  for(const h of pipes){
    const a=root(key(h.a)),b=root(key(h.b));
    if(a===b)loops++;
    else parent.set(a,b);
    if(h.a.y!==h.b.y)continue;
    for(const v of vertical){
      const x=v.a.x,y=h.a.y;
      if(h.a.x<x&&x<h.b.x&&v.a.y<y&&y<v.b.y){
        const handles=h.refs.flatMap(r=>r.split('-'));
        const related=v.refs.some(r=>r.split('-').some(t=>handles.includes(t)));
        crossings.push({point:{x,y},horizontal:h.id,vertical:v.id,related});
      }
    }
  }
  return {loops,crossings};
}
