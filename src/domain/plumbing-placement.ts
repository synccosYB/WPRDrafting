import type { Detection,DraftingPin,FixtureSuggestion } from './ai-drafting.ts';
import type { DrawingObject } from './revisions.ts';
import { alignSheets,mapSymbols } from './sheet-alignment.ts';
import { sheetToWorldRaw } from './calibration.ts';

// Only server-pinned, explicitly verified coordinates qualify. Provider output
// cannot specify the plumbing source index or the projected location.
export function plumbingCandidates(pin:DraftingPin,result:Detection) {
  const reg=pin.registration,scope=pin.referenceScope,refs=result.references;
  if (!reg?.input.verified || !reg.result.passed || reg.result.maximum>2 || pin.agent==='plan-analyst' ||
    pin.calibration.status!=='confirmed'||!scope||!refs||scope.fingerprint!==reg.input.fingerprint||
    reg.input.sourceId!==pin.sourcePageId||refs.selected!==scope.sheets.length||
    refs.sheets.length!==refs.selected||refs.sheets.some(r=>!r.reviewed||!r.sent)) return [];
  const index=scope.sheets.findIndex(s=>s.id===reg.input.sheetId);
  const sheet=scope.sheets[index],ref=refs.sheets[index];
  if (!sheet?.plumbingPlan||!sheet.widthPoints||!sheet.heightPoints||!ref||ref.label!==sheet.label||
      ref.reference!=='R'+(index+1)||reg.label!==sheet.label) return [];
  const {widthPoints,heightPoints}=pin;
  const fit=alignSheets(reg.input.rows,{widthPoints:sheet.widthPoints,heightPoints:sheet.heightPoints},
    {widthPoints,heightPoints},pin.calibration.scale,reg.input.controls);
  if(!fit.passed) return [];
  return mapSymbols(reg.input.symbols,fit).flatMap(({name,inside,position,source},symbol)=>{
    if(!inside) return [];
    const point={x:position.x/widthPoints,y:position.y/heightPoints};
    const candidate:FixtureSuggestion={
      plumbingSymbol:symbol,point,room:null,confidence:'medium',
      type:/^(FD\b|floor drain\b)/i.test(name)?'Floor drain':'Other fixture',
      box:{x:Math.min(.94,Math.max(0,point.x-.03)),y:Math.min(.94,Math.max(0,point.y-.03)),width:.06,height:.06},
      evidence:name+' · verified plumbing projection at '+position.x.toFixed(4)+', '+position.y.toFixed(4)+' architectural PDF points.',
      referenceEvidence:[{reference:ref.reference,evidence:name+' · plumbing PDF points '+source.x+', '+source.y}],
      uncertainty:'Verify the plumbing tag, floor, projected center and absence of an existing fixture. Record your decision before placement.'
    };
    return [candidate];
  });
}

export function proposePlumbing(pin:DraftingPin,result:Detection,existing:readonly DrawingObject[]) {
  const world=(f:FixtureSuggestion)=>sheetToWorldRaw({x:f.point.x*pin.widthPoints,y:f.point.y*pin.heightPoints},pin.calibration);
  for(const f of plumbingCandidates(pin,result)) {
    const p=world(f);
    const near=(q:{x:number;y:number})=>Math.hypot(p.x-q.x,p.y-q.y)<=2;
    if(existing.some(o=>o.kind==='fixture'&&o.points.some(near))||result.fixtures.some(other=>near(world(other)))) {
      result.questions.push(f.evidence+' A fixture is already within 2 mm. Check for duplication.');
      continue;
    }
    if(result.fixtures.length>=40) {result.questions.push(f.evidence+' Review separately. Fixture limit reached.');continue;}
    result.fixtures.push(f);
  }
}

export function verifyPlacement(pin:DraftingPin,result:Detection,f:FixtureSuggestion,confirmed:boolean) {
  if(f.plumbingSymbol===undefined) return;
  const candidate=plumbingCandidates(pin,result).find(c=>c.plumbingSymbol===f.plumbingSymbol);
  if(!confirmed||!candidate||candidate.point.x!==f.point.x||candidate.point.y!==f.point.y)
    throw new RangeError('Confirm the verified plumbing source and exact projected center before applying.');
}
