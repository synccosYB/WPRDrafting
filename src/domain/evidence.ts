import type {assemble} from './dwg-building.ts';
import {gridToleranceMm} from './grid-alignment.ts';
export type Evidence={kind:'boundary'|'ownership'|'elevation';handle:string;edge:number;room:string;reading:number;check:number};
type Level=ReturnType<typeof assemble>['levels'][number];
export function evidenceKey(e:Evidence){
 return 'evidence/'+e.kind+'/'+encodeURIComponent(e.handle)+'/'+e.edge;
}
export function evidenceProblem(e:Evidence,l:Level){
 const g=l.source.geometry;
 if(!g||!(g.mmPerPoint>0))return 'Missing CAD scale.';
 if(!Number.isFinite(e.reading)||!Number.isFinite(e.check)||Math.abs(e.reading-e.check)>gridToleranceMm)return 'Independent readings must agree within 2 mm.';
 const rooms=l.spaces.filter(r=>r.outline.length&&!r.kind);
 if(e.kind==='elevation')return e.handle==='floor'&&!e.edge&&!e.room?null:'Invalid floor.';
 if(e.kind==='ownership'){
 const mark=g.marks?.find(m=>m.mode==='block'&&m.handle===e.handle);
 const room=rooms.find(r=>r.handles[0]===e.room);
 if(!mark||!room||e.edge)return 'Select an existing CAD symbol and room.';
 const a=l.assignments.find(a=>a.handle===e.handle);
 if(a&&!a.held&&a.owner!==e.room)return 'Existing confirmed ownership conflicts.';
 return Math.max(Math.abs(e.reading),Math.abs(e.check))<=gridToleranceMm?null:'Both symbol offsets must be within 2 mm.';
 }
 const r=rooms.find(r=>r.handles[0]===e.handle);
 if(!r||e.room||!Number.isInteger(e.edge)||e.edge<0||e.edge>=r.outline.length)return 'Select a current room edge.';
 const a=r.outline[e.edge]!,b=r.outline[(e.edge+1)%r.outline.length]!;
 const length=Math.hypot(a.x-b.x,a.y-b.y)*g.mmPerPoint;
 if(!(length>0)||Math.min(e.reading,e.check)<=0||!(Math.max(Math.abs(length-e.reading),Math.abs(length-e.check))<=gridToleranceMm))return 'Both lengths must match the CAD edge within 2 mm.';
 return null;
}
