import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AutoImportCommand, AutoImportFolder, AutoImportFolderStatus, AutoImportSnapshot, AutoImportSourceAction } from '@arc-main-shared/autoImport';
import { EmptyState } from '../../../components/empty-state';
import CollectionPickerTree from '../../../components/gallery/CollectionPickerTree';
import TagPickerPanel from '../../../components/gallery/TagPickerPanel';
import ArcToggle from '../../../components/settings/ArcToggle';
import SettingsCheckboxRow from '../../../components/settings/SettingsCheckboxRow';
import SettingsRadioRow from '../../../components/settings/SettingsRadioRow';
import SettingsToggleRow from '../../../components/settings/SettingsToggleRow';
import TagChipToggleWithTooltip from '../../../components/tags/TagChipToggleWithTooltip';
import ArcCheckbox from '../../../components/ui/ArcCheckbox';
import { EMPTY_STATE_COPY } from '../../../content/emptyStates';
import { refreshAutoImportSnapshot, useAutoImportSnapshot } from '../../../hooks/useAutoImportSnapshot';
import { useLibraries } from '../../../hooks/useLibraries';
import {
  ARC_CATEGORIES_CHANGED_EVENT, ARC_COLLECTIONS_CHANGED_EVENT, getAllCollections, getTagsByCategory, getVisibleCategories,
  type CollectionRecord
} from '../../../services/db';
import { formatBytes } from '../../../utils/formatBytes';

type Draft = Omit<AutoImportFolder, 'id'> & { id?: string };
type Action = AutoImportCommand;

const SOURCE_ACTIONS: Record<AutoImportSourceAction, string> = {
  ask: 'Спрашивать',
  keep: 'Оставлять',
  trash: 'Отправлять в корзину'
};

function ActionButton({
  children, onClick, disabled, primary, label
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      className={`btn ${primary ? 'btn-brand' : 'btn-secondary'} btn-ds`}
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
    >
      <span className="btn-ds__value">{children}</span>
    </button>
  );
}

function nameFromPath(folderPath: string): string {
  const parts = folderPath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? folderPath;
}

function toggled(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
}

function SourceActionOptions({
  selected, onSelect
}: {
  selected: AutoImportSourceAction | null;
  onSelect: (action: AutoImportSourceAction) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Действие с исходниками">
      {(Object.keys(SOURCE_ACTIONS) as AutoImportSourceAction[]).map((action) => (
        <SettingsRadioRow
          key={action}
          label={SOURCE_ACTIONS[action]}
          checked={selected === action}
          onCheckedChange={() => onSelect(action)}
        />
      ))}
    </div>
  );
}

function Tags({
  ids, onSet, onClose
}: {
  ids: string[];
  onSet: (ids: string[]) => void;
  onClose: () => void;
}) {
  return (
    <TagPickerPanel
      panelId="auto-import-tags"
      ariaLabel="Метки автоимпорта"
      onClose={onClose}
      onTagCreated={(id) => onSet([...new Set([...ids, id])])}
      hydrateKey={ids}
      renderTagChip={(tag, category) => (
        <TagChipToggleWithTooltip
          tag={tag}
          categoryColorHex={category.colorHex}
          selected={ids.includes(tag.id)}
          onToggle={() => onSet(toggled(ids, tag.id))}
        />
      )}
    />
  );
}

