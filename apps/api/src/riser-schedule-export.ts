import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { RiserSchedule } from '../../../src/domain/riser-schedule.ts';

const display=(n:number|null)=>n===null?'Incomplete':String(n);
const numeric=(n:number|null)=>n??'Incomplete';
export function scheduleRows(schedule:RiserSchedule,project:string):(string|number)[][]{
  return [
    ['WPR Drafting - Riser schedule',project,'Draft version',schedule.version],
    ['Risers',schedule.totals.risers,'Unique floor fixtures',schedule.totals.fixtures,'Cold WSFU',numeric(schedule.totals.cold),'Hot WSFU',numeric(schedule.totals.hot),'HWR risers',schedule.totals.hwr],
    ['Engineering review required. HWR excluded from supply totals.'],
    ['Riser','Pair','System','Zone','Floor','Fixtures','Cold WSFU','Hot WSFU','Feed','Placement','Review notes'],
    ...schedule.rows.flatMap(r=>[...r.floors.map(l=>[l.name,l.pair??'',l.system,l.zone,l.floor,l.fixtures,l.system==='HWR'?'HWR review':numeric(l.cold),l.system==='HWR'?'HWR review':numeric(l.hot),l.feed?'Linked':'Missing',l.confirmed?'Confirmed':'Pending',r.issues.join('; ')]),[r.name,'','','','TOTAL',r.fixtures,numeric(r.cold),numeric(r.hot),'','','']])
  ];
}
function xml(value:string){return Array.from(value).filter(c=>c.charCodeAt(0)>=32||c==='\t'||c==='\n'||c==='\r').join('').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function crc32(bytes:Buffer){let c=0xffffffff;for(const byte of bytes){c^=byte;for(let bit=0;bit<8;bit++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
/** Minimal standards-compliant, uncompressed OOXML ZIP; no external spreadsheet package. */
function zip(files:Record<string,string>){
 const data:Buffer[]=[],directory:Buffer[]=[];let offset=0;
 for(const [path,content] of Object.entries(files)){
   const name=Buffer.from(path),bytes=Buffer.from(content),crc=crc32(bytes);
   const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt32LE(crc,14);h.writeUInt32LE(bytes.length,18);h.writeUInt32LE(bytes.length,22);h.writeUInt16LE(name.length,26);
   const d=Buffer.alloc(46);d.writeUInt32LE(0x02014b50);d.writeUInt16LE(20,4);d.writeUInt16LE(20,6);d.writeUInt32LE(crc,16);d.writeUInt32LE(bytes.length,20);d.writeUInt32LE(bytes.length,24);d.writeUInt16LE(name.length,28);d.writeUInt32LE(offset,42);
   data.push(h,name,bytes);directory.push(d,name);offset+=h.length+name.length+bytes.length;
 }
 const central=Buffer.concat(directory),tail=Buffer.alloc(22);tail.writeUInt32LE(0x06054b50);tail.writeUInt16LE(Object.keys(files).length,8);tail.writeUInt16LE(Object.keys(files).length,10);tail.writeUInt32LE(central.length,12);tail.writeUInt32LE(offset,16);
 return Buffer.concat([...data,central,tail]);
}
export function scheduleXlsx(schedule:RiserSchedule,project:string){
 const rows=scheduleRows(schedule,project).map((row,i)=>'<row r="'+(i+1)+'">'+row.map((value,j)=>typeof value==='number'?'<c r="'+String.fromCharCode(65+j)+(i+1)+'"><v>'+value+'</v></c>':'<c r="'+String.fromCharCode(65+j)+(i+1)+'" t="inlineStr"><is><t xml:space="preserve">'+xml(value)+'</t></is></c>').join('')+'</row>').join('');
 return zip({
 '[Content_Types].xml':'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
 '_rels/.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
 'xl/workbook.xml':'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Riser schedule" sheetId="1" r:id="rId1"/></sheets></workbook>',
 'xl/_rels/workbook.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
 'xl/worksheets/sheet1.xml':'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="4" width="16" customWidth="1"/><col min="5" max="5" width="28" customWidth="1"/><col min="6" max="10" width="16" customWidth="1"/><col min="11" max="11" width="70" customWidth="1"/></cols><sheetData>'+rows+'</sheetData></worksheet>'
 });
}
export async function schedulePdf(schedule:RiserSchedule,project:string){
 const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),bold=await pdf.embedFont(StandardFonts.HelveticaBold);
 const rows=scheduleRows(schedule,project),columns=[76,57,54,48,135,49,75,75,55,65,215],width=columns.reduce((a,b)=>a+b,0)+32;
 const safe=(value:string)=>[...value].map(c=>{try{font.encodeText(c);return c;}catch{return '?';}}).join('');
 const trim=(value:string,max:number)=>{let s=safe(value);while(s.length&&font.widthOfTextAtSize(s,8)>max)s=s.slice(0,-1);return s===value?s:s.slice(0,-1)+'…';};
 let page=pdf.addPage([width,612]),y=0;
 function heading(){page.drawText(trim('WPR Drafting | '+project+' | Riser schedule | Draft v'+schedule.version,width-32),{x:16,y:582,size:13,font:bold});page.drawText('Engineering review required; HWR excluded from supply totals.',{x:16,y:565,size:9,font});y=545;}
 function row(values:(string|number)[],header=false){let x=16;for(let i=0;i<values.length;i++){const w=columns[i]??70;page.drawText(trim(String(values[i]),w-4),{x,y,size:8,font:header?bold:font,color:rgb(0.1,0.17,0.25)});x+=w;}y-=17;}
 heading();row(['Risers: '+schedule.totals.risers,'Fixtures: '+schedule.totals.fixtures,'Cold: '+display(schedule.totals.cold),'Hot: '+display(schedule.totals.hot),'HWR: '+schedule.totals.hwr]);row(rows[3]!,true);
 for(const r of rows.slice(4)){if(y<30){page=pdf.addPage([width,612]);heading();row(rows[3]!,true);}row(r);}
 return Buffer.from(await pdf.save());
}
