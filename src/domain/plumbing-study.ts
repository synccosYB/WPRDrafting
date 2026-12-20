// Concept geometry only. All coordinates are in the shared calibrated grid, in mm.
export type PlumbingStudy = {version:number; source:string; controls:string; detection?:{dimensions?:{layout:string;handle:string;label:string;native:number;delta:number;step:number;explained:boolean}[];checks?:Record<string,{method:string;error:number|null;review:boolean}>;sha:string;original:string;placed:number;flags:Record<string,string>;unmatched:string[]}};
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

export function verifyStudy(previous:PlumbingStudy,hits:(Hit&{check:XY|null;method:string})[],sha:string):PlumbingStudy{
  const d=previous.detection;
  if(!d||d.sha!==sha)throw Error('Source changed.');
  const checks:NonNullable<typeof d.checks>={};
  for(const r of proposePlumbing(previous.controls).routes){
    const matches=hits.filter(h=>h.level===r.level&&h.kind===r.type&&h.handle===r.handle);
    const h=matches[0],point=r.path[0]!;
    const ambiguous=matches.some(a=>!a.check||!h?.check||distance(a.check,h.check)>2);
    const error=!h?.check||ambiguous?null:Math.max(...matches.map(a=>distance(a.check!,point)));
    checks[r.id]={error,method:h?.method??'Missing source block',review:error===null||error>2||h?.method.startsWith('Dryer')===true};
  }
  return {...previous,version:previous.version+1,detection:{...d,checks}};
}

