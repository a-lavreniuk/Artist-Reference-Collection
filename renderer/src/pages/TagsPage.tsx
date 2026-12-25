import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { hydrateArcNavbarIcons } from '../components/layout/navbarIconHydrate';
import TagsCategorySection from '../components/tags/TagsCategorySection';
import TagsPageSearch from '../components/tags/TagsPageSearch';
import TagsPageSidebar from '../components/tags/TagsPageSidebar';
import { useTagCategoryContextMenu } from '../components/tags/useTagCategoryContextMenu';
import { useTagChipContextMenu } from '../components/tags/useTagChipContextMenu';
import { moveTagsToCategory, useTagMultiSelect } from '../components/tags/useTagMultiSelect';
import { isTagDragEvent, writeTagDragPayload } from '../components/tags/tagDragPayload';
import CategorySettingsModal, {
  type CategorySettingsModalState
} from '../components/tags/CategorySettingsModal';
import TagSettingsModal, { type TagSettingsModalState } from '../components/tags/TagSettingsModal';
import TagMergeConfirmModal from '../components/tags/TagMergeConfirmModal';
import TagsSelectionBar from '../components/tags/TagsSelectionBar';
import { formatTagsDeletedToast, formatTagsMovedToast } from '../components/tags/tagsSelectionCopy';
import { showAppNotification, showUndoableNotification } from '../services/notificationService';
import { EmptyState } from '../components/empty-state';
import { EMPTY_STATE_COPY } from '../content/emptyStates';
import {
  buildTagPickerGroups,
  filterSidebarCategories,
  normalizeSearchQuery
} from '../components/gallery/tagPickerFilter';
import {
  clampTagsSidebarWidth,
  readTagsSidebarWidth,
  writeTagsSidebarWidth
} from '../components/tags/tagsSidebarWidth';
import {
  ARC_CARDS_CHANGED_EVENT,
  ARC_CATEGORIES_CHANGED_EVENT,
  ARC_TAGS_CHANGED_EVENT,
  addCategory,
  addTag,
  deleteCategory,
  deleteTags,
  undoDeleteTags,
  getAllCategories,
  getCategoryStats,
  readTagsUnified,
  invalidateTagsCache,
  mergeTags,
  moveTagToCategory,
  undoMergeTags,
  reorderCategoryToIndex,
  updateCategory,
  updateTag,
  type CategoryRecord,
  type CategoryStats,
  type TagMergeMetadata,
  type TagRecord
} from '../services/db';
import { startTagSearch } from '../search/startTagSearch';
import {
  isAutoCreatedCategoryName,
  shouldHideAutoCreatedCategory
} from '@arc-main-shared/autoCreatedTagsCategory';

