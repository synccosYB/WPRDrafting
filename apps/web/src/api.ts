import { useEffect, useRef, useState } from 'react';

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  // The sheet endpoint stores receipts. Replay the identical request only once.
  const sheetSave = options?.method === 'POST' && /\/plan-sets\/[^/]+\/sheets\/\d+$/.test(path)
    && typeof options.body === 'string' && options.body.includes('"requestId":');
  const send = () => fetch(`/api${path}`, options);
  let response: Response;
  if (sheetSave) {
    const first = await send().catch(() => null);
    if (!first || [408,502,503,504].includes(first.status)) {
      await new Promise(resolve => setTimeout(resolve, 900));
      response = await send().catch(() => { throw new ApiError(0, 'Save unconfirmed. Reconnect and retry without changing the fields.'); });
    } else response = first;
  } else response = await send();
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { message?: string };
    throw new ApiError(response.status, body.message || (sheetSave ? `Save unconfirmed (HTTP ${response.status}). Retry without changing the fields.` : 'Could not reach WPR Drafting. Try again.'));
  }
  return response.json() as Promise<T>;
}

export function useLoad<T>(path: string, retainOnRefresh=false) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: T; error?: Error }>();
  const key = `${path}:${attempt}`;
  useEffect(() => {
    const controller = new AbortController();
    void api<T>(path, { signal: controller.signal }).then(
      (data) => setResult({ key, data }),
      (error: Error) => { if (!controller.signal.aborted) setResult({ key, error }); },
    );
    return () => controller.abort();
  }, [key, path]);
  return { ...(result?.key === key || (retainOnRefresh && result?.data && result.key.startsWith(path+":")) ? result : {}), reload: () => setAttempt((value) => value + 1) };
}

export function useWrite() {
  const history = useRef<{ payload: string; requestId: string } | undefined>(undefined);
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run<T>(path: string, body: Record<string, unknown>, onSuccess: (data: T) => void, keepalive=false) {
    if (active.current) return;
    const payload = JSON.stringify([path, body]);
    if (history.current?.payload !== payload) history.current = { payload, requestId: crypto.randomUUID() };
    active.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await api<T>(path, {
        method: 'POST', keepalive,
        headers: { 'X-WPR-Request': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, requestId: history.current.requestId }),
      });
      history.current = undefined;
      onSuccess(result);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save. Try again.');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return { run, busy, error, clearError: () => setError('') };
}

export type Account = { id: string; name: string; email: string; role: 'admin' | 'drafter'; active: boolean; canReviewDrawings: boolean; isSuperAdmin?: boolean };

