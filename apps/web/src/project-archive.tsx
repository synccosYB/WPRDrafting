import { createPortal } from 'react-dom';
import { useState } from 'react';
import { useWrite } from './api.ts';
export function ProjectArchiveOpen({admin}:{admin:boolean}){
 const [open,setOpen]=useState(false),[file,setFile]=useState<File>(),[code,setCode]=useState(''),[error,setError]=useState(''),[reading,setReading]=useState(false);
 const write=useWrite();
 async function restore(){
   if(!file)return;
   if(file.size>60*1024*1024){setError('Project file exceeds 60 MiB.');return;}
   setReading(true);setError('');
   try{const content=await file.text();await write.run<{id:string;restored:boolean}>('/project-files/open',{file:content,code},({id})=>window.location.assign('/projects/'+id));}
   catch(e){setError(e instanceof Error?e.message:'Unable to read project file.');}
   finally{setReading(false);}
 }
 return <><button className="secondary" onClick={()=>setOpen(!open)} aria-expanded={open}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M2 6h8l2 2h10v12H2zM2 10h20"/></svg>Open project file</button>{open&&createPortal(<dialog className="project-dialog" aria-label="Open project file" ref={node=>{if(node&&!node.open)node.showModal()}} onCancel={e=>{if(reading||write.busy)e.preventDefault()}} onClose={()=>setOpen(false)}>
 <div className="dialog-header"><h2>Open project file</h2><button className="quiet dialog-close" aria-label="Close" disabled={reading||write.busy} onClick={()=>setOpen(false)}>×</button></div>
 <div className="form-stack dialog-body">
 <label>WPR project file<input type="file" accept=".wprproject,application/json" onChange={e=>setFile(e.target.files?.[0])}/></label>
 {admin&&<label>New project code (optional)<input value={code} maxLength={40} onChange={e=>setCode(e.target.value)} placeholder="Leave blank to open original"/></label>}
 <p>{admin?'Leave the code blank to open the existing project. Enter an unused code to restore a separate draft copy. Approvals, memberships and AI jobs are not imported.':'Open an existing project you are assigned to. Ask an administrator to restore a separate copy.'} The file must be signed by this WPR installation.</p>
 {(error||write.error)&&<p role="alert" className="error">{error||write.error}</p>}
 </div><div className="actions dialog-actions"><button type="button" disabled={!file||reading||write.busy} onClick={()=>void restore()}>{reading||write.busy?'Opening…':'Open file'}</button><button type="button" className="secondary" disabled={reading||write.busy} onClick={()=>setOpen(false)}>Cancel</button></div>
 </dialog>,document.body)}</>;
}
