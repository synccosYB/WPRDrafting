import {kitchenBranches} from "./kitchen.ts";
import {gridToleranceMm} from './grid-alignment.ts';
import type {Geometry,XY} from './trade-drawing.ts';

export type Opening={
  wall:string;submittedBy:string;state:'pending'|'approved'|'rejected';
  reviewedBy?:string;engineer?:string;reason?:string;
};
export type Decision={evidence?:import("./evidence.ts").Evidence;opening?:Opening;xMm:number;yMm:number;zMm:number;reference:string};
export type Answers=Record<string,Decision>;
export const inletKey=(trade:string,h:string)=>trade+'/inlet/'+h;
export const sourceKey=(service:string,h:string)=>service+'/source/'+h;
export function selectedSource(roots:{point:XY;handle:string}[],p:XY,scale:number){
  const matches=roots.filter(r=>Math.hypot(p.x-r.point.x,p.y-r.point.y)*scale<=gridToleranceMm);
  return matches.length===1&&roots.filter(r=>r.handle===matches[0]!.handle).length===1?matches[0]!.handle:undefined;
}
export const entryKey=(trade:string,a:string,b:string)=>trade+'/entry/'+a+'/'+b;
export type PreviewPoints=Record<string,Pick<Decision,'xMm'|'yMm'>>;
export const atPoint=(d:Pick<Decision,'xMm'|'yMm'>,g:Geometry)=>({x:d.xMm/g.mmPerPoint,y:-d.yMm/g.mmPerPoint});
type Terminal=Geometry['marks'][number];
export function endpointMatches(g:Geometry,answers:Answers,id:string,mark:Terminal,p:XY){
  const d=answers[inletKey(id,mark.handle)];
  const q=d?atPoint(d,g):mark.point;
  return g.mmPerPoint>0&&Math.hypot(p.x-q.x,p.y-q.y)*g.mmPerPoint<=gridToleranceMm;
}
export type Branch={coordinationHold?:boolean;approvedOpening?:{point:XY;wall:string};alternative?:string;from:string;to:string;points:XY[];crossings:XY[];nearWallMm?:number;wallEnds?:string[];interiorHold?:boolean};
export const systems:Record<string,{name:string;codes:string[];supply:string;root?:string;review?:string;verticalOf?:string;reverse?:boolean;gravity?:boolean;upstream?:string[]}>={
  P:{name:'Cold water',root:'WS',codes:['SK','WC','TB','SH'],supply:'water service'},
  M:{upstream:['M-OA'],name:'Supply air',codes:['SA'],root:'AH',supply:'air handler',review:'Verify supply airflow and duct sizes'},
  E:{upstream:['E-FEED'],name:'Lighting',codes:['LT'],root:'PN',supply:'panel',review:'Confirm lighting circuits and loads'},
  FP:{upstream:['FP-MAIN'],name:'Sprinkler branch',root:'FR',codes:['SP'],supply:'fire riser',review:'Check head coverage and hydraulic demand'},
  'P-HW':{upstream:['P-FEED'],name:'Hot water',root:'WH',codes:['SK','TB','SH','WM','DW','HS'],supply:'water heater',review:'Confirm hot water demand and pipe sizes'},
  'P-HWR':{upstream:['P-FEED'],name:'Hot water return',reverse:true,root:'WH',codes:['HR'],supply:'water heater',review:'Verify circulation pump, balancing and temperature control'},
  'P-FEED':{name:'Cold equipment feed',root:'WS',codes:['WH','WM','HY','SG','HS'],supply:'water service',review:'Verify isolation, backflow protection and appliance requirements'},
  'P-SAN':{gravity:true,reverse:true,name:'Sanitary',root:'SS',codes:['WC','SK','TB','SH','DR','WM'],supply:'sanitary stack',review:'Verify trap connections, invert elevations and slope'},
  'P-DW':{upstream:['P-SAN','P-VENT'],name:'Dishwasher waste',reverse:true,root:'SK',codes:['DW'],supply:'sink waste connection',review:'Confirm the receptor, air gap and trap arrangement'},
  'P-VENT':{reverse:true,name:'Vent',root:'VS',codes:['WC','SK','TB','SH','DR','WM'],supply:'vent stack',review:'Locate vent takeoffs and verify heights'},
  'P-STORM':{gravity:true,reverse:true,name:'Storm',root:'ST',codes:['RD'],supply:'storm leader',review:'Confirm drainage area, inverts and slope'},
  'M-RETURN':{reverse:true,name:'Return air',root:'AH',codes:['RA'],supply:'air handler',review:'Verify return airflow and duct sizes'},
  'M-EXHAUST':{reverse:true,upstream:['M-DISCHARGE'],name:'Exhaust',root:'EF',codes:['EX'],supply:'exhaust fan',review:'Verify fan duty and duct sizes'},
  'M-OA':{name:'Outdoor air',root:'OA',codes:['AH'],supply:'outdoor intake',review:'Verify intake location, filtration and separation'},
  'M-DISCHARGE':{reverse:true,name:'Fan discharge',root:'EA',codes:['EF'],supply:'exhaust termination',review:'Verify discharge location and separation from intakes'},
  'E-EQUIP':{upstream:['E-FEED'],name:'Dedicated equipment',root:'PN',codes:['EQ'],supply:'panel',review:'Verify nameplate, disconnect and protection'},
  'E-POWER':{upstream:['E-FEED'],name:'Receptacle circuits',root:'PN',codes:['RE'],supply:'panel',review:'Confirm circuit grouping, protection and loads'},
  'E-SW':{name:'Lighting control',root:'SW',codes:['LT'],supply:'lighting switch',review:'Confirm switching zones'},
  'E-FEED':{name:'Panel feeder',root:'XF',codes:['PN'],supply:'transformer',review:'Verify panel loads and feeder sizes'},
  'P-CWR':{verticalOf:'P',name:'Cold water riser',root:'WS',codes:['CWR'],supply:'water service'},
  'P-HOT-RISER':{verticalOf:'P-HW',name:'Hot water riser',root:'WH',codes:['HWR'],supply:'water heater'},
  'M-SAR':{verticalOf:'M',name:'Supply duct riser',root:'AH',codes:['SAR'],supply:'air handler'},
  'M-RAR':{verticalOf:'M-RETURN',reverse:true,name:'Return duct riser',root:'AH',codes:['RAR'],supply:'air handler'},
  'M-EAR':{verticalOf:'M-EXHAUST',reverse:true,name:'Exhaust duct riser',root:'EF',codes:['EAR'],supply:'exhaust fan'},
  'E-ELR':{verticalOf:'E-FEED',reverse:true,name:'Electrical feeder riser',root:'PN',codes:['ELR'],supply:'panel'},
  'FP-MAIN':{name:'Fire main',root:'FS',codes:['FR'],supply:'fire service',review:'Confirm riser demand and hydraulic calculations'}
};
const distance=(a:XY,b:XY)=>Math.abs(a.x-b.x)+Math.abs(a.y-b.y);
const cross=(a:XY,b:XY,c:XY)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);

