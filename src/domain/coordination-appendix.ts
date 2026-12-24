import {disciplines} from './architecture.ts';
import {penetrationLine} from './penetrations.ts';
import {riserDiagram,type coordinateVertical} from './vertical-services.ts';
import {buildingIndex} from './trade-drawing.ts';
export function coordinationAppendix(verticalRun:ReturnType<typeof coordinateVertical>,floors:{id:string;name:string}[]){
        const diagrams=disciplines.map(d=>{
          const items=verticalRun.spans.filter(s=>s.discipline===d);
          return items.length?'<article><h2>'+d+' · preliminary risers</h2><p>Not to scale. Dashed spans need review.</p><div class="plan">'+riserDiagram(items,floors)+'</div></article>':'';
        }).join('');
        const schedules=['Sleeve','Opening'].map(kind=>{
          const lines=verticalRun.penetrations.rows.filter(r=>r.kind===kind).map(penetrationLine);
          return buildingIndex([kind+' schedule · '+lines.length+' saved crossings · No cutting authorization',
            ...verticalRun.penetrations.holds,...lines]);
        }).join('');

  return diagrams+schedules;
}
