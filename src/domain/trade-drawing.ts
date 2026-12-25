import {minimumAcceptancePoints} from './plan-acceptance.ts';
import {sheetAnnotations,type SheetContext,type DimensionRun} from './sheet-annotations.ts';
import {engineeringReview} from './engineering-review.ts';
import {verticalFloor,riserSymbols} from './vertical-services.ts';
import {fireAccessories,fireColors,firePlan} from './fire-design.ts';
import {serviceTrace} from './service-trace.ts';
import {electricalColors,electricalPlan} from './electrical-design.ts';
import {airColors,mechanicalPlan} from './mechanical-design.ts';
import {plumbingColors,plumbingLine,plumbingPlan} from './plumbing-design.ts';
import {systems} from './trade-routing.ts';
import type {Study} from './engineering.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import {questions} from './clarifications.ts';
import {connectionEvidence} from './building-intelligence.ts';
import {sizeMains,type SizingInput} from './main-sizing.ts';
import {demandReview} from './demand.ts';
import {domesticPlan,domesticRules,type RoomLabel} from './domestic.ts';
import {verticalPlan,type Envelope} from './vertical.ts';
import {endpointMatches,type Answers,type PreviewPoints} from './trade-routing.ts';
import {copperReview} from './fabrication.ts';
import {coordinateRoutes,coordinationStatus} from './route-coordination.ts';
import type {proposeRoutes} from './trade-routing.ts';
import {heightFor,heightLine,type ServiceHeights} from './service-heights.ts';
export type XY={x:number;y:number};
export type Geometry={
  building?:{restrictions:{start:XY;end:XY}[]};
  heights?:ServiceHeights;
  layout:string;mmPerPoint:number;wallHandles?:string[];walls:[XY,XY][];skipped:number;
  marks:{controlZone?:string;trade:string;code:string;point:XY;strokeCenter?:XY;handle:string;source:string;mode:'block'|'concept';design?:true}[];
};
import {trades} from './architecture.ts';
export {trades};
const routeColors:Record<string,string>={...plumbingColors,...airColors,...electricalColors,...fireColors};
for(const {route,service} of Object.values(riserSymbols))routeColors[route]=routeColors[service]??'#007367';
export const names:Record<string,string>={...Object.fromEntries(Object.entries(riserSymbols).map(([code,r])=>[code,r.name])),...fireAccessories,EQ:'Dedicated power connection',OA:'Outdoor intake',EA:'Exhaust termination',PTAC:'PTAC provision',REFR:'Refrigerator load review',COOK:'Cooktop service review',SS:'Sanitary stack',VS:'Vent stack',ST:'Storm leader',RD:'Roof drain',SW:'Lighting switch',FS:'Fire service',FR:'Fire riser',DW:'Dishwasher',WM:'Washing machine',HR:'Hot water return connection',WH:'Water heater',RA:'Return air',FC:'Fan coil',EF:'Exhaust fan',XF:'Transformer',WS:'Domestic water entry candidate',HY:'Wall hydrant',SG:'Steam generator',HS:'Hand shower',WC:'Toilet',SK:'Sink',TB:'Tub',SH:'Shower',DR:'Drain',DB:'Dryer box',AH:'Air handler',SA:'Supply',EX:'Exhaust',IT:'Data',PN:'Panel',RE:'Outlet',LT:'Light',SP:'Sprinkler'};
const escapeXml=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function drawTrade(g:Geometry,index:number,sheet:{number:string;sha:string;layout:string},answers:Answers={},revision=0,preview:PreviewPoints={},envelope:Envelope={},labels:RoomLabel[]=[],supply?:XY,sizing:SizingInput={sheet:'',groups:{}},coordinated?:ReturnType<typeof coordinateRoutes>,context?:SheetContext,window?:number[]){
  const trade=trades[index];
  if(!trade||sheet.layout!==g.layout||!Number.isFinite(g.mmPerPoint)||g.mmPerPoint<=0)throw Error('Invalid drawing frame');
  const marks=g.marks.filter(m=>m.trade===trade);
  if(!marks.length)return null;
  const points=[...g.walls.flat(),...marks.map(m=>m.point)];
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  const left=Math.min(...xs),top=Math.min(...ys);
  const width=Math.max(400,Math.max(...xs)-left+40),height=Math.max(...ys)-top+40;
  const sheetId=[trade,sheet.number,context?.viewport,sheet.sha.slice(0,10)].filter(Boolean).join('-');
  const header=(Object.keys(preview).length?'SIMULATION / ':'')+sheetId+' / R'+revision+'   QA ONLY - 2 mm checks pending - NO CONSTRUCTION';
  const cad=['0','SECTION','2','HEADER','9','$INSUNITS','70','4','0','ENDSEC','0','SECTION','2','ENTITIES'];
  const mm=(n:number)=>String(Number((n*g.mmPerPoint).toFixed(6)));
  const line=(a:XY,b:XY,layer:string)=>{
    cad.push('0','LINE','8',layer,'10',mm(a.x),'20',mm(-a.y),'11',mm(b.x),'21',mm(-b.y));
    return 'M'+a.x+' '+a.y+'L'+b.x+' '+b.y;
  };
  const note=(p:XY,s:string,size:number,layer:string)=>cad.push('0','TEXT','8',layer,'10',mm(p.x),'20',mm(-p.y),'40',mm(size),'1',s.replace(/[^ -~]/g,'?'));
  const warning=context?.warning?'WARNING: '+context.warning:'';
  note({x:left,y:top-35},header,8,'QA');
  if(warning)note({x:left,y:top-50},warning,8,'QA');
  note({x:left,y:top-22},sheet.sha+' / '+sheet.layout,6,'QA');
  const visible=(points:XY[])=>!window||(
 points.some(p=>p.x>=window[0]!)&&points.some(p=>p.x<=window[0]!+window[2]!)&&
 points.some(p=>p.y>=window[1]!)&&points.some(p=>p.y<=window[1]!+window[3]!));
 const base=g.walls.filter(visible).map(([a,b])=>line(a,b,'A-WALL-REF')).join('');
  const floor=coordinated??coordinateRoutes(g,answers,preview);
  const networks=floor.sheets[index]!.networks;
  const clashes=floor.summary.contacts.filter(c=>c.pair.includes(trade));
  const primary=networks[0]!.route;
  const connected=new Set(networks.flatMap(n=>n.route.branches.flatMap(b=>[b.from,b.to])));
  const routing={
    ...primary,
    name:networks.map(n=>n.route.name).join(' / '),
    branches:networks.flatMap(({id,route})=>route.branches.map(b=>({...b,service:id}))),
    skipped:primary.skipped.filter(h=>networks.every(n=>n.route.skipped.includes(h))),
    omitted:[...new Set(networks.flatMap(n=>n.route.omitted))].filter(h=>!connected.has(h)),
    missingServices:networks.flatMap(({id,route})=>route.omitted.map(h=>id+' '+h)),
    holds:networks.flatMap(({route})=>route.holds.map(h=>route.name+' · '+h)),
    conflicts:networks.reduce((sum,n)=>sum+n.route.conflicts,0),
    applied:networks.flatMap(n=>n.route.applied),
    suggested:networks.flatMap(n=>n.route.suggested)
  };
  if(marks.some(m=>m.design))routing.holds.push('Proposed layout. Verify locations, service connections and sizing before engineering approval.');
  if(marks.some(m=>m.code==='PTAC'))routing.holds.push('PTAC provisions only. Verify equipment and connections before routing.');
  if(marks.some(m=>m.code==='COOK'||m.code==='REFR'))routing.holds.push('Appliance references only. Confirm fuel, load and outlet positions before routing.');
  const annotations=routing.applied.map((key,i)=>{
    const answer=answers[key]!;
    const point={x:answer.xMm/g.mmPerPoint,y:-answer.yMm/g.mmPerPoint};
    const review=answer.opening;
    const approved=routing.branches.some(b=>b.approvedOpening&&trade+'/entry/'+b.from+'/'+b.to===key);
    const status=review?' / WALL '+review.wall+' / '+(approved?'OPENING APPROVED':review.state==='approved'?'RECHECK REQUIRED':review.state.toUpperCase()):'';
    const text='Q'+(i+1)+' '+key+' Z '+answer.zMm+' mm / review '+revision+status;
    note(point,text,5,trade+'-REVIEW');
    return '<g><title>'+escapeXml(text)+'</title><circle cx="'+point.x+'" cy="'+point.y+'" r="8" fill="none" stroke="#6b28ad" stroke-width="2"/><text x="'+(point.x+9)+'" y="'+(point.y+9)+'" font-size="6">'+escapeXml(text)+'</text></g>';
  }).join('');
  const fabrication=trade==='P'?copperReview(primary,g.mmPerPoint,marks):null;
  const vertical=fabrication?verticalPlan(fabrication,g.mmPerPoint,envelope):[];
  const domestic=fabrication?domesticPlan(fabrication,vertical,g.layout,labels,envelope.slab):null;
  const demand=fabrication&&domestic?demandReview(domestic,fabrication,marks,primary.suggested.length?{
    terminals:primary.branches.flatMap(b=>[b.points[0]!,b.points.at(-1)!]),...(supply?{point:supply}:{})
  }:undefined):null;
  const mains=demand&&domestic?sizeMains(demand,domestic,primary,marks,sizing):null;
  const mainRows=new Map(mains?.spans.map(row=>[row.id,row]));
  let teeSymbols="";
  if(mains){
    const title='FEED TRIAL / '+mains.feed.text;
    note({x:left,y:top+height-7},title,4,'P-CW-MAIN-TRIAL');
    teeSymbols+='<text x="'+left+'" y="'+(top+height-7)+'" font-size="5">'+escapeXml(title)+'</text>';
  }
  if(demand){
    if(demand.selected){
      const {point,id}=demand.selected;
      const label=id+' / TRIAL SUPPLY - UNCONNECTED';
      note(point,label,5,'P-CW-SUPPLY-TRIAL');
      cad.push('0','CIRCLE','8','P-CW-SUPPLY-TRIAL','10',mm(point.x),'20',mm(-point.y),'40',mm(9));
      teeSymbols+='<circle cx="'+point.x+'" cy="'+point.y+'" r="9" fill="none" stroke="#ae3600" stroke-width="3"><title>'+label+'</title></circle>';
    }
    const summaryPoint={x:left,y:top+height-16};
    note(summaryPoint,demand.summary,5,'P-CW-DEMAND');
    teeSymbols+='<text x="'+left+'" y="'+summaryPoint.y+'" font-size="5">'+escapeXml(demand.summary)+'</text>';
    for(const a of demand.arrows){
      const dx=a.to.x-a.from.x,dy=a.to.y-a.from.y;
      const length=Math.hypot(dx,dy);
      if(!length)continue;
      const scale=Math.min(0.22,4/length);
      const mid={x:a.from.x+dx*0.5,y:a.from.y+dy*0.5};
      const tip={x:mid.x+scale*dx,y:mid.y+scale*dy};
      const path=[-1,1].map(side=>line({x:mid.x-scale*(dx+side*dy),y:mid.y-scale*(dy-side*dx)},tip,'P-CW-FLOW-TRIAL')).join('');
      const label=a.id+' / '+a.basis+' direction trial / '+(a.combined?a.combined+' combined kitchen FU only':'FU pending')+' / HOLD';
      note(tip,label,2,'P-CW-FLOW-TRIAL');
      teeSymbols+='<path d="'+path+'" fill="none" stroke="#143a9e" stroke-width="1.2"><title>'+escapeXml(label)+'</title></path>';
    }
  }
  if(fabrication&&domestic){
    for(const [i,span] of domestic.spans.entries()){
      const p=fabrication.pipes[i]!;
      const mid={x:(p.a.x+p.b.x)/2,y:(p.a.y+p.b.y)/2};
      const main=mainRows.get(span.id);
      const spanText=main?span.label.replace('SIZE TBD',main.text):span.label;
      note(mid,spanText,2,'P-CW-FIRST-PASS');
      teeSymbols+='<circle cx="'+mid.x+'" cy="'+mid.y+'" r="1.3" fill="'+(span.nominal?'#16796d':'#64748b')+'"><title>'+escapeXml(spanText)+'</title></circle>';
    }
    for(const b of domestic.bathrooms){
      const text='BATH '+b.handle+' / '+b.nominalInches+' IN NOM / INS '+domesticRules.insulationMm+' MM / VERIFY GROUP AND FEED';
      note(b.point,text,3,'P-CW-GROUP-REVIEW');
      teeSymbols+='<g><title>'+escapeXml(text)+'</title><text x="'+b.point.x+'" y="'+b.point.y+'" font-size="5" fill="#18557b">'+b.nominalInches+' in?</text></g>';
    }
    note({x:left,y:top+height-27},fabrication.profile.service+' / '+fabrication.profile.material+' / LEVEL / QA ONLY - NO CUTS',6,'P-CW-QA');
    if(vertical.length&&Object.keys(envelope).length){
      note({x:left,y:top-12},'TRIAL ONLY / MM / '+Object.entries(envelope).map(([k,v])=>k+'='+v).join(' / '),4,'P-CW-CROSSING-REVIEW');
    }
    for(const c of vertical){
      const label=c.label;
      const dx=c.over===c.horizontal?3:0,dy=dx?0:3;
      const marker=line({x:c.point.x-dx,y:c.point.y-dy},{x:c.point.x+dx,y:c.point.y+dy},'P-CW-OVER-REVIEW');
      teeSymbols+='<g><title>'+escapeXml(label)+'</title><path d="'+marker+'" stroke="#be123c" stroke-width="2.4"/>';
      note(c.point,label,3,"P-CW-CROSSING-REVIEW");
      teeSymbols+='<circle cx="'+c.point.x+'" cy="'+c.point.y+'" r="4" fill="none" stroke="#be123c"/></g>';
    }
    const tees=new Map(fabrication.tees.map(t=>[t.fitting,t]));
    for(const f of fabrication.fittings){
      const t=tees.get(f.id);
      const label=f.id+' '+f.kind+(t?' / RUN '+t.run.join(' + ')+' / BR '+t.branch+' / FLOW TBD':'');
      note(f.point,label,3,'P-CW-FITTING-REVIEW');
      if(t)teeSymbols+='<circle cx="'+f.point.x+'" cy="'+f.point.y+'" r="3" fill="#fbbf24" stroke="#603b10"><title>'+escapeXml(label)+'</title></circle>';
    }
    for(const item of fabrication.kitchenSleeves){
      const m=marks.find(v=>v.handle===item.fixture)!;
      const label='KITCHEN '+m.handle+' / '+(item.candidate?'BRANCH TO '+item.paths[0]!.tee:'CHECK CONNECTION')+(domestic.kitchens.some(k=>k.fixture===m.handle)?' / '+domesticRules.kitchen.nominalInches+' IN NOM':'')+' / SLEEVE SET-OUT PENDING';
      note(m.point,label,3,'P-CW-SLEEVE-REVIEW');
      const size=domestic.kitchens.find(k=>k.fixture===m.handle);
      if(size)teeSymbols+='<text x="'+(m.point.x+9)+'" y="'+(m.point.y-6)+'" font-size="5" fill="#16796d">'+size.nominalInches+' in?</text>';
      teeSymbols+='<circle cx="'+m.point.x+'" cy="'+m.point.y+'" r="8" fill="none" stroke="#16796d" stroke-width="1.6"><title>'+escapeXml(label)+'</title></circle>';
    }
  }
  const checks=networks.flatMap(({id,route})=>connectionChecks(g,route).map(c=>({...c,service:id})));
  const routeTitle=routing.name+' / schematic only / '+checks.length+' path holds · '+routing.conflicts+' wall contacts';
  note({x:left,y:top-10},routeTitle,6,'QA');
  // The conflict check relied on these heights, so the sheet states them.
  const heightNote=g.heights?'SERVICE HEIGHTS / '+networks.map(n=>heightLine(n.id,heightFor(g.heights!,n.id))).join(' / '):'';
  if(heightNote)note({x:left,y:top+height-25},heightNote,5,'QA');
  // Emit shared trunks once per service in both SVG and DXF. Draw the
  // most restrictive status first so an overlapping run cannot clear it.
  const dimensions:DimensionRun[]=[];
  const lengths=new Map<string,number>();
  const spans=new Map<string,[number,number][]>();
  const diagonals=new Set<string>();
  function segment(a:XY,b:XY,id:string,layer:string){
    const emit=(p:XY,q:XY)=>{
      const lengthMm=Math.hypot(p.x-q.x,p.y-q.y)*g.mmPerPoint;
      if(!Number.isFinite(lengthMm))throw new RangeError('Check plan coordinates and scale.');
      if(lengthMm===0)return '';
      dimensions.push({a:p,b:q,service:id,lengthMm,held:/CONFLICT|HOLD|REVIEW/.test(layer)});
      lengths.set(id,(lengths.get(id)??0)+lengthMm);
      return line(p,q,layer);
    };
    const horizontal=a.y===b.y;
    if(!horizontal&&a.x!==b.x){
      const key=id+JSON.stringify([a,b].map(p=>[p.x,p.y]).sort());
      if(diagonals.has(key))return '';
      diagonals.add(key);
      return emit(a,b);
    }
    const key=id+(horizontal?' H '+a.y:' V '+a.x);
    const parts=spans.get(key)??[];
    const x=horizontal?a.x:a.y,y=horizontal?b.x:b.y;
    const lo=Math.min(x,y),hi=Math.max(x,y);
    const point=(v:number)=>horizontal?{x:v,y:a.y}:{x:a.x,y:v};
    let cursor=lo,path='';
    for(const [start,end] of parts){
      if(cursor>=hi)break;
      if(start>cursor)path+=emit(point(cursor),point(Math.min(start,hi)));
      cursor=Math.max(cursor,end);
    }
    if(cursor<hi)path+=emit(point(cursor),point(hi));
    parts.push([lo,hi]);
    spans.set(key,parts.sort((u,v)=>u[0]-v[0]));
    return path;
  }
  const severity=(b:typeof routing.branches[number])=>b.crossings.length?3:b.coordinationHold||b.nearWallMm!==undefined?2:b.approvedOpening?1:0;
  const arrows=new Set<string>();
  const wallReview:{tag:string;service:string;point:XY}[]=[];
  const routes=routing.branches.filter(b=>visible(b.points)).sort((a,b)=>severity(b)-severity(a)).map(b=>{
    const layer=b.service+(b.crossings.length?'-ROUTE-CONFLICT':b.approvedOpening?'-ROUTE-OPENING-REVIEW':b.coordinationHold||b.nearWallMm!==undefined?'-ROUTE-HOLD':'-ROUTE-QA');
    const path=b.points.slice(1).map((p,i)=>segment(b.points[i]!,p,b.service,layer)).join('');
    let arrow='';
    if(routeColors[b.service]&&path){
      const reverse=systems[b.service]?.reverse;
      const [a,z]=reverse?[b.points[1]!,b.points[0]!]:[b.points.at(-2)!,b.points.at(-1)!];
      const dx=z.x-a.x,dy=z.y-a.y,n=Math.hypot(dx,dy);
      const key=JSON.stringify([b.service,z.x,z.y,Math.sign(dx),Math.sign(dy)]);
      if(n>0&&!arrows.has(key)){
        arrows.add(key);
        const t=Math.min(.15,3/n);
        const tip={x:z.x-dx*t,y:z.y-dy*t};
        const d=[-1,1].map(sign=>line({x:tip.x-t*(dx+sign*dy*.5),y:tip.y-t*(dy-sign*dx*.5)},tip,b.service+'-DIRECTION')).join('');
        arrow='<path d="'+d+'" fill="none" stroke="'+routeColors[b.service]+'" stroke-width="1.2"/>';
      }
    }
    const flags=b.crossings.map(p=>{
      if(wallReview.some(row=>row.service===b.service&&Math.hypot(row.point.x-p.x,row.point.y-p.y)*g.mmPerPoint<=gridToleranceMm))return '';
      const tag=trade+'-W'+(wallReview.length+1);
      wallReview.push({tag,service:b.service,point:p});
      note({x:p.x+4,y:p.y-4},tag,5,trade+'-WALL-REVIEW');
      const x=line({x:p.x-3,y:p.y-3},{x:p.x+3,y:p.y+3},b.service+'-CHECK')+
        line({x:p.x-3,y:p.y+3},{x:p.x+3,y:p.y-3},b.service+'-CHECK');
      return '<path d="'+x+'" stroke="#bc1635" stroke-width="1.6"/><text x="'+(p.x+4)+'" y="'+(p.y-4)+'" font-size="5" fill="#bc1635">'+tag+'</text>';
    }).join('');
    return '<g><title>'+escapeXml(b.service+' '+b.from+' to '+b.to)+'</title><path fill="none" stroke="'+(b.crossings.length?'#bc1635':b.nearWallMm!==undefined?'#962eba':routeColors[b.service]??'#007367')+'" stroke-width="1.7" stroke-dasharray="6 3" d="'+path+'"/>'+arrow+flags+'</g>';
  }).join('');
  const tags=new Map<string,string>();
  const devices=[...marks].sort((a,b)=>a.handle.localeCompare(b.handle)).map((m,i)=>{
    if(tags.has(m.handle))throw new RangeError('Duplicate device identifier. Review '+m.handle);
    const tag=m.code+'-'+String(i+1).padStart(3,'0');
    tags.set(m.handle,tag);
    return {tag,handle:m.handle,description:names[m.code]??m.code,mode:m.mode,
      x:m.point.x*g.mmPerPoint,y:-m.point.y*g.mmPerPoint};
  });
  const symbols=marks.filter(m=>visible([m.point])).map(m=>{
    const tag=tags.get(m.handle)!;
    const {x,y}=m.point,layer=trade+'-'+m.mode.toUpperCase()+'-'+m.code;
    const pen=m.mode==='block'?'#005aac':'#a53b00';
    const ring=['LT','SP','SH','DR','WC','RE'].includes(m.code);
    const n=ring?24:4;
    const vertices=Array.from({length:n},(_,i)=>{
      const angle=2*Math.PI*i/n+(ring?0:Math.PI/4);
      const r=ring?6:8;
      return {x:x+r*Math.cos(angle),y:y+r*Math.sin(angle)};
    });
    let d=vertices.map((p,i)=>line(p,vertices[(i+1)%n]!,layer)).join('');
    if(['LT','SA','EX'].includes(m.code)){
      d+=line({x:x-4,y:y-4},{x:x+4,y:y+4},layer)+line({x:x-4,y:y+4},{x:x+4,y:y-4},layer);
    }else{
      d+=line({x:x-4,y},{x:x+4,y},layer);
      if(m.code==='SP')d+=line({x,y:y-4},{x,y:y+4},layer);
    }
    note({x:x+7,y:y-4},tag,6,layer);
    cad.push('999',m.handle.replace(/[^a-zA-Z0-9]/g,''));
    return '<g fill="'+pen+'"><title>'+escapeXml([names[m.code],m.mode,m.handle,m.source].join(' / '))+'</title><path d="'+d+'" fill="white" stroke="'+pen+'" stroke-width="1.3"/><text x="'+(x+7)+'" y="'+(y-4)+'" font-size="6" font-weight="bold">'+escapeXml(tag)+'</text></g>';
  }).join('');
  const markers=clashes.map(({point:p,key,paths})=>{
    const layer=trade+'-COORDINATION-HOLD';
    const vertices=[{x:p.x-7,y:p.y},{x:p.x,y:p.y-7},{x:p.x+7,y:p.y},{x:p.x,y:p.y+7}];
    const d=vertices.map((v,i)=>line(v,vertices[(i+1)%4]!,layer)).join('');
    note({x:p.x+8,y:p.y+8},key,7,layer);
    return '<g><title>'+escapeXml(paths.join(' / '))+'</title><path d="'+d+'" stroke="#b24200" stroke-width="2" fill="none"/><text x="'+(p.x+8)+'" y="'+(p.y+8)+'" font-size="7" fill="#94341d">'+key+'</text></g>';
  }).join('');

  const legend=[...new Set(marks.map(m=>m.code+' '+names[m.code]))].join('   /   ');
  const extent=routing.branches.flatMap(b=>b.points);
  let x0=left-20,y0=top-55,x1=x0+width,y1=y0+height+55;
  for(const p of extent){
    x0=Math.min(x0,p.x-20);x1=Math.max(x1,p.x+36);
    y0=Math.min(y0,p.y-20);y1=Math.max(y1,p.y+20);
  }
  for(const m of marks)x1=Math.max(x1,m.point.x+16+tags.get(m.handle)!.length*5);
  const details=sheetAnnotations(trade,dimensions,context?.rooms??[],g.mmPerPoint,
    [...marks.map(m=>m.point),...clashes.map(c=>c.point),...wallReview.map(w=>w.point)],
    {x:x0,y:y0+48,w:x1-x0,h:y1-y0-48},{line,note,escape:escapeXml});
  const dimensionRows=details.dimensionRows;
  const cadTitle=trade+'-SHEET';
  note({x:x1+20,y:top-30},sheetId+' / '+(context?.title??sheet.layout)+' / R'+revision,8,cadTitle);
  note({x:x1+20,y:top-16},'LOCAL XY AND PLAN LENGTHS IN MM / NOT CUT LENGTHS / REVIEW ONLY',5,cadTitle);
  for(const [i,r] of dimensionRows.entries()){
    note({x:x1+20+Math.floor(i/60)*420,y:top+(i%60)*10},
      r.tag+' '+r.service+' '+r.start+' TO '+r.end+' / '+r.length.toFixed(2)+' mm'+(r.held?' HOLD':''),5,trade+'-DIM-INDEX');
  }
  cad.push('0','ENDSEC','0','EOF');
  const frame=[x0,y0,x1-x0,y1-y0] as const;
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+frame.join(' ')+'" font-family="sans-serif"><rect x="'+x0+'" y="'+y0+'" width="'+frame[2]+'" height="'+frame[3]+'" fill="white"/><text x="'+left+'" y="'+(top-36)+'" font-size="9">'+escapeXml(header)+'</text>'+(warning?'<text x="'+left+'" y="'+(top-47)+'" font-size="8" font-weight="700" fill="#b3261e">'+escapeXml(warning)+'</text>':'')+'<text x="'+left+'" y="'+(top-22)+'" font-size="6">'+escapeXml(sheet.sha.slice(0,12)+' / Blue = block origin. Orange = concept. '+legend)+'</text><path fill="none" stroke="#8999aa" stroke-width=".7" d="'+base+'"/>'+routes+'<text x="'+left+'" y="'+(top-10)+'" font-size="6">'+escapeXml(routeTitle)+'</text>'+(heightNote?'<text x="'+left+'" y="'+(top+height-25)+'" font-size="5">'+escapeXml(heightNote)+'</text>':'')+symbols+teeSymbols+annotations+markers+details.svg+'</svg>';
  return {sheetId,dimensionRows,devices,wallReview:wallReview.map(r=>({tag:r.tag,service:r.service,x:r.point.x*g.mmPerPoint,y:-r.point.y*g.mmPerPoint})),networks,lengths,checks,...(fabrication?{vertical,domestic,demand,mains,frame}:{}),fabrication,routing,svg,dxf:cad.join('\n')+'\n',marks,legend,trade};
}

