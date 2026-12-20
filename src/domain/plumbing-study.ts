// Concept geometry only. All coordinates are in the shared calibrated grid, in mm.
export type PlumbingStudy = {version:number; source:string; controls:string; detection?:{sha:string;original:string;placed:number;flags:Record<string,string>;unmatched:string[]}};
export function proposePlumbing(text:string) {
  const floors=new Map<string,number>(), stacks=new Map<string,{x:number;y:number}>();
  const ids=new Set<string>();
  const lines=text.trim().split(/\r?\n/).map(s=>s.trim().split(/\s+/));
  const num=(v?:string)=>{const n=Number(v);if(!Number.isFinite(n)||Math.abs(n)>1e6)throw Error('Check millimetre coordinates.');return n};
  const [key,grade,depth,supply,vent]=lines.shift()??[];
  if(key!=='Basis'||num(grade)<=0||num(grade)>10||num(depth)<=0||num(vent)<=0)throw Error('Enter Basis, fall %, drain depth, supply and vent heights in mm.');
  const fall=num(grade),below=num(depth),water=num(supply),air=num(vent);
  for(const [type,id,x,y,...extra] of lines){
    if(!id||!/^[A-Za-z0-9_-]{1,50}$/.test(id)||ids.has(id))throw Error('Use a unique ID on each row.');
    ids.add(id);
    if(type==='Floor'&&!y)floors.set(id,num(x));
    else if(type==='Stack'&&!extra.length)stacks.set(id,{x:num(x),y:num(y)});
    else if(type==='Floor'||type==='Stack')throw Error('Check floor and stack rows.');
  }
  const routes=lines.filter(([t])=>t!=='Floor'&&t!=='Stack').map(row=>{
    const [type,id,level,handle,x,y,stack]=row;
    if(!type||!id||!level||!handle||!stack||row.length!==7||!['WC','Lav','Tub','Shower','Sink','Washer','DW'].includes(type))throw Error('Check fixture row: type ID floor CAD-handle X Y stack.');
    const end=stacks.get(stack),z=floors.get(level);
    if(!end||z===undefined)throw Error('Unknown stack or floor.');
    const start={x:num(x),y:num(y)};
    const run=Math.abs(start.x-end.x)+Math.abs(start.y-end.y);
    if(run===0)throw Error('Branch needs a nonzero run.');
    const bend={x:end.x,y:start.y};
    const path=[start,...(end.x!==start.x&&end.y!==start.y?[bend]:[]),end];
    const drop=run*fall/100;
    const systems=type==='WC'?['Waste','Vent','Cold']:type==='DW'?['Waste','Hot']:['Waste','Vent','Cold','Hot'];
    return {id,type,level,handle,stack,path,run,drop,systems,from:z-below,to:z-below-drop,water:z+water,vent:z+air};
  });
  if(!routes.length||routes.length>500)throw Error('Use 1 to 500 proposed fixtures.');
  return {fall,below,water,air,stacks,floors,routes};
}

type XY={x:number;y:number};
type Hit={handle:string;kind:string;point:XY;level:string;reason:string};
const distance=(a:XY,b:XY)=>Math.hypot(a.x-b.x,a.y-b.y);
export function locateFixtures(previous:PlumbingStudy,hits:Hit[],sha:string):PlumbingStudy{
  const original=previous.detection?.original??previous.controls;
  const flags:Record<string,string>={};
  const used=new Set<string>();
  const key=(h:Hit)=>h.handle+' '+h.kind;
  let placed=0;
  const controls=original.trim().split(/\r?\n/).map(line=>{
    const fields=line.trim().split(/\s+/);
    if(fields.length!==7)return line;
    const [kind,id,level,handle,x,y]=fields;
    if(!id)return line;
    const manual={x:Number(x),y:Number(y)};
    const group=hits.filter(h=>h.handle===handle&&h.kind===kind&&h.level===level);
    const best=group[0];
    if(!best||used.has(key(best))||distance(manual,best.point)>1500){
      flags[id]='Manual allowance retained. Missing, duplicated or distant CAD match.';
      return line;
    }
    used.add(key(best));
    const spread=Math.max(...group.map(h=>distance(h.point,best.point)));
    const shift=distance(manual,best.point);
    flags[id]=best.reason+' '+(spread>2?'Ambiguous centers '+spread.toFixed(2)+' mm apart. ':'')+
      'Shift from prior pick '+shift.toFixed(2)+' mm. '+(shift>2?'Over 2 mm. ':'')+'Independent outlet check pending.';
    fields[4]=best.point.x.toFixed(3);fields[5]=best.point.y.toFixed(3);
    placed++;
    return fields.join(' ');
  }).join('\n');
  proposePlumbing(controls);
  return {version:previous.version+1,source:previous.source,controls,detection:{original,placed,sha,flags,
    unmatched:[...new Set(hits.map(key))].filter(k=>!used.has(k))}};
}

