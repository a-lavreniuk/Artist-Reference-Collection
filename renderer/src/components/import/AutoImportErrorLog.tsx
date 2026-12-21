import { useEffect, useRef, useState } from 'react';
import type { AutoImportCommand, AutoImportErrorEntry, AutoImportErrorKind, AutoImportErrorPage, AutoImportSnapshot } from '@arc-main-shared/autoImport';
import AutoImportDialog from './AutoImportDialog';
import { baseNameFromPath } from '../../import/importQueue';

const LABELS: Record<AutoImportErrorKind, string> = {
  'scan-folder': 'Сканирование папки',
  'scan-file': 'Чтение файла',
  watch: 'Отслеживание папки',
  import: 'Добавление файла',
  assignment: 'Метки и коллекции',
  sources: 'Удаление исходника',
  space: 'Место на диске',
  changed: 'Исходник изменился'
};

function dateLabel(value: string | null): string {
  return value ? new Date(value).toLocaleString('ru-RU') : 'Дата не сохранена';
}

function entryAction(entry: AutoImportErrorEntry, snapshot: AutoImportSnapshot): { label: string; command: AutoImportCommand } | { label: string; editId: string } | null {
  if (entry.resolvedAt) return null;
  const folder = snapshot.folders.find((item) => item.id === entry.folderId);
  if (entry.kind === 'sources' && entry.jobId) {
    return { label: 'Повторить удаление', command: { type: 'retry-error', errorId: entry.id } };
  }
  if (!snapshot.enabled || !folder?.enabled) return null;
  if (entry.kind === 'assignment' && (folder.invalidAssignment || !entry.jobId)) {
    return { label: 'Изменить настройки', editId: folder.id };
  }
  if ((entry.kind === 'import' || entry.kind === 'assignment') && entry.jobId) {
    return { label: 'Повторить импорт', command: { type: 'retry-error', errorId: entry.id } };
  }
  if (entry.kind === 'space' && snapshot.waitingForSpace) {
    return { label: 'Продолжить импорт', command: { type: 'resume' } };
  }
  return { label: 'Сканировать снова', command: { type: 'scan', ids: [folder.id] } };
}