// Every hold references the selected drawing's handles and local sheet frame.
// A wall-line contact is not permission to cut a sleeve.
function connectionChecks(g:Geometry,r:ReturnType<typeof proposeRoutes>){
  function locate(p:XY){
    let best=Infinity,wall:string|null=null;
    g.walls.forEach(([a,b],i)=>{
      const x=b.x-a.x,y=b.y-a.y;
      const t=Math.max(0,Math.min(1,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1)));
      const d=Math.hypot(p.x-a.x-t*x,p.y-a.y-t*y);
      if(d<best){best=d;wall=g.wallHandles?.[i]??null;}
    });
    return {xMm:p.x*g.mmPerPoint,yMm:-p.y*g.mmPerPoint,wall,gapMm:Number.isFinite(best)?best*g.mmPerPoint:null};
  }
  return r.branches.filter(b=>b.crossings.length||b.nearWallMm!==undefined).map(b=>{
    const ends=(b.wallEnds??[]).map(handle=>({handle,...locate(handle===b.from?b.points[0]!:b.points.at(-1)!)}));
    const contacts=b.crossings.map(locate);
    return {from:b.from,to:b.to,ends,contacts,interiorHold:!!b.interiorHold,approved:false as const,
      need:contacts.length?'Confirm an opening or coordinated elevation and service clearance.':
      ends.length?'Verify the fixture inlet, wall face and approach.':'Verify the route clearance.'};
  });
}

