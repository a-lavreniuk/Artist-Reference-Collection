import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { AutoImportCommand, AutoImportFolder, AutoImportFolderStatus, AutoImportSnapshot, AutoImportSourceAction } from '@arc-main-shared/autoImport';
import { ContextMenu, type ContextMenuRow } from '../../../components/context-menu';
import CollectionPickerTree, { collectionPickerTreeHasRows } from '../../../components/gallery/CollectionPickerTree';
import TagPickerPanel from '../../../components/gallery/TagPickerPanel';
import { InfoSplitCard } from '../../../components/info-card';
import AutoImportDialog from '../../../components/import/AutoImportDialog';
import AutoImportErrorLog from '../../../components/import/AutoImportErrorLog';
import { hydrateArcNavbarIcons } from '../../../components/layout/navbarIconHydrate';
import ArcToggle from '../../../components/settings/ArcToggle';
import SettingsToggleRow from '../../../components/settings/SettingsToggleRow';
import TagChipToggleWithTooltip from '../../../components/tags/TagChipToggleWithTooltip';
import { refreshAutoImportSnapshot, useAutoImportSnapshot } from '../../../hooks/useAutoImportSnapshot';
import { useLibraries } from '../../../hooks/useLibraries';
import {
  ARC_CATEGORIES_CHANGED_EVENT, ARC_COLLECTIONS_CHANGED_EVENT, ARC_TAGS_CHANGED_EVENT,
  getAllCollections, getCollectionsSidebarMeta, getTagsByCategory, getVisibleCategories,
  type CollectionRecord, type TagRecord
} from '../../../services/db';
import type { CollectionsSidebarMeta } from '../../../services/db/collections';

type Draft = Omit<AutoImportFolder, 'id'> & { id?: string };
type TagInfo = TagRecord & { color: string };
type Action = AutoImportCommand;

const SOURCE_ACTIONS: Record<AutoImportSourceAction, string> = {
  ask: 'Спрашивать', keep: 'Оставлять', trash: 'В корзину'
};
const TABS = [
  { id: 'general', label: 'Общие' }, { id: 'tags', label: 'Метки' }, { id: 'collections', label: 'Коллекции' }
];

