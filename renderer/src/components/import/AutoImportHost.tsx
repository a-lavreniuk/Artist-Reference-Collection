import { useEffect, useState, type ReactNode } from 'react';
import type { AutoImportSnapshot } from '@arc-main-shared/autoImport';
import { refreshAutoImportSnapshot, useAutoImportSnapshot, useAutoImportSubscription } from '../../hooks/useAutoImportSnapshot';
import { ARC_CARDS_CHANGED_EVENT } from '../../services/db';
import { formatBytes } from '../../utils/formatBytes';
import ArcCheckbox from '../ui/ArcCheckbox';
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
  const [expanded, setExpanded] = useState<string[]>([]);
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
      <p className="arc-modal__slot-text" aria-live="polite">
        К добавлению: {count} · {formatBytes(bytes)}
      </p>
      <div className="arc-auto-import-review-list">
        {folders.map((folder) => {
          const parts = folder.path.split(/[\\/]/).filter(Boolean);
          const name = parts[parts.length - 1] ?? folder.path;
          const checked = !excluded.includes(folder.id);
          const open = expanded.includes(folder.id);
          const detailsId = `auto-import-files-${folder.id}`;
          return (
            <section className="arc-auto-import-review-folder" key={folder.id}>
              <div className="arc-auto-import-review-row">
                {folders.length > 1 && (
                  <button type="button" className="arc-settings-check-row" role="checkbox"
                    aria-label={`Добавить файлы из ${folder.path}`} aria-checked={checked} disabled={busy}
                    onClick={() => setExcluded((previous) =>
                      checked ? [...previous, folder.id] : previous.filter((id) => id !== folder.id))}>
                    <ArcCheckbox checked={checked} />
                  </button>
                )}
                <div className="arc-auto-import-folder-name">
                  <div className="text-m arc-auto-import-ellipsis">{name}</div>
                  <div className="text-s hint">Файлов: {folder.pending} · {formatBytes(folder.pendingBytes)}</div>
                </div>
                <button type="button" className="btn btn-ghost btn-ds btn-s" aria-expanded={open}
                  aria-controls={detailsId} aria-label={`Файлы в папке ${name}`}
                  onClick={() => setExpanded((previous) =>
                    open ? previous.filter((id) => id !== folder.id) : [...previous, folder.id])}>
                  <span className="btn-ds__value">{open ? 'Свернуть' : 'Файлы'}</span>
                </button>
              </div>
              <div id={detailsId} hidden={!open} className="arc-auto-import-review-details">
                <p className="text-s hint arc-auto-import-path">{folder.path}</p>
                <ul className="arc-auto-import-review-files text-s">
                  {folder.pendingNames.map((file) => <li className="arc-auto-import-path" key={file}>{file}</li>)}
                </ul>
                {folder.pending > folder.pendingNames.length && (
                  <p className="text-s hint">Ещё {folder.pending - folder.pendingNames.length}</p>
                )}
              </div>
            </section>
          );
        })}
      </div>
      {!fits && <p role="status" className="text-s">На диске недостаточно места.</p>}
      {error && <p role="alert" className="text-s">{error}</p>}
      <p className="text-s hint arc-auto-import-review-note">При отмене файлы будут предложены при следующем запуске.</p>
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