type Floor=ReturnType<typeof import('./dwg-building.ts').assemble>['levels'][number];
export function drawable(g:Floor['source']['geometry']):g is NonNullable<Floor['source']['geometry']>&Geometry{
  if(!g||!('layout' in g)||typeof g.layout!=='string'||!('skipped' in g)||typeof g.skipped!=='number')return false;
  const valid=(p:XY)=>Number.isFinite(p.x)&&Number.isFinite(p.y);
  return !!g.marks&&g.marks.every(m=>('source' in m)&&typeof m.source==='string'&&
    (m.mode==='block'||m.mode==='concept')&&valid(m.point))&&g.walls.length>0&&g.walls.every(w=>w.every(valid));
}

// Only the current scanned view and saved answers enter this batch. Local
// simulations and proposed equipment choices stay in the interactive editor.
export function draftBlockers(level:Floor){
  const g=level.source.geometry;
  const reasons:string[]=[];
  if(!g?.title)reasons.push('Link a single floor or identify the correct DWG viewport in Plans.');
  if(!drawable(g))reasons.push('Check the visible DWG wall layers and scale.');
  if(!level.scaled){
    reasons.push('This floor has fewer than three printed dimensions, so its scale cannot be checked.');
  }else if(!level.floorTransform)reasons.push('Confirm the floor grid and scale in floor setup.');
  return reasons;
}
/** Printed dimensions that break the 2 mm rule or cannot be read. They never stop a floor, so every drawing has to say so. */
export type DimensionWarning={text:string;details:string[]};
export function dimensionWarning(level:Floor):DimensionWarning|undefined{
  const {failed,unknown}=level.review;
  const count=(rows:typeof failed)=>new Set(rows.map(c=>c.handle)).size;
  const over=count(failed),unread=count(unknown),total=count(level.source.geometry?.building?.checks??[]);
  if(!over&&!unread)return;
  const dimensions=' of '+total+' printed dimensions ';
  const text=[over&&over+dimensions+(over===1?'is':'are')+' over the '+gridToleranceMm+' mm rule.',
    unread&&unread+dimensions+'cannot be read.'].filter(Boolean).join(' ')+' Check with the architect.';
  const details=[...new Set([...failed,...unknown].map(c=>'CAD '+c.handle+' reads “'+((c.display??c.label).trim()||'blank')+'”'+
    (c.measuredMm?', the drawing measures '+c.measuredMm.toFixed(1)+' mm':'')+
    (c.delta===null?'. The text cannot be read as a length.':', a difference of '+c.delta.toFixed(1)+' mm.')))];
  return {text,details};
}
export function prepareDraft(level:Floor,answers:Answers={},revision=0,studies:Study[]=[]){
  const {sheet,geometry:g,areas}=level.source;
  if(!level.scaled||!level.floorTransform||!drawable(g)||sheet.layout!==g.layout||
     !sheet.sha||!g.title||!g.viewport)return null;
  const labels=areas.flatMap(a=>a.evidence);
  const coordinated=coordinateRoutes(g,answers);
  const warning=dimensionWarning(level);
  // Include the final detours, even where a path extends beyond wall bounds.
  // A small scale difference can exceed tolerance over a long floor.
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  function include(p:XY){
    left=Math.min(left,p.x);right=Math.max(right,p.x);
    top=Math.min(top,p.y);bottom=Math.max(bottom,p.y);
  }
  for(const [a,b] of g.walls){include(a);include(b)}
  for(const mark of g.marks)include(mark.point);
  for(const view of coordinated.sheets)for(const n of view.networks)
    for(const branch of n.route.branches)for(const point of branch.points)include(point);
  // Validate the actual coordinated endpoints, including saved offsets.
  const verifiedGeometry:Geometry=g;
  const proposed=new Map(verifiedGeometry.marks.filter(m=>m.design||m.trade!=='P').map(m=>[m.handle,m]));
  if(proposed.size)for(const view of coordinated.sheets)for(const n of view.networks){
    for(const b of n.route.branches){
      for(const [handle,p] of [[b.from,b.points[0]],[b.to,b.points.at(-1)]] as const){
        const mark=proposed.get(handle);
        if(!mark)continue;
        if(!p||!endpointMatches(g,answers,n.id,mark,p))return null;
      }
    }
  }
  const drift=Math.hypot(right-left,bottom-top)*Math.abs(g.mmPerPoint-level.floorTransform.scale);
  if(!Number.isFinite(drift)||drift>gridToleranceMm)return null;
  function stage(i:number,window?:number[]){
    const trade=trades[i]!;
    if(!drawable(g))return null;
    const plan=drawTrade(g,i,sheet,answers,revision,{},{},labels,undefined,undefined,coordinated,{
      viewport:g.viewport!,title:level.title,...(warning?{warning:warning.text}:{}),
      rooms:level.spaces.filter(r=>!r.flags.length&&!!(r.number||r.name))
        .map(r=>({point:r.labelPoint,name:[r.number,r.name].filter(Boolean).join(' ')}))
    },window);
    if(!plan)return null;
    const physical=plan.marks.filter(m=>m.mode==='block');
    const owners=level.assignments.filter(a=>a.trade===trade&&!a.held);
    const summary=physical.length+' CAD blocks · '+(plan.marks.length-physical.length)+' concepts · '+
      plan.routing.branches.length+' paths · '+plan.checks.length+' path holds';
    const evidence=plan.networks.map(({id,route})=>({
      id,name:route.name,paths:route.branches.length,
      ...connectionEvidence(g,trade,answers,{...route,skipped:[]},id)
    }));
    {
      // An outlet reached through equipment still depends on its upstream service.
      for(const row of evidence){
        const dependencies=systems[row.id]?.upstream;
        if(!dependencies)continue;
        const network=plan.networks.find(n=>n.id===row.id)!;
        const trace=serviceTrace(g,plan.marks,answers,network);
        for(const terminal of row.terminals){
          const mark=plan.marks.find(m=>m.handle===terminal.handle);
          const source=mark&&trace(mark).current?.handle;
          if(!source||!dependencies.every(id=>evidence.find(n=>n.id===id)?.terminals.some(t=>t.handle===source&&t.linked))){
            terminal.linked=false;terminal.lengthMm=null;
          }
        }
      }
    }
    const fire=trade==='FP'?firePlan(level,g,plan.networks,answers,studies,plan.lengths):undefined;
    const electrical=trade==='E'?electricalPlan(level,g,plan.networks,answers,studies,plan.lengths):undefined;
    const mechanical=trade==='M'?mechanicalPlan(level,g,plan.networks,answers,studies,plan.lengths):undefined;
    const plumbing=trade==='P'?plumbingPlan(level,g,plan.networks,answers,studies,evidence,plan.lengths):undefined;
    const connections={
      roots:evidence.flatMap(s=>s.roots.map(h=>s.id+' '+h)),
      source:'service source',
      terminals:evidence.flatMap(s=>s.terminals.map(t=>({...t,service:s.id,cad:t.handle,handle:s.id+' '+t.handle}))),
      outside:plan.routing.skipped.filter(h=>physical.some(m=>m.handle===h))
    };
    const services=evidence.map(({id,name,paths,source,roots,terminals})=>({
      id,name,paths,source,sources:roots.length,total:terminals.length,gaps:terminals.filter(t=>!t.linked).length
    }));
    return {plan,plumbing,mechanical,electrical,fire,summary,assigned:owners.length,physical:physical.length,connections,services};
  }
  const flagged=new Set([...level.review.failed,...level.review.unknown].map(c=>c.handle));
  const checks=g.building!.checks.filter(c=>!flagged.has(c.handle));
  const controls=new Map<string,{handle:string;label:string;length?:number;error:number}>();
  for(const c of checks){
    if(!c.handle||c.delta===null||!Number.isFinite(c.delta)||c.delta<0||c.delta>gridToleranceMm)return null;
    const row={handle:c.handle,label:c.display??c.label,length:c.measuredMm,error:c.delta};
    const prior=controls.get(c.handle);
    if(prior&&(prior.label!==row.label||prior.length!==row.length||prior.error!==row.error))return null;
    controls.set(c.handle,row);
  }
  const checked=controls.size+flagged.size;
  if(checked<minimumAcceptancePoints)return null;
  return {stage,vertical:verticalFloor(level,g,answers,coordinated.sheets),activeQuestions:questions(g,answers,coordinated.sheets),coordination:coordinated.summary,revision,source:sheet.number+' · '+level.title+' · '+g.viewport+' · '+sheet.sha.slice(0,12),
    sha:sheet.sha,controls:[...controls.values()],...(warning?{warning}:{}),checked,maxError:Math.max(drift,level.registration?.error??0,...checks.map(c=>c.delta!)),
    heldRooms:level.spaces.filter(s=>s.flags.length).length,unassigned:level.unassigned.length,
    candidates:level.assignments.filter(a=>a.held).length,hold:true as const};
}

