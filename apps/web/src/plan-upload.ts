import { maxPlanBytes, planChunkBytes } from '../../../src/domain/plan-sheets.ts';
import { api, ApiError } from './api.ts';

type UploadState = { received: number; total: number; planSetId: string | null };

function uploadPart(path: string, file: File, requestId: string, offset: number, progress: (received: number) => void): Promise<UploadState> {
  const chunk = file.slice(offset, offset + planChunkBytes, /\.dwg$/i.test(file.name) ? 'application/octet-stream' : 'application/pdf');
  const body = new FormData();
  body.append('requestId', requestId);
  body.append('name', file.name);
  body.append('offset', String(offset));
  body.append('total', String(file.size));
  body.append('file', chunk, file.name);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}`);
    xhr.responseType = 'json';
    xhr.setRequestHeader('X-WPR-Request', '1');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) progress(offset + chunk.size * event.loaded / event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response) resolve(xhr.response as UploadState);
      else reject(new ApiError(xhr.status, xhr.response?.message ?? 'Plan upload failed. Try again.'));
    };
    xhr.onerror = () => reject(new Error('Connection lost. Try again to resume the upload.'));
    xhr.timeout = 60_000;
    xhr.ontimeout = () => reject(new Error('Upload timed out. Try again to resume.'));
    xhr.send(body);
  });
}

function storedId(key: string, fallback?: string) {
  let stored: string | null = null;
  try { stored = localStorage.getItem(key); } catch { /* In-memory retries still work. */ }
  const id = fallback ?? stored ?? crypto.randomUUID();
  try { localStorage.setItem(key, id); } catch { /* Browsers can disallow local storage. */ }
  return id;
}

export type PlanUploadJob = { file: File; requestId?: string; resumeKey?: string };

export async function uploadPlanFile(
  path: string,
  job: PlanUploadJob,
  update: (status: string, percent: number) => void,
  completed?: Map<string,string>,
) {
  const { file } = job;
  if (!/\.(?:pdf|dwg)$/i.test(file.name) || file.size === 0 || file.size > maxPlanBytes) {
    throw new ApiError(422, 'Choose a PDF or DWG no larger than 100 MB.');
  }
  if (!job.resumeKey) {
    update('Checking file…', 0);
    const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    const fingerprint = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
    job.resumeKey = `wpr-plan-upload:${path}:${file.name}:${fingerprint}`;
  }
  const digest=job.resumeKey.slice(-64);
  const existing=completed?.get(digest);
  if(existing)return {id:existing,duplicate:true};
  const requestId = storedId(job.resumeKey, job.requestId);
  job.requestId = requestId;
  const uploadPath = `${path}/uploads/${requestId}`;
  const progress = (loaded: number) => update('Uploading…', Math.floor(loaded / file.size * 100));

  let state = await api<UploadState>(uploadPath).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return { received: 0, total: file.size, planSetId: null };
    throw error;
  });
  if (state.total !== file.size) throw new Error('The selected file does not match the saved upload.');
  progress(state.received);
  while (state.received < state.total) {
    const next = await uploadPart(path, file, requestId, state.received, progress);
    if (next.received <= state.received) throw new Error('The upload did not advance. Try again to resume.');
    state = next;
  }
  update(/\.dwg$/i.test(file.name) ? 'Reading DWG geometry and preparing previews…' : 'Indexing sheets…', 100);
  const result = state.planSetId ? { id: state.planSetId } : await api<{ id: string }>(`${uploadPath}/finish`, {
    method: 'POST', headers: { 'X-WPR-Request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId }),
  });
  try { localStorage.removeItem(job.resumeKey); } catch { /* Upload already succeeded. */ }
  completed?.set(digest,result.id);
  return result;
}