// A wall hit is an unresolved conflict, never an inferred sleeve or penetration.
function inspect(points:XY[],walls:Geometry['walls']){
  const hits:XY[]=[];
  for(let i=1;i<points.length;i++){
    const a=points[i-1]!,b=points[i]!;
    for(const [c,d] of walls){
      if(Math.max(a.x,b.x)<Math.min(c.x,d.x)||Math.max(c.x,d.x)<Math.min(a.x,b.x)||
        Math.max(a.y,b.y)<Math.min(c.y,d.y)||Math.max(c.y,d.y)<Math.min(a.y,b.y))continue;
      const u=cross(c,d,a),v=cross(c,d,b);
      if(u*v>0||cross(a,b,c)*cross(a,b,d)>0)continue;
      if(u===v)return null;
      const t=u/(u-v);
      hits.push({x:a.x+t*(b.x-a.x),y:a.y+t*(b.y-a.y)});
      if(hits.length>128)return null;
    }
  }
  return hits;
}

// Bounded rectilinear search around mapped wall faces. Keep exact endpoints.
// Grid pitch is a search parameter, never an acceptance or clearance tolerance.
function detour(p:XY,q:XY,g:Geometry,stepMm:number,edges=false,extended=false,clear=false):XY[]|null{
  const s=g.mmPerPoint, pitch=stepMm/s;
  const pad=Math.min(8000/s,(extended?3:2)*distance(p,q));
  const bounds=g.walls.flat();
  const axis=(key:'x'|'y')=>{
    const a=Math.min(p[key],q[key]),b=Math.max(p[key],q[key]);
    const all=bounds.map(v=>v[key]);
    const start=Math.max(Math.min(...all),a-pad),end=Math.min(Math.max(...all),b+pad);
    const values=new Set([a,b]);
    for(let i=0;i<700&&start+i*pitch<end;i++)values.add(start+i*pitch);
    return [...values].sort((a,b)=>a-b);
  };
  const x=axis('x'),y=axis('y'),w=x.length,h=y.length;
  if(w>700||h>700)return null;
  if(w*h>650000)return null;
  const blocked=new Uint8Array(w*h);
  const across=new Uint8Array(w*h),down=new Uint8Array(w*h);
  const lower=(v:number[],n:number)=>{
    let lo=0,hi=v.length;
    while(lo<hi){const m=(lo+hi)>>1;if(v[m]!<n)lo=m+1;else hi=m;}
    return lo;
  };
  // Conservative cells include the wall and both adjacent grid points.
  for(const [a,b] of g.walls){
    const padWall=clear?gridToleranceMm/s:0;
    const left=Math.min(a.x,b.x)-padWall,right=Math.max(a.x,b.x)+padWall,top=Math.min(a.y,b.y)-padWall,bottom=Math.max(a.y,b.y)+padWall;
    if(left>x[w-1]!||right<x[0]!||top>y[h-1]!||bottom<y[0]!)continue;
    const l=Math.max(0,lower(x,left)-1),r=Math.min(w-1,lower(x,right));
    const t=Math.max(0,lower(y,top)-1),u=Math.min(h-1,lower(y,bottom));
    if(edges){
      // Test grid links instead of excluding all cells adjacent to a wall.
      if((u-t+1)*(r-l+1)>50000)return null;
      const single={...g,walls:[[a,b]] as Geometry['walls']};
      const blockedLink=(line:XY[])=>inspect(line,single.walls)?.length!==0||(clear&&proximity(line,single)!==undefined);
      for(let row=t;row<=u;row++)for(let col=l;col<=r;col++){
        const j=row*w+col,z={x:x[col]!,y:y[row]!};
        if(col<r&&blockedLink([z,{x:x[col+1]!,y:z.y}]))across[j]=1;
        if(row<u&&blockedLink([z,{x:z.x,y:y[row+1]!}]))down[j]=1;
      }
      continue;
    }
    for(let row=t;row<=u;row++)blocked.fill(1,row*w+l,row*w+r+1);
  }
  const id=(v:XY)=>x.indexOf(v.x)+w*y.indexOf(v.y);
  const start=id(p),goal=id(q);
  // Endpoints near a wall can be surrounded by conservative cells.
  // Free only approaches that also pass exact segment intersection checks.
  for(const v of [p,q]){
    const col=x.indexOf(v.x),row=y.indexOf(v.y);
    for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]] as const){
      for(let k=1;k<=3;k++){
        const xx=x[col+dx*k],yy=y[row+dy*k];
        if(xx===undefined||yy===undefined)break;
        const idx=col+dx*k+w*(row+dy*k);
        if(!blocked[idx]||inspect([v,{x:xx,y:yy}],g.walls)?.length!==0)break;
        blocked[idx]=0;
      }
    }
  }
  const prev=new Int32Array(w*h).fill(-1),queue=new Int32Array(w*h);
  let head=0,tail=1;
  prev[start]=start;queue[0]=start;
  while(head<tail&&prev[goal]===-1){
    const i=queue[head++]!,col=i%w,step=i-prev[i]!;
    for(const d of [step,1,-1,w,-w]){
      const j=i+d;
      if(!d||j<0||j>=w*h||(d===1&&col===w-1)||(d===-1&&col===0)||prev[j]!==-1||(blocked[j]&&j!==goal))continue;
      if(edges&&(Math.abs(d)===1?across:down)[Math.min(i,j)])continue;
      prev[j]=i;queue[tail++]=j;
    }
  }
  if(prev[goal]===-1)return null;
  const path=[q];
  let last=0;
  for(let i=goal;i!==start;i=prev[i]!){
    const step=i-prev[i]!;
    if(last&&last!==step)path.push({x:x[i%w]!,y:y[Math.floor(i/w)]!});
    last=step;
  }
  path.push(p);path.reverse();
  const length=path.slice(1).reduce((sum,b,i)=>sum+distance(path[i]!,b),0);
  if(length>distance(p,q)*(extended?7:5)||path.length>32||inspect(path,g.walls)?.length!==0)return null;
  return path;
}