export function preliminarySet(level:Floor,answers:Answers={},revision=0){
  const prepared=prepareDraft(level,answers,revision);
  if(!prepared)return null;
  const {stage,...header}=prepared;
  return {...header,drawings:trades.map((_,i)=>stage(i))};
}
type Generated=NonNullable<ReturnType<typeof preliminarySet>>;
type Item=NonNullable<Generated['drawings'][number]>;
export type DraftStage=Omit<Item,'plan'> & {plan:Pick<Item['plan'],'checks'|'trade'|'svg'|'dxf'|'legend'|'wallReview'|'sheetId'|'dimensionRows'|'devices'> & {
  routing:Pick<Item['plan']['routing'],'name'|'holds'>}} | null;
export type DraftPackage=Omit<Generated,'drawings'> & {drawings:DraftStage[];
  design?:import('./autonomous-design.ts').DesignSummary;
  recognizedMarks?:Geometry['marks'];
  recognition?:import('./symbol-recognition.ts').Recognition;
  studies?:import('./engineering.ts').Study[];
  schedule?:ReturnType<typeof import('./route-engineering.ts').sizingSchedule>};
export function compactStage(item:Item|null):DraftStage{
  if(!item)return null;
  const {plan,...metadata}=item;
  const {checks,trade,svg,dxf,legend,routing,wallReview,sheetId,dimensionRows,devices}=plan;
  return {...metadata,plan:{checks,trade,svg,dxf,legend,wallReview,sheetId,dimensionRows,devices,routing:{name:routing.name,holds:routing.holds}}};
}

