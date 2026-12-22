import {DrawingSetExport} from './drawing-set-export.tsx';
import type {ProjectDetails} from './projects.tsx';
import {RevisionHistory} from './revision-history.tsx';
import './review-export.css';

/** Saved drawings on the left, the one being reviewed beside it. */
export function ReviewExport({projectId,floors,floorId}:{projectId:string;floors:ProjectDetails['floors'];floorId:string|undefined}){
  const saved=floors.filter(f=>f.number);
  const open=floorId??(saved.find(f=>f.reviewStatus==='submitted')??saved.find(f=>f.reviewStatus!=='approved')??saved[0])?.id;
  return <main id="main-content" className="review-page">
    <DrawingSetExport projectId={projectId} floors={floors} open={open}/>
    {open?<RevisionHistory key={open} projectId={projectId} floorId={open} initial={floorId?undefined:saved.find(f=>f.id===open)?.number??undefined}/>:
      <section className="review-empty"><h2>Nothing to review yet</h2><p>When a floor has a saved revision, its drawing and checks show here.</p></section>}
  </main>;
}
