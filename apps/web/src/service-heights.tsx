import {useState,type FormEvent} from 'react';
import {heightPlaces,heightServices,heightsProblem,maxDepthMm,maxGapMm,maxWidthMm,type HeightRange,type ServiceHeights} from '../../../src/domain/service-heights.ts';
import {useLoad,useWrite} from './api.ts';
import {dateFormat,LoadState} from './projects.tsx';
import './service-heights.css';

type Saved={version:number;heights:ServiceHeights|null;savedBy?:string;date?:string};
const fields=[['fromMm','Top depth',0,maxDepthMm],['toMm','Bottom depth',1,maxDepthMm],['widthMm','Widest size',1,maxWidthMm]] as const;

/** Where each service runs. The conflict check uses these ranges on every project. */
export function ServiceHeightsForm(){
  const load=useLoad<Saved>('/service-heights');
  return load.data?<Heights key={load.data.version} saved={load.data} reload={load.reload}/>:<LoadState {...load}/>;
}

function Heights({saved,reload}:{saved:Saved;reload:()=>void}){
  const write=useWrite();
  const [problem,report]=useState('');
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const form=new FormData(e.currentTarget);
    const text=(name:string)=>String(form.get(name)??'').trim();
    const services:ServiceHeights['services']={};
    for(const {id,name} of heightServices){
      const values=fields.map(([key])=>text(id+'/'+key));
      if(values.every(v=>!v))continue;
      if(values.some(v=>!v)){report(name+': fill in all three sizes, or leave all three empty.');return}
      const [fromMm,toMm,widthMm]=values.map(Number) as [number,number,number];
      services[id]={place:text(id+'/place') as HeightRange['place'],fromMm,toMm,widthMm};
    }
    const heights={gapMm:Number(text('gap')),services};
    const found=heightsProblem(heights)??'';
    report(found);
    if(!found)void write.run('/service-heights',{version:saved.version,heights},reload);
  }
  return <form className="form-stack service-heights" onSubmit={submit}>
    <p>Two services that cross are not a conflict when their height ranges are apart. Give the full space each one needs, including insulation, hangers and slope. Leave a service empty if its height is not decided. Its crossings then stay open.</p>
    {saved.version>0&&saved.date&&<small>Last saved by {saved.savedBy} on {dateFormat.format(new Date(saved.date))}. Saving a change means floors must be generated again.</small>}
    <label>Clear gap between services (mm)<input name="gap" type="number" required min={0} max={maxGapMm} step="any" defaultValue={saved.heights?.gapMm}/></label>
    <div className="heights-table" role="group" aria-label="Heights in mm">
      <div className="heights-head" aria-hidden="true"><span>Service</span><span>Measured down from</span>{fields.map(([,label])=><span key={label}>{label} (mm)</span>)}</div>
      {heightServices.map(({id,name})=>{
        const row=saved.heights?.services[id];
        return <fieldset key={id}><legend>{name}</legend>
          <select name={id+'/place'} aria-label={name+' measured down from'} defaultValue={row?.place??'ceiling'}>
            <option value="ceiling">{heightPlaces.ceiling}</option><option value="floor">{heightPlaces.floor}</option></select>
          {fields.map(([key,label,min,max])=><input key={key} name={id+'/'+key} type="number" step="any" min={min} max={max}
            aria-label={name+' '+label.toLowerCase()+' in mm'} placeholder={label} defaultValue={row?.[key]}/>)}
        </fieldset>})}
    </div>
    {(problem||write.error)&&<p className="error" role="alert">{problem||write.error}</p>}
    <div className="actions"><button className="primary" type="submit" disabled={write.busy}>{write.busy?'Saving…':'Save heights'}</button></div>
  </form>;
}