export function sheetIndex(set:DraftPackage){
  return set.drawings.flatMap(item=>item?[{id:item.plan.sheetId,trade:item.plan.trade,revision:set.revision,
    title:item.plan.routing.name,dimensions:item.plan.dimensionRows.length}]:[]);
}
export function sheetDirectory(entries:ReturnType<typeof sheetIndex>){
  const seen=new Set<string>();
  return '<nav class="directory" aria-label="Sheet index"><h2>Drawing index</h2>'+entries.map(row=>{
    if(seen.has(row.id))throw Error('Duplicate drawing identifier. Review the source sheet and viewport.');
    seen.add(row.id);
    const id=escapeXml(encodeURIComponent(row.id));
    return '<a href="#drawing-'+id+'"><b>'+escapeXml(row.id)+'</b><span>'+escapeXml(row.title)+'</span><small>R'+row.revision+
      ' · '+row.dimensions+' dimensions</small></a>';
  }).join('')+'</nav>';
}
function dimensionRegister(plan:NonNullable<DraftStage>['plan']){
  const rows=plan.dimensionRows;
  if(!rows.length)return '<p>No dimensioned runs. Review the source and routing holds.</p>';
  return '<h2>Plan dimensions · '+rows.length+'</h2><p>Local CAD coordinates in mm, Y positive up. Lengths follow the plan centreline. Excludes vertical travel and fitting allowances.</p>'+
    '<table class="dims"><thead><tr><th>Tag / service</th><th>Start XY</th><th>End XY</th><th>Length (mm)</th><th>Review</th></tr></thead><tbody>'+
    rows.map(r=>'<tr><td>'+escapeXml(r.tag+' / '+r.service)+'</td><td>'+r.start+'</td><td>'+r.end+'</td><td>'+r.length.toFixed(2)+'</td><td>'+
      (r.held?'Hold':'Preliminary')+(r.shown?'':' · Register only')+'</td></tr>').join('')+'</tbody></table>';
}
export function preliminaryPages(set:DraftPackage){
  const audit=engineeringReview(set);
  const controls='<h2>Drawing controls · '+set.checked+' unique references</h2>'+
    '<table><thead><tr><th>CAD handle</th><th>Source label</th><th>Model length (mm)</th><th>Deviation (mm)</th></tr></thead><tbody>'+
    set.controls.map(c=>'<tr><td>'+escapeXml(c.handle)+'</td><td>'+escapeXml(c.label)+'</td><td>'+(c.length?.toFixed(2)??'Unspecified')+'</td><td>'+c.error.toFixed(3)+'</td></tr>').join('')+'</tbody></table>';
  const source=escapeXml(set.source);
  const design=set.design?'<p>'+escapeXml(set.design.message)+'</p>':'';
  const pages=set.drawings.map((item,i)=>{
    if(!item)return '<article><h1>'+trades[i]+' · Missing or ambiguous symbols</h1><p>'+source+' · Held</p></article>';
    const {plan,summary,assigned,physical,connections}=item;
    const schedule=item.fire??item.electrical??item.mechanical;
    const unresolved=connections.terminals.filter(m=>!m.linked).map(m=>m.handle);
    const links=connections.roots.length+' '+connections.source+' candidates · '+unresolved.length+' unresolved terminals · '+connections.outside.length+' devices outside routing scope';
    const identifier=escapeXml(encodeURIComponent(plan.sheetId));
    return '<article class="drawing" id="drawing-'+identifier+'"><header><b>WPR DRAFTING &nbsp; / &nbsp; '+escapeXml(plan.sheetId)+'</b><strong>PRELIMINARY · NOT FOR CONSTRUCTION</strong></header>'+
      '<h1>'+escapeXml(plan.routing.name)+' <small> / '+source+' · R'+set.revision+'</small></h1>'+
      (set.recognition?'<p>Recognition · '+set.recognition.native+' DWG matches · '+set.recognition.pending+' unresolved symbols across this view. Orange concepts require review.</p>':'')+
      (set.warning?'<p class="warning"><b>Warning.</b> '+escapeXml(set.warning.text)+'</p>':'')+design+'<p>'+summary+' · '+assigned+' of '+physical+' CAD blocks assigned to rooms</p><p>'+escapeXml(links)+'</p>'+
      '<p class="warning">'+escapeXml(plan.routing.holds.join(' '))+'</p><div class="plan">'+plan.svg+'</div><footer><b>Blue</b> CAD origin · <b>Orange</b> concept · Dashed paths unverified · Red wall contact · Purple within 2 mm<br>'+
      escapeXml(plan.legend)+'<br>'+set.checked+' dimensions · Maximum deviation '+set.maxError.toFixed(3)+' mm · '+set.heldRooms+' room holds · '+set.candidates+' candidates · '+set.unassigned+' unresolved blocks across this floor.'+
      '<br>Partial wall reference. Verify sizing, coverage, elevations, openings and independent coordinates. Do not scale from print.</footer>'+
      '<div class="titleblock"><b>'+escapeXml(plan.sheetId)+'</b><span>'+source+'</span><span>R'+set.revision+' · NTS · mm</span><a href="#notes-'+identifier+'">Dimensions &amp; notes</a><a href="#index">Index</a></div></article>'+
      '<article class="register" id="notes-'+identifier+'"><header><b>'+escapeXml(plan.sheetId)+' · R'+set.revision+' · Details</b><strong>PRELIMINARY</strong></header>'+
      '<a href="#drawing-'+identifier+'">Return to drawing</a>'+dimensionRegister(plan)+
      '<h2>Fixtures and equipment</h2><table><thead><tr><th>Tag</th><th>Device</th><th>CAD reference</th><th>Local XY (mm)</th><th>Origin</th></tr></thead><tbody>'+
      plan.devices.map(d=>'<tr><td>'+escapeXml(d.tag)+'</td><td>'+escapeXml(d.description)+'</td><td>'+escapeXml(d.handle)+'</td><td>'+
        d.x.toFixed(2)+', '+d.y.toFixed(2)+'</td><td>'+(d.mode==='block'?'CAD':'Concept')+'</td></tr>').join('')+'</tbody></table>'+
      (schedule?'<details><summary>'+(item.fire?'Fire protection · preliminary velocity sizing':item.electrical?'Electrical':'HVAC')+' · '+schedule.held+' to check</summary>'+
        schedule.services.map(s=>escapeXml(s.name+' · '+s.metres+' m')).join(' / ')+
        schedule.rows.map(r=>'<p><b>'+escapeXml(r.name)+'</b><br>'+[...r.values,...r.checks].map(x=>escapeXml(x)).join('<br>')+'</p>').join('')+'</details>':'')+
      (item.plumbing?'<details><summary>Plumbing · '+item.plumbing.terminals+' service connections · '+item.plumbing.held+' to check</summary>'+
        item.plumbing.groups.map(group=>'<h3>'+escapeXml(group.name)+' · '+(group.uniqueMm/1000).toFixed(3)+' m plan length</h3>'+
          group.stacks.map(stack=>'<p>'+escapeXml(stack)+'</p>').join('')+
          group.rows.map(row=>'<p>'+escapeXml(plumbingLine(group,row))+'<br>'+escapeXml(row.checks.join(' · ')||'Review sizing')+
            '<br>'+escapeXml(row.reference??'')+'</p>').join('')).join('')+'</details>':'')+
      (set.schedule?'<details><summary>Room sizing · preliminary plan lengths only</summary>'+
        set.schedule.filter(row=>row.trade===plan.trade).map(row=>'<p><b>'+escapeXml(row.room+' · CAD '+row.handle+' · R'+row.revision+' · '+row.reference)+'</b><br>'+
          (row.automatic.length?'Calculated inputs · '+escapeXml(row.automatic.join(' · '))+'<br>':'')+
          (row.shared.length?'Shared criteria · '+escapeXml(row.shared.join(' · '))+'<br>':'')+
          escapeXml(row.checks.join(' · ')||'Review sizing proposal')+'<br>'+
          Object.entries(row.values).map(([k,n])=>escapeXml(k)+' '+Number(n.toPrecision(7))).join('<br>')+'</p>').join('')+'</details>':'')+
      '<details><summary>Floor coordination · '+escapeXml(coordinationStatus(set.coordination))+'</summary><p>Check elevations and physical clearances.</p>'+
      (set.coordination.incomplete?'<p>Incomplete coordination. Review all routes.</p>':'')+
      set.coordination.contacts.filter(c=>c.pair.includes(plan.trade)).map(c=>'<p>'+c.key+' · '+escapeXml(c.paths.join(' / '))+' · '+c.gapMm.toFixed(3)+' mm · '+escapeXml(c.review??'')+'</p>').join('')+
      '</details>'+
      (plan.wallReview?.length?'<details><summary>Wall crossing candidates · '+plan.wallReview.length+'</summary><p>Local plan XY in mm. Verify the wall and elevation before requesting an opening.</p>'+
        plan.wallReview.map(w=>'<p>'+escapeXml(w.tag+' · '+w.service)+' · '+w.x.toFixed(2)+', '+w.y.toFixed(2)+'</p>').join('')+'</details>':'')+
      '<details><summary>Routing evidence and holds</summary><p>'+escapeXml(plan.routing.holds.join(' '))+'</p>'+
      plan.checks.map(c=>'<p>'+escapeXml(c.service+' '+c.from+' → '+c.to+' · '+c.need)+'</p>').join('')+
      '<p>Outside routing scope · '+escapeXml(connections.outside.join(', ')||'None')+'</p><p>Source SHA-256 · '+escapeXml(set.sha)+'</p></details></article>';
  });
  return '<article><h2>'+source+' · Engineering review</h2><p>'+escapeXml(audit.summary)+'</p><p>'+escapeXml(audit.next)+'</p>'+
    audit.groups.map(group=>'<details><summary>'+escapeXml(group.name)+' · '+group.details.length+'</summary>'+
      group.details.map(line=>'<p>'+escapeXml(line)+'</p>').join('')+'</details>').join('')+controls+'</article>'+pages.join('');
}

