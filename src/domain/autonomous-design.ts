import {matchFireGrid} from './fire-grid.ts';
import {inside,type assemble} from './dwg-building.ts';
import {engineering,lightingCountLabel,resolveStudies,type Study} from './engineering.ts';
import {trades} from './architecture.ts';
import {systems} from './trade-routing.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import type {Geometry,XY} from './trade-drawing.ts';

type Level=ReturnType<typeof assemble>['levels'][number];
type Zone={name:string;rings:XY[][];room?:Level['spaces'][number]};
export type DesignSummary={message:string;counts:number[];rooms:number;held:number};
const excluded=/\b(shaft|riser|opening|elevator|void|stair\w*|balcony|terrace|open to below)\b/i;
const utility=/\b(utility|mechanical|equipment|service|electrical|mech|plant)\b/i;
const distance=(a:XY,b:XY)=>Math.hypot(a.x-b.x,a.y-b.y);
function gap(p:XY,a:XY,b:XY){
  const x=b.x-a.x,y=b.y-a.y;
  const t=Math.max(0,Math.min(1,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1)));
  return distance(p,{x:a.x+t*x,y:a.y+t*y});
}

// Recover only fully closed rectangular bays. Never bridge an opening or
// extend a short wall to fill in missing architectural evidence.
function bays(g:Geometry):Zone[]{
  const zones:Zone[]=[];
  const cross=g.walls.filter(([a,b])=>a.y===b.y).sort(([a],[b])=>a.y-b.y);
  const sides=g.walls.filter(([a,b])=>a.x===b.x);
  let budget=2000000;
  for(const [a,b] of cross){
    const l=Math.min(a.x,b.x),r=Math.max(a.x,b.x);
    if((r-l)*g.mmPerPoint<1000)continue;
    for(const [c,d] of cross){
      if(--budget<0)return zones;
      if(c.y<=a.y||Math.min(c.x,d.x)>l||Math.max(c.x,d.x)<r)continue;
      budget-=2*sides.length+g.walls.length;
      if((c.y-a.y)*g.mmPerPoint<1000||![l,r].every(x=>sides.some(([u,v])=>u.x===x&&Math.min(u.y,v.y)<=a.y&&Math.max(u.y,v.y)>=c.y)))break;
      if(g.walls.some(([u,v])=>Math.max(u.x,v.x)>l&&Math.min(u.x,v.x)<r&&Math.max(u.y,v.y)>a.y&&Math.min(u.y,v.y)<c.y))break;
      zones.push({name:'Unlabelled bay',rings:[[{x:l,y:a.y},{x:r,y:a.y},{x:r,y:c.y},{x:l,y:c.y}]]});
      break;
    }
  }
  return zones;
}