function connect(a:Terminal,b:Terminal,g:Geometry):Branch|null{
  const p=a.point,q=b.point;
  if(distance(p,q)===0)return null;
  let best:Branch|null=null;
  const candidates:XY[][]=[[p,{x:p.x,y:q.y},q],[p,{x:q.x,y:p.y},q]];
  // Interior elbows and short offsets are search choices, not design clearances.
  for(const f of [0.5,0.25,0.75]){
    const x=p.x+f*(q.x-p.x),y=p.y+f*(q.y-p.y);
    candidates.push([p,{x,y:p.y},{x,y:q.y},q],[p,{x:p.x,y},{x:q.x,y},q]);
  }
  for(const delta of [-300/g.mmPerPoint,300/g.mmPerPoint]){
    const x=(delta<0?Math.min(p.x,q.x):Math.max(p.x,q.x))+delta;
    const y=(delta<0?Math.min(p.y,q.y):Math.max(p.y,q.y))+delta;
    if(p.y!==q.y)candidates.push([p,{x,y:p.y},{x,y:q.y},q]);
    if(p.x!==q.x)candidates.push([p,{x:p.x,y},{x:q.x,y},q]);
  }
  for(const path of candidates){
    const points=path.filter((p,i)=>!i||distance(p,path[i-1]!)>0);
    const crossings=inspect(points,g.walls);
    if(crossings&&(!best||crossings.length<best.crossings.length)){
      best={from:a.handle,to:b.handle,points,crossings};
      if(!crossings.length)break;
    }
  }
  if(best?.crossings.length){
    const points=detour(p,q,g,100)??detour(p,q,g,50)??detour(p,q,g,25)??detour(p,q,g,100,true)??detour(p,q,g,50,true)??detour(p,q,g,75,true)??detour(p,q,g,150,true)??detour(p,q,g,25,true)??detour(p,q,g,50,true,true)??detour(p,q,g,25,true,true);
    if(points)return {...best,points,crossings:[]};
    // If no clear path exists, minimize mapped contacts without accepting
    // penetrations. Limit extra work on large sheets.
    if(g.walls.length<=5000&&g.marks.length<=150&&best.crossings.length>1){
      const walls=g.walls.flat();
      const xs=walls.map(v=>v.x),ys=walls.map(v=>v.y);
      const loX=Math.min(...xs),hiX=Math.max(...xs),loY=Math.min(...ys),hiY=Math.max(...ys);
      let span=distance(p,q);
      for(const offset of [450,600,750,900,1050,1200,1500,1800]){
        for(const dir of [-1,1]){
          const delta=dir*offset/g.mmPerPoint;
          const x=(dir<0?Math.min(p.x,q.x):Math.max(p.x,q.x))+delta;
          const y=(dir<0?Math.min(p.y,q.y):Math.max(p.y,q.y))+delta;
          const length=distance(p,q)+2*Math.abs(delta);
          if(length>distance(p,q)*1.5)continue;
          const trials=[[p,{x,y:p.y},{x,y:q.y},q],[p,{x:p.x,y},{x:q.x,y},q]];
          for(const t of [0.15,0.25,0.4,0.5,0.6,0.75,0.85]){
            const u=p.x+(q.x-p.x)*t,v=p.y+(q.y-p.y)*t;
            trials.push([p,{x,y:p.y},{x,y:v},{x:q.x,y:v},q],[p,{x:p.x,y},{x:u,y},{x:u,y:q.y},q]);
          }
          for(const path of trials){
            if(path.slice(1,-1).some(v=>v.x<loX||v.x>hiX||v.y<loY||v.y>hiY))continue;
            if(path.some((v,i)=>i>0&&!distance(v,path[i-1]!)))continue;
            const hits=inspect(path,g.walls);
            if(!hits||hits.length>best.crossings.length||
              (hits.length===best.crossings.length&&length>=span))continue;
            if(path.slice(1,-1).some(v=>proximity([v,v],g)!==undefined))continue;
            best={from:a.handle,to:b.handle,points:path,crossings:hits};
            span=length;
          }
        }
      }
    }
  }
  return best;
}

