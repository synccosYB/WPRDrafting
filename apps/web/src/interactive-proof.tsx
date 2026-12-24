/// <reference types="vite/client" />
import {useState} from 'react';
import {api} from './api.ts';
import type {DraftSession} from '../../../src/domain/drawing.ts';
import {worldToSheet} from '../../../src/domain/calibration.ts';
import {kitchenNetwork,proposePlumbing,type PlumbingStudy} from '../../../src/domain/plumbing-study.ts';

type Point={x:number;y:number};
type Mark={id:string;point:Point;detail:string;review:boolean;systems:string[]};
type Sheet={name:string;image:string;width:number;height:number;marks:Mark[];lines:{system:string;path:Point[];ids:string[];link?:boolean}[];note:string};
type Proof={name:string;sheets:Sheet[];pdf?:string;dimensions?:string[]};
function encode(blob:Blob){
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(Error('Could not prepare proof.'));
    reader.readAsDataURL(blob);
  });
}
export async function fromPdf(response:Response):Promise<Proof>{
  if(!response.ok)throw Error('PDF export unavailable. Check the revision and permissions.');
  const blob=await response.blob();
  const lib=await import('pdfjs-dist');
  lib.GlobalWorkerOptions.workerSrc=(await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const task=lib.getDocument({data:await blob.arrayBuffer()});
  const doc=await task.promise;
  const sheets:Sheet[]=[];
  try{
    for(let i=1;i<=doc.numPages;i++){
      const page=await doc.getPage(i),base=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:Math.min(3,4200/Math.max(base.width,base.height))});
      const canvas=document.createElement('canvas');
      canvas.width=Math.ceil(viewport.width);
      canvas.height=Math.ceil(viewport.height);
      await page.render({canvas,viewport}).promise;
      const marks:Mark[]=[];
      for(const item of (await page.getTextContent()).items){
        if(!('str' in item)||!item.str.trim())continue;
        const [x,y]=viewport.convertToViewportPoint(item.transform[4],item.transform[5]);
        if(x===undefined||y===undefined)continue;
        marks.push({id:item.str,detail:'Printed text · page '+i,point:{x,y},review:false,systems:[]});
      }
      const png=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('Could not encode PDF preview.')),'image/png'));
 const width=canvas.width,height=canvas.height;
 canvas.width=0;
 page.cleanup();
 const image=await new Promise<string>((resolve,reject)=>{
 const reader=new FileReader();
 reader.onload=()=>resolve(String(reader.result));
 reader.onerror=()=>reject(reader.error);
 reader.readAsDataURL(png);
 });
 sheets.push({name:'Page '+i,image,width,height,
        marks,lines:[],note:'Use the original PDF for printing at scale. All review and approval markings remain as printed.'});

    }
  }finally{await task.destroy()}
  return {name:response.headers.get('content-disposition')?.match(/filename="([^"]+)"/i)?.[1]?.replace(/\.pdf$/i,'')||'WPR-proof',sheets,pdf:await encode(blob)};
}