function FolderEditor({
  draft, onChange, onClose, onSave, onRemove, onScan, pickFolder, busy, tagNames, collections
}: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  onClose: () => void;
  onSave: () => void;
  onRemove: () => void;
  onScan: () => void;
  pickFolder: () => void;
  busy: boolean;
  tagNames: Map<string, string>;
  collections: CollectionRecord[];
}) {
  const [tagsOpen, setTagsOpen] = useState(false);
  const [collectionSearch, setCollectionSearch] = useState('');
  return (
    <section className="arc-auto-import-panel" aria-label="Настройки папки">
      <h3 className="arc-settings-block__title">{draft.id ? 'Настройки папки' : 'Новая папка'}</h3>
      <div className="arc-auto-import-actions">
        <span className="text-s arc-auto-import-path">{draft.path}</span>
        <ActionButton onClick={pickFolder} disabled={busy}>Изменить путь</ActionButton>
      </div>
      <div className="arc-auto-import-actions">
        <ActionButton onClick={() => setTagsOpen(true)} disabled={busy}>Выбрать метки</ActionButton>
        <span className="text-s">{draft.tagIds.map((id) => tagNames.get(id) ?? 'Недоступная метка').join(', ')}</span>
      </div>
      {!!draft.tagIds.length && (
        <ActionButton onClick={() => onChange({ ...draft, tagIds: [] })} disabled={busy}>Снять все метки</ActionButton>
      )}
      {tagsOpen && (
        <Tags ids={draft.tagIds} onSet={(tagIds) => onChange({ ...draft, tagIds })} onClose={() => setTagsOpen(false)} />
      )}
      <details>
        <summary className="text-m">Коллекции · {draft.collectionIds.length}</summary>
        <div className="arc-auto-import-picker">
          <label className="field">
            <input className="input" type="search" aria-label="Поиск коллекций" placeholder="Поиск коллекций"
              value={collectionSearch} onChange={(event) => setCollectionSearch(event.currentTarget.value)} />
          </label>
          <CollectionPickerTree
            collections={collections}
            query={collectionSearch}
            previews={{}}
            counts={{}}
            disabled={busy}
            isSelected={(id) => draft.collectionIds.includes(id)}
            onToggle={(id) => onChange({ ...draft, collectionIds: toggled(draft.collectionIds, id) })}
          />
          {!!draft.collectionIds.length && (
            <ActionButton onClick={() => onChange({ ...draft, collectionIds: [] })} disabled={busy}>Снять все коллекции</ActionButton>
          )}
        </div>
      </details>
      <div>
        <p className="text-m">Действие с исходниками</p>
        <SourceActionOptions selected={draft.sourceAction} onSelect={(sourceAction) => onChange({ ...draft, sourceAction })} />
      </div>
      <div className="arc-auto-import-actions">
        <ActionButton primary onClick={onSave} disabled={busy}>Сохранить</ActionButton>
        <ActionButton onClick={onClose} disabled={busy}>Закрыть</ActionButton>
        {draft.id && <ActionButton onClick={onScan} disabled={busy}>Сканировать снова</ActionButton>}
        {draft.id && <ActionButton onClick={onRemove} disabled={busy}>Убрать папку из автоимпорта</ActionButton>}
      </div>
    </section>
  );
}

