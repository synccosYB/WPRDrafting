import {useEffect,useRef,useState} from 'react';
import {plainSheet,sheetFrame} from '../../../src/domain/plain-sheet.ts';
import type {XY} from '../../../src/domain/trade-drawing.ts';
import {Icon} from './shell.tsx';

export type Pin={label:string;point:XY;chosen?:boolean};
const zooms=[1,1.5,2,3,4,6];

/** Pins are part of the picture, so they stay on their spot at every zoom. */
function withPins(svg:string,pins:readonly Pin[]){
  const frame=sheetFrame(svg);
  if(!frame||!pins.length)return svg;
  const r=Math.max(frame.w,frame.h*1.5)/62;
  const drawn=pins.map(p=>'<g><circle cx="'+p.point.x+'" cy="'+p.point.y+'" r="'+r+'" fill="'+(p.chosen?'#175C33':'#F0B43C')+'" stroke="white" stroke-width="'+r/7+'"/><text x="'+p.point.x+'" y="'+(p.point.y+r*.38)+
    '" font-size="'+r*1.1+'" font-weight="700" text-anchor="middle" fill="'+(p.chosen?'white':'#10212E')+'">'+p.label+'</text></g>').join('');
  return svg.replace(/<\/svg>\s*$/,drawn+'</svg>');
}

/** One drawing that fills its space. Zoom, move, and when asked, pick a spot on it. */
export function SheetView({svg,alt,pins=[],pick,children}:{svg:string;alt:string;pins?:readonly Pin[];pick?:((p:XY)=>void)|undefined;children?:React.ReactNode}){
  const [zoom,scale]=useState(1),[full,showAll]=useState(false);
  const box=useRef<HTMLDivElement>(null),image=useRef<HTMLImageElement>(null),drag=useRef<{x:number;y:number;left:number;top:number;moved:boolean}>(undefined);
  const at=zooms.indexOf(zoom);
  function zoomTo(next:number){
    const b=box.current,x=b?(b.scrollLeft+b.clientWidth/2)/b.scrollWidth:0,y=b?(b.scrollTop+b.clientHeight/2)/b.scrollHeight:0;
    scale(next);
    requestAnimationFrame(()=>{if(b)b.scrollTo(x*b.scrollWidth-b.clientWidth/2,y*b.scrollHeight-b.clientHeight/2)});
  }
  function choose(clientX:number,clientY:number){
    const frame=sheetFrame(svg),rect=image.current?.getBoundingClientRect();
    if(!pick||!frame||!rect)return;
    const k=Math.min(rect.width/frame.w,rect.height/frame.h);
    const x=frame.x+(clientX-rect.left-(rect.width-frame.w*k)/2)/k,y=frame.y+(clientY-rect.top-(rect.height-frame.h*k)/2)/k;
    if(x>=frame.x&&x<=frame.x+frame.w&&y>=frame.y&&y<=frame.y+frame.h)pick({x,y});
  }
  // A new picture for the same floor keeps the zoom. The browser swaps the image only once it is ready.
  const src=useImage(withPins(full?svg:plainSheet(svg),pins));
  return <>
    <div ref={box} className={'plan-view'+(zoom>1?' zoomed':'')+(pick?' picking':'')} tabIndex={0} role="region" aria-label={alt}
      onPointerDown={e=>{if(e.button)return;const b=e.currentTarget;drag.current={x:e.clientX,y:e.clientY,left:b.scrollLeft,top:b.scrollTop,moved:false};if(zoom>1&&e.pointerType==='mouse'){e.preventDefault();b.setPointerCapture(e.pointerId)}}}
      onPointerMove={e=>{const d=drag.current;if(!d)return;if(Math.hypot(e.clientX-d.x,e.clientY-d.y)>4)d.moved=true;if(zoom>1&&e.pointerType==='mouse')e.currentTarget.scrollTo(d.left+d.x-e.clientX,d.top+d.y-e.clientY)}}
      onPointerUp={e=>{const d=drag.current;drag.current=undefined;if(d&&!d.moved)choose(e.clientX,e.clientY)}} onPointerCancel={()=>{drag.current=undefined}}>
      <img ref={image} style={{width:zoom*100+'%',height:zoom*100+'%'}} draggable={false} src={src} alt={alt}/></div>
    <div className="plan-tools"><div className="actions" role="group" aria-label="Zoom">
      <button type="button" aria-label="Zoom out" disabled={at===0} onClick={()=>zoomTo(zooms[at-1]!)}>−</button>
      <button type="button" onClick={()=>zoomTo(1)}>{zoom===1?'Fit':Math.round(zoom*100)+'%'}</button>
      <button type="button" aria-label="Zoom in" disabled={at===zooms.length-1} onClick={()=>zoomTo(zooms[at+1]!)}>+</button></div>
      <label className="show-all"><input type="checkbox" checked={full} onChange={e=>showAll(e.target.checked)}/> Show sizes and marks</label>
      <button type="button" className="plan-full" aria-label="Full screen" onClick={()=>{const area=box.current?.parentElement;if(document.fullscreenElement)void document.exitFullscreen();else void area?.requestFullscreen?.()}}><Icon k="full"/></button>
      {children}</div>
  </>;
}
function useImage(svg:string){
  const [url,set]=useState('');
  useEffect(()=>{
    const next=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
    set(next);
    return ()=>URL.revokeObjectURL(next);
  },[svg]);
  return url||undefined;
}
