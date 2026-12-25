import {useRef,useState} from 'react';
import {api,ApiError,type Account} from './api.ts';
import {askToDraw} from './auto-draw.ts';
import {uploadPlanFile} from './plan-upload.ts';
import {Icon} from './shell.tsx';
import './one-screen.css';

/** "24-118_Maple Street.dwg" becomes "24-118 Maple Street". */
export const projectName=(file:string)=>file.replace(/\.dwg$/i,'').replace(/[_\s]+/g,' ').trim().slice(0,120)||'New project';
const projectCode=(name:string)=>name.toUpperCase().replace(/[^A-Z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,36)||'WPR';

/** Makes the project under the first free code, with everyone who may approve its drawings. */
async function createProject(file:string){
  const name=projectName(file),code=projectCode(name);
  const people=await api<Account[]>('/users'),members=people.filter(p=>p.active&&p.canReviewDrawings).map(p=>p.id);
  for(let n=1;;n++){
    try{
      const {id}=await api<{id:string}>('/projects',{method:'POST',headers:{'X-WPR-Request':'1','Content-Type':'application/json'},
        body:JSON.stringify({requestId:crypto.randomUUID(),code:n>1?code+'-'+n:code,name:n>1?name.slice(0,116)+' '+n:name,address:'',members})});
      return id;
    }catch(e){if(!(e instanceof ApiError)||e.status!==409||n>=30)throw e}
  }
}

/** One place to put the architect's DWG. Everything after that happens by itself. */
export function DropDwg({projectId,title}:{projectId?:string;title:string}){
  const [over,hover]=useState(false),[error,fail]=useState(''),[state,update]=useState<{file:string;text:string;percent:number}>();
  const made=useRef(projectId),again=useRef<File[]>([]);
  async function start(files:File[]){
    const plans=files.filter(f=>/\.dwg$/i.test(f.name));
    if(!plans.length){fail(files.length?'WPR draws from the architect’s DWG file. Ask the architect for the DWG, because this file cannot be drawn from.':'');return}
    again.current=plans;fail('');
    try{
      update({file:plans[0]!.name,text:'Starting…',percent:0});
      const id=made.current??=await createProject(plans[0]!.name);
      for(const file of plans)await uploadPlanFile('/projects/'+id+'/plan-sets',{file},(text,percent)=>update({file:file.name,text,percent}));
      askToDraw(id);
      location.assign('/projects/'+id);
    }catch(e){update(undefined);fail(e instanceof Error?e.message:'The file could not be added. Try again.')}
  }
  return <section className="drop-dwg" aria-label="Add a DWG">
    <h1>{title}</h1>
    <div className={'drop-box'+(over?' over':'')} onDragOver={e=>{e.preventDefault();hover(true)}} onDragLeave={()=>hover(false)}
      onDrop={e=>{e.preventDefault();hover(false);if(!state)void start([...e.dataTransfer.files])}}>
      {state?<div role="status" className="drop-progress"><strong>{state.file}</strong><progress aria-label="Upload" max={100} value={state.percent}/><p>{state.text}</p><p>Keep this page open. A large file can take a few minutes.</p></div>:<>
        <Icon k="upload"/><strong>Drop the file here</strong>
        <label className="button-link primary">Choose a DWG<input type="file" accept=".dwg" multiple className="sr-only" onChange={e=>{const files=[...e.target.files??[]];e.target.value='';void start(files)}}/></label>
        <p>WPR finds the floors and draws plumbing, mechanical, electrical and sprinkler for each one.{!projectId&&' The project takes the name of the file.'}</p>
        {error&&<p role="alert" className="error">{error} {!!again.current.length&&<button type="button" onClick={()=>void start(again.current)}>Try again</button>}</p>}</>}
    </div>
    <small>Reading new symbols can use paid AI. Symbols it already knows are free.</small>
  </section>;
}