export default function AutoImportErrorLog({ snapshot, folderId, onClose, run, onEdit, busy, actionError }: {
  snapshot: AutoImportSnapshot; folderId?: string; onClose: () => void;
  run: (command: AutoImportCommand) => void; onEdit: (id: string) => void; busy: boolean; actionError: string;
}) {
  const folder = snapshot.folders.find((item) => item.id === folderId);
  const total = folder?.errorCount ?? snapshot.errorCount;
  const active = folder?.activeErrorCount ?? snapshot.activeErrorCount;
  const [activeOnly, setActiveOnly] = useState(active > 0);
  const [page, setPage] = useState<AutoImportErrorPage>({ entries: [], nextBeforeId: null });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [copied, setCopied] = useState(false);
  const [copying, setCopying] = useState(false);
  const generation = useRef(0);

  async function load(beforeId?: number) {
    const request = ++generation.current;
    setLoading(true);
    setLoadError('');
    setCopied(false);
    try {
      const result = await window.arc?.autoImportErrors?.({ libraryId: snapshot.libraryId, folderId, activeOnly, beforeId });
      if (!result) throw new Error('Журнал ошибок недоступен');
      if (request !== generation.current) return;
      setPage((previous) => ({
        entries: beforeId ? [...previous.entries, ...result.entries] : result.entries,
        nextBeforeId: result.nextBeforeId
      }));
    } catch (reason) {
      if (request === generation.current) setLoadError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }

  useEffect(() => {
    setPage({ entries: [], nextBeforeId: null });
    void load();
    return () => { generation.current += 1; };
  }, [snapshot.libraryId, folderId, activeOnly, total, active]);

  async function copy() {
    const request = generation.current;
    setCopying(true);
    setLoadError('');
    try {
      const entries: AutoImportErrorEntry[] = [];
      let beforeId: number | undefined;
      do {
        const result = await window.arc?.autoImportErrors?.({ libraryId: snapshot.libraryId, folderId, activeOnly, beforeId });
        if (!result) throw new Error('Журнал ошибок недоступен');
        if (request !== generation.current) return;
        entries.push(...result.entries);
        beforeId = result.nextBeforeId ?? undefined;
      } while (beforeId !== undefined);
      await navigator.clipboard.writeText(entries.map((entry) =>
        [dateLabel(entry.occurredAt), LABELS[entry.kind], entry.path, entry.message,
          entry.resolvedAt ? 'В истории' : 'Текущая ошибка'].join('\n')
      ).join('\n\n'));
      setCopied(true);
    } catch {
      setLoadError('Не удалось скопировать журнал');
    } finally {
      setCopying(false);
    }
  }

  return (
    <AutoImportDialog id="auto-import-error-log" title="Журнал ошибок" onClose={onClose} busy={busy}
      actions={(close) => <><button type="button" className="btn btn-outline btn-ds"
        disabled={!page.entries.length || loading || copying} onClick={() => void copy()}>
        <span className="btn-ds__value">{copied ? 'Скопировано' : copying ? 'Копирование…' : 'Скопировать журнал'}</span>
      </button><div className="arc-modal__footer-right"><button type="button" className="btn btn-brand btn-ds" onClick={close} disabled={busy}>
        <span className="btn-ds__value">Закрыть</span>
      </button></div></>}>
      {folder && <div className="arc-auto-import-log-folder">
        <p className="text-m">{folder.name || baseNameFromPath(folder.path)}</p>
        <p className="text-s hint arc-auto-import-path">{folder.path}</p>
      </div>}
      <div className="tabs" role="tablist" aria-label="Записи журнала">
        <button type="button" role="tab" className={`tab-button${activeOnly ? ' is-active' : ''}`}
          aria-selected={activeOnly} onClick={() => setActiveOnly(true)}>Текущие ({active})</button>
        <button type="button" role="tab" className={`tab-button${!activeOnly ? ' is-active' : ''}`}
          aria-selected={!activeOnly} onClick={() => setActiveOnly(false)}>Все записи ({total})</button>
      </div>
      <div className="arc-import-failures-modal__scroll" role="tabpanel">
        {page.entries.length ? <ul className="arc-import-failures-modal__list arc-auto-import-log-list">
          {page.entries.map((entry) => {
            const action = entryAction(entry, snapshot);
            return <li key={entry.id} className="arc-import-failures-modal__item arc-auto-import-log-entry">
              <div className="arc-auto-import-log-meta">
                <span className={`text-s ${entry.resolvedAt ? 'hint' : 'arc-auto-import-error'}`}>{LABELS[entry.kind]}</span>
                <span className="text-s hint">{dateLabel(entry.occurredAt)}</span>
              </div>
              <p className="text-m arc-auto-import-path">{baseNameFromPath(entry.path) || entry.path}</p>
              <p className="text-s hint arc-auto-import-path">{entry.path}</p>
              <p className="text-m arc-auto-import-path">{entry.message}</p>
              {action && <div className="arc-auto-import-log-actions">
                <button type="button" className="btn btn-outline btn-ds" disabled={busy}
                  onClick={() => 'editId' in action ? onEdit(action.editId) : run(action.command)}>
                  <span className="btn-ds__value">{action.label}</span>
                </button>
              </div>}
              {entry.resolvedAt && !activeOnly && <span className="text-s hint">В истории · {dateLabel(entry.resolvedAt)}</span>}
            </li>;
          })}
        </ul> : !loadError && <p className="text-s hint" role="status">{loading ? 'Загрузка журнала…' : 'Ошибок нет'}</p>}
      </div>
      {page.nextBeforeId !== null && <button type="button" className="btn btn-outline btn-ds"
        disabled={loading} onClick={() => void load(page.nextBeforeId ?? undefined)}>
        <span className="btn-ds__value">Показать ещё</span>
      </button>}
      {(loadError || actionError) && <p className="text-s arc-auto-import-error" role="alert">{loadError || actionError}</p>}
    </AutoImportDialog>
  );
}
