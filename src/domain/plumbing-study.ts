// Concept geometry only. All coordinates are in the shared calibrated grid, in mm.
export type PlumbingStudy = {version:number; source:string; controls:string};
export function proposePlumbing(text:string) {
  const floors=new Map<string,number>(), stacks=new Map<string,{x:number;y:number}>();
  const ids=new Set<string>();
  const lines=text.trim().split(/\r?\n/).map(s=>s.trim().split(/\s+/));
  const num=(v?:string)=>{const n=Number(v);if(!Number.isFinite(n)||Math.abs(n)>1e6)throw Error('Check millimetre coordinates.');return n};
  const [key,grade,depth,supply,vent]=lines.shift()??[];
  if(key!=='Basis'||num(grade)<=0||num(grade)>10||num(depth)<=0||num(vent)<=0)throw Error('Enter Basis, fall %, drain depth, supply and vent heights in mm.');
  const fall=num(grade),below=num(depth),water=num(supply),air=num(vent);
  for(const [type,id,x,y,...extra] of lines){
    if(!id||!/^[A-Za-z0-9_-]{1,50}$/.test(id)||ids.has(id))throw Error('Use a unique ID on each row.');
    ids.add(id);
    if(type==='Floor'&&!y)floors.set(id,num(x));
    else if(type==='Stack'&&!extra.length)stacks.set(id,{x:num(x),y:num(y)});
    else if(type==='Floor'||type==='Stack')throw Error('Check floor and stack rows.');
  }
  const routes=lines.filter(([t])=>t!=='Floor'&&t!=='Stack').map(row=>{
    const [type,id,level,handle,x,y,stack]=row;
    if(!type||!id||!level||!handle||!stack||row.length!==7||!['WC','Lav','Tub','Shower','Sink','Washer','DW'].includes(type))throw Error('Check fixture row: type ID floor CAD-handle X Y stack.');
    const end=stacks.get(stack),z=floors.get(level);
    if(!end||z===undefined)throw Error('Unknown stack or floor.');
    const start={x:num(x),y:num(y)};
    const run=Math.abs(start.x-end.x)+Math.abs(start.y-end.y);
    if(run===0)throw Error('Branch needs a nonzero run.');
    const bend={x:end.x,y:start.y};
    const path=[start,...(end.x!==start.x&&end.y!==start.y?[bend]:[]),end];
    const drop=run*fall/100;
    const systems=type==='WC'?['Waste','Vent','Cold']:type==='DW'?['Waste','Hot']:['Waste','Vent','Cold','Hot'];
    return {id,type,level,handle,stack,path,run,drop,systems,from:z-below,to:z-below-drop,water:z+water,vent:z+air};
  });
  if(!routes.length||routes.length>500)throw Error('Use 1 to 500 proposed fixtures.');
  return {fall,below,water,air,stacks,floors,routes};
}