export function preliminaryHtml(set:DraftPackage){
  return preliminaryDocument(set.source,sheetDirectory(sheetIndex(set))+preliminaryPages(set));
}
export function buildingIndex(lines:string[]){
  return '<article><h1>Building review · preliminary only</h1><p>Review missing sheets, source assignments and engineering holds before use.</p>'+
    lines.map(line=>'<p>'+escapeXml(line)+'</p>').join('')+'</article>';
}
export function preliminaryDocument(title:string,pages:string){
  const source=escapeXml(title);
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WPR · '+source+'</title><style>'+
    '*{box-sizing:border-box}body{background:#eaf0f4;color:#122d42;font:15px/1.45 system-ui;margin:0}article{max-width:1450px;margin:18px auto;background:white;padding:2.4%;overflow-wrap:anywhere}header{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px;border-bottom:2px solid;padding-bottom:8px}strong,.warning{color:#962d24}small{font-size:14px;font-weight:400}h1{font-size:24px;margin:10px 0}p{margin:5px 0}.plan{overflow:auto;border:1px solid #cad5dd}svg{display:block;width:100%;min-width:880px}footer,details{font-size:13px;margin-top:12px}summary{cursor:pointer;color:#055968}'+
    '.directory{max-width:1450px;margin:auto;background:white;padding:18px}.directory a,.titleblock{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:9px;border-top:1px solid #cad5dd}.directory a span,.titleblock span:first-of-type{flex:1 1 240px}.titleblock{margin-top:9px;background:#eef5f7}.directory a,a{color:#07576c}table{border-collapse:collapse;width:100%;font-size:13px;font-variant-numeric:tabular-nums}td,th{text-align:left;padding:6px;border-bottom:1px solid #ccd9e0}th{background:#edf4f7}tr{break-inside:avoid}h2,h3{break-after:avoid}.register details{border-top:1px solid #cad5dd;padding:6px 0}summary{font-weight:600}.directory,.titleblock{overflow-wrap:anywhere}'+
    '@media(max-width:640px){h1{font-size:18px}.plan svg{min-width:0}table{table-layout:fixed;font-size:11px}th,td{padding:3px}.dims,.dims tbody,.dims tr,.dims td{display:block}.dims thead{display:none}.dims tr{padding:6px;border-bottom:1px solid #ccd9e0}.dims td{border:0;padding:1px}.dims td:nth-child(2):before{content:"Start XY  "}.dims td:nth-child(3):before{content:"End XY  "}.dims td:nth-child(4):before{content:"Length (mm)  "}}'+
    '@page{size:A3 landscape;margin:10mm}@media print{body{background:white}article{margin:0;max-width:none;break-after:page;padding:0}article:last-child{break-after:auto}svg{min-width:0;height:177mm}.plan{overflow:visible}.directory{break-after:page}.titleblock a,.register>a{display:none}details,details>*{display:block}details::details-content{content-visibility:visible;display:block}details p{break-inside:avoid}.register{font-size:10pt}header{break-after:avoid}}</style><body id="index">'+pages+'</body></html>';
}