type Route=ReturnType<typeof proposePlumbing>['routes'][number];
type Run={id:string;system:string;path:XY[];z:number;grade:number;issues:string[]};
// Screening distances are provisional. No solid envelope or code clearance is inferred.
export function coordinateBranches(routes:Route[]){
  const runs:Run[]=[];
  const clamp=(v:number,a:number,b:number)=>Math.max(Math.min(a,b),Math.min(Math.max(a,b),v));
  function conflict(a:Run,b:Run){
    let da=0;
    for(let i=1;i<a.path.length;i++){
      const s=a.path[i-1]!,t=a.path[i]!;
      let db=0;
      for(let j=1;j<b.path.length;j++){
        const u=b.path[j-1]!,v=b.path[j]!;
        for(const p of [s,t,u,v]){
          const q={x:clamp(p.x,s.x,t.x),y:clamp(p.y,s.y,t.y)};
          const r={x:clamp(q.x,u.x,v.x),y:clamp(q.y,u.y,v.y)};
          const w={x:clamp(r.x,s.x,t.x),y:clamp(r.y,s.y,t.y)};
          const dz=a.z-a.grade*(da+distance(s,w))-b.z+b.grade*(db+distance(u,r));
          if(distance(w,r)<100&&Math.abs(dz)<100)return true;
        }
        db+=distance(u,v);
      }
      da+=distance(s,t);
    }
    return false;
  }
  for(const r of routes)for(const system of r.systems){
    const start=r.path[0]!,base=r.path.at(-1)!;
    const offset=system==='Hot'?150:system==='Cold'?-150:system==='Vent'?300:0;
    const end={x:base.x+offset,y:base.y};
    const z=system==='Waste'?r.from:system==='Vent'?r.vent:r.water+(system==='Hot'?(Math.abs(r.water+150-r.vent)<100?-150:150):0);
    const grade=system==='Waste'?r.drop/r.run:0;
    const bends=[[{x:end.x,y:start.y}],[{x:start.x,y:end.y}]];
    for(const fraction of [.25,.5,.75]){
      const x=start.x+(end.x-start.x)*fraction,y=start.y+(end.y-start.y)*fraction;
      if(Math.abs(end.x-start.x)>600)bends.push([{x,y:start.y},{x,y:end.y}]);
      if(Math.abs(end.y-start.y)>600)bends.push([{x:start.x,y},{x:end.x,y}]);
    }
    const options=bends.map(points=>{
      const path=[start,...points,end].filter((p,i,a)=>!i||distance(p,a[i-1]!)>0);
      const run:Run={id:r.id,system,path,z,grade,issues:[]};
      return {run,hits:runs.filter(other=>conflict(run,other))};
    });
    const {run,hits}=options.sort((a,b)=>a.hits.length-b.hits.length)[0]!;
    for(const hit of hits){
      hit.issues.push(run.id+' '+system);
      run.issues.push(hit.id+' '+hit.system);
    }
    runs.push(run);
  }
  return runs;
}
