/** The same drawing without the drafting marks, for reading on screen. Downloads and review records always keep the full sheet. */
export function plainSheet(svg:string):string{
  const placed:{x:number;y:number;w:number}[]=[];
  /** The part's name beside it, or on a free line above or below. */
  const label=(x:number,y:number,name:string)=>{
    const w=name.length*size*.56;
    const spot=[0,2.4,-1.1,3.5].map(k=>y+k*size).find(at=>!placed.some(p=>Math.abs(p.y-at)<size&&x<p.x+p.w&&x+w>p.x))??y;
    placed.push({x,y:spot,w});
    return '<text x="'+x+'" y="'+spot+'" font-size="'+size+'" font-weight="600" stroke="white" stroke-width="2" paint-order="stroke">'+name+'</text>';
  };
  return svg
    // Plan crossings are listed beside the drawing. The diamonds hide the pipes under them.
    .replace(/<g><title>[^<]*<\/title><path d="[^"]*" stroke="#b24200"[^>]*\/><text[^>]*>[^<]*<\/text><\/g>/g,'')
    // Part lengths, their leader lines, and the small lines of notes around the plan.
    .replace(/<text[^>]*>[A-Z]+-D\d{3}(?: [^<]*)?<\/text>/g,'')
    .replace(/<path stroke="[^"]*" stroke-width="\.7" d="[^"]*"\/>/g,'')
    .replace(/<text x="[^"]*" y="[^"]*" font-size="(?:5|6|8|9)"(?: font-weight="700")?(?: fill="[^"]*")?>[^<]*<\/text>/g,'')
    // Trial sizing marks.
    .replace(/<circle [^>]*r="(?:1\.3|3|8|9)"[^>]*><title>[^<]*<\/title><\/circle>/g,'')
    .replace(/<g><title>[^<]*<\/title><path [^>]*stroke="#be123c"[^>]*\/><circle [^>]*\/><\/g>/g,'')
    // Name the part in words instead of its code.
    .replace(/(<g fill="[^"]*"><title>([^<]*)<\/title><path [^>]*\/>)<text x="([^"]*)" y="([^"]*)"[^>]*>[^<]*<\/text>/g,
      (_,part:string,title:string,x:string,y:string)=>part+label(Number(x),Number(y),title.split(' / ')[0]!.replace(/^Domestic | candidate$/g,'').replace(/^w/,'W')))
    .replace(/ stroke-dasharray="6 3"/g,'');
}
const size=9;

export type Frame={x:number;y:number;w:number;h:number};
/** The drawing area of a sheet, in the same units as its geometry. */
export function sheetFrame(svg:string):Frame|null{
  const [x,y,w,h]=(/viewBox="([^"]+)"/.exec(svg)?.[1]??'').split(' ').map(Number);
  return [x,y,w,h].every(Number.isFinite)&&w!>0&&h!>0?{x:x!,y:y!,w:w!,h:h!}:null;
}
