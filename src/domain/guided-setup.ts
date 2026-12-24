import {buildingSources,type BuildingFloor} from './building-generation.ts';
import type {Sheet} from './architecture.ts';

export function setupGuide(sheets:Sheet[],floors:BuildingFloor[],plans:{id:string;name:string}[]){
  const sources=buildingSources(sheets,floors);
  const linked=new Set(floors.map(f=>f.linkedSheet).filter(Boolean));
  const dwg=plans.find(p=>/\.dwg$/i.test(p.name));
  const link=dwg?'/plans?set='+encodeURIComponent(dwg.id):'/plans';
  if(!plans.length&&!sources.length)return {step:1,title:'Add your architectural plans',text:'Choose the original DWG to generate four trades. PDFs can help check dimensions and symbols.',href:'/plans?upload=1'};
  if(!sources.length)return {step:2,title:'Check your floor plans',text:'Open the architectural DWG. Include the floor plan, check its number and title, then link the floor. If you have only PDFs, add the original DWG.',href:link};
  if(sources.some(s=>s.ambiguous))return {step:2,title:'Check duplicate plans',text:'Identical layouts are linked to different floors. Confirm the correct sheet and floor links in Plans before generating.',href:'/plans'};
  const missing=sources.find(s=>!linked.has(s.sheet.id)||s.sheet.confirmedFloor===null);
  if(missing)return {step:2,title:'Check '+missing.sheet.number,text:'Confirm the floor plan type and floor range. Check existing links before creating a new floor.',href:'/plans?page='+missing.sheet.page+(missing.sheet.setId?'&set='+encodeURIComponent(missing.sheet.setId):'')};
  return {step:3,title:'Continue with your floor plans',text:sources.length+(sources.length===1?' layout':' layouts')+' linked. Check measurements within 2 mm before generating plumbing, mechanical, electrical and sprinkler drawings.',href:'?tab=drafting'};
}
