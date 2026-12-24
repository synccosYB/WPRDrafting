import {fireAccessories} from './fire-design.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import {systems} from './trade-routing.ts';
import {names,type Geometry,type XY} from './trade-drawing.ts';

const tradesByCode=new Map<string,string>([['HY','P'],['HS','P'],['SG','P'],['DB','M'],['FC','M'],['IT','E']]);
for(const code of Object.keys(fireAccessories))tradesByCode.set(code,'FP');
for(const [id,service] of Object.entries(systems)){
  for(const code of [...service.codes,service.root])if(code)tradesByCode.set(code,id.split('-')[0]!);
}
export const symbolCatalog=Object.fromEntries([...tradesByCode].map(([code,trade])=>[code,trade+' · '+names[code]]));
export type SymbolInput={symbols:{handle:string;point:XY;kind:number;room?:string;source?:"vector"|"raster";error?:number|null}[];types:{name:string;layer:string;image:string}[];overflow:number};
export type Classification={id:string;code:string;certainty:'clear'|'uncertain'|'unknown'};
// CAD exports file plumbing under many layers, so a DWG block that names its own
// fixture is suggested without an AI reading. A saved reading or review wins.
const fixtureNames:[string,RegExp][]=[['RD',/\bROOF DRAIN\b/],['WC',/\b(?:TOILET|WATER CLOSET)\b/],
  ['SK',/\b(?:SINK|LAVATORY|WASHBASIN)\b/],['TB',/\b(?:TUB|BATHTUB)\b/],['DR',/\b(?:FLOOR|TRENCH|AREA) DRAIN\b|\bDRAIN (?:TRENCH|FLOOR|AREA)\b/]];
export function namedFixture(name:string){
  const words=name.toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim();
  return fixtureNames.find(([,pattern])=>pattern.test(words))?.[0];
}
export type Review={handle:string;code:string;version:number};
export function reconcileSymbols(g:Geometry,data:SymbolInput,items:Classification[],reviews:Review[],pin:string,state:string){
  const byKind=new Map(items.map(item=>[item.id,item]));
  const decisions=new Map(reviews.map(r=>[r.handle,r]));
  const physical=g.marks.filter(m=>m.mode==='block');
  const concepts=g.marks.filter(m=>m.mode==='concept');
  const handles=new Set(g.marks.map(m=>m.handle));
  const repeated=new Set<string>();
  for(const s of data.symbols){
    if(handles.has(s.handle))repeated.add(s.handle);
    handles.add(s.handle);
  }
  const accepted:Geometry['marks']=[];
  const replace=new Set<string>();
  const rows=data.symbols.slice().sort((a,b)=>Number(decisions.has(b.handle))-Number(decisions.has(a.handle))).map(s=>{
    const type=data.types[s.kind]!;
    const read=byKind.get(String(s.kind)),review=decisions.get(s.handle);
    const named=read||s.source?undefined:namedFixture(type.name);
    const hint=read??(named?{code:named,certainty:'clear' as const}:undefined);
    const code=review?.code??hint?.code??'UNKNOWN',trade=tradesByCode.get(code);
    const held=!!s.source&&(s.error==null||!Number.isFinite(s.error)||s.error>gridToleranceMm);
    const base={held,source:s.source,error:s.error,kind:s.kind,handle:s.handle,point:s.point,name:type.name,layer:type.layer,code,trade,
      version:review?.version??0,certainty:hint?.certainty??'unknown'};
    if(repeated.has(s.handle)||!Number.isFinite(g.mmPerPoint)||g.mmPerPoint<=0||
      !Number.isFinite(s.point.x)||!Number.isFinite(s.point.y))return {...base,status:'Invalid anchor'};
    if(code==='IGNORE')return {...base,status:'Excluded'};
    if(held)return {...base,status:review?'Type saved · position held':'Check position'};
    if(!trade)return {...base,status:'Unknown'};
    const layer=type.layer.split(/[-_]/)[0]!;
    if(!review&&(s.source||type.name.startsWith('Circle R ')||['P','M','E','FP','F'].includes(layer)&&(layer==='F'?'FP':layer)!==trade||hint?.certainty!=='clear'))
      return {...base,status:'Check type'};
    const near=(p:XY)=>Math.hypot(p.x-s.point.x,p.y-s.point.y)*g.mmPerPoint<=gridToleranceMm;
    const existing=[...physical,...accepted].find(m=>m.trade===trade&&near(m.point));
    if(existing)return {...base,status:existing.code===code?'Duplicate':'Location conflict'};
    // Only the native CAD anchor supplies geometry. Suggestions remain concepts
    // until a reviewer confirms the type against the native DWG.
    accepted.push({point:s.point,handle:s.handle,source:(review?'Reviewed':read?'AI suggestion':'Named in DWG')+' · '+type.name,
      code,trade,mode:review?'block':'concept'});
    for(const m of concepts)if(m.trade===trade&&m.code===code&&(near(m.point)||s.room===m.handle))
      replace.add(JSON.stringify([m.trade,m.handle,m.code]));
    return {...base,status:review?'Confirmed':'Suggested'};
  });
  g.marks=g.marks.filter(m=>m.mode==='block'||!replace.has(JSON.stringify([m.trade,m.handle,m.code]))).concat(accepted);
  return {pin,state,rows,images:data.types.map(t=>t.image),overflow:data.overflow,native:physical.length,
    pending:rows.filter(r=>!['Confirmed','Excluded','Duplicate'].includes(r.status)).length+data.overflow};
}
export type Recognition=ReturnType<typeof reconcileSymbols>;