function proximity(points:XY[],g:Pick<Geometry,'walls'|'mmPerPoint'>){
  let nearest=Infinity;
  const band=gridToleranceMm/g.mmPerPoint;
  function measure(p:XY,a:XY,b:XY){
    const dx=b.x-a.x,dy=b.y-a.y;
    const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1)));
    nearest=Math.min(nearest,Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy));
  }
  for(let i=1;i<points.length;i++){
    const a=points[i-1]!,b=points[i]!;
    for(const [c,d] of g.walls){
      if(Math.max(a.x,b.x)+band<Math.min(c.x,d.x)||Math.max(c.x,d.x)+band<Math.min(a.x,b.x)||
        Math.max(a.y,b.y)+band<Math.min(c.y,d.y)||Math.max(c.y,d.y)+band<Math.min(a.y,b.y))continue;
      measure(a,c,d);measure(b,c,d);measure(c,a,b);measure(d,a,b);
    }
  }
  return nearest<=band?nearest*g.mmPerPoint:undefined;
}

// Keep the insertion point on hold. Try a short perpendicular approach
// rather than tracing a wall face. Offsets are search steps, not fittings.
function approach(p:XY,q:XY,g:Geometry){
  const near=g.walls.filter(w=>proximity([p,p],{...g,walls:[w]})!==undefined);
  if(!near.length)return null;
  for(const [a,b] of near.slice(0,2)){
    if(a.x!==b.x&&a.y!==b.y&&Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))*g.mmPerPoint>0.01)continue;
    for(const offset of [150,-150,300,-300]){
      const d=offset/g.mmPerPoint;
      const z=Math.abs(a.x-b.x)<Math.abs(a.y-b.y)?{x:p.x+d,y:p.y}:{x:p.x,y:p.y+d};
      if(inspect([p,z],g.walls)?.length!==0||proximity([z,z],g)!==undefined)continue;
      for(const pitch of [100,50]){
        const rest=detour(z,q,g,pitch)??detour(z,q,g,pitch,true);
        if(!rest||proximity(rest,g)!==undefined)continue;
        const pts=[p,...rest];
        const n=pts.slice(1).reduce((sum,v,i)=>sum+distance(pts[i]!,v),0);
        if(n>distance(p,q)*5)continue;
        const next=rest[1]!;
        if(cross(p,z,next)===0){
          if(distance(p,next)<distance(p,z)+distance(z,next)-1e-8)continue;
          pts.splice(1,1);
        }
        return pts;
      }
    }
  }
  return null;
}

