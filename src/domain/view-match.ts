import {floorLabel,sourceKey,type BuildingFloor,type ViewInfo} from './building-generation.ts';
import type {Sheet} from './architecture.ts';

export type ViewMatch<F extends BuildingFloor>={label:string;viewport:string|undefined;title:string;primary:boolean;floor?:F;/** Why this view cannot be drawn yet. */reason?:string};

/** Ties every DWG view to its floor, one sheet after the other. A view with a reason is not drawn. */
export function viewMatcher<F extends BuildingFloor>(floors:readonly F[]){
  const seen=new Set<string>(),covered=new Set<string>(),names=new Set<string>();
  function match(sheet:Sheet,views:readonly ViewInfo[]):ViewMatch<F>[]{
    const linked=floors.filter(f=>f.linkedSheet===sheet.id),result:ViewMatch<F>[]=[];
    for(const [j,view] of views.entries()){
      const {viewport,title}=view;
      const row={label:sheet.number+' · '+(title||sheet.floor)+(views.length>1?' · '+(viewport||'No view'):''),viewport,title:title??'',primary:view.primary??(j===0)};
      const id=JSON.stringify([sourceKey(sheet),viewport]);
      if(seen.has(id))continue;
      seen.add(id);
      if(!viewport||views.filter(v=>v.viewport===viewport).length!==1){
        result.push({...row,reason:'Confirm a unique viewport in the DWG.'});continue;
      }
      if(!title){
        if(linked.length===1)covered.add(linked[0]!.id);
        result.push({...row,reason:'Unidentified view · '+view.walls+' wall segments · '+view.dimensions+' dimensions. Check the floor link and viewport title.'});continue;
      }
      const name=floorLabel(title);
      const matches=linked.length===1&&views.length===1?linked:linked.filter(f=>floorLabel(f.name)===name);
      const repeated=views.filter(v=>v.title&&floorLabel(v.title)===name).length>1;
      if(repeated||matches.length>1||matches.some(f=>covered.has(f.id))||(linked.length>1&&!matches.length)){
        result.push({...row,reason:'Confirm which floor this shared view represents.'});continue;
      }
      if(!matches.length&&(names.has(name)||floors.some(f=>f.linkedSheet&&floorLabel(f.name)===name&&f.linkedSheet!==sheet.id))){
        result.push({...row,reason:'Another source refers to this floor. Confirm its active plan.'});continue;
      }
      names.add(name);
      for(const floor of matches)covered.add(floor.id);
      result.push({...row,...(matches[0]?{floor:matches[0]}:{})});
    }
    return result;
  }
  return {match,covered};
}
