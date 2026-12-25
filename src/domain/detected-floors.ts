import {floorLabel,isNamedLevel} from './building-generation.ts';

// Only explicit floor names. A sheet number, range or typical detail cannot create floors.
export function detectedFloors(value:string){
 const text=value.trim().toUpperCase().replace(/\s+/g,' ');
 // A named level stands alone. Combined with other floors it stays a manual choice.
 if(isNamedLevel(text))return [floorLabel(text)];
 if(!text||!/\b(?:FLOORS?|LEVELS?|FLR)\b/.test(text))return [];
 const parts=text.replace(/\b(FLOOR|LEVEL)S\b/g,'$1').replace(/\bFLR\b/g,'FLOOR').split(/\s*(?:,|&|\bAND\b)\s*/);
 const names=new Set<string>();
 for(const part of parts){
   const name=floorLabel(/^[A-Z]+$/.test(part)?part+' FLOOR':part);
   if(!/^FLOOR \d{1,3}$/.test(name)||names.has(name))return [];
   names.add(name);
 }
 return [...names];
}
