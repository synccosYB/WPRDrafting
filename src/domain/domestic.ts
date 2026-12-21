import type {XY} from './trade-drawing.ts';
import type {copperReview} from './fabrication.ts';
import type {verticalPlan} from './vertical.ts';

// WPR Domestic Water 7a, 7b, 7g, 7i. Combined FU apply only to a
// common feed serving cold water and the heater. Never size trunks by example.
export const domesticRules={
  kitchen:{fixtureUnits:1.4,nominalInches:0.5},
  bathroom:{fixtureUnits:3.6,singleFU:2.7,nominalInches:0.75},
  insulationMm:25.4,slabOffsetMm:[127,152.4] as const
};
export type RoomLabel={layout:string;point:XY;handle:string;reason:string};
type Water=ReturnType<typeof copperReview>;
export function domesticPlan(w:Water,rows:ReturnType<typeof verticalPlan>,layout:string,labels:RoomLabel[],slab?:number){
  const [high,normal]=domesticRules.slabOffsetMm;
  const datum=slab!==undefined&&Number.isFinite(slab)&&slab>normal&&slab<=1e6?slab:null;
  const claims=new Map<string,string[]>();
  for(const k of w.kitchenSleeves)if(k.candidate){
    for(const id of k.paths[0]!.spanIds)claims.set(id,[...(claims.get(id)??[]),k.fixture]);
  }
  const byId=new Map(w.pipes.map(p=>[p.id,p]));
  const kitchens=w.kitchenSleeves.flatMap(k=>{
    const path=k.paths[0];
    if(!k.candidate||!path||!path.spanIds.length||path.spanIds.some(id=>claims.get(id)?.length!==1||byId.get(id)?.wallHold!==false))return [];
    return [{fixture:k.fixture,tee:path.tee,spans:path.spanIds,...domesticRules.kitchen}];
  });
  const sized=new Map(kitchens.flatMap(k=>k.spans.map(id=>[id,k] as const)));
  const bathrooms=[...new Map(labels.filter(l=>l.layout===layout&&/^\s*(?:(?:PRIMARY|MASTER|GUEST|FULL|SECONDARY)\s+)?BATH(?:ROOM)?(?:\s*#?\d+)?\s*$/i.test(l.reason)).map(l=>[l.handle,l])).values()]
    .map(l=>({...l,...domesticRules.bathroom}));
  const crossing=new Map(rows.flatMap(c=>[[c.over,c],[c.under,c]] as const));
  const spans=w.pipes.map(p=>{
    const branch=sized.get(p.id);
    const c=crossing.get(p.id);
    const below=!c?normal:c.over===p.id?high:c.rise===null?null:high+c.rise;
    const trialCL=datum===null||below===null?null:datum-below;
    const label=p.id+' / '+(branch?'KIT '+branch.fixture+' '+branch.nominalInches+' IN NOM / INS '+domesticRules.insulationMm+' MM':'SIZE TBD')+
      ' / FIRST PASS '+(below===null?'TBD':Number(below.toFixed(3)))+' MM BELOW SLAB'+(trialCL===null?' / AFF TBD':' / TRIAL CL '+Number(trialCL.toFixed(3))+' MM AFF')+' / HOLD';
    return {id:p.id,below,trialCL,nominal:branch?.nominalInches??null,label,approved:false as const};
  });
  return {kitchens,bathrooms,spans,datum,unsized:spans.filter(p=>p.nominal===null).length};
}