// Minimum rectilinear span sketch. An unrooted tree shows adjacency only.
export function routeNetworks(g:Geometry,trade:string,answers:Answers={},preview:PreviewPoints={}){
  const ids=[trade,...Object.keys(systems).filter(id=>id.startsWith(trade+'-')&&
    g.marks.some(m=>m.trade===trade&&(m.mode==='block'||m.design)&&systems[id]!.codes.includes(m.code)))];
  return ids.map(id=>({id,route:proposeRoutes(g,trade,answers,preview,id)}));
}

export function proposeRoutes(g:Geometry,trade:string,answers:Answers={},preview:PreviewPoints={},service=trade){
  const primary=service===trade;
  const direct=trade==='M'||!primary||trade==='E'||trade==='P'&&g.marks.some(m=>m.trade==='P'&&m.design&&m.code===systems.P!.root);
  const applied=new Set<string>(),suggested=new Set<string>();
  let budget=12;
  function input(k:string){
    if(answers[k]){applied.add(k);return answers[k];}
    if(preview[k]){suggested.add(k);return preview[k];}
    return undefined;
  }
  const adjusted=(m:Terminal)=>{
    const k=inletKey(service,m.handle),d=input(k);
    if(!d)return m;
    return {...m,point:atPoint(d,g)};
  };
  const system=systems[service]!;
  const marks=g.marks.filter(m=>m.trade===trade);
  const targets=marks.filter(m=>(primary||m.design||m.mode==="block")&&system.codes.includes(m.code)).sort((a,b)=>a.handle.localeCompare(b.handle));
  // Avoid making a refuse room a transit hub just because its tag sorts first.
  // Still account for the head and its unresolved service entry.
  // A wall-band insertion remains a terminal, never a shortcut through a wall.
  // A saved entry cannot authorize a wall-band terminal as a junction.

  const wallDevices=new Set(trade==='P'&&targets.length<=250&&targets.length*g.walls.length<=3000000?
    targets.filter(m=>proximity([m.point,m.point],g)!==undefined):[]);
  const leaf=(m:Terminal)=>wallDevices.has(m)||trade==='FP'&&m.mode==='concept'&&/^REFUSE$/i.test(m.source.trim());
  if(trade==='FP')targets.sort((a,b)=>Number(leaf(a))-Number(leaf(b)));
  const roots=marks.filter(m=>(m.mode==='block'||m.design)&&m.code===system.root);
  const branches:Branch[]=[];
  const holds=[roots.length?'Verify '+system.supply+' assignments.':'Missing '+system.supply+'. Confirm the source before connecting terminals.'];
  const skipped=marks.filter(m=>!targets.includes(m)&&!roots.includes(m)).map(m=>m.handle);
  if(system.review)holds.push(system.review+'.');
  const inferredSwitches=new Set<string>();
 const stale=new Set<string>();
  const oversized=targets.length>250||targets.length*g.walls.length>3000000||targets.length*roots.length>20000;
  if(oversized){
    holds.push('Too many candidates for interactive routing. Split the layout.');
  }else{
    const remaining=new Set(targets);
 if(roots.length===1)for(const m of targets){
 const key=sourceKey(service,m.handle),saved=answers[key];
 if(!saved)continue;
 if(selectedSource(roots,atPoint(saved,g),g.mmPerPoint))applied.add(key);
 else{remaining.delete(m);stale.add(m.handle);holds.push('Reconfirm '+system.supply+' for '+m.handle+' after source movement.')}
 }
    const tree=roots.slice();
    const assigned=new Map<Terminal,string>();

    if(roots.length>1){
      for(const m of targets){
        const key=sourceKey(service,m.handle),d=answers[key];
        const local=service==='E-SW'&&!d&&m.controlZone?roots.filter(r=>r.controlZone===m.controlZone):[];
        if(local.length===1){assigned.set(m,local[0]!.handle);inferredSwitches.add(m.handle);continue}
        const handle=d&&selectedSource(roots,atPoint(d,g),g.mmPerPoint);
        if(!handle){remaining.delete(m);continue;}
        assigned.set(m,handle);applied.add(key);
      }
      if(assigned.size<targets.length)holds.push('Assign remaining terminals to the correct '+system.supply+'.');
    }
    if(!tree.length&&targets.length&&!direct){
      const seed=targets.length===2?targets[0]:targets.find(m=>!leaf(m));
      if(seed){tree.push(seed);remaining.delete(seed)}
      else holds.push('No safe transit terminal. Confirm the supply location.');
    }
    while(remaining.size&&tree.length){
      let edge:{a:Terminal;b:Terminal;length:number}|undefined;
      for(const a of tree)for(const b of remaining){
        if(roots.length>1&&assigned.get(b)!==a.handle)continue;
        const length=distance(a.point,b.point);
        if(!edge||length<edge.length)edge={a,b,length};
      }
      if(!edge)break;
      remaining.delete(edge.b);
      const a=adjusted(edge.a),b=adjusted(edge.b);
      const key=entryKey(service,a.handle,b.handle),entry=input(key);
      let branch:Branch|null=null;
      const record=answers[key];
      if(record?.opening){
        const candidate=openingRoute(g,trade,key);
        const decision=record.opening;
        if(candidate&&decision.wall===candidate.wall&&
          distance(candidate.branch.points[0]!,a.point)===0&&distance(candidate.branch.points.at(-1)!,b.point)===0&&
          Math.hypot(record.xMm-candidate.xMm,record.yMm-candidate.yMm)<=gridToleranceMm){
          branch=candidate.branch;
          if(decision.state==='approved'&&decision.reviewedBy&&decision.reviewedBy!==decision.submittedBy&&
             decision.engineer?.trim()&&decision.reason?.trim()&&record.reference.trim()&&Number.isFinite(record.zMm)){
            branch={...branch,alternative:'Engineering opening approved',approvedOpening:{wall:candidate.wall,point:branch.crossings[0]!},crossings:[]};
          }
        }else{
          holds.push('Opening geometry changed. Reopen and resubmit '+key+'.');
          branch=connect(a,b,g);
        }
      }else if(entry){
        const via={...b,point:atPoint(entry,g)};
        const left=connect(a,via,g),right=connect(via,b,g);
        if(left&&right){
          const points=[...left.points,...right.points.slice(1)];
          const crossings=inspect(points,g.walls);
          if(crossings)branch={from:a.handle,to:b.handle,points,crossings:crossings.filter((p,i)=>crossings.findIndex(v=>distance(p,v)<1e-8)===i)};
        }
      }else branch=connect(a,b,g);
      if(!branch){
        holds.push(a.handle+' to '+b.handle+' cannot be routed. Verify the endpoint geometry.');
        if(roots.length<=1&&!direct&&!leaf(edge.b))tree.push(edge.b);
        continue;
      }
      if(!branch.crossings.length){
        branch.nearWallMm=proximity(branch.points,g);
        if(branch.nearWallMm!==undefined){
          const p=branch.points[0]!,q=branch.points.at(-1)!;
          branch.wallEnds=[];
          if(proximity([p,p],g)!==undefined)branch.wallEnds.push(branch.from);
          if(proximity([q,q],g)!==undefined)branch.wallEnds.push(branch.to);
          if(!entry&&branch.wallEnds.length===1&&branch.points.slice(1,-1).some(v=>proximity([v,v],g)!==undefined)){
            const reverse=branch.wallEnds[0]===branch.to;
            const terminal=reverse?q:p,other=reverse?p:q;
            const direction=approach(terminal,other,g);
            if(direction){
              branch.points=reverse?direction.reverse():direction;
              branch.nearWallMm=proximity(branch.points,g);
            }
          }
          // Diagnose further near-wall bends without moving either endpoint.
          branch.interiorHold=branch.points.slice(1,-1).some(v=>proximity([v,v],g)!==undefined);
        }
      }
      // Never bypass a recorded entry. Only unconfirmed entries may move.
      const movable=entry&&suggested.has(key);
      const mapped=g.wallHandles?.length===g.walls.length&&g.wallHandles.every(Boolean);
      const interior=!entry&&(mapped||a!==edge.a||b!==edge.b)&&branch.nearWallMm!==undefined&&!branch.wallEnds?.length;
      if((movable||interior)&&budget>0){
        budget--;
        const path=clearPath(a.point,b.point,g);
        if(path){
          branch={from:a.handle,to:b.handle,points:path,crossings:[],alternative:'Clear detour'};
        }else if(movable){
          branch=perpendicular(branch,g)??branch;
        }
      }
      branches.push(branch);
      if(roots.length<=1&&!direct&&!leaf(edge.b))tree.push(edge.b);
    }
  }
  const used=new Set(branches.flatMap(b=>[b.from,b.to]));
  const omitted=targets.filter(m=>!used.has(m.handle)).map(m=>m.handle);
  const conflicts=branches.reduce((n,b)=>n+b.crossings.length,0);
  const near=branches.filter(b=>b.nearWallMm!==undefined).length;
  if(near)holds.push(near+' paths within the wall uncertainty band.');
  if(conflicts)holds.push(conflicts+' wall contacts require review.');

  if(suggested.size)holds.push('SIMULATION ONLY - unconfirmed points and entries.');
  if(applied.size)holds.push("Reviewer inputs applied. Check elevations and independent 2 mm controls before sign-off.");
  const assignments=(roots.length>1||stale.size>0)&&!oversized?
    targets.filter(m=>(roots.length>1||stale.has(m.handle))&&!inferredSwitches.has(m.handle)).map(m=>({key:sourceKey(service,m.handle),origin:m.point,handle:m.handle,
      supply:system.supply,roots:roots.map(({handle,point})=>({handle,point}))})):[];
  const result={assignments,suggested:[...suggested],applied:[...applied],name:system.name,branches,holds,skipped,omitted,conflicts,approved:false as const};
  if(service==="P"&&suggested.size)kitchenBranches(result,g,points=>inspect(points,g.walls)?.length===0&&proximity(points,g)===undefined);
  // Validate after every detour and fabrication adjustment. Never round or
  // snap geometry to make an endpoint pass.
  const ends=new Map([...roots,...targets].map(m=>{
    const key=inletKey(service,m.handle),d=answers[key]??preview[key];
    return [m.handle,d?atPoint(d,g):m.point] as const;
  }));
  const matches=(handle:string,p:XY)=>{
    const end=ends.get(handle);
    return end&&Math.hypot(end.x-p.x,end.y-p.y)*g.mmPerPoint<=gridToleranceMm;
  };
  result.branches=result.branches.filter(b=>{
    const ok=b.points.length>=2&&b.points.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y))&&
      matches(b.from,b.points[0]!)&&matches(b.to,b.points.at(-1)!);
    if(!ok)holds.push(b.from+' to '+b.to+' withheld. Check endpoints within 2 mm.');
    return ok;
  });
  const drawn=new Set(result.branches.flatMap(b=>[b.from,b.to]));
  result.omitted=targets.filter(m=>!drawn.has(m.handle)).map(m=>m.handle);
  if(result.omitted.length)holds.push(result.omitted.length+' unrouted terminals.');
  result.conflicts=result.branches.reduce((n,b)=>n+b.crossings.length,0);
  return result;
}