type Section={a:XY;b:XY;za:number;zb:number;ids:string[];group:string;system:string;level:string};
const same=(a:XY,b:XY)=>a.x===b.x&&a.y===b.y;
function near(a:Section,b:Section){
  const gap=(p:number,q:number,r:number,s:number)=>Math.max(0,Math.min(p,q)-Math.max(r,s),Math.min(r,s)-Math.max(p,q));
  if(Math.hypot(gap(a.a.x,a.b.x,b.a.x,b.b.x),gap(a.a.y,a.b.y,b.a.y,b.b.y))>=100||
    gap(a.za,a.zb,b.za,b.zb)>=100)return false;
  if(a.group===b.group){
    for(const [p,z] of [[a.a,a.za],[a.b,a.zb]] as const)
      for(const [q,w] of [[b.a,b.za],[b.b,b.zb]] as const)
        if(same(p,q)&&Math.abs(z-w)<1e-6){
          const x=same(p,a.a)?a.b:a.a,y=same(q,b.a)?b.b:b.a;
          return (x.x-p.x)*(y.x-p.x)+(x.y-p.y)*(y.y-p.y)>0;
        }
  }
  return true;
}
// Split common portions at each takeoff, then retain one edge per physical run.
export function sharedNetwork(routes:Route[]){
  const groups=new Map<string,Route[]>();
  for(const r of routes)for(const system of r.systems){
    const key=[r.level,r.stack,system].join('/');
    const list=groups.get(key)??[];
    list.push(r);groups.set(key,list);
  }
  const sections:Section[]=[],runs:Run[]=[];
  const conflicts:{a:Section;b:Section}[]=[];
  // Reserve the full vertical shaft at each proposed service center on every level.
  const shafts=new Map<string,Section>();
  for(const [group,rows] of groups){
    const first=rows[0]!,base=first.path.at(-1)!;
    for(const system of [group.split('/')[2]!]){
      const a={x:base.x+(system==='Hot'?150:system==='Cold'?-150:system==='Vent'?300:0),y:base.y};
      const key=first.stack+'/'+system;
      shafts.set(key,{a,b:a,za:-Number.MAX_VALUE,zb:Number.MAX_VALUE,ids:[first.stack],group:key,system,level:'shaft'});
    }
  }
  for(const [group,rows] of groups){
    const first=rows[0]!,system=group.split('/')[2]!,level=first.level;
    const base=first.path.at(-1)!;
    const end={x:base.x+(system==='Hot'?150:system==='Cold'?-150:system==='Vent'?300:0),y:base.y};
    const grade=system==='Waste'?first.drop/first.run:0;
    const baseZ=system==='Waste'?Math.min(...rows.map(r=>r.to)):system==='Vent'?first.vent:
      first.water+(system==='Hot'?(Math.abs(first.water+150-first.vent)<100?-150:150):0);
    const candidates=[true,false].flatMap(horizontal=>[0,150,-150,300,-300].flatMap(offset=>(offset?[0,150,-150,300,-300]:[0]).map(side=>{
      const root=horizontal?{x:end.x+side,y:end.y+offset}:{x:end.x+offset,y:end.y+side};
      const elbow=side===0?root:!horizontal?{x:end.x,y:root.y}:{x:root.x,y:end.y};
      const length=(p:XY)=>Math.abs(root.x-p.x)+Math.abs(root.y-p.y)+Math.abs(offset)+Math.abs(side);
      const stackZ=system==='Waste'?Math.min(...rows.map(r=>r.from-length(r.path[0]!)*grade)):baseZ;
      const elevation=(p:XY)=>stackZ+grade*(same(p,end)?0:same(p,elbow)?distance(elbow,end):length(p));
      const edges=new Map<string,Section>();
      const taps=rows.map(r=>horizontal?{x:r.path[0]!.x,y:root.y}:{x:root.x,y:r.path[0]!.y});
      const local:Run[]=rows.map((r,i)=>{
        const start=r.path[0]!,tap=taps[i]!;
        const shared=taps.filter(p=>distance(tap,p)+distance(p,root)<=distance(tap,root)+1e-7)
          .sort((a,b)=>distance(tap,a)-distance(tap,b));
        const path=[start,tap,...shared,root,elbow,end].filter((p,i,a)=>!i||!same(p,a[i-1]!));
        for(let j=1;j<path.length;j++){
          const a=path[j-1]!,b=path[j]!,key=JSON.stringify([a,b]);
          const edge=edges.get(key)??{a,b,za:elevation(a),zb:elevation(b),ids:[] as string[],group,system,level};
          edge.ids.push(r.id);edges.set(key,edge);
        }
        return {id:r.id,system,path,z:elevation(start),grade,issues:[]};
      });
      const parts=[...edges.values()],hits:{a:Section;b:Section}[]=[];
      for(let i=0;i<parts.length;i++){
        const a=parts[i]!;
        for(const b of shafts.values()){
          if(b.group===first.stack+'/'+system&&same(a.b,end))continue;
          if(near(a,b))hits.push({a,b});
        }
        for(const b of sections)if(near(a,b))hits.push({a,b});
        for(let j=0;j<i;j++)if(near(a,parts[j]!))hits.push({a,b:parts[j]!});
      }
      const short=parts.filter(e=>distance(e.a,e.b)<100);
      const score=hits.length*10000000+short.length*100000+parts.reduce((n,e)=>n+distance(e.a,e.b),0);
      return {parts,hits,local,score,short};
    })));
    const chosen=candidates.sort((a,b)=>a.score-b.score)[0]!;
    sections.push(...chosen.parts);runs.push(...chosen.local);conflicts.push(...chosen.hits);
    for(const r of chosen.local){
      if(r.path.length<2||chosen.short.some(e=>e.ids.includes(r.id)))r.issues.push('Check short fitting space');
    }
  }
  for(const {a,b} of conflicts)for(const [u,v] of [[a,b],[b,a]] as const)
    for(const r of runs)if(r.system===u.system&&u.ids.includes(r.id))r.issues.push(v.ids.join(', ')+' '+v.system);
  return {runs,sections,conflicts};
}


/** Appliance links are schematic. Never assign them the stack invert or a gravity grade. */
export function kitchenNetwork(routes:Route[],checks:NonNullable<PlumbingStudy['detection']>['checks']){
  const fixed=routes.filter(r=>r.type!=='DW');
  const links=routes.filter(r=>r.type==='DW').map(dw=>{
    const group=routes.filter(r=>r.level===dw.level&&r.handle===dw.handle);
    const sinks=group.filter(r=>r.type==='Sink');
    const sink=sinks[0],proof=sink&&checks?.[sink.id];
    const valid=sink&&sinks.length===1&&group.filter(r=>r.type==='DW').length===1&&
      /^[A-F0-9]+$/i.test(dw.handle)&&sink.stack===dw.stack&&proof?.review===false&&
      proof.error!==null&&proof.error>=0&&proof.error<=2&&checks?.[dw.id]?.method.startsWith('Lettering')&&
      distance(dw.path[0]!,sink.path[0]!)>0;
    return {id:dw.id,level:dw.level,sink:valid?sink.id:null,
      path:valid?[dw.path[0]!,sink.path[0]!]:[],span:valid?distance(dw.path[0]!,sink.path[0]!):null};
  });
  return {...sharedNetwork(fixed),links};
}
