import {copperReview} from './fabrication.ts';
import type {Geometry,XY} from './trade-drawing.ts';
import type {proposeRoutes} from './trade-routing.ts';
type Network=ReturnType<typeof proposeRoutes>;
type Path=Network['branches'][number];
const same=(a:XY,b:XY)=>a.x===b.x&&a.y===b.y;
function clean(points:XY[]){
  const out:XY[]=[];
  for(const c of points){
    const a=out.at(-2),b=out.at(-1);
    if(b&&same(b,c))continue;
    if(a&&b&&((a.x===b.x&&b.x===c.x)||(a.y===b.y&&b.y===c.y))){
      if((b.x-a.x)*(c.x-b.x)+(b.y-a.y)*(c.y-b.y)<=0)return null;
      out.pop();
    }
    out.push(c);
  }
  return out;
}

export function kitchenBranches(network:Network,g:Geometry,clear:(points:XY[])=>boolean):void{
  if(network.branches.length>128||g.walls.length>5000||!(g.mmPerPoint>0))return;
  let budget=256;
  const review=(branches:Path[])=>copperReview({...network,branches},g.mmPerPoint,g.marks);
  const crossings=(f:ReturnType<typeof review>)=>new Set(f.topology.crossings.map(c=>c.point.x+','+c.point.y));
  let current=review(network.branches);
  const todo=current.kitchenSleeves.filter(k=>!k.candidate);
  for(const item of todo){
    const h=item.fixture;
    const incident=network.branches.filter(b=>b.from===h||b.to===h);
    if(budget<=0)break;
    if(!incident.length||incident.length>3||incident.some(b=>b.approvedOpening||b.interiorHold||b.points.length<2||b.crossings.length||b.nearWallMm!==undefined))continue;
    const oriented=incident.map(b=>b.from===h?b.points:[...b.points].reverse());
    const origin=oriented[0]![0]!;
    const previous=crossings(current);
    function attempt(paths:XY[][]){
      if(--budget<0)return false;
      const changes=new Map<Path,Path>();
      for(const [i,raw] of paths.entries()){
        const b=incident[i]!,points=clean(raw);
        if(!points||points.length<2||!same(points[0]!,origin)||!same(points.at(-1)!,oriented[i]!.at(-1)!)||
           points.some((p,j)=>j>0&&p.x!==points[j-1]!.x&&p.y!==points[j-1]!.y)||!clear(points))return false;
        changes.set(b,{...b,points:b.from===h?points:points.reverse(),alternative:'Kitchen tee review'});
      }
      const next=network.branches.map(b=>changes.get(b)??b);
      const check=review(next);
      if(check.topology.loops>current.topology.loops||[...crossings(check)].some(k=>!previous.has(k))||!check.kitchenSleeves.find(k=>k.fixture===h)?.candidate||
         current.kitchenSleeves.some(k=>k.candidate&&!check.kitchenSleeves.find(j=>j.fixture===k.fixture)?.candidate)||
         check.fittings.some(f=>f.kind==='Review intersection')||
         check.pipes.filter(p=>p.shortReview).length>current.pipes.filter(p=>p.shortReview).length)return false;
      network.branches=next;current=check;return true;
    }
    // A terminal can branch off a neighbouring run before reaching the next fixture.
    if(incident.length===1){
      const b=incident[0]!,other=b.from===h?b.to:b.from;
      const line=[...oriented[0]!].reverse();
      for(const link of network.branches){
        if(link===b||!(link.from===other||link.to===other))continue;
        const [a,z]=link.from===other?link.points:[...link.points].reverse();
        if(!a||!z||!same(a,line[0]!))continue;
        const join={x:(a.x+z.x)/2,y:(a.y+z.y)/2},end=line[1]!;
        const elbow=a.x===z.x?{x:end.x,y:join.y}:{x:join.x,y:end.y};
        if(attempt([[a,join,elbow,...line.slice(1)].reverse()])||
           (line.length>2&&attempt([[a,join,elbow,...line.slice(2)].reverse()])))break;
      }
      continue;
    }
    // Trial offsets only. The two opposite wings form the run, the fixture stem the branch.
    search:for(const mm of [100,150,75,200,50,300]){
      for(const axis of ['x','y'] as const)for(const sign of [1,-1]){
        const side=axis==='x'?'y':'x',step=mm/g.mmPerPoint;
        const tee={...origin,[axis]:origin[axis]+sign*step};
        for(const fraction of [1,0.5])for(let mask=1;mask<(1<<incident.length)-1;mask++){
          const paths=oriented.map((line,i)=>{
            const dir=mask&(1<<i)?1:-1;
            const end=line[1]!;
            const joint={...tee,[side]:end[side]};
            if((end[side]-tee[side])*dir>0)return [origin,tee,joint,...line.slice(1)];
            const wing={...tee,[side]:tee[side]+dir*step};
            const turn={...wing,[axis]:origin[axis]+fraction*(end[axis]-origin[axis])};
            if(fraction!==1&&end[side]===origin[side]){
              return [origin,tee,wing,turn,{...origin,[axis]:turn[axis]},...line.slice(1)];
            }
            const after=line[2];
            if(fraction===1&&after&&after[axis]===turn[axis]&&(after[side]-turn[side])*dir>0)return [origin,tee,wing,turn,...line.slice(2)];
            return [origin,tee,wing,turn,...line.slice(1)];
          });
          if(attempt(paths))break search;
        }
      }
    }
  }

  // Reuse an existing path up to a shared run. Never join at a bare crossing.
  let trials=64;
  while(current.topology.loops&&trials>0){
    const before=crossings(current);
    const safe=network.branches.filter(b=>!b.approvedOpening&&!b.crossings.length&&b.nearWallMm===undefined&&!b.interiorHold);
    let improved=false;
    search:for(const b of safe)for(const donor of safe){
      if(b===donor)continue;
      const start=[b.from,b.to].find(h=>h===donor.from||h===donor.to);
      if(!start)continue;
      const path=b.from===start?b.points:[...b.points].reverse();
      const source=donor.from===start?donor.points:[...donor.points].reverse();
      if(!same(path[0]!,source[0]!))continue;
      const shared=current.pipes.filter(p=>p.refs.includes(b.from+'-'+b.to)&&p.refs.includes(donor.from+'-'+donor.to));
      for(let i=path.length-2;i>0;i--){
        const join=path[i]!;
        if(!shared.some(p=>same(p.a,join)||same(p.b,join)))continue;
        for(let j=1;j<source.length;j++){
          const a=source[j-1]!,z=source[j]!;
          if((join.x-a.x)*(join.x-z.x)>0||(join.y-a.y)*(join.y-z.y)>0)continue;
          const points=clean([...source.slice(0,j),...path.slice(i)]);
          if(!points||(points.length===path.length&&points.every((p,k)=>same(p,path[k]!)))||!clear(points))continue;
          if(--trials<0)break search;
          const next=network.branches.map(p=>p===b?{...b,points:b.from===start?points:points.reverse(),alternative:'Shared copper run'}:p);
          const check=review(next);
          if(check.topology.loops>=current.topology.loops||[...crossings(check)].some(k=>!before.has(k))||
             check.fittings.some(f=>f.kind==='Review intersection')||
             check.pipes.filter(p=>p.shortReview).length>current.pipes.filter(p=>p.shortReview).length||
             current.kitchenSleeves.some(k=>k.candidate&&!check.kitchenSleeves.some(t=>t.fixture===k.fixture&&t.candidate)))continue;
          network.branches=next;
          current=check;
          improved=true;
          break search;
        }
      }
    }
    if(!improved)break;
  }
}