function Button({ children, onClick, disabled, variant = 'secondary', size }: {
  children: ReactNode; onClick: () => void; disabled?: boolean; variant?: 'secondary' | 'brand' | 'outline'; size?: 'm' | 's'
}) {
  return (
    <button type="button" className={`btn btn-${variant} btn-ds${size ? ` btn-${size}` : ''}`} disabled={disabled} onClick={onClick}>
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

function AssignedChip({ name, color, onRemove }: { name: string; color?: string; onRemove?: () => void }) {
  const content = <>{color && <span className="chip-color" style={{ background: color }} aria-hidden="true" />}<span>{name}</span></>;
  return onRemove ? (
    <button type="button" className="chip" aria-label={`${name}, Shift и клик для удаления`}
      onClick={(event) => { if (event.shiftKey) onRemove(); }}
      onKeyDown={(event) => {
        if (event.shiftKey && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault(); onRemove();
        }
      }}>{content}</button>
  ) : <span className="chip">{content}</span>;
}

function AssignedChips({ ids, tags, collections, onRemove }: {
  ids: string[]; tags?: Map<string, TagInfo>; collections?: CollectionRecord[]; onRemove?: (id: string) => void;
}) {
  return <>{ids.map((id) => {
    const tag = tags?.get(id);
    return <AssignedChip key={id} name={tag?.name ?? collections?.find((item) => item.id === id)?.name ??
      (tags ? 'Недоступная метка' : 'Недоступная коллекция')} color={tag?.color}
      onRemove={onRemove ? () => onRemove(id) : undefined} />;
  })}</>;
}

function AddChipButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <button type="button" className="btn btn-secondary btn-ds btn-icon-only btn-s"
    aria-label={label} onClick={onClick}>
    <span className="btn-icon-only__glyph arc-icon-plus" data-arc-icon-size="s" aria-hidden="true" />
  </button>;
}

function Tags({ ids, onSet, onClose }: { ids: string[]; onSet: (ids: string[]) => void; onClose: () => void }) {
  const [pickedIds, setPickedIds] = useState(ids);
  return (
    <TagPickerPanel panelId="auto-import-tags" ariaLabel="Метки автоимпорта" onClose={onClose}
      onApply={() => onSet(pickedIds)}
      onTagCreated={(id) => setPickedIds((prev) => [...new Set([...prev, id])])} hydrateKey={pickedIds}
      renderTagChip={(tag, category) => (
        <TagChipToggleWithTooltip key={tag.id} tag={tag} categoryColorHex={category.colorHex}
          selected={pickedIds.includes(tag.id)} onToggle={() => setPickedIds((prev) => toggled(prev, tag.id))} />
      )} />
  );
}

function FolderEditor({ draft, onChange, onClose, onSave, pickFolder, busy, error, tags, collections }: {
  draft: Draft; onChange: (draft: Draft) => void; onClose: () => void; onSave: () => void;
  pickFolder: () => void; busy: boolean; error: string; tags: Map<string, TagInfo>; collections: CollectionRecord[];
}) {
  const [tab, setTab] = useState('general');
  const [tagsOpen, setTagsOpen] = useState(false);
  const [collectionSearch, setCollectionSearch] = useState('');
  const [pickedCollections, setPickedCollections] = useState<string[] | null>(null);
  const [collectionMeta, setCollectionMeta] = useState<CollectionsSidebarMeta | null>(null);
  const [collectionError, setCollectionError] = useState('');
  const [sourceOpen, setSourceOpen] = useState(false);
  const sourceAnchor = useRef<HTMLButtonElement>(null);
  const isEdit = !!draft.id;
  const collectionsOpen = pickedCollections !== null;
  useEffect(() => {
    if (!collectionsOpen) return;
    let active = true;
    void getCollectionsSidebarMeta(1).then((meta) => {
      if (active) setCollectionMeta(meta);
    }).catch(() => {
      if (active) setCollectionError('Не удалось загрузить коллекции');
    });
    return () => { active = false; };
  }, [collectionsOpen]);

  const chooseCollections = () => {
    setCollectionSearch('');
    setCollectionMeta(null);
    setCollectionError('');
    setPickedCollections(draft.collectionIds);
  };

  return (
    <>
      {!tagsOpen && !pickedCollections && (
        <AutoImportDialog id="auto-import-folder" title={isEdit ? 'Настройки папки' : 'Добавить папку'}
          tabs={TABS} activeTab={tab} onTabChange={setTab} busy={busy} blockClose={sourceOpen} onClose={onClose}
          actions={(close) => <><Button variant="outline" onClick={close} disabled={busy}>Отмена</Button>
            <div className="arc-modal__footer-right">
              <Button variant="brand" onClick={onSave} disabled={busy || !draft.path || !draft.name?.trim()}>
                {isEdit ? 'Сохранить' : 'Добавить'}
              </Button>
            </div></>}>
          {tab === 'general' && <>
            <div className="arc-settings-action-row arc-ui-kit-scope" data-btn-size="m">
              <Button size="m" onClick={pickFolder} disabled={busy}>{draft.path ? 'Изменить путь' : 'Выбрать папку'}</Button>
              <span className="text-s arc-settings-action-row__meta" title={draft.path || undefined}>{draft.path || 'Папка не выбрана'}</span>
            </div>
            <label className={`field input-live${draft.name ? ' has-value' : ''}`} data-live-input>
              <input className="input" value={draft.name ?? ''} placeholder="Название папки"
                aria-label="Название папки" disabled={busy} onChange={(event) => onChange({ ...draft, name: event.currentTarget.value })} />
            </label>
            <div className="arc-settings-action-row arc-ui-kit-scope" data-btn-size="m">
              <span className="text-m">Исходники после импорта</span>
              <button ref={sourceAnchor} type="button" className="btn btn-secondary btn-ds btn-m"
                aria-haspopup="menu" aria-expanded={sourceOpen} disabled={busy} onClick={() => setSourceOpen(!sourceOpen)}>
                <span className="btn-ds__value">{SOURCE_ACTIONS[draft.sourceAction]}</span>
                <span className="btn-ds__icon arc-icon-chevron-down" data-arc-icon-size="m" aria-hidden="true" />
              </button>
            </div>
            <ContextMenu open={sourceOpen} onClose={() => setSourceOpen(false)} ariaLabel="Исходники после импорта"
              anchorRef={sourceAnchor} anchorAlign="end" aboveModal
              rows={(Object.keys(SOURCE_ACTIONS) as AutoImportSourceAction[]).map((action) => ({
                type: 'item', key: action, label: SOURCE_ACTIONS[action], selected: draft.sourceAction === action,
                onSelect: () => onChange({ ...draft, sourceAction: action })
              }))} />
            {isEdit && <p className="text-s hint">Изменения применятся к следующим добавлениям файлов.</p>}
          </>}
          {tab === 'tags' && <>
            <p className="text-s hint">Эти метки будут добавляться к новым карточкам из папки.
              {draft.tagIds.length > 0 && ' Чтобы добавить метки, нажмите на «+». Чтобы убрать метку, нажмите на неё с зажатым Shift.'}</p>
            <div className="arc-auto-import-chip-list">
              <AssignedChips ids={draft.tagIds} tags={tags}
                onRemove={(id) => onChange({ ...draft, tagIds: draft.tagIds.filter((item) => item !== id) })} />
              {draft.tagIds.length ? <AddChipButton label="Добавить метки" onClick={() => setTagsOpen(true)} />
                : <Button variant="outline" onClick={() => setTagsOpen(true)}>Выбрать метки</Button>}
            </div>
          </>}
          {tab === 'collections' && <>
            <p className="text-s hint">Новые карточки из папки будут добавляться в выбранные коллекции.
              {draft.collectionIds.length > 0 && ' Чтобы добавить коллекции, нажмите на «+». Чтобы убрать коллекцию, нажмите на неё с зажатым Shift.'}</p>
            <div className="arc-auto-import-chip-list">
              <AssignedChips ids={draft.collectionIds} collections={collections}
                onRemove={(id) => onChange({ ...draft, collectionIds: draft.collectionIds.filter((item) => item !== id) })} />
              {draft.collectionIds.length ? <AddChipButton label="Добавить коллекции" onClick={chooseCollections} />
                : <Button variant="outline" onClick={chooseCollections}>Выбрать коллекции</Button>}
            </div>
          </>}
          {error && <p className="text-s arc-auto-import-error" role="alert">{error}</p>}
        </AutoImportDialog>
      )}
      {tagsOpen && <Tags ids={draft.tagIds} onSet={(tagIds) => onChange({ ...draft, tagIds })} onClose={() => setTagsOpen(false)} />}
      {pickedCollections && (
        <AutoImportDialog id="auto-import-collections" title="Выбрать коллекции" onClose={() => setPickedCollections(null)}
          actions={(close) => <><Button variant="outline" onClick={close}>Отмена</Button>
            <div className="arc-modal__footer-right"><Button variant="brand" onClick={() => {
              onChange({ ...draft, collectionIds: pickedCollections }); setPickedCollections(null);
            }}>Применить</Button></div></>}>
          <label className="field"><input className="input" type="search" aria-label="Поиск коллекций"
            placeholder="Поиск коллекций" value={collectionSearch} onChange={(event) => setCollectionSearch(event.currentTarget.value)} /></label>
          <div className="arc-auto-import-collections-picker">
            {collectionMeta && collectionPickerTreeHasRows(collectionMeta.collections, collectionSearch) ? (
              <CollectionPickerTree collections={collectionMeta.collections} query={collectionSearch}
                previews={collectionMeta.previews} counts={collectionMeta.counts}
                disabled={busy} isSelected={(id) => pickedCollections.includes(id)}
                onToggle={(id) => setPickedCollections(toggled(pickedCollections, id))} />
            ) : <p className={`text-s ${collectionError ? 'arc-auto-import-error' : 'hint'}`} role="status">
              {collectionError || (collectionMeta ? 'Коллекции не найдены' : 'Загрузка коллекций…')}
            </p>}
          </div>
        </AutoImportDialog>
      )}
    </>
  );
}

function fileCount(count: number): string {
  const form = new Intl.PluralRules('ru').select(count);
  return `${count} ${form === 'one' ? 'файл' : form === 'few' ? 'файла' : 'файлов'}`;
}

function FolderCard({ folder, tags, collections, enabled, busy, run, onEdit, onErrors }: {
  folder: AutoImportFolderStatus; tags: Map<string, TagInfo>; collections: CollectionRecord[];
  enabled: boolean; busy: boolean; run: (action: Action) => void; onEdit: () => void; onErrors: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const active = enabled && folder.enabled;
  const errors = enabled ? [
    folder.failed ? `Не удалось импортировать ${fileCount(folder.failed)}` : '',
    folder.blocked || folder.invalidAssignment ? 'Требуется изменить метки или коллекции' : '',
    folder.sourceErrors ? `Не удалось удалить ${fileCount(folder.sourceErrors)}` : '',
    folder.scanErrors ? 'Ошибки при проверке файлов' : '',
    folder.enabled && folder.available === false ? 'Папка недоступна' : ''
  ].filter(Boolean) : [];
  if (enabled && folder.activeErrorCount && !errors.length) errors.push('Требуется внимание');
  const rows: ContextMenuRow[] = [
    ...(folder.failed ? [{ type: 'item' as const, key: 'retry', label: 'Повторить импорт', iconClass: 'arc-icon-refresh',
      onSelect: () => run({ type: 'retry', ids: [folder.id] }) }] : []),
    { type: 'item', key: 'edit', label: 'Изменить', iconClass: 'arc-icon-edit', onSelect: onEdit },
    { type: 'item', key: 'open', label: 'Открыть папку', iconClass: 'arc-icon-folder-open',
      onSelect: () => run({ type: 'open-folder', id: folder.id }) },
    ...(folder.blocked ? [{ type: 'item' as const, key: 'resolve', label: 'Применить текущие настройки',
      onSelect: () => run({ type: 'resolve-assignments', ids: [folder.id], useCurrentSettings: true }) }] : []),
    { type: 'item', key: 'scan', label: 'Сканировать снова', iconClass: 'arc-icon-refresh', disabled: !active,
      onSelect: () => run({ type: 'scan', ids: [folder.id] }) },
    ...(folder.errorCount ? [{ type: 'item' as const, key: 'log', label: 'Журнал ошибок',
      iconClass: 'arc-icon-history', onSelect: onErrors }] : []),
    { type: 'item', key: 'remove', label: 'Убрать из автоимпорта',
      variant: 'danger',
      onSelect: () => run({ type: 'remove-folder', id: folder.id }) }
  ];
  const showDetails = folder.tagIds.length > 0 || folder.collectionIds.length > 0 || errors.length > 0;
  return (
    <div role="listitem">
      <InfoSplitCard compact className="arc-auto-import-card" title={folder.name || nameFromPath(folder.path)}
        description={<span className="arc-auto-import-path">{folder.path}</span>} disabled={!enabled}
        headerAside={<div className="arc-auto-import-card-controls">
          <ArcToggle pressed={active} disabled={busy || !enabled} aria-label={`Отслеживать ${folder.name || folder.path}`}
            onPressedChange={(value) => run({ type: 'set-folder-enabled', id: folder.id, enabled: value })} />
          <button ref={anchor} type="button" className="btn btn-ghost btn-ds btn-icon-only btn-s"
            aria-label={`Действия с папкой ${folder.name || folder.path}`} aria-haspopup="menu"
            aria-expanded={enabled && menuOpen} disabled={busy || !enabled} onClick={() => setMenuOpen(!menuOpen)}>
            <span className="btn-icon-only__glyph arc-icon-options" data-arc-icon-size="s" aria-hidden="true" />
          </button>
        </div>}
        mid={showDetails ? <div className="arc-auto-import-card-details">
          {folder.tagIds.length > 0 && <div className="arc-auto-import-assignment-row"><span className="text-s">Метки</span>
            <div className="arc-auto-import-chip-list"><AssignedChips ids={folder.tagIds} tags={tags} /></div></div>}
          {folder.collectionIds.length > 0 && <div className="arc-auto-import-assignment-row"><span className="text-s">Коллекции</span>
            <div className="arc-auto-import-chip-list"><AssignedChips ids={folder.collectionIds} collections={collections} /></div></div>}
          {errors.length > 0 && <div className="arc-auto-import-error-row">
            <div>{errors.map((message) => <p key={message} className="text-s arc-auto-import-error">{message}</p>)}</div>
            <button type="button" className="btn btn-ghost btn-ds btn-s" onClick={onErrors}>
              <span className="btn-ds__value">Подробнее</span>
            </button>
          </div>}
        </div> : undefined} />
      <ContextMenu open={enabled && menuOpen} ariaLabel="Действия с папкой" onClose={() => setMenuOpen(false)}
        anchorRef={anchor} anchorAlign="end" rows={rows} />
    </div>
  );
}

function AutoImportSettings({ snapshot }: { snapshot: AutoImportSnapshot }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [journal, setJournal] = useState<{ folderId?: string } | null>(null);
  const [tags, setTags] = useState<Map<string, TagInfo>>(new Map());
  const [collections, setCollections] = useState<CollectionRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const folders = snapshot.folders;

  useLayoutEffect(() => { if (rootRef.current) void hydrateArcNavbarIcons(rootRef.current); }, [folders.length]);
  useEffect(() => {
    let disposed = false;
    const load = async () => {
      const [categories, nextCollections] = await Promise.all([getVisibleCategories(), getAllCollections()]);
      const nested = await Promise.all(categories.map(async (category) =>
        (await getTagsByCategory(category.id)).map((tag) => ({ ...tag, color: category.colorHex }))));
      if (disposed) return;
      setTags(new Map(nested.flat().map((tag) => [tag.id, tag])));
      setCollections(nextCollections);
    };
    const refresh = () => { void load().catch(() => undefined); };
    refresh();
    window.addEventListener(ARC_CATEGORIES_CHANGED_EVENT, refresh);
    window.addEventListener(ARC_TAGS_CHANGED_EVENT, refresh);
    window.addEventListener(ARC_COLLECTIONS_CHANGED_EVENT, refresh);
    return () => {
      disposed = true;
      window.removeEventListener(ARC_CATEGORIES_CHANGED_EVENT, refresh);
      window.removeEventListener(ARC_TAGS_CHANGED_EVENT, refresh);
      window.removeEventListener(ARC_COLLECTIONS_CHANGED_EVENT, refresh);
    };
  }, [snapshot.libraryId]);

  async function run(action: Action): Promise<boolean> {
    setBusy(true); setError('');
    try {
      const result = await window.arc?.autoImportAction?.({ ...action, libraryId: snapshot.libraryId });
      if (!result?.ok) throw new Error(result?.error ?? 'Автоимпорт недоступен');
      await refreshAutoImportSnapshot();
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally { setBusy(false); }
  }

  async function pickFolder() {
    setError('');
    const path = await window.arc?.pickLibraryFolder().catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : String(reason)); return null;
    });
    if (path) setDraft((current) => current ? { ...current, path,
      name: !current.name || (!current.id && current.name === nameFromPath(current.path)) ? nameFromPath(path) : current.name } : null);
  }

  return (
    <div ref={rootRef} className="arc-settings-main__scroll arc-settings-shortcuts-panel arc-auto-import-settings arc-ui-kit-scope is-prefs-ready" data-btn-size="m">
      <div className="arc-settings-shortcuts-panel__sticky">
        <div className="arc-settings-shortcuts-panel__sticky-inner arc-auto-import-settings__header">
          <div className="arc-settings-desc-block">
            <p className="text-m arc-settings-desc-block__text">ARC отслеживает выбранные папки на диске и предлагает добавить найденные файлы. Для каждой папки можно настроить метки, коллекции и действие с исходниками.</p>
            <SettingsToggleRow label="Включить автоимпорт" pressed={snapshot.enabled} disabled={busy}
              onPressedChange={(enabled) => {
                if (!enabled) setDraft(null);
                void run({ type: 'enable', enabled });
              }} />
          </div>
          {(snapshot.enabled || snapshot.errorCount > 0) && <div className="arc-settings-action-row">
            {snapshot.enabled && <Button variant="brand" disabled={busy} onClick={() => {
              setError(''); setDraft({ path: '', name: '', enabled: true, sourceAction: 'ask', tagIds: [], collectionIds: [] });
            }}>Добавить папку</Button>}
            {snapshot.errorCount > 0 && <div className="arc-auto-import-journal-action">
              <Button variant="outline" disabled={busy} onClick={() => {
                setError(''); setJournal({});
              }}>Журнал ошибок</Button>
            </div>}
          </div>}
          {error && !draft && !journal && <p className="text-s arc-auto-import-error" role="alert">{error}</p>}
        </div>
        <hr className="arc-settings-shortcuts-panel__sticky-separator" role="separator" />
      </div>
      {journal && <AutoImportErrorLog snapshot={snapshot} folderId={journal.folderId} busy={busy} actionError={error}
        onClose={() => { setJournal(null); setError(''); }} run={(action) => void run(action)}
        onEdit={(id) => {
          const folder = folders.find((item) => item.id === id);
          if (!folder) return;
          setJournal(null); setError(''); setDraft({ ...folder, name: folder.name || nameFromPath(folder.path) });
        }} />}
      {snapshot.enabled && draft && <FolderEditor key={draft.id ?? 'new'} draft={draft} onChange={setDraft}
        onClose={() => { setDraft(null); setError(''); }} onSave={() => void run({ type: 'save-folder', folder: draft })
          .then((ok) => { if (ok) setDraft(null); })}
        pickFolder={() => void pickFolder()} busy={busy} error={error} tags={tags} collections={collections} />}
      {folders.length > 0 && <div className="arc-settings-shortcuts-panel__list">
        <div className="arc-info-card-list" role="list">
          {folders.map((folder) => <FolderCard key={folder.id} folder={folder} tags={tags} collections={collections}
            enabled={snapshot.enabled} busy={busy} run={(action) => void run(action)}
            onErrors={() => { setError(''); setJournal({ folderId: folder.id }); }}
            onEdit={() => { setError(''); setDraft({ ...folder, name: folder.name || nameFromPath(folder.path) }); }} />)}
        </div>
      </div>}
    </div>
  );
}

export default function SettingsAutoImportPanel() {
  const snapshot = useAutoImportSnapshot();
  const { activeLibrary } = useLibraries();
  if (snapshot && snapshot.libraryId === activeLibrary?.id) {
    return <AutoImportSettings key={snapshot.libraryId} snapshot={snapshot} />;
  }
  return <div className="arc-settings-main__scroll">
    <div className="arc-settings-main__content arc-ui-kit-scope" data-btn-size="m">
      <SettingsToggleRow label="Включить автоимпорт" pressed={false} disabled />
    </div>
  </div>;
}
