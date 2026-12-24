import {floorLabel} from './building-generation.ts';

// Only explicit floor names. A sheet number, range or typical detail cannot create floors.
export function detectedFloors(value:string){
 const text=value.trim().toUpperCase().replace(/\s+/g,' ');
 if(!text||!/\b(?:FLOORS?|LEVELS?|FLR)\b/.test(text))return [];
 const parts=text.replace(/\b(FLOOR|LEVEL)S\b/g,'$1').replace(/\bFLR\b/g,'FLOOR').split(/\s*(?:,|&|\bAND\b)\s*/);
 const names=new Set<string>();
 for(const part of parts){
   const name=floorLabel(part);
   if(!/^FLOOR \d{1,3}$/.test(name)||names.has(name))return [];
   names.add(name);
 }
 return [...names];
}