// Recheck every candidate against the original vectors. Grid pitch only
// determines which alternatives we try, never which ones pass.
export function pathIsClear(points:XY[],walls:Geometry['walls'],mmPerPoint:number){
  return inspect(points,walls)?.length===0&&proximity(points,{walls,mmPerPoint})===undefined;
}
export function clearPath(p:XY,q:XY,g:Geometry){
  for(const elbow of [{x:p.x,y:q.y},{x:q.x,y:p.y}]){
    const path=[p,elbow,q].filter((v,i,a)=>!i||distance(v,a[i-1]!)>0);
    if(path.length>1&&pathIsClear(path,g.walls,g.mmPerPoint))return path;
  }
  for(const step of [100,75,50,25]){
    const path=detour(p,q,g,step,true,true,true);
    if(path&&proximity(path,g)===undefined)return path;
  }
  return null;
}



// Try a normal approach at a real contact, avoiding the wall-skimming
// segments of the initial suggestion. Keep the penetration as a conflict.
function perpendicular(branch:Branch,g:Geometry):Branch|null{
  const p=branch.points[0]!,q=branch.points.at(-1)!;
  for(const hit of branch.crossings.slice(0,4)){
    const i=branch.points.findIndex((v,j)=>{
      if(!j)return false;
      const a=branch.points[j-1]!;
      return Math.abs(distance(a,hit)+distance(hit,v)-distance(a,v))<1e-8;
    });
    if(i<1)continue;
    const a=branch.points[i-1]!,b=branch.points[i]!;
    const dx=Math.sign(b.x-a.x),dy=Math.sign(b.y-a.y);
    // The 10 mm probe distance defines a search segment only.
    const offset=(mm:number)=>({x:hit.x+dx*mm/g.mmPerPoint,y:hit.y+dy*mm/g.mmPerPoint});
    const start=offset(-10),end=offset(10);
    const bridge=[start,end];
    const touched=g.walls.filter(w=>inspect(bridge,[w])?.length!==0);
    if(touched.length!==1)continue;
    const [u,v]=touched[0]!;
    if(Math.abs((v.x-u.x)*dx+(v.y-u.y)*dy)>1e-7)continue;
    const other={...g,walls:g.walls.filter(w=>w!==touched[0])};
    if(proximity(bridge,other)!==undefined)continue;
    const left=clearPath(p,start,g);
    if(!left)continue;
    const right=clearPath(end,q,g);
    if(!right)continue;
    const points=[...left,...right];
    const crossings=inspect(points,g.walls);
    if(crossings?.length===1&&distance(crossings[0]!,hit)<1e-7)
      return {from:branch.from,to:branch.to,points,crossings,alternative:'Perpendicular entry · opening approval required'};
  }
  return null;
}

