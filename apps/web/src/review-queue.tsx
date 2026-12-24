import { useState } from 'react';
import { useLoad } from './api.ts';
import { GeneratedQueue } from './generated-review.tsx';
import { LoadState } from './projects.tsx';

type QueueEntry = {
  id: string;
  projectId: string;
  projectName: string;
  floorId: string;
  floorName: string;
  revision: number;
  submittedBy: string;
  date: string;
};

const dateFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', dateStyle: 'short' });

export function ReviewQueue() {
  const [page, setPage] = useState(1);
  const queue = useLoad<{ submissions: QueueEntry[]; hasNext: boolean }>(`/reviews?page=${page}`);
  return <section>
    <header className="page-title"><h1>Drawing reviews</h1></header>
    {queue.data&&<div className="workflow-note">{queue.data.submissions.length?'Open a submitted revision to check the drawing and accuracy results before deciding.':page===1?<a href="/projects">No saved revisions waiting · Return to projects →</a>:'Use Previous to return to earlier submissions.'}</div>}
    <GeneratedQueue />
    <div className="panel revision-panel">
      {!queue.data ? <div className="revision-pages"><LoadState {...queue} /></div> :
        queue.data.submissions.length ? <table className="responsive-table" role="table">
          <thead role="rowgroup"><tr role="row">
            <th role="columnheader">Drawing</th><th role="columnheader">Submitted by</th><th role="columnheader">Date</th>
          </tr></thead>
          <tbody role="rowgroup">{queue.data.submissions.map((item) => <tr key={item.id} role="row">
            <td role="cell" className="primary-cell">
              <a href={`/projects/${item.projectId}/floors/${item.floorId}/revisions?revision=${item.revision}`}>
                {item.projectName} · {item.floorName} · Revision {item.revision}
              </a>
            </td>
            <td role="cell" data-label="Submitted by">{item.submittedBy}</td>
            <td role="cell" data-label="Date">{dateFormat.format(new Date(item.date))}</td>
          </tr>)}</tbody>
        </table> : <p className="empty-state">No saved revisions are waiting for your review.</p>}
      {(page > 1 || queue.data?.hasNext) && <nav className="actions revision-pages" aria-label="Review pages">
        <button type="button" className="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page}</span>
        <button type="button" className="secondary" disabled={!queue.data?.hasNext} onClick={() => setPage(page + 1)}>Next</button>
      </nav>}
    </div>
  </section>;
}
