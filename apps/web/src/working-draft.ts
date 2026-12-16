import { useEffect, useRef, useState } from 'react';
import type { DraftEdits, DraftSession } from '../../../src/domain/drawing.ts';
import { api } from './api.ts';

export const emptyDraft: DraftEdits = { edits: [] };

export function recoverDraft(session: DraftSession): DraftEdits {
  const draft = session.workingDraft;
  return draft?.content.edits.length && draft.baseRevision === (session.revision?.number ?? 0) &&
    draft.mappingVersion === session.mapping.version && draft.calibrationId === session.calibrationId
    ? draft.content : emptyDraft;
}

export function useWorkingDraft(path: string, session: DraftSession, content: DraftEdits, savingRevision: boolean) {
  const baseRevision = session.revision?.number ?? 0;
  const mappingVersion = session.mapping.version;
  const calibrationId = session.calibrationId;
  const initial = session.workingDraft;
  const [saved, setSaved] = useState(() => recoverDraft(session));
  const [version, setVersion] = useState<string | null>(() => initial?.version ?? null);
  const [stale, setStale] = useState(() => Boolean(initial?.content.edits.length && saved === emptyDraft));
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const pending = useRef<{ content: DraftEdits; requestId: string } | null>(null);
  const dirty = saved.edits !== content.edits || saved.aiStage !== content.aiStage || pending.current !== null;

  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    function retryOnline() { setError(''); }
    window.addEventListener('online', retryOnline);
    return () => window.removeEventListener('online', retryOnline);
  }, []);

  useEffect(() => {
    if (syncing || savingRevision || error || (!discarding && (stale || !dirty))) return;
    const timer = window.setTimeout(() => {
      // Retry the previous request first if the server may already have saved it.
      const attempt = pending.current ?? { requestId: crypto.randomUUID(), content: discarding ? emptyDraft : content };
      pending.current = attempt;
      setSyncing(true);
      void api<{ version: string }>(path + '/working-draft', {
        method: 'POST',
        headers: { 'X-WPR-Request': '1', 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ baseRevision, mappingVersion, calibrationId, previousVersion: version, ...attempt }),
      }).then((result) => {
        pending.current = null;
        setVersion(result.version);
        setSaved(attempt.content);
        if (discarding) setStale(false);
      }).catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : 'Could not autosave the draft.');
      }).finally(() => {
        setSyncing(false);
        setDiscarding(false);
      });
    }, discarding || pending.current ? 0 : 400);
    return () => window.clearTimeout(timer);
  }, [baseRevision, calibrationId, content, dirty, discarding, error, mappingVersion, path, savingRevision, stale, syncing, version]);

  function revisionSaved() {
    pending.current = null;
    setSaved(emptyDraft);
    setVersion(null);
    setError('');
    setStale(false);
  }

  return {
    version, stale, dirty, syncing, error, revisionSaved,
    retry() { setError(''); },
    discard() { setError(''); setDiscarding(true); },
  };
}
