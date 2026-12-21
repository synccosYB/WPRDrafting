import type {Geometry,XY} from './trade-drawing.ts';

type Terminal=Geometry['marks'][number];
type Branch={from:string;to:string;points:XY[];crossings:XY[]};
const systems:Record<string,{name:string;codes:string[];supply:string;root?:string}>={
  P:{name:'Cold water',codes:['SK','WC','TB','SH'],supply:'water service'},
  M:{name:'Supply air',codes:['SA'],root:'AH',supply:'air handler'},
  E:{name:'Lighting',codes:['LT'],root:'PN',supply:'panel'},
  FP:{name:'Sprinkler branch',codes:['SP'],supply:'fire riser'}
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
  return best;
}

// Minimum rectilinear span sketch. An unrooted tree shows adjacency only.
export function proposeRoutes(g:Geometry,trade:string){
  const system=systems[trade]!;
  const marks=g.marks.filter(m=>m.trade===trade);
  const targets=marks.filter(m=>system.codes.includes(m.code)).sort((a,b)=>a.handle.localeCompare(b.handle));
  const roots=marks.filter(m=>m.mode==='block'&&m.code===system.root);
  const branches:Branch[]=[];
  const holds=[roots.length?'Verify '+system.supply+' assignments.':'Missing '+system.supply+'. Branches are unconnected to a source.'];
  const skipped=marks.filter(m=>!targets.includes(m)&&!roots.includes(m)).map(m=>m.handle);
  if(targets.length>250||targets.length*g.walls.length>3000000){
    holds.push('Too many candidates for interactive routing. Split the layout.');
  }else{
    const remaining=new Set(targets);
    const tree=roots.slice();
    if(!tree.length&&targets.length&&trade!=='E'){
      tree.push(targets[0]!);
      remaining.delete(targets[0]!);
    }
    while(remaining.size&&tree.length){
      let edge:{a:Terminal;b:Terminal;length:number}|undefined;
      for(const a of tree)for(const b of remaining){
        const length=distance(a.point,b.point);
        if(!edge||length<edge.length)edge={a,b,length};
      }
      if(!edge)break;
      remaining.delete(edge.b);
      const branch=connect(edge.a,edge.b,g);
      if(!branch)continue;
      branches.push(branch);
      if(trade!=='E')tree.push(edge.b);
    }
  }
  const used=new Set(branches.flatMap(b=>[b.from,b.to]));
  const omitted=targets.filter(m=>!used.has(m.handle)).map(m=>m.handle);
  const conflicts=branches.reduce((n,b)=>n+b.crossings.length,0);
  if(conflicts)holds.push(conflicts+' wall contacts require review.');
  if(omitted.length)holds.push(omitted.length+' unrouted terminals.');
  return {name:system.name,branches,holds,skipped,omitted,conflicts,approved:false as const};
}