export default function TagsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [tagsByCategory, setTagsByCategory] = useState<Record<string, TagRecord[]>>({});
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [collapsedCategoryIds, setCollapsedCategoryIds] = useState<Set<string>>(() => new Set());
  const [draggingTagIds, setDraggingTagIds] = useState<ReadonlySet<string> | null>(null);
  const draggingTagIdsRef = useRef<ReadonlySet<string> | null>(null);
  const [tagModal, setTagModal] = useState<TagSettingsModalState | null>(null);
  const [categoryModal, setCategoryModal] = useState<CategorySettingsModalState | null>(null);
  const [categoryModalStats, setCategoryModalStats] = useState<CategoryStats | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(() => readTagsSidebarWidth());
  const [mergeTagIds, setMergeTagIds] = useState<string[] | null>(null);
  /** Метки, ожидающие переноса в категорию, которую пользователь создаёт прямо сейчас. */
  const [pendingCategoryTagIds, setPendingCategoryTagIds] = useState<string[] | null>(null);

  const splitDragRef = useRef<{ startX: number; startW: number } | null>(null);
  const sidebarWidthRef = useRef(sidebarWidth);
  const pageRef = useRef<HTMLDivElement>(null);
  sidebarWidthRef.current = sidebarWidth;

  const allTags = useMemo(() => Object.values(tagsByCategory).flat(), [tagsByCategory]);
  const searchQ = normalizeSearchQuery(searchQuery);
  const mainDropEnabled = selectedCategoryId === null;

  const load = useCallback(async () => {
    invalidateTagsCache();
    const [cats, tags] = await Promise.all([getAllCategories(), readTagsUnified()]);
    const nextTags: Record<string, TagRecord[]> = Object.create(null);
    for (const category of cats) nextTags[category.id] = [];
    for (const tag of tags) nextTags[tag.categoryId]?.push(tag);
    for (const list of Object.values(nextTags)) list.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    setCategories(cats);
    setTagsByCategory(nextTags);
  }, []);

  useEffect(() => {
    void load();
    const onRefresh = () => void load();
    const onCardsChanged = (event: Event) => {
      // Known edits either leave tags alone or emit their own tags event.
      if (!Array.isArray((event as CustomEvent).detail?.cardIds)) onRefresh();
    };
    window.addEventListener(ARC_CATEGORIES_CHANGED_EVENT, onRefresh);
    window.addEventListener(ARC_TAGS_CHANGED_EVENT, onRefresh);
    window.addEventListener(ARC_CARDS_CHANGED_EVENT, onCardsChanged);
    window.addEventListener('storage', onRefresh);
    window.addEventListener('arc:library-changed', onRefresh);
    return () => {
      window.removeEventListener(ARC_CATEGORIES_CHANGED_EVENT, onRefresh);
      window.removeEventListener(ARC_TAGS_CHANGED_EVENT, onRefresh);
      window.removeEventListener(ARC_CARDS_CHANGED_EVENT, onCardsChanged);
      window.removeEventListener('storage', onRefresh);
      window.removeEventListener('arc:library-changed', onRefresh);
    };
  }, [load]);

  useEffect(() => {
    const tagId = searchParams.get('tag')?.trim();
    const categoryId = searchParams.get('category')?.trim();
    if (!tagId && !categoryId) return;

    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('tag');
    nextParams.delete('category');
    setSearchParams(nextParams, { replace: true });

    if (tagId) {
      const tag = allTags.find((t) => t.id === tagId);
      if (tag) {
        setSelectedCategoryId(tag.categoryId);
        setTagModal({ mode: 'edit', tag });
      }
      return;
    }

    if (categoryId && categories.some((c) => c.id === categoryId)) {
      setSelectedCategoryId(categoryId);
    }
  }, [allTags, categories, searchParams, setSearchParams]);

  useEffect(() => {
    const onResize = () => {
      setSidebarWidth((current) => clampTagsSidebarWidth(current));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  /** Прокрутка панелей во время DnD меток */
  useEffect(() => {
    if (!draggingTagIds || draggingTagIds.size === 0) return;

    const EDGE = 72;
    const maxStep = 24;
    let rafId = 0;
    let edgeVy = 0;
    let activeScrollEl: HTMLElement | null = null;

    const findScrollPanel = (clientY: number): HTMLElement | null => {
      const root = pageRef.current;
      if (!root) return null;
      const panels = root.querySelectorAll<HTMLElement>(
        '.arc-tags-page-sidebar__scroll, .arc-tags-page-main__scroll'
      );
      for (const panel of panels) {
        const rect = panel.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          return panel;
        }
      }
      return null;
    };

    const step = () => {
      if (edgeVy !== 0 && activeScrollEl) {
        activeScrollEl.scrollTop += edgeVy;
      }
      if (edgeVy !== 0) {
        rafId = window.requestAnimationFrame(step);
      } else {
        rafId = 0;
      }
    };

    const onDragOverCapture = (e: DragEvent) => {
      if (!e.dataTransfer || !isTagDragEvent(e.dataTransfer)) return;
      activeScrollEl = findScrollPanel(e.clientY);
      if (!activeScrollEl) {
        edgeVy = 0;
        return;
      }
      const rect = activeScrollEl.getBoundingClientRect();
      const y = e.clientY;
      const edgeTop = Math.max(48, Math.min(96, Math.round(rect.height * 0.18)));
      let next = 0;
      if (y < rect.top + edgeTop) {
        next = -Math.ceil(((rect.top + edgeTop - y) / edgeTop) * maxStep);
        next = Math.max(next, -maxStep);
      } else if (y > rect.bottom - EDGE) {
        next = Math.ceil(((y - (rect.bottom - EDGE)) / EDGE) * maxStep);
        next = Math.min(next, maxStep);
      }
      edgeVy = next;
      if (edgeVy !== 0 && !rafId) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    const onWheelCapture = (e: WheelEvent) => {
      const panel = findScrollPanel(e.clientY);
      if (!panel) return;
      e.preventDefault();
      e.stopPropagation();
      panel.scrollTop += e.deltaY;
    };

    document.addEventListener('dragover', onDragOverCapture, true);
    document.addEventListener('wheel', onWheelCapture, { passive: false, capture: true });

    return () => {
      document.removeEventListener('dragover', onDragOverCapture, true);
      document.removeEventListener('wheel', onWheelCapture, true);
      edgeVy = 0;
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [draggingTagIds]);

  const visibleCategories = useMemo(
    () =>
      categories.filter(
        (category) => !shouldHideAutoCreatedCategory(category.name, (tagsByCategory[category.id] ?? []).length)
      ),
    [categories, tagsByCategory]
  );

  const sidebarCategories = useMemo(
    () => filterSidebarCategories(visibleCategories, tagsByCategory, searchQ, selectedCategoryId),
    [visibleCategories, tagsByCategory, searchQ, selectedCategoryId]
  );

  const mainSections = useMemo(
    () => buildTagPickerGroups(visibleCategories, tagsByCategory, searchQ, selectedCategoryId),
    [visibleCategories, tagsByCategory, searchQ, selectedCategoryId]
  );

  const orderedTagIds = useMemo(
    () => mainSections.flatMap((section) => section.tags.map((tag) => tag.id)),
    [mainSections]
  );

  const tagMultiSelect = useTagMultiSelect(
    orderedTagIds,
    `${searchQ}|${selectedCategoryId ?? ''}`,
    Boolean(draggingTagIds && draggingTagIds.size > 0)
  );

  const totalTagCount = useMemo(
    () => Object.values(tagsByCategory).reduce((sum, list) => sum + list.length, 0),
    [tagsByCategory]
  );

  const hideMainPanelSearch = mainSections.length === 0 && !searchQ;

  useLayoutEffect(() => {
    if (pageRef.current) {
      void hydrateArcNavbarIcons(pageRef.current);
    }
  }, [categories.length, sidebarWidth, searchQuery, selectedCategoryId, mainSections.length, draggingTagIds]);

  const handleTagDragStart = (tagId: string, dataTransfer: DataTransfer) => {
    const ids = tagMultiSelect.resolveDragTagIds(tagId);
    draggingTagIdsRef.current = ids;
    writeTagDragPayload(dataTransfer, ids);
    setDraggingTagIds(ids);
  };

  const handleTagDragEnd = () => {
    draggingTagIdsRef.current = null;
    setDraggingTagIds(null);
  };

  useEffect(() => {
    if (!selectedCategoryId) return;
    if (visibleCategories.some((category) => category.id === selectedCategoryId)) return;
    setSelectedCategoryId(null);
  }, [selectedCategoryId, visibleCategories]);

  const handleMoveTagsToCategory = useCallback(
    async (tagIds: string[], categoryId: string, knownCategoryName?: string) => {
      // Метки, которые уже лежат в целевой категории, не участвуют в отмене.
      const moved = tagIds
        .map((id) => allTags.find((t) => t.id === id))
        .filter((tag): tag is TagRecord => tag !== undefined && tag.categoryId !== categoryId)
        .map((tag) => ({ id: tag.id, categoryId: tag.categoryId }));

      try {
        await moveTagsToCategory(tagIds, categoryId, moveTagToCategory);
      } catch (err) {
        showAppNotification({
          message: err instanceof Error ? err.message : 'Не удалось перенести метки',
          variant: 'danger'
        });
        return;
      }
      tagMultiSelect.clearSelection();
      if (moved.length === 0) return;

      // У только что созданной категории ещё нет записи в `categories` — имя приходит извне.
      const categoryName = knownCategoryName ?? categories.find((c) => c.id === categoryId)?.name;
      showUndoableNotification({
        message: formatTagsMovedToast(moved.length, categoryName),
        variant: 'success',
        undo: async () => {
          try {
            for (const tag of moved) {
              await moveTagToCategory(tag.id, tag.categoryId, { allowAutoCreatedTarget: true });
            }
            await load();
          } catch {
            showAppNotification({
              message: 'Не удалось отменить перенос',
              variant: 'danger',
              skipPrefCheck: true
            });
          }
        }
      });
    },
    [allTags, categories, load, tagMultiSelect.clearSelection]
  );

  const handleTagDrop = useCallback(
    async (tagIds: string[], targetCategoryId: string) => {
      try {
        await handleMoveTagsToCategory(tagIds, targetCategoryId);
      } finally {
        draggingTagIdsRef.current = null;
        setDraggingTagIds(null);
      }
    },
    [handleMoveTagsToCategory]
  );

  const handleShowTagsInGallery = useCallback(
    (tagIds: string[]) => {
      if (tagIds.length === 0) return;
      startTagSearch(navigate, searchParams, tagIds, { pathname: '/gallery' });
    },
    [navigate, searchParams]
  );

  const handleDeleteTags = useCallback(
    async (tagIds: string[]) => {
      const undo = await deleteTags(tagIds);
      tagMultiSelect.clearSelection();
      await load();
      showUndoableNotification({
        message: formatTagsDeletedToast(tagIds.length),
        variant: 'success',
        undo: async () => {
          try {
            await undoDeleteTags(undo);
            await load();
          } catch {
            showAppNotification({
              message: 'Не удалось восстановить метки',
              variant: 'danger',
              skipPrefCheck: true
            });
          }
        }
      });
    },
    [load, tagMultiSelect.clearSelection]
  );

  const tagsToMerge = useMemo(
    () =>
      mergeTagIds
        ? mergeTagIds
            .map((id) => allTags.find((t) => t.id === id))
            .filter((t): t is TagRecord => t !== undefined)
        : [],
    [allTags, mergeTagIds]
  );

  const handleConfirmMerge = useCallback(
    async (targetTagId: string, sourceTagIds: string[], metadata: TagMergeMetadata) => {
      const undo = await mergeTags(targetTagId, sourceTagIds, metadata);
      tagMultiSelect.clearSelection();
      await load();
      showUndoableNotification({
        message: `Объединены метки (${sourceTagIds.length}) в «${metadata.name}»`,
        variant: 'success',
        undo: async () => {
          try {
            await undoMergeTags(undo);
            await load();
          } catch {
            showAppNotification({
              message: 'Не удалось отменить объединение',
              variant: 'danger',
              skipPrefCheck: true
            });
          }
        }
      });
    },
    [load, tagMultiSelect.clearSelection]
  );

  const resolvedCategoryModal = useMemo((): CategorySettingsModalState | null => {
    if (!categoryModal) return null;
    if (categoryModal.mode === 'create') return categoryModal;
    const fresh = categories.find((c) => c.id === categoryModal.category.id);
    return fresh ? { mode: 'edit', category: fresh } : null;
  }, [categoryModal, categories]);

  useEffect(() => {
    if (categoryModal?.mode === 'edit' && !categories.some((c) => c.id === categoryModal.category.id)) {
      setCategoryModal(null);
    }
  }, [categoryModal, categories]);

  useEffect(() => {
    if (!resolvedCategoryModal || resolvedCategoryModal.mode !== 'edit') {
      setCategoryModalStats(null);
      return undefined;
    }
    let cancelled = false;
    void getCategoryStats(resolvedCategoryModal.category.id).then((stats) => {
      if (!cancelled) setCategoryModalStats(stats);
    });
    return () => {
      cancelled = true;
    };
  }, [resolvedCategoryModal]);

  const openEditCategory = useCallback(
    (categoryId: string) => {
      const cat = categories.find((c) => c.id === categoryId);
      if (cat && !isAutoCreatedCategoryName(cat.name)) {
        setCategoryModal({ mode: 'edit', category: cat });
      }
    },
    [categories]
  );

  const resolveCategory = useCallback(
    (categoryId: string) => {
      const category = categories.find((c) => c.id === categoryId);
      if (!category) return null;
      return {
        id: category.id,
        name: category.name,
        settingsLocked: isAutoCreatedCategoryName(category.name)
      };
    },
    [categories]
  );

  const handleDeleteCategory = useCallback(async (categoryId: string) => {
    await deleteCategory(categoryId);
    setSelectedCategoryId((current) => (current === categoryId ? null : current));
  }, []);

  const { openCategoryContextMenu, contextMenuLayer: categoryContextMenuLayer } =
    useTagCategoryContextMenu({
      resolveCategory,
      onOpen: setSelectedCategoryId,
      onEdit: openEditCategory,
      onDelete: handleDeleteCategory
    });

  const {
    openTagContextMenu,
    openMoveToCategory,
    openDeleteTags,
    contextMenuLayer: tagContextMenuLayer
  } = useTagChipContextMenu({
    categories,
    allTags,
    selectedTagIds: tagMultiSelect.selectedTagIds,
    onShowInGallery: handleShowTagsInGallery,
    onEdit: (tag) => setTagModal({ mode: 'edit', tag }),
    onDelete: handleDeleteTags,
    onMoveTagsToCategory: handleMoveTagsToCategory,
    onMergeTags: setMergeTagIds,
    onCreateCategoryForTags: (tagIds) => {
      setPendingCategoryTagIds(tagIds);
      setCategoryModal({ mode: 'create' });
    },
    onStartMultiSelect: tagMultiSelect.enterSelectionWithTag
  });

  const toggleCollapse = (categoryId: string) => {
    setCollapsedCategoryIds((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) {
        next.delete(categoryId);
      } else {
        next.add(categoryId);
      }
      return next;
    });
  };

  const onSplitPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    splitDragRef.current = { startX: event.clientX, startW: sidebarWidth };
  };

  const onSplitPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (!splitDragRef.current) return;
    const delta = event.clientX - splitDragRef.current.startX;
    setSidebarWidth(clampTagsSidebarWidth(splitDragRef.current.startW + delta));
  };

  const finishSplitDrag = () => {
    if (!splitDragRef.current) return;
    splitDragRef.current = null;
    writeTagsSidebarWidth(sidebarWidthRef.current);
  };

  const categoryModalNode = resolvedCategoryModal ? (
    <CategorySettingsModal
      state={resolvedCategoryModal}
      stats={categoryModalStats}
      onClose={() => {
        setCategoryModal(null);
        setPendingCategoryTagIds(null);
      }}
      onCreate={async (payload) => {
        const created = await addCategory(payload.name, payload.colorHex, {
          weight: payload.weight,
          description: payload.description,
          visibilityMode: payload.visibilityMode,
          visibilityLibraryIds: payload.visibilityLibraryIds
        });
        if (pendingCategoryTagIds && pendingCategoryTagIds.length > 0) {
          await handleMoveTagsToCategory(pendingCategoryTagIds, created.id, created.name);
          setPendingCategoryTagIds(null);
        }
        setSelectedCategoryId(created.id);
      }}
      onSave={async (payload) => {
        await updateCategory(payload.categoryId, {
          name: payload.name,
          colorHex: payload.colorHex,
          weight: payload.weight,
          description: payload.description,
          visibilityMode: payload.visibilityMode,
          visibilityLibraryIds: payload.visibilityLibraryIds
        });
      }}
      onDelete={async (categoryId) => {
        await deleteCategory(categoryId);
        setSelectedCategoryId((current) => (current === categoryId ? null : current));
      }}
    />
  ) : null;

  return (
    <div
      ref={pageRef}
      className="arc-tags-outlet arc-tags-page"
      data-interface-tour-anchor="tags-page"
      style={{ ['--arc-tags-sidebar-w' as string]: `${sidebarWidth}px` }}
      onDragOver={(e) => {
        if (isTagDragEvent(e.dataTransfer)) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        if (isTagDragEvent(e.dataTransfer)) {
          e.preventDefault();
          handleTagDragEnd();
        }
      }}
    >
      <div className="arc-tags-page-main-row">
        <TagsPageSidebar
          categories={sidebarCategories}
          tagsByCategory={tagsByCategory}
          totalTagCount={totalTagCount}
          selectedCategoryId={selectedCategoryId}
          draggingTagIds={draggingTagIds}
          draggingTagIdsRef={draggingTagIdsRef}
          allTags={allTags}
          onSelectAll={() => setSelectedCategoryId(null)}
          onSelectCategory={setSelectedCategoryId}
          onReorderCategory={(id, insertIndex) => reorderCategoryToIndex(id, insertIndex)}
          onTagDrop={handleTagDrop}
          onAddCategory={() => setCategoryModal({ mode: 'create' })}
          onEditCategory={openEditCategory}
          onCategoryContextMenu={openCategoryContextMenu}
        />

        <button
          type="button"
          className="arc-layout-splitter"
          aria-label="Изменить ширину панелей"
          onPointerDown={onSplitPointerDown}
          onPointerMove={onSplitPointerMove}
          onPointerUp={finishSplitDrag}
          onPointerCancel={finishSplitDrag}
          onLostPointerCapture={finishSplitDrag}
        />

        <main className="arc-tags-page-main panel elevation-sunken arc-ui-kit-scope" data-elevation="sunken" data-typo-tone="white" data-input-size="m">
          {hideMainPanelSearch ? null : (
            <div className="arc-tags-page-main__fixed">
              <div className="arc-tags-page-main__inset">
                <TagsPageSearch value={searchQuery} onChange={setSearchQuery} />
              </div>
              <div className="context-menu__sep" role="separator" aria-hidden="true" />
            </div>
          )}
          <div className="arc-tags-page-main__scroll">
            {mainSections.length === 0 ? (
              searchQ ? (
                <EmptyState {...EMPTY_STATE_COPY.tagsSearchNoResults} fill />
              ) : totalTagCount === 0 ? (
                <EmptyState
                  {...EMPTY_STATE_COPY.tagsNone}
                  fill
                  onPrimaryAction={() => setCategoryModal({ mode: 'create' })}
                />
              ) : (
                <EmptyState {...EMPTY_STATE_COPY.tagsSearchNoResults} fill />
              )
            ) : (
              <div className="arc-tags-page-main__scroll-pad">
              {mainSections.map(({ cat, tags }, index) => (
                <div key={cat.id} className="arc-tags-page-section-block">
                  {index > 0 ? <div className="context-menu__sep" role="separator" aria-hidden="true" /> : null}
                  <div className="arc-tags-page-section-block__inset">
                  <TagsCategorySection
                    category={cat}
                    tags={tags}
                    collapsed={collapsedCategoryIds.has(cat.id)}
                    mainDropEnabled={mainDropEnabled}
                    draggingTagIds={draggingTagIds}
                    draggingTagIdsRef={draggingTagIdsRef}
                    allTags={allTags}
                    isTagSelected={tagMultiSelect.isSelected}
                    selectionMode={tagMultiSelect.selectionMode}
                    onToggleCollapse={() => toggleCollapse(cat.id)}
                    onAddTag={() => setTagModal({ mode: 'create', categoryId: cat.id })}
                    onEditTag={(tag) => setTagModal({ mode: 'edit', tag })}
                    onSelectToggleTag={(tag) => tagMultiSelect.toggleTagSelection(tag.id)}
                    onTagChipPointerDown={(tag, event) => tagMultiSelect.handleTagPointerDown(tag.id, event)}
                    onTagContextMenu={openTagContextMenu}
                    onTagDragStart={handleTagDragStart}
                    onTagDragEnd={handleTagDragEnd}
                    onTagDrop={handleTagDrop}
                    onEditCategory={() => openEditCategory(cat.id)}
                    allowAddTag={!isAutoCreatedCategoryName(cat.name)}
                    categorySettingsLocked={isAutoCreatedCategoryName(cat.name)}
                  />
                  </div>
                </div>
              ))}
              </div>
            )}
          </div>
        </main>
      </div>

      {categoryModalNode}

      {categoryContextMenuLayer}
      {tagContextMenuLayer}

      {tagModal ? (
        <TagSettingsModal
          state={tagModal}
          categories={categories}
          onClose={() => setTagModal(null)}
          onCreate={async (payload) => {
            await addTag(payload.categoryId, payload.name, {
              description: payload.description,
              tooltipImageDataUrl: payload.tooltipImageDataUrl
            });
          }}
          onSave={async (payload) => {
            await updateTag(payload.tagId, {
              name: payload.name,
              categoryId: payload.categoryId,
              description: payload.description,
              tooltipImageDataUrl: payload.tooltipImageDataUrl
            });
          }}
          onDelete={async (tagId) => {
            await handleDeleteTags([tagId]);
          }}
        />
      ) : null}

      <TagsSelectionBar
        selectedCount={tagMultiSelect.selectedCount}
        onShowInGallery={() => handleShowTagsInGallery([...tagMultiSelect.selectedTagIds])}
        onMoveToCategory={() => openMoveToCategory([...tagMultiSelect.selectedTagIds])}
        onMerge={() => setMergeTagIds([...tagMultiSelect.selectedTagIds])}
        onDelete={() => openDeleteTags([...tagMultiSelect.selectedTagIds])}
        onClear={tagMultiSelect.clearSelection}
      />

      {tagsToMerge.length >= 2 ? (
        <TagMergeConfirmModal
          tags={tagsToMerge}
          categories={categories}
          onClose={() => setMergeTagIds(null)}
          onConfirm={handleConfirmMerge}
        />
      ) : null}
    </div>
  );
}
