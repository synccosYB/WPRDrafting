import {useState} from 'react';
import {DrawingSetExport} from './drawing-set-export.tsx';
import type {ProjectDetails} from './projects.tsx';
import {GeneratedList,GeneratedReview} from './generated-review.tsx';
import {RevisionHistory} from './revision-history.tsx';
import './review-export.css';

/** Saved drawings on the left, the one being reviewed beside it. */
export function ReviewExport({projectId,floors,floorId}:{projectId:string;floors:ProjectDetails['floors'];floorId:string|undefined}){
  const saved=floors.filter(f=>f.number);
  const generated=new URLSearchParams(location.search).get('generated')??undefined;
  const open=generated?undefined:floorId??(saved.find(f=>f.reviewStatus==='submitted')??saved.find(f=>f.reviewStatus!=='approved')??saved[0])?.id;
  // Reload the list once a decision is saved, so its status matches the open floor.
  const [decisions,count]=useState(0);
  return <main id="main-content" className="review-page">
    <DrawingSetExport projectId={projectId} floors={floors} open={open}><GeneratedList key={decisions} projectId={projectId} open={generated}/></DrawingSetExport>
    {generated?<GeneratedReview key={generated} id={generated} decided={()=>count(n=>n+1)}/>:open?<RevisionHistory key={open} projectId={projectId} floorId={open} initial={floorId?undefined:saved.find(f=>f.id===open)?.number??undefined}/>:
      <section className="review-empty"><h2>Nothing to review yet</h2><p>Send generated drawings for review, or save a drawing revision, and it shows here.</p></section>}
  </main>;
}
