import type {ReactNode} from 'react';
import {draftHref,type FlowDraft,type FlowFacts} from '../../../src/domain/project-flow.ts';
import {reviewLabels} from '../../../src/domain/review.ts';
import {DraftList,DraftPreview} from './draft-review.tsx';
import {DrawingSetExport} from './drawing-set-export.tsx';
import {GeneratedReview} from './generated-review.tsx';
import type {ProjectDetails} from './projects.tsx';
import {RevisionHistory} from './revision-history.tsx';
import './review-export.css';

type Floors=ProjectDetails['floors'];
const tone={draft:'',submitted:' info',approved:' success',rejected:' danger'} as const;
const order={rejected:0,draft:1,submitted:2,approved:3} as const;

/** Generated drawings first, then the ones made by hand. The open one is beside the list. */
export function ReviewPage({projectId,floors,floorId,facts,reload}:{projectId:string;floors:Floors;floorId:string|undefined;facts:FlowFacts;reload:()=>void}){
  const params=new URLSearchParams(location.search);
  const {drafts}=facts,saved=floors.filter(f=>f.number),generated=params.get('generated')??undefined;
  const asked=generated?drafts.find(d=>d.submissionId===generated):drafts.find(d=>d.sheetId===params.get('sheet')&&d.viewport===params.get('viewport'));
  const draft=asked??(generated||floorId?undefined:[...drafts].sort((a,b)=>order[a.status]-order[b.status])[0]);
  const submission=generated??draft?.submissionId??undefined;
  const hand=floorId??(submission||draft?undefined:(saved.find(f=>f.reviewStatus==='submitted')??saved.find(f=>f.reviewStatus!=='approved')??saved[0])?.id);
  const byHand=<ul>{[...saved].reverse().map(f=><li key={f.id} aria-current={hand===f.id?'true':undefined}><div>
    <a href={'/projects/'+projectId+'/floors/'+f.id+'/revisions?revision='+f.number}><b>{f.name}</b><small>Revision {f.number}</small></a>
    <span className={'chip'+tone[f.reviewStatus]}>{f.reviewStatus==='draft'?'Not sent':reviewLabels[f.reviewStatus]}</span></div></li>)}</ul>;
  return <main id="main-content" className="review-page">
    <section className="split-side" aria-label="Drawings to review">
      <div className="split-head"><h1>Review</h1><p>{drafts.length?'Open a floor, look through its drawings and send it to a reviewer.':saved.length?'Open a drawing to check it and send it to a reviewer.':'Drawings show here as soon as they are generated.'}</p></div>
      {!!drafts.length&&<DraftList projectId={projectId} drafts={drafts} open={draft}/>}
      {!!saved.length&&(drafts.length?<details className="saved-drawings by-hand" open={!!hand}><summary>Drawn by hand ({saved.length})</summary>{byHand}</details>:<section className="saved-drawings" aria-label="Drawn by hand">{byHand}</section>)}
    </section>
    {submission?<GeneratedReview key={submission} id={submission} decided={reload}/>:draft?<DraftPreview key={draft.sheetId+draft.viewport} projectId={projectId} draft={draft}/>:
      hand?<RevisionHistory key={hand} projectId={projectId} floorId={hand} initial={floorId?undefined:saved.find(f=>f.id===hand)?.number??undefined}/>:
      <Empty title="Nothing to review yet" href={'/projects/'+projectId+'?tab=drafting'} action="Go to Generate">Generate the drawings first. They are saved and show here.</Empty>}
  </main>;
}

/** Approved generated drawings, and the drawing set made by hand. */
export function ExportPage({projectId,floors,facts}:{projectId:string;floors:Floors;facts:FlowFacts}){
  const {drafts}=facts,approved=drafts.filter(d=>d.status==='approved'),waiting=drafts.filter(d=>d.status!=='approved');
  const saved=floors.some(f=>f.number);
  const file=(d:FlowDraft,format:string)=>'/api/generated-reviews/'+d.submissionId+'/'+format;
  return <main id="main-content" className={'export-page'+(saved?' with-hand':'')}>
    <section className="export-main" aria-label="Generated drawings">
      <h1>Export</h1>
      {!drafts.length?<Empty title={saved?'No generated drawings':'Nothing to export yet'} href={'/projects/'+projectId+'?tab=drafting'} action="Go to Generate">Generated drawings can be downloaded here once a reviewer approves them.</Empty>:<>
        <p>{approved.length} of {drafts.length} generated floors approved. Each download has every approved sheet.</p>
        <ul className="export-list">{[...approved,...waiting].map(d=><li key={d.sheetId+d.viewport}><b>{d.title}</b>
          {d.status==='approved'?<div className="actions"><a className="button-link primary" href={file(d,'pdf')}>Download PDF</a><a className="button-link" href={file(d,'cad')}>CAD and PDF</a></div>:
            <><span className={'chip'+tone[d.status]}>{d.status==='draft'?'Not sent':reviewLabels[d.status]}</span><a href={draftHref(projectId,d)}>Open in Review</a></>}</li>)}</ul></>}
    </section>
    {saved&&<DrawingSetExport projectId={projectId} floors={floors}/>}
  </main>;
}
function Empty({title,href,action,children}:{title:string;href:string;action:string;children:ReactNode}){
  return <section className="review-empty"><h2>{title}</h2><p>{children}</p><a className="button-link" href={href}>{action}</a></section>;
}
