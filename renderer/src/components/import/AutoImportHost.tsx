import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AutoImportCommand, AutoImportSnapshot } from '@arc-main-shared/autoImport';
import { refreshAutoImportSnapshot, useAutoImportSnapshot, useAutoImportSubscription } from '../../hooks/useAutoImportSnapshot';
import { useOverlayMotion } from '../../motion';
import { ARC_CARDS_CHANGED_EVENT, invalidateTagsCache, notifyTagsChanged } from '../../services/db';
import { showAppNotification } from '../../services/notificationService';
import { hydrateArcNavbarIcons } from '../layout/navbarIconHydrate';
import ImportQueueToast from './ImportQueueToast';
import SourceFilesModal from './SourceFilesModal';

function useSourceDialogSlot(requested: boolean): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!requested) {
      setAvailable(false);
      return;
    }
    const check = () => setAvailable(!document.querySelector(
      '[aria-modal="true"]:not([data-auto-import-sources])'
    ));
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal'] });
    check();
    return () => observer.disconnect();
  }, [requested]);
  return requested && available;
}

function ReviewToast({ count, busy, onConfirm, onCancel }: {
  count: number; busy: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const ref = useOverlayMotion<HTMLDivElement>(true, { preset: 'fade-slide-up' });
  useLayoutEffect(() => {
    if (ref.current) void hydrateArcNavbarIcons(ref.current);
  }, [ref]);

  const noun = new Intl.PluralRules('ru').select(count);
  const files = noun === 'one' ? 'файл' : noun === 'few' ? 'файла' : 'файлов';
  return (
    <div className="demo-alert-host arc-auto-import-toast-host" aria-live="polite">
      <div ref={ref} className="arc-import-queue-toast arc-ui-kit-scope" data-btn-size="s">
        <span className="arc-auto-import-toast-icon arc-icon-download" data-arc-icon-size="m" aria-hidden="true" />
        <p className="arc-import-queue-toast__message">В папках автоимпорта найдено {count} {files}</p>
        <button type="button" className="btn btn-outline btn-ds arc-auto-import-toast-outline" disabled={busy} onClick={onCancel}>
          <span className="btn-ds__value">Отмена</span>
        </button>
        <button type="button" className="btn btn-brand btn-ds" disabled={busy} onClick={onConfirm}>
          <span className="btn-ds__value">Добавить</span>
        </button>
      </div>
    </div>
  );
}

export function AutoImportNotifications({ snapshot }: { snapshot: AutoImportSnapshot }) {
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [sourceRetry, setSourceRetry] = useState(0);
  const pendingAction = useRef(false);
  const folders = snapshot.folders.filter((folder) => folder.enabled && folder.available &&
    !folder.invalidAssignment && !folder.reviewDeferred && folder.pending > 0);
  const count = folders.reduce((sum, folder) => sum + folder.pending, 0);
  const progress = snapshot.progress;
  const waitingForFolder = !!progress && !snapshot.running &&
    !snapshot.folders.some((folder) => folder.enabled && folder.available && folder.queued);
  const canReview = snapshot.enabled && count > 0 &&
    (!progress || (waitingForFolder && !snapshot.paused && !snapshot.waitingForSpace));
  const queueStopped = !snapshot.running && (waitingForFolder || !snapshot.enabled || snapshot.paused || snapshot.waitingForSpace);
  const source = !progress || queueStopped ? snapshot.sourceRequests[0] : undefined;
  const showSource = useSourceDialogSlot(!!source);

  async function run(action: AutoImportCommand) {
    if (pendingAction.current) return;
    pendingAction.current = true;
    setBusy(true);
    try {
      const result = await window.arc?.autoImportAction?.({ ...action, libraryId: snapshot.libraryId });
      if (!result?.ok) throw new Error(result?.error ?? 'Автоимпорт недоступен');
    } catch (reason) {
      showAppNotification({ message: reason instanceof Error ? reason.message : String(reason), variant: 'danger' });
      setCancelling(false);
      if (action.type === 'sources') setSourceRetry((previous) => previous + 1);
    } finally {
      await refreshAutoImportSnapshot();
      pendingAction.current = false;
      setBusy(false);
    }
  }

  useEffect(() => { if (!progress) setCancelling(false); }, [progress]);

  const paused = !snapshot.enabled || snapshot.paused;
  const status = !snapshot.enabled ? 'Автоимпорт приостановлен'
    : snapshot.paused ? (snapshot.running ? 'Пауза после текущего файла…'
    : `Пауза · ${progress?.current ?? 0} из ${progress?.total ?? 0} карточек`)
    : snapshot.waitingForSpace ? 'На диске недостаточно места'
      : waitingForFolder
        ? 'Ожидание папки…' : undefined;

  return (
    <>
      {progress && <ImportQueueToast
        hostClassName="arc-auto-import-toast-host"
        progress={{ ...progress, etaMs: null, cancelling }}
        status={status}
        paused={paused && !snapshot.running || snapshot.waitingForSpace}
        busy={busy}
        onResume={snapshot.enabled && (snapshot.paused || snapshot.waitingForSpace)
          ? () => void run({ type: 'resume' }) : undefined}
        onPause={snapshot.enabled && !snapshot.paused && !snapshot.waitingForSpace
          ? () => void run({ type: 'pause' }) : undefined}
        onCancel={() => {
          if (busy) return;
          setCancelling(true);
          void run({ type: 'cancel' });
        }} />}
      {canReview && (
        <ReviewToast count={count} busy={busy}
          onCancel={() => void run({ type: 'defer-review', ids: folders.map(({ id }) => id) })}
          onConfirm={() => void run({ type: 'confirm', folders: folders.map(({ id, pendingToken }) => ({ id, token: pendingToken })) })} />
      )}
      {showSource && source && createPortal(
        <SourceFilesModal key={`${source.token}:${sourceRetry}`} fileCount={source.count} sourcePath={source.path} busy={busy}
          autoImport
          onKeep={() => void run({ type: 'sources', ...source, action: 'keep' })}
          onTrashSources={() => void run({ type: 'sources', ...source, action: 'trash' })} />,
        document.body
      )}
    </>
  );
}

export default function AutoImportHost({ children }: { children: ReactNode }) {
  useAutoImportSubscription();
  const snapshot = useAutoImportSnapshot();

  useEffect(() => window.arc?.onAutoImportCardsChanged?.(() => {
    invalidateTagsCache();
    notifyTagsChanged();
    window.dispatchEvent(new Event(ARC_CARDS_CHANGED_EVENT));
  }), []);

  return <>{children}{snapshot && <AutoImportNotifications key={snapshot.libraryId} snapshot={snapshot} />}</>;
}