function QueueSection({
  snapshot, selected, busy, run
}: {
  snapshot: AutoImportSnapshot;
  selected: Set<string>;
  busy: boolean;
  run: (action: Action) => void;
}) {
  const folders = snapshot.folders;
  const eligible = snapshot.enabled ? folders.filter((folder) => folder.enabled && folder.available && folder.pending) : [];
  const selectedEligible = eligible.filter(({ id }) => selected.has(id));
  const pending = eligible.reduce((sum, folder) => sum + folder.pending, 0);
  const bytes = eligible.reduce((sum, folder) => sum + folder.pendingBytes, 0);
  const queued = folders.reduce((sum, folder) => sum + folder.queued, 0);
  const imported = folders.reduce((sum, folder) => sum + folder.imported, 0);
  const failed = folders.filter((folder) => folder.failed);
  const blocked = folders.filter((folder) => folder.blocked);
  const confirm = (items: AutoImportFolderStatus[]) => run({
    type: 'confirm', folders: items.map(({ id, pendingToken }) => ({ id, token: pendingToken }))
  });
  const free = snapshot.freeBytes;
  const fits = (size: number) => free === null || free >= size;
  return (
    <section className="arc-auto-import-panel" aria-label="Очередь автоимпорта">
      <h3 className="arc-settings-block__title">Добавление файлов</h3>
      <p className="text-s" aria-live="polite">
        {snapshot.scanning ? 'Сканирование папок. ' : ''}
        Готово к добавлению — {pending} ({formatBytes(bytes)}).
        {free !== null ? ` Свободно в библиотеке — ${formatBytes(free)}.` : ''}
      </p>
      {pending > 0 && (
        <div className="arc-auto-import-actions">
          <ActionButton primary onClick={() => confirm(eligible)} disabled={busy || !fits(bytes)}>Добавить все</ActionButton>
          {!!selectedEligible.length && (
            <ActionButton
              onClick={() => confirm(selectedEligible)}
              disabled={busy || !fits(selectedEligible.reduce((sum, folder) => sum + folder.pendingBytes, 0))}
            >
              Добавить из выбранных
            </ActionButton>
          )}
        </div>
      )}
      {!!pending && !fits(bytes) && <p className="text-s hint">Для всех найденных файлов не хватает места.</p>}
      <p className="text-s">Всего добавлено — {imported} · Сейчас в очереди — {queued}</p>
      {(imported > 0 || queued > 0 || failed.length > 0 || blocked.length > 0) && (
        <details>
          <summary className="text-m">Состояние по папкам</summary>
          <ul>
            {folders.filter((folder) => folder.imported || folder.queued || folder.failed || folder.blocked).map((folder) => (
              <li key={folder.id} className="text-s arc-auto-import-path">
                {folder.path} · Добавлено — {folder.imported} · В очереди — {folder.queued}
                {folder.failed > 0 ? ` · Ошибок — ${folder.failed}` : ''}
                {folder.blocked > 0 ? ` · Требуют назначения — ${folder.blocked}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
      {snapshot.waitingForSpace && <p role="status" className="text-s">Освободите место в библиотеке и нажмите «Продолжить».</p>}
      {(queued > 0 || failed.length > 0 || blocked.length > 0) && (
        <div className="arc-auto-import-actions">
          {queued > 0 && (
            <ActionButton
              disabled={busy || !snapshot.enabled}
              onClick={() => run({ type: snapshot.paused || snapshot.waitingForSpace ? 'resume' : 'pause' })}
            >
              {snapshot.paused || snapshot.waitingForSpace ? 'Продолжить' : 'Пауза'}
            </ActionButton>
          )}
          <ActionButton disabled={busy} onClick={() => run({ type: 'cancel' })}>Отменить остаток</ActionButton>
          {!!failed.length && (
            <ActionButton disabled={busy} onClick={() => run({ type: 'retry', ids: failed.map(({ id }) => id) })}>
              Повторить файлы с ошибками
            </ActionButton>
          )}
          {!!blocked.length && (
            <>
              <ActionButton disabled={busy} onClick={() => run({
                type: 'resolve-assignments', ids: blocked.map(({ id }) => id), useCurrentSettings: true
              })}>Применить текущие метки и коллекции</ActionButton>
              <ActionButton disabled={busy} onClick={() => run({
                type: 'resolve-assignments', ids: blocked.map(({ id }) => id), useCurrentSettings: false
              })}>Продолжить без недоступных назначений</ActionButton>
            </>
          )}
        </div>
      )}
      {snapshot.sourceRequests.map(({ folderId, path, count, token }) => (
        <div key={`${folderId}:${path}`} className="arc-auto-import-actions">
          <span className="text-s arc-auto-import-path">{path} · Исходников — {count}</span>
          <ActionButton disabled={busy} onClick={() => run({ type: 'sources', folderId, path, token, action: 'keep' })}>
            Оставить
          </ActionButton>
          <ActionButton disabled={busy} onClick={() => run({ type: 'sources', folderId, path, token, action: 'trash' })}>
            В корзину
          </ActionButton>
        </div>
      ))}
      {!!snapshot.recentErrors.length && (
        <details>
          <summary className="text-m">Последние ошибки</summary>
          <ul>
            {snapshot.recentErrors.map(({ path, message }, index) => (
              <li key={`${path}-${index}`} className="text-s arc-auto-import-path">{path} · {message}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function AutoImportSettings({ snapshot }: { snapshot: AutoImportSnapshot }) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [bulkTags, setBulkTags] = useState<string[]>([]);
  const [bulkPicker, setBulkPicker] = useState(false);
  const [bulkSource, setBulkSource] = useState<AutoImportSourceAction | null>(null);
  const [tagNames, setTagNames] = useState<Map<string, string>>(new Map());
  const [collections, setCollections] = useState<CollectionRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const folders = snapshot.folders;

  useEffect(() => {
    let disposed = false;
    const load = async () => {
      const [categories, nextCollections] = await Promise.all([getVisibleCategories(), getAllCollections()]);
      const tags = await Promise.all(categories.map(({ id }) => getTagsByCategory(id)));
      if (disposed) return;
      setTagNames(new Map(tags.flat().map(({ id, name }) => [id, name])));
      setCollections(nextCollections);
    };
    const refresh = () => { void load().catch(() => undefined); };
    refresh();
    window.addEventListener(ARC_CATEGORIES_CHANGED_EVENT, refresh);
    window.addEventListener(ARC_COLLECTIONS_CHANGED_EVENT, refresh);
    return () => {
      disposed = true;
      window.removeEventListener(ARC_CATEGORIES_CHANGED_EVENT, refresh);
      window.removeEventListener(ARC_COLLECTIONS_CHANGED_EVENT, refresh);
    };
  }, [snapshot.libraryId]);

  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return folders.filter((folder) => !term || [
      folder.path, ...folder.tagIds.map((id) => tagNames.get(id) ?? '')
    ].join(' ').toLocaleLowerCase().includes(term));
  }, [folders, query, tagNames]);
  const selectedIds = folders.filter(({ id }) => selected.has(id)).map(({ id }) => id);
  const allVisibleSelected = visible.length > 0 && visible.every(({ id }) => selected.has(id));

  async function run(action: Action): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      const result = await window.arc?.autoImportAction?.({ ...action, libraryId: snapshot.libraryId });
      if (!result?.ok) throw new Error(result?.error ?? 'Автоимпорт недоступен');
      await refreshAutoImportSnapshot();
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function pickFolder(existing?: Draft): Promise<void> {
    setError('');
    const path = await window.arc?.pickLibraryFolder().catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : String(reason));
      return null;
    });
    if (path) setDraft(existing ? { ...existing, path } : {
      path, enabled: true, sourceAction: 'ask', tagIds: [], collectionIds: []
    });
  }

  return (
    <>
      <div className="arc-auto-import-actions">
        <SettingsToggleRow label="Включить автоимпорт" pressed={snapshot.enabled} disabled={busy}
          onPressedChange={(enabled) => void run({ type: 'enable', enabled })} />
        <ActionButton primary disabled={busy} onClick={() => void pickFolder()}>Добавить папку</ActionButton>
      </div>
      {error && <p className="text-s" role="alert">{error}</p>}
      {draft && (
        <FolderEditor
          key={draft.id ?? 'new'}
          draft={draft}
          onChange={setDraft}
          onClose={() => setDraft(null)}
          onSave={() => void run({ type: 'save-folder', folder: draft }).then((ok) => { if (ok) setDraft(null); })}
          onRemove={() => {
            if (!draft.id) return;
            void run({ type: 'remove-folder', id: draft.id }).then((ok) => { if (ok) setDraft(null); });
          }}
          onScan={() => { if (draft.id) void run({ type: 'scan', ids: [draft.id] }); }}
          pickFolder={() => void pickFolder(draft)}
          busy={busy}
          collections={collections}
          tagNames={tagNames}
        />
      )}
      <QueueSection snapshot={snapshot} selected={selected} busy={busy} run={(action) => void run(action)} />
      {folders.length === 0 ? <EmptyState {...EMPTY_STATE_COPY.autoImportNoFolders} layout="inline" /> : (
        <section className="arc-auto-import-panel" aria-label="Папки автоимпорта">
          <label className="field">
            <input className="input" type="search" aria-label="Поиск папок автоимпорта" placeholder="Путь или метка"
              value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
          </label>
          {!!visible.length && (
            <div className="arc-auto-import-actions">
              <SettingsCheckboxRow
                label={allVisibleSelected ? 'Снять выбор в списке' : 'Выбрать все в списке'}
                checked={allVisibleSelected}
                onCheckedChange={(checked) => setSelected((previous) => {
                  const next = new Set(previous);
                  for (const { id } of visible) {
                    if (checked) next.add(id);
                    else next.delete(id);
                  }
                  return next;
                })}
              />
              {!!selectedIds.length && <span className="text-s hint">Выбрано — {selectedIds.length}</span>}
            </div>
          )}
          {!!selectedIds.length && (
            <details>
              <summary className="text-m">Действия с выбранными папками</summary>
              <div className="arc-auto-import-picker">
                <div className="arc-auto-import-actions">
                  <ActionButton disabled={busy} onClick={() => void run({ type: 'edit-folders', ids: selectedIds, enabled: true })}>Включить</ActionButton>
                  <ActionButton disabled={busy} onClick={() => void run({ type: 'edit-folders', ids: selectedIds, enabled: false })}>Выключить</ActionButton>
                  <ActionButton disabled={busy || !snapshot.enabled} onClick={() => void run({ type: 'scan', ids: selectedIds })}>Сканировать снова</ActionButton>
                </div>
                <div className="arc-auto-import-actions">
                  <ActionButton disabled={busy} onClick={() => setBulkPicker(true)}>Выбрать метки</ActionButton>
                  <ActionButton disabled={busy || !bulkTags.length}
                    onClick={() => void run({ type: 'edit-folders', ids: selectedIds, addTags: bulkTags })}>Добавить метки</ActionButton>
                  <ActionButton disabled={busy || !bulkTags.length}
                    onClick={() => void run({ type: 'edit-folders', ids: selectedIds, removeTags: bulkTags })}>Снять метки</ActionButton>
                </div>
                {!!bulkTags.length && <p className="text-s">{bulkTags.map((id) => tagNames.get(id) ?? id).join(', ')}</p>}
                {bulkPicker && <Tags ids={bulkTags} onSet={setBulkTags} onClose={() => setBulkPicker(false)} />}
                <SourceActionOptions selected={bulkSource} onSelect={setBulkSource} />
                <ActionButton disabled={busy || !bulkSource} onClick={() => {
                  if (bulkSource) void run({ type: 'edit-folders', ids: selectedIds, sourceAction: bulkSource });
                }}>Изменить действие с исходниками</ActionButton>
              </div>
            </details>
          )}
          {visible.length === 0 && <EmptyState {...EMPTY_STATE_COPY.autoImportNoResults} layout="inline" />}
          <div className="arc-auto-import-list">
            {visible.map((folder) => {
              const name = nameFromPath(folder.path);
              const status = !folder.enabled ? 'Выключена' : !snapshot.enabled ? 'Автоимпорт выключен'
                : folder.available === false ? 'Папка недоступна' : folder.available === null ? 'Проверка папки'
                : folder.pending ? `Готово — ${folder.pending}` : folder.queued ? `В очереди — ${folder.queued}` : 'Отслеживается';
              return (
                <div className="arc-auto-import-row" key={folder.id}>
                  <button type="button" className="arc-settings-check-row" role="checkbox"
                    aria-label={`Выбрать ${folder.path}`} aria-checked={selected.has(folder.id)}
                    onClick={() => setSelected((previous) => new Set(toggled([...previous], folder.id)))}>
                    <ArcCheckbox checked={selected.has(folder.id)} />
                  </button>
                  <div className="arc-auto-import-folder-name">
                    <div className="text-m arc-auto-import-ellipsis">{name}</div>
                    <div className="text-s hint arc-auto-import-ellipsis">
                      {folder.tagIds.map((id) => tagNames.get(id) ?? 'Недоступная метка').join(', ')}
                    </div>
                  </div>
                  <span className="text-s hint">{status}</span>
                  <ArcToggle pressed={folder.enabled} aria-label={`Отслеживать ${folder.path}`} disabled={busy}
                    onPressedChange={(enabled) => void run({ type: 'edit-folders', ids: [folder.id], enabled })} />
                  <ActionButton disabled={busy} label={`Настроить ${folder.path}`} onClick={() => setDraft(folder)}>Настроить</ActionButton>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}

export default function SettingsAutoImportPanel() {
  const snapshot = useAutoImportSnapshot();
  const { activeLibrary } = useLibraries();
  return (
    <div className="arc-settings-main__scroll">
      <div className={`arc-settings-main__content arc-ui-kit-scope arc-auto-import-settings${snapshot ? ' is-prefs-ready' : ''}`}
        data-btn-size="s">
        <div className="arc-settings-desc-block">
          <p className="text-m arc-settings-desc-block__text">ARC следит за выбранными папками и показывает файлы перед добавлением.</p>
          {activeLibrary && <p className="text-s hint">Библиотека «{activeLibrary.name}»</p>}
        </div>
        {snapshot && snapshot.libraryId === activeLibrary?.id
          ? <AutoImportSettings key={snapshot.libraryId} snapshot={snapshot} />
          : <p className="text-s hint">{activeLibrary ? 'Загрузка настроек автоимпорта…' : 'Сначала подключите библиотеку ARC.'}</p>}
      </div>
    </div>
  );
}
