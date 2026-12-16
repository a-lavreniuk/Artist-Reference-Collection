import { useEffect, useState, type ReactNode } from 'react';
import type { AutoImportSnapshot } from '@arc-main-shared/autoImport';
import { refreshAutoImportSnapshot, useAutoImportSnapshot, useAutoImportSubscription } from '../../hooks/useAutoImportSnapshot';
import { ARC_CARDS_CHANGED_EVENT } from '../../services/db';
import { formatBytes } from '../../utils/formatBytes';
import SettingsCheckboxRow from '../settings/SettingsCheckboxRow';
import AutoImportDialog from './AutoImportDialog';

function useReviewSlot(requested: boolean): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!requested) {
      setAvailable(false);
      return;
    }
    const check = () => setAvailable(!document.querySelector(
      '[aria-modal="true"]:not([data-auto-import-dialog="auto-import-review"])'
    ));
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal'] });
    check();
    return () => observer.disconnect();
  }, [requested]);
  return requested && available;
}

function ImportReview({ snapshot }: { snapshot: AutoImportSnapshot }) {
  const [excluded, setExcluded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const folders = snapshot.folders.filter((folder) => folder.enabled && folder.available && folder.pending);
  const selected = folders.filter(({ id }) => !excluded.includes(id));
  const count = selected.reduce((sum, folder) => sum + folder.pending, 0);
  const bytes = selected.reduce((sum, folder) => sum + folder.pendingBytes, 0);
  const fits = snapshot.freeBytes === null || bytes <= snapshot.freeBytes;

  async function submit(confirm: boolean) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const libraryId = snapshot.libraryId;
      const command = confirm
        ? { type: 'confirm' as const, folders: selected.map(({ id, pendingToken }) => ({ id, token: pendingToken })) }
        : { type: 'defer-review' as const };
      const result = await window.arc?.autoImportAction?.({ ...command, libraryId });
      if (!result?.ok) throw new Error(result?.error ?? 'Автоимпорт недоступен');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      await refreshAutoImportSnapshot();
      setBusy(false);
    }
  }

  return (
    <AutoImportDialog
      id="auto-import-review"
      title="Добавить найденные файлы?"
      onClose={() => void submit(false)}
      busy={busy}
      actions={(close) => (
        <>
          <button type="button" className="btn btn-outline btn-ds" disabled={busy} onClick={close}>Отмена</button>
          <div className="arc-modal__footer-right">
            <button type="button" className="btn btn-brand btn-ds" disabled={busy || !count || !fits}
              onClick={() => void submit(true)}>Добавить файлы</button>
          </div>
        </>
      )}
    >
      <div className="arc-auto-import-modal-group">
        <p className="text-m" aria-live="polite">Файлов к добавлению — {count} · {formatBytes(bytes)}</p>
        {snapshot.freeBytes !== null && <p className="text-s hint">Свободно на диске — {formatBytes(snapshot.freeBytes)}</p>}
      </div>
      <div className="arc-auto-import-review-list">
        {folders.map((folder) => (
          <section className="arc-auto-import-modal-group" key={folder.id}>
            {folders.length > 1 ? (
              <SettingsCheckboxRow label={folder.path} checked={!excluded.includes(folder.id)} disabled={busy}
                onCheckedChange={(checked) => setExcluded((previous) =>
                  checked ? previous.filter((id) => id !== folder.id) : [...previous, folder.id])} />
            ) : <p className="text-m arc-auto-import-path">{folder.path}</p>}
            <p className="text-s hint">Файлов — {folder.pending} · {formatBytes(folder.pendingBytes)}</p>
            <ul className="arc-auto-import-review-files text-s">
              {folder.pendingNames.map((name) => <li className="arc-auto-import-path" key={name}>{name}</li>)}
            </ul>
            {folder.pending > folder.pendingNames.length && (
              <p className="text-s hint">Ещё файлов — {folder.pending - folder.pendingNames.length}</p>
            )}
          </section>
        ))}
      </div>
      {!fits && <p role="status" className="text-s">На диске недостаточно места.</p>}
      {error && <p role="alert" className="text-s">{error}</p>}
      <p className="text-s hint">При отмене ARC снова предложит добавить файлы после перезапуска.</p>
    </AutoImportDialog>
  );
}

export default function AutoImportHost({ children }: { children: ReactNode }) {
  useAutoImportSubscription();
  const snapshot = useAutoImportSnapshot();
  const pendingReview = snapshot?.enabled && !snapshot.reviewDeferred &&
    snapshot.folders.some((folder) => folder.enabled && folder.available && folder.pending);
  const showReview = useReviewSlot(!!pendingReview);

  useEffect(() => window.arc?.onAutoImportCardsChanged?.(() => {
    window.dispatchEvent(new Event(ARC_CARDS_CHANGED_EVENT));
  }), []);

  return (
    <>
      {children}
      {showReview && snapshot && <ImportReview key={snapshot.libraryId} snapshot={snapshot} />}
    </>
  );
}
