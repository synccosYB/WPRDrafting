// Shared viewport in plotted sheet units. Never used for placement or sign-off.
export function floorBand(w:number,h:number,points:readonly {x:number;y:number}[]){
  let left=w,right=0,top=h,bottom=0;
  for(const {x,y} of points){
    if(!(x>=0&&x<=w&&y>=0&&y<=h))continue;
    left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
  }
  if(left>right)return null;
  // A calibration point locates a floor, but does not establish its horizontal extent.
  // Keep the entire sheet width and fit the vertical band containing the saved points.
  const width=w;
  const x=0;
  const height=Math.min(h,Math.max(h/2,(bottom-top)*1.25));
  const y=bottom<h*.45?0:top>h*.55?h-height:
    Math.max(0,Math.min(h-height,(top+bottom-height)/2));
  return {x,y,width,height};
}
