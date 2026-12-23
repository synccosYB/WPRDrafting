import {trades} from './architecture.ts';
import type {Geometry,XY} from './trade-drawing.ts';
import type {Answers,Decision,PreviewPoints} from './trade-routing.ts';
import {contactPoint,openingRoute,atPoint,inletKey,entryKey,routeNetworks} from './trade-routing.ts';
import {gridToleranceMm} from './grid-alignment.ts';

export type Register={actorId?:string;source:string;version:number;answers:Answers;canEdit:boolean};
export type Question={key:string;trade:string;title:string;origin:XY;paths:string[];walls:string[]};
export function questions(g:Geometry){
  const result=new Map<string,Question>();
  for(const trade of trades)for(const {id,route} of routeNetworks(g,trade)){
    const prefix=id===trade?'':route.name+' · ';
    for(const b of route.branches){
      const path=b.from+' → '+b.to;
      for(const handle of b.wallEnds??[]){
        const mark=g.marks.find(m=>m.handle===handle&&m.trade===trade);
        if(!mark||mark.mode!=='block')continue;
        const key=inletKey(id,handle);
        const label=mark.code==='SH'?'shower':mark.code==='WC'?'toilet':mark.code;
        const row:Question=result.get(key)??{key,trade,title:prefix+'Where is the '+label+' inlet for '+handle+'?',origin:mark.point,paths:[],walls:[]};
        row.paths.push(path);
        result.set(key,row);
      }
      if(!b.crossings.length)continue;
      const key=entryKey(id,b.from,b.to);
      const terminal=g.marks.find(m=>m.trade===trade&&m.handle===b.to);
      const name=trade==='FP'?'sprinkler':trade==='E'?'electrical':trade;
      const walls=new Set<string>();
      for(const point of b.crossings)g.walls.forEach(([a,z],i)=>{
        if(g.wallHandles?.[i]&&gap(point,a,z)*g.mmPerPoint<0.001)walls.add(g.wallHandles[i]!);
      });
      result.set(key,{key,trade,title:prefix+'Where is the approved '+name+' entry for '+(terminal?.mode==='concept'?terminal.source+' ':'')+path+'?',origin:b.crossings[0]!,paths:[path],walls:[...walls]});
    }
  }
  return [...result.values()];
}
function gap(p:XY,a:XY,b:XY){
  const x=b.x-a.x,y=b.y-a.y;
  const t=Math.min(1,Math.max(0,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1)));
  return Math.hypot(p.x-a.x-t*x,p.y-a.y-t*y);
}
export function validateDecision(q:Question,d:Decision,g:Geometry){
  if(![d.xMm,d.yMm,d.zMm].every(Number.isFinite)||!d.reference.trim())return 'Provide finite coordinates and a source reference.';
  const p=atPoint(d,g);
  if(q.key.includes('/entry/')){
    if(!g.walls.some(([a,b],i)=>q.walls.includes(g.wallHandles?.[i]??'')&&gap(p,a,b)*g.mmPerPoint<=gridToleranceMm))
      return 'The entry must be within the 2 mm tolerance of a listed source wall.';
  }else{
    const pts=g.walls.flat().concat(g.marks.map(m=>m.point));
    for(const axis of ['x','y'] as const){
      const values=pts.map(v=>v[axis]);
      if(p[axis]<Math.min(...values)||p[axis]>Math.max(...values))return 'The point is outside the source drawing.';
    }
  }
  return null;
}

// Derived on demand, outside the signed prompt list and the answer register.
export function suggestPoint(q:Question,g:Geometry){
  const entry=q.key.includes('/entry/');
  const fixture=entry?undefined:g.marks.find(m=>m.trade===q.trade&&m.mode==='block'&&inletKey(q.key.split("/")[0]!,m.handle)===q.key);
  const p=entry?q.origin:fixture?.strokeCenter;
  if(!p)return null;
  const wall=entry?g.walls.findIndex(([a,b],i)=>q.walls.includes(g.wallHandles?.[i]??'')&&gap(p,a,b)*g.mmPerPoint<0.001):-1;
  if(entry&&wall<0)return null;
  const {xMm,yMm}=contactPoint(p,g);
  const basis=entry?'First route contact with wall '+g.wallHandles![wall]+'. No sleeve or penetration approval inferred.':
    'Center of the line bounds for block '+fixture!.handle+'. Confirm the inlet offset against a fixture detail.';
  if(validateDecision(q,{xMm,yMm,zMm:0,reference:basis},g))return null;
  return {xMm,yMm,basis};
}

export function previewPoints(g:Geometry,prompts:Question[],trade:string,answers:Answers){
  const points:PreviewPoints={};
  for(const q of prompts){
    if(q.trade!==trade||answers[q.key])continue;
    const point=suggestPoint(q,g);
    if(point)points[q.key]={xMm:point.xMm,yMm:point.yMm};
  }
  return points;
}

export type OpeningAction=
  |{action:'submit';wall:string;xMm:number;yMm:number;zMm:number;reference:string}
  |{action:'approve'|'reject';engineer:string;reason:string};

export function openingDecision(q:Question,g:Geometry,prior:Decision|undefined,actor:string,command:OpeningAction):Decision|string{
  const candidate=openingRoute(g,q.trade,q.key);
  if(!candidate||!q.walls.includes(candidate.wall))return 'No matching source opening. Rescan the DWG.';
  const {wall,xMm,yMm}=candidate;
  if(command.action==='submit'){
    if(prior)return 'Reopen the existing answer before submitting.';
    if(wall!==command.wall||command.xMm!==xMm||command.yMm!==yMm)return 'The proposed crossing changed. Rescan the DWG.';
    const next:Decision={xMm,yMm,zMm:command.zMm,reference:command.reference.trim(),opening:{wall,submittedBy:actor,state:'pending'}};
    return validateDecision(q,next,g)??next;
  }
  if(!prior?.opening||prior.opening.state!=='pending')return 'A pending submission is required.';
  if(prior.opening.submittedBy===actor)return 'A different drawing reviewer must record the decision.';
  if(!command.engineer.trim()||!command.reason.trim())return 'Provide the engineer and decision reference.';
  if(prior.opening.wall!==wall||prior.xMm!==xMm||prior.yMm!==yMm||validateDecision(q,prior,g))return 'The crossing changed. Reopen and resubmit.';
  return {...prior,opening:{...prior.opening,state:command.action==='approve'?'approved':'rejected',
    reviewedBy:actor,engineer:command.engineer.trim(),reason:command.reason.trim()}};
}