// Rebuild from the original route and its suggested contact, never from
// submitted coordinates. Neither pass includes decisions, so no recursion.
export function openingRoute(g:Geometry,trade:string,key:string):{branch:Branch;wall:string;xMm:number;yMm:number}|null{
  if(trade!=='E'&&trade!=='FP')return null;
  const match=(b:Branch)=>entryKey(trade,b.from,b.to)===key;
  const base=proposeRoutes(g,trade).branches.find(match);
  const contact=base?.crossings[0];
  if(!contact||!base||!g.marks.some(m=>m.handle===base.to&&m.trade===trade&&m.mode==='concept'&&/^REFUSE$/i.test(m.source.trim())))return null;
  const preview={[key]:contactPoint(contact,g)};
  const branch=proposeRoutes(g,trade,{},preview).branches.find(match);
  if(!branch?.alternative||branch.crossings.length!==1)return null;
  const hit=branch.crossings[0]!;
  const index=g.walls.findIndex(w=>inspect(branch.points,[w])?.length===1);
  const wall=g.wallHandles?.[index];
  if(!wall)return null;
  return {branch,wall,...contactPoint(hit,g)};
}

export function contactPoint(p:XY,g:Geometry){
  return {xMm:Number((p.x*g.mmPerPoint).toFixed(4)),yMm:Number((-p.y*g.mmPerPoint).toFixed(4))};
}