export async function proposalProof(projectId:string,study:PlumbingStudy):Promise<Proof>{
  const root='/projects/'+projectId;
  async function current(){
    const result=await api<{study:PlumbingStudy|null;source:string}>(root+'/plumbing-study');
    if(result.source!==study.source||result.study?.version!==study.version||result.study.controls!==study.controls)
      throw Error('The proposal changed. Reopen it before exporting.');
  }
  await current();
  const project=await api<{floors:{name:string;id:string}[]}>(root);
  const {routes,floors}=proposePlumbing(study.controls);
  const checks=study.detection?.checks;
  const net=kitchenNetwork(routes,checks);
  const sheets:Sheet[]=[];
  let projectName='';
  for(const level of floors.keys()){
    const matches=project.floors.filter(f=>f.name.trim().replace(/\s+/g,'_')===level);
    if(matches.length!==1)throw Error('Check the linked floor names.');
    const session=await api<DraftSession>(root+'/floors/'+matches[0]!.id+'/drawing');
    const {source,calibration}=session;
    if(!source||calibration?.status!=='confirmed')throw Error('Confirm floor calibration before exporting.');
    projectName=session.projectName;
    const toSheet=(p:Point)=>worldToSheet(p,calibration);
    const local=routes.filter(r=>r.level===level);
    const marks=local.map(r=>{
      const proof=checks?.[r.id],link=net.links.find(l=>l.id===r.id);
      const runs=net.runs.filter(a=>a.id===r.id);
      const review=r.type==='DW'||proof?.review!==false||proof.error===null||proof.error>2||runs.some(a=>a.issues.length);
      const p=r.path[0]!;
      const details=[r.type+' · '+r.stack+' · CAD '+r.handle,'Grid X '+p.x.toFixed(2)+' / Y '+p.y.toFixed(2)+' mm',
        proof?.method||'Unverified symbol',proof?.error!=null?'Symbol difference '+proof.error.toFixed(4)+' mm':'2 mm check open'];
      if(link)details.push(link.sink?'Proposed discharge to '+link.sink+' and hot supply from its branch. Plan span '+link.span!.toFixed(1)+' mm. Confirm outlets, heights and fittings.':'Sink match unresolved. Confirm appliance connections.');
      for(const a of runs){
        const length=a.path.reduce((n,q,i,pts)=>i?n+Math.hypot(q.x-pts[i-1]!.x,q.y-pts[i-1]!.y):0,0);
        details.push(a.system+' · '+length.toFixed(1)+' mm · Z '+a.z.toFixed(1)+(a.grade?' → '+(a.z-length*a.grade).toFixed(1)+' mm · '+(100*a.grade).toFixed(2)+'%':' mm'));
        if(a.issues.length)details.push('Review '+a.issues.join(', '));
      }
      return {id:r.id,point:toSheet(p),detail:details.join('\n'),review,systems:r.systems};
    });
    const lines:Sheet['lines']=net.sections.filter(e=>e.level===level).map(e=>({system:e.system,path:[toSheet(e.a),toSheet(e.b)],ids:e.ids}));
    for(const l of net.links)if(l.level===level&&l.sink)for(const system of ['Waste','Hot'])
      lines.push({system,path:l.path.map(toSheet),ids:[l.id,l.sink],link:true});
    const res=await fetch(source.imageUrl);
    if(!res.ok||!res.headers.get('content-type')?.startsWith('image/'))throw Error('Floor image unavailable.');
    sheets.push({name:session.floorName,image:await encode(await res.blob()),width:source.widthPoints,height:source.heightPoints,marks,lines,
      note:'Draft · Not for construction. 2 mm symbol checks do not verify outlets. Dashed links are schematic. Confirm heights, clearances and fittings.'});
  }
  await current();
  return {name:projectName+' · Plumbing proposal v'+study.version,sheets,
    dimensions:study.detection?.dimensions?.map(d=>d.handle+' · '+d.label+' · native '+d.native.toFixed(4)+' mm · difference '+d.delta.toFixed(4)+' mm · '+(d.explained?'DWG rounding, excluded from validation':'Review'))};
}
export function htmlProof(data:Proof){
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WPR · Interactive proof</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#15324b;background:#eff4f7;font:14px system-ui}header,nav{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:12px 2%}header{background:#102d45;color:white}header b{color:#77e4d1;letter-spacing:2px}header span{overflow-wrap:anywhere;flex:1}button,a,select,input{color:inherit;background:white;border:1px solid #c6d6de;border-radius:7px;font:600 14px system-ui;padding:8px;max-width:100%}button,a{cursor:pointer;text-decoration:none}button:hover,.active{background:#d7f6ef}a{color:#125962}main{display:grid;grid-template-columns:minmax(0,1fr) 310px;gap:12px;padding:0 2%}aside,svg{background:white;border:1px solid #ccdbe3;border-radius:10px;height:calc(100vh - 150px);min-height:320px}svg{width:100%;touch-action:none;cursor:grab}aside{overflow:auto;padding:14px}#results button{width:100%;text-align:left;font-weight:500;margin:3px 0;overflow-wrap:anywhere}input{width:100%}p{line-height:1.5}#detail{white-space:pre-line;background:#edf6fa;padding:10px;border-radius:6px}g[data-i]{cursor:pointer}summary{cursor:pointer;font-weight:bold;margin:10px 0}footer{padding:8px 2%;font-size:12px}@media(max-width:760px){main{display:block}svg{height:47vh;min-height:240px}aside{height:auto;min-height:0}header span{font-size:12px}nav{gap:4px}}
</style>
<header><b>WPR</b><span id="name"></span><a id="pdf" hidden>PDF for printing</a></header>
<nav><select aria-label="Sheet" id="sheet"></select><select aria-label="System" id="system"><option>Waste</option><option>Hot</option><option>Cold</option><option>Vent</option></select><button id="minus">−</button><button id="plus">+</button><button id="fit">Fit sheet</button><button id="area">Fit fixtures</button></nav>
<main><svg id="map" xmlns="http://www.w3.org/2000/svg"><image id="img"/><g id="layer"></g></svg><aside><strong id="summary"></strong><p id="note"></p><p id="detail"></p><input id="find" type="search" placeholder="Search this sheet"><details id="dims" hidden><summary>Dimension evidence</summary></details><div id="results"></div></aside></main><footer>Offline snapshot · Drag to pan · Scroll or use + and − to zoom · Select a result to focus</footer>
<script>
const data=${JSON.stringify(data).replaceAll('<','\\u003c')},$=id=>document.getElementById(id),map=$('map'),sys=$('system'),drawing=!data.pdf;
$('name').textContent=data.name;
if(data.pdf){$('pdf').hidden=false;$('pdf').href=data.pdf;$('pdf').download=data.name+'.pdf'}
sys.hidden=$('area').hidden=!drawing;
data.sheets.forEach((s,i)=>$('sheet').add(new Option(s.name,i)));
for(const d of data.dimensions||[]){$('dims').hidden=false;const p=document.createElement('p');p.textContent=d;$('dims').append(p)}
let s,x,y,z,chosen,drag;
function draw(){
 const w=map.clientWidth/z,h=map.clientHeight/z;
 x=Math.max(0,Math.min(x,s.width));y=Math.max(0,Math.min(y,s.height));
 map.setAttribute('viewBox',[x-w/2,y-h/2,w,h].join(' '));
 let html='';
 for(const l of s.lines)if(l.system===sys.value){
 const active=chosen&&l.ids.includes(chosen.id);
 html+='<polyline fill="none" stroke="'+(l.link?'#cd5200':active?'#0554d0':'#00796c')+'" stroke-width="'+((active?4:2.5)/z)+'" '+(l.link?'stroke-dasharray="'+6/z+' '+4/z+'"':'')+' points="'+l.path.map(p=>p.x+','+p.y).join(' ')+'"/>'}
 s.marks.forEach((m,i)=>{
 if(drawing?!m.systems.includes(sys.value):m!==chosen)return;
 html+='<g data-i="'+i+'" transform="translate('+m.point.x+' '+m.point.y+') scale('+1/z+')"><circle r="'+(m===chosen?15:11)+'" fill="'+(!drawing?'none':m.review?'#c44908':'#00695f')+'" stroke="'+(!drawing?'#db4312':m===chosen?'#062444':'white')+'" stroke-width="2"/>'+(drawing?'<text text-anchor="middle" y="4" fill="white" font-size="10">'+(i+1)+'</text>':'')+'</g>'});
 $('layer').innerHTML=html;
}
function fit(area){
 let a=0,b=0,c=s.width,d=s.height;
 if(area&&s.marks.length){const xs=s.marks.map(m=>m.point.x),ys=s.marks.map(m=>m.point.y);a=Math.min(...xs)-100;c=Math.max(...xs)+100;b=Math.min(...ys)-100;d=Math.max(...ys)+100}
 x=(a+c)/2;y=(b+d)/2;z=Math.min(map.clientWidth/(c-a),map.clientHeight/(d-b));draw()
}
function focusMark(m){
 chosen=m;x=m.point.x;y=m.point.y;
 if(drawing&&!m.systems.includes(sys.value))sys.value=m.systems[0];
 z=Math.max(z,Math.min(map.clientWidth,map.clientHeight)/(drawing?215:400));
 $('detail').textContent=m.id+' · '+m.detail;draw();list();if(innerWidth<761)map.scrollIntoView({block:'start'})
}
function list(){
 const box=$('results');box.replaceChildren();
 const items=s.marks.map((m,i)=>({m,i})).filter(({m})=>(m.id+' '+m.detail).toLowerCase().includes($('find').value.toLowerCase())).sort((a,b)=>Number(b.m.review)-Number(a.m.review));
 let n=0;function more(){
 for(const {m,i} of items.slice(n,n+100)){const button=document.createElement('button');button.textContent=drawing?(i+1)+' · '+m.id+' · '+m.detail.split(' · ')[0]+(m.review?' · Review':''):m.id;button.onclick=()=>focusMark(m);if(chosen===m)button.className='active';box.append(button)}
 n+=100;if(n<items.length){const next=document.createElement('button');next.textContent='More results';next.onclick=()=>{next.remove();more()};box.append(next)}
 }more()
}
function load(){
 s=data.sheets[$('sheet').selectedIndex];chosen=null;
 const img=$('img');img.setAttribute('href',s.image);img.setAttribute('width',s.width);img.setAttribute('height',s.height);img.setAttribute('opacity',drawing?.52:1);
 $('summary').textContent=drawing?s.marks.length+' fixtures · '+s.marks.filter(m=>m.review).length+' to review':s.name+' of '+data.sheets.length;
 $('note').textContent=s.note;$('detail').textContent=drawing?'Choose a fixture for pipe lengths and review evidence.':'Select printed text to locate it on the page.';$('find').value='';fit(drawing);list()
}
$('sheet').onchange=load;$('find').oninput=list;sys.onchange=()=>{if(chosen&&!chosen.systems.includes(sys.value)){chosen=null;$('detail').textContent='Choose a fixture.'}draw();list()};
$('fit').onclick=()=>fit(false);$('area').onclick=()=>fit(true);
function zoom(k){z=Math.min(25,Math.max(.01,z*k));draw()}
$('plus').onclick=()=>zoom(1.5);$('minus').onclick=()=>zoom(1/1.5);
map.onwheel=e=>{e.preventDefault();zoom(e.deltaY<0?1.22:1/1.22)};
map.onpointerdown=e=>{drag=[e.clientX,e.clientY,x,y,e.target.closest('[data-i]')?.dataset.i];map.setPointerCapture(e.pointerId)};
map.onpointermove=e=>{if(drag){x=drag[2]-(e.clientX-drag[0])/z;y=drag[3]-(e.clientY-drag[1])/z;draw()}};
map.onpointerup=e=>{if(drag&&drag[4]!=null&&Math.hypot(e.clientX-drag[0],e.clientY-drag[1])<7)focusMark(s.marks[drag[4]]);drag=null};map.onpointercancel=()=>drag=null;
window.onresize=draw;load()
</script></html>`;
}
export function downloadProof(proof:Proof){
  const html=htmlProof(proof);
  const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
  const a=document.createElement('a');
  a.href=url;
  a.download=proof.name.replace(/[^A-Za-z0-9._-]+/g,'-').slice(0,140)+'.html';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}
export function HtmlDownload({url,proposal}:{url?:string;proposal?:{projectId:string;study:PlumbingStudy}}){
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  async function run(){
    setBusy(true);setMessage('');
    try{
      const proof=proposal?await proposalProof(proposal.projectId,proposal.study):await fromPdf(await fetch(url!));
      downloadProof(proof);
      setMessage('HTML ready · '+proof.sheets.length+' sheets');
    }catch(e){setMessage(e instanceof Error?e.message:'Could not create HTML.')}
    finally{setBusy(false)}
  }
  return <><button type="button" className="secondary" disabled={busy} onClick={()=>void run()}>{busy?'Preparing HTML…':'Download interactive HTML'}</button>{message&&<small role="status">{message}</small>}</>;
}