export function designFloor(level:Level,g:Geometry,studies:Study[]){
  const resolve=resolveStudies(level,studies);
  const s=g.mmPerPoint;
  const zones:Zone[]=[],seen=new Set<string>();
  let held=level.coverage.skipped;
  const valid=level.checksOk&&level.floorTransform&&Number.isFinite(s)&&s>0;
  const add=(z:Zone)=>{
    const ring=z.rings[0];
    if(!ring?.length){held++;return}
    const key=JSON.stringify(ring);
    if(seen.has(key))return;
    seen.add(key);
    if(!valid||z.rings.some(r=>r.length<3||r.length>4096||r.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)))||
      excluded.test(z.name)||z.room?.kind||z.room?.flags.some(f=>/invalid|outside tolerance|No usable|internal void/i.test(f))){held++;return}
    zones.push(z);
  };
  for(const room of level.spaces)add({room,name:room.name,rings:room.region?.rings??[room.outline]});

  if(valid&&!seen.size&&level.source.geometry?.skippedCells===undefined)for(const bay of bays(g)){

    const tags=level.spaces.filter(r=>inside(r.labelPoint,bay.rings[0]!,s));
    if(tags.length>1||level.source.areas.flatMap(a=>a.evidence).some(t=>excluded.test(t.reason)&&inside(t.point,bay.rings[0]!,s)))continue;
    add({...bay,name:tags[0]?.name??bay.name});
  }
  // Replace only the renderer’s room-centre seeds. A DWG insert,
  // reviewed symbol or AI candidate keeps its original identity.
  const seeds=new Map(zones.flatMap(z=>z.room?[[z.room.handles[0],z.room.name] as const]:[]));
  const marks=g.marks.filter(m=>!m.design&&!(m.mode==='concept'&&
    seeds.get(m.handle)===m.source&&['LT','SA','EX','SP'].includes(m.code)));
  const obstacles=[...g.walls,...(level.source.geometry?.building?.restrictions??[]).map(r=>[r.start,r.end] as [XY,XY])];
  const owned=new Map(level.assignments.map(a=>[a.handle,a.owner]));
  const controlZones=new Map<string,string>();
  const counts=trades.map(()=>0);
  const anchors:{zone:Zone;points:XY[]}[]=[];
  let budget=15000000;
  const free=(p:XY)=>marks.length<5000&&!marks.some(m=>distance(p,m.point)*s<=Math.max(100,gridToleranceMm));
  function place(trade:string,code:string,z:Zone,options:XY[]){
    // Prefer separation from other services on the same room perimeter.
    const point=options.find(p=>marks.every(m=>distance(p,m.point)*s>500)&&free(p))??options.find(free);
    if(!point){held++;return}
    const handle=['D15',code,Math.round(point.x*s*100),Math.round(point.y*s*100)].join('_');
    if(marks.some(m=>m.handle===handle)){held++;return}
    marks.push({trade,code,handle,mode:'concept',design:true,point,source:'Proposed · '+z.name.slice(0,100)});
    const i=trades.findIndex(t=>t===trade);
    counts[i]=counts[i]!+1;
  }
  for(const z of zones){
    const [ring,...holes]=z.rings;
    if(!ring)continue;
    const contains=(p:XY,edge=false)=>inside(p,ring,s,edge)&&!holes.some(h=>inside(p,h,s,true));
    const xs=ring.map(p=>p.x),ys=ring.map(p=>p.y);
    const x=Math.min(...xs),y=Math.min(...ys),w=Math.max(...xs)-x,h=Math.max(...ys)-y;
    const mid={x:x+w/2,y:y+h/2};
    const band=gridToleranceMm/s;
    const nearby=obstacles.filter(([a,b])=>Math.max(a.x,b.x)>=x-band&&Math.min(a.x,b.x)<=x+w+band&&
      Math.max(a.y,b.y)>=y-band&&Math.min(a.y,b.y)<=y+h+band);
    if((budget-=obstacles.length+100*(nearby.length+z.rings.reduce((n,r)=>n+r.length,0))+marks.length*ring.length)<0){held++;continue}
    const clear=(p:XY)=>contains(p)&&!nearby.some(([a,b])=>gap(p,a,b)*s<=gridToleranceMm);
    const points=Array.from({length:81},(_,i)=>({x:x+w*(i%9+.5)/9,y:y+h*(Math.floor(i/9)+.5)/9})).filter(clear);
    if(!points.length&&z.room&&clear(z.room.labelPoint))points.push(z.room.labelPoint);
    if(!points.length){held++;continue}
    const owner=z.room?.handles[0];
    const local=marks.filter(m=>owner&&owned.get(m.handle)===owner||
      m.point.x>=x-band&&m.point.x<=x+w+band&&m.point.y>=y-band&&m.point.y<=y+h+band&&contains(m.point,true));
    if(local.some(m=>m.design)) {held++;continue}
    const center=points.slice().sort((a,b)=>distance(a,mid)-distance(b,mid));
    const edge=points.filter(p=>Math.min(p.x-x,x+w-p.x,p.y-y,y+h-p.y)<=Math.min(w,h)/16);
    const perimeter=edge.length?edge:points;
    const shafts=level.spaces.filter(r=>r.kind==='SHAFT'||r.kind==='RISER');
    if(shafts.length){
      const toShaft=(p:XY)=>Math.min(...shafts.map(r=>distance(p,r.labelPoint)));
      perimeter.sort((a,b)=>toShaft(a)-toShaft(b));
    }
    anchors.push({zone:z,points:perimeter});
    const wet=/\b(bath(room)?|lavatory|toilet|powder|restroom|washroom|wc)\b/i.test(z.name);
    const kitchen=/kitchen|pantry/i.test(z.name)||local.some(m=>m.code==='COOK');
    const exhaust=wet||kitchen||/refuse|laundry/i.test(z.name);
    const need=(trade:string,code:string,options=perimeter)=>{
      if(!local.some(m=>m.trade===trade&&m.code===code))place(trade,code,z,options);
    };
    if(/\bROOF\b/i.test(z.name)&&!/equipment|mechanical|stair|access|bulkhead/i.test(z.name)){
      need('P','RD',center);
      continue;
    }
    const study=z.room?resolve(z.room).study:undefined;
    const reviews=study&&z.room?engineering(level,z.room,study.basis).reviews:undefined;
    const heads=reviews?.[3]?.layoutPoints;
    const existingHeads=local.filter(m=>m.trade==='FP'&&m.code==='SP');
    if(heads?.length){
      const grid=matchFireGrid(heads,existingHeads,s);
      if(grid.checks.size)held++;
      else for(const p of grid.missing)place('FP','SP',z,clear(p)?[p]:[]);
    }else if(!existingHeads.length)need('FP','SP',center);
    if(study?.basis.values.returnFlow&&(wet||kitchen||local.some(m=>m.code==='WH')))
      need('P','HR');
    if(wet)need('P','WC');
    if(wet||kitchen||/janitor|mop sink/i.test(z.name))need('P','SK');
    if(/laundry|washer|\bW\/D\b/i.test(z.name))need('P','WM');
    if(/dishwasher/i.test(z.name))need('P','DW');
    if(/floor drain|shower room/i.test(z.name))need('P','DR');
    if(/bath/i.test(z.name)&&!local.some(m=>m.code==='TB'))need('P','SH');
    const distribute=(trade:string,code:string,count:number)=>{
      const existing=local.filter(m=>m.trade===trade&&m.code===code).length;
      if(count>points.length)held++;
      for(let n=existing;n<Math.min(count,points.length);n++){
        const before=marks.length;
        const outlets=marks.filter(m=>m.code===code&&contains(m.point,true));
        const options=outlets.length?center.map(p=>({p,gap:Math.min(...outlets.map(m=>distance(p,m.point)))}))
          .sort((a,b)=>b.gap-a.gap).map(a=>a.p):center;
        place(trade,code,z,options);
        if(marks.length===before)break;
      }
    };
    if(exhaust||study?.basis.values.exhaustAir)need('M','EX',center);
    if(!local.some(m=>['FC','PTAC'].includes(m.code))&&(!exhaust||reviews?.[1]?.output['Sensible supply · L/s'])){
      distribute('M','SA',reviews?.[1]?.output['Minimum supply diffusers']??1);
      if(!exhaust)need('M','RA');
    }
    distribute('E','LT',reviews?.[2]?.output[lightingCountLabel]??1);
    need('E','RE');
    need('E','SW');
    if(study?.basis.values.equipmentWatts)need('E','EQ');
    if(owner&&!z.room?.flags.length){
      for(const m of marks)if(m.trade==='E'&&(m.code==='SW'||m.code==='LT')&&
        (m.design?contains(m.point):level.assignments.some(a=>a.handle===m.handle&&!a.held&&a.owner===owner))){
        const previous=controlZones.get(m.handle);
        controlZones.set(m.handle,previous===undefined||previous===owner?owner:'');
      }
    }

  }
  // Resolve upstream dependencies (panel -> feeder, riser -> service)
  // from the same network definitions used by routing and review.
  anchors.sort((a,b)=>Number(utility.test(b.zone.name))-Number(utility.test(a.zone.name)));
  for(const [id,system] of Object.entries(systems)){
    const trade=id.split('-')[0]!,root=system.root;
    if(!root||system.verticalOf||root==='OA'||root==='EA'||id==='P-DW'||marks.some(m=>m.trade===trade&&m.code===root)||
      !marks.some(m=>m.trade===trade&&system.codes.includes(m.code)))continue;
    const candidates=anchors.filter(a=>a.points.some(free)&&
      (!/\bROOF\b/i.test(a.zone.name)||root==='ST'));
    const demand=marks.filter(m=>m.trade===trade&&system.codes.includes(m.code));
    const near=(a:typeof anchors[number])=>demand.reduce((d,m)=>d+distance(m.point,a.points[0]!),0);
    const anchor=trade==='P'||trade==='M'?candidates.sort((a,b)=>Number(utility.test(b.zone.name))-Number(utility.test(a.zone.name))||
      near(a)-near(b))[0]:candidates[0];
    if(anchor)place(trade,root,anchor.zone,anchor.points);
    else held++;
  }
  const rooms=anchors.length;
  const c=level.coverage;
  const message=rooms+' spaces processed · '+c.recovered+' reconstructed · '+c.open+' open outlines · '+
    c.owned+' CAD objects assigned · '+(c.review+c.unassigned)+' need ownership review · Proposed '+trades.map((t,i)=>t+' '+counts[i]).join(' · ')+
    ' · '+held+' skipped areas or placements. Verify room use, equipment, connections and coverage. Head grids require verified spacing criteria. Confirm hydraulic demand separately.';
  return {marks:marks.map(m=>m.trade==='E'?{...m,controlZone:controlZones.get(m.handle)}:m),design:{counts,rooms,held,message}};
}
