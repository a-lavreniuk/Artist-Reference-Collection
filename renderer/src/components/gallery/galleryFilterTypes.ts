export {
  GALLERY_FILTER_IDS,
  GALLERY_ORDERABLE_SORT_FIELDS,
  DEFAULT_GALLERY_SORT,
  emptyGalleryAdvancedFilters,
  defaultGalleryFilterLayout,
  countActiveFilterCategories,
  isGalleryShuffleSort,
  isCustomPresenceFilter,
  isCustomSelectFilter,
  isCustomDateFilter,
  isCustomFieldFilterActive,
  customSortFieldId,
  parseCustomSortFieldId,
  migrateGalleryAdvancedFiltersShape,
  omitCustomFieldFromFilters,
  omitCustomFieldFromSort,
  pruneCustomFiltersMissingFromTemplate,
  isUserFilterBarVisible
} from '@arc-main-shared/galleryFilterCore';
import {
  GALLERY_FILTER_IDS,
  isCustomDateFilter,
  isCustomPresenceFilter,
  isCustomSelectFilter,
  migrateGalleryAdvancedFiltersShape
} from '@arc-main-shared/galleryFilterCore';

import type {
  AspectRatioFilterValue, DurationFilterValue, DurationPreset, GalleryAdvancedFilters,
  GalleryFilterId, GalleryFilterLayoutItem, GalleryFilterLayoutState, GalleryFilterPresetPayload,
  GalleryOrderableSortField, GallerySortDirection, GallerySortState, RatingFilterValue, ResolutionFilterValue
} from '@arc-main-shared/galleryFilterCore';

export type {
  GalleryFilterId,
  GalleryOrderableSortField,
  GallerySortField,
  GallerySortDirection,
  GallerySortState,
  AspectRatioFilterValue,
  TagPresenceFilterValue,
  DescriptionFilterValue,
  LinkFilterValue,
  AnnotationsFilterValue,
  DateAddedPreset,
  DateAddedFilterValue,
  FileWeightPreset,
  FileWeightFilterValue,
  ResolutionPreset,
  ResolutionFilterValue,
  DurationPreset,
  DurationFilterValue,
  RatingFilterValue,
  CustomFieldFilterValue,
  CustomPresenceFilterValue,
  CustomSelectFilterValue,
  CustomDateFilterValue,
  GalleryAdvancedFilters,
  GalleryFilterLayoutItem,
  GalleryFilterPresetPayload,
  GalleryFilterLayoutState
} from '@arc-main-shared/galleryFilterCore';

export type WeightSegment = {
  key: 'bucket1' | 'bucket2' | 'bucket3' | 'bucket4';
  label: string;
  minMb: number;
  maxMb: number;
};

export type DurationSegment = {
  key: 'bucket1' | 'bucket2' | 'bucket3' | 'bucket4';
  label: string;
  minMs: number;
  maxMs: number;
};

export type FileWeightMeta = {
  minMb: number;
  maxMb: number;
  segments: WeightSegment[];
};

export type DurationMeta = {
  minSec: number;
  maxSec: number;
  maxDurationMs: number;
  segments: DurationSegment[];
};

export type ResolutionSegment = {
  key: 'bucket1' | 'bucket2' | 'bucket3' | 'bucket4';
  label: string;
  minPx: number;
  maxPx: number;
  openEnd?: boolean;
};

export type ResolutionMeta = {
  minPx: number;
  maxPx: number;
  segments: ResolutionSegment[];
};

export type GalleryFilterStats = {
  fileWeightMeta: FileWeightMeta;
  durationMeta: DurationMeta;
  resolutionMeta: ResolutionMeta;
  hasVideo: boolean;
  aspectRatio: Record<AspectRatioFilterValue, number>;
  fileExtensions: Record<string, number>;
  annotations: { has: number; missing: number };
  tagPresence: { tagged: number; untagged: number };
  dateAdded: Record<string, number>;
  fileWeight: Record<string, number>;
  resolution: Record<string, number>;
  duration: Record<string, number>;
  rating: Record<string, number>;
  customPresence: Record<string, { has: number; missing: number }>;
  customSelect: Record<string, Record<string, number>>;
};

const LEGACY_DURATION_PRESETS: Record<string, Exclude<DurationPreset, 'custom'>> = {
  up5: 'bucket1',
  '5to15': 'bucket2',
  '15to30': 'bucket3',
  '30to60': 'bucket4',
  over60: 'bucket4'
};

function migrateDurationFilterValue(d: DurationFilterValue): DurationFilterValue {
  if (d.preset !== 'custom') {
    const legacy = LEGACY_DURATION_PRESETS[d.preset as string];
    if (legacy) return { preset: legacy };
    return d;
  }
  const legacy = d as typeof d & { minMinutes?: number; maxMinutes?: number };
  if (typeof legacy.minSeconds === 'number' && typeof legacy.maxSeconds === 'number') {
    return { preset: 'custom', minSeconds: legacy.minSeconds, maxSeconds: legacy.maxSeconds };
  }
  if (typeof legacy.minMinutes === 'number' && typeof legacy.maxMinutes === 'number') {
    return {
      preset: 'custom',
      minSeconds: Math.round(legacy.minMinutes * 60),
      maxSeconds: Math.round(legacy.maxMinutes * 60)
    };
  }
  return d;
}

const LEGACY_RESOLUTION_PRESETS = new Set(['720p', '1080p', '4k']);

function migrateResolutionFilterValue(r: ResolutionFilterValue): ResolutionFilterValue | null {
  if (r.preset === 'custom') return r;
  if (LEGACY_RESOLUTION_PRESETS.has(r.preset as string)) return null;
  if (
    r.preset === 'bucket1' ||
    r.preset === 'bucket2' ||
    r.preset === 'bucket3' ||
    r.preset === 'bucket4'
  ) {
    return r;
  }
  return null;
}

/** Сохранённые фильтры приходят из localStorage и пресетов — оставляем только уровни 0–5. */
function migrateRatingFilterValues(values: unknown): RatingFilterValue[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<number>();
  const result: RatingFilterValue[] = [];
  for (const entry of values) {
    const raw = (entry as RatingFilterValue | null)?.value;
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 5) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    result.push({ value: raw as RatingFilterValue['value'] });
  }
  return result;
}

export function migrateGalleryAdvancedFilters(filters: GalleryAdvancedFilters): GalleryAdvancedFilters {
  const shaped = migrateGalleryAdvancedFiltersShape(filters);
  return {
    ...shaped,
    tagPresence: shaped.tagPresence ?? null,
    annotations: shaped.annotations ?? null,
    rating: migrateRatingFilterValues(shaped.rating),
    duration: shaped.duration.map(migrateDurationFilterValue),
    resolution: shaped.resolution
      .map(migrateResolutionFilterValue)
      .filter((r): r is ResolutionFilterValue => r !== null)
  };
}

export type SavedFilterPreset = {
  id: string;
  name: string;
  payload: GalleryFilterPresetPayload;
  createdAt: string;
};

export type GalleryFeedScope = {
  libraryScope?: 'all' | 'untagged' | 'trash';
  selectedTagIds?: string[];
  cardIdExact?: string | null;
  collectionId?: string | null;
  moodboardCardIds?: string[] | null;
};

export const IMAGE_FILE_EXTENSIONS = ['JPG', 'JPEG', 'PNG', 'WEBP', 'BMP'] as const;
export const VIDEO_FILE_EXTENSIONS = [
  'GIF',
  'MP4',
  'WEBM',
  'MOV',
  'AVI',
  'MKV',
  'FLV',
  'WMV',
  'MPEG',
  'MPG',
  'M2V',
  '3GP',
  'TS',
  'MTS',
  'M4V',
  'OGV'
] as const;

export const FILTER_CHIP_META: Record<
  GalleryFilterId,
  { label: string; iconClass: string }
> = {
  aspectRatio: { label: 'Соотношение сторон', iconClass: 'arc-icon-aspect-ratio' },
  fileType: { label: 'Тип файла', iconClass: 'arc-icon-images' },
  tagPresence: { label: 'Метки', iconClass: 'arc-icon-tag' },
  dateAdded: { label: 'Дата добавления', iconClass: 'arc-icon-calendar' },
  fileWeight: { label: 'Вес файла', iconClass: 'arc-icon-file' },
  resolution: { label: 'Разрешение', iconClass: 'arc-icon-size' },
  duration: { label: 'Длительность', iconClass: 'arc-icon-clock' },
  rating: { label: 'Оценка', iconClass: 'arc-icon-star-stroke' },
  annotations: { label: 'Аннотации', iconClass: 'arc-icon-message' }
};

export const SORT_FIELD_LABELS: Record<GalleryOrderableSortField, string> = {
  addedAt: 'Дата добавления',
  fileType: 'Тип файлов',
  fileWeight: 'Вес',
  resolution: 'Разрешение',
  duration: 'Длительность',
  rating: 'Оценка'
};

/** Подписи направления сортировки для каждого критерия (вариант A). */
export const SORT_DIRECTION_OPTIONS: Record<
  GalleryOrderableSortField,
  { primary: GallerySortDirection; primaryLabel: string; secondary: GallerySortDirection; secondaryLabel: string }
> = {
  addedAt: {
    primary: 'desc',
    primaryLabel: 'Сначала новые',
    secondary: 'asc',
    secondaryLabel: 'Сначала старые'
  },
  fileType: {
    primary: 'asc',
    primaryLabel: 'Сначала изображения',
    secondary: 'desc',
    secondaryLabel: 'Сначала видео'
  },
  fileWeight: {
    primary: 'desc',
    primaryLabel: 'Сначала тяжёлые',
    secondary: 'asc',
    secondaryLabel: 'Сначала лёгкие'
  },
  resolution: {
    primary: 'desc',
    primaryLabel: 'Сначала большие',
    secondary: 'asc',
    secondaryLabel: 'Сначала маленькие'
  },
  duration: {
    primary: 'desc',
    primaryLabel: 'Сначала длинные',
    secondary: 'asc',
    secondaryLabel: 'Сначала короткие'
  },
  rating: {
    primary: 'desc',
    primaryLabel: 'Сначала высокие',
    secondary: 'asc',
    secondaryLabel: 'Сначала низкие'
  }
};

export function defaultSortDirectionForField(field: GalleryOrderableSortField): GallerySortDirection {
  return SORT_DIRECTION_OPTIONS[field].primary;
}

export function createGalleryShuffleSort(seed?: number): GallerySortState {
  return { field: 'shuffle', direction: 'desc', shuffleSeed: seed };
}

export function isFilterCategoryActive(filters: GalleryAdvancedFilters, id: GalleryFilterId): boolean {
  return countFilterCategorySelections(filters, id) > 0;
}

export function countFilterCategorySelections(
  filters: GalleryAdvancedFilters,
  id: GalleryFilterId
): number {
  switch (id) {
    case 'aspectRatio':
      return filters.aspectRatios.length;
    case 'fileType':
      return filters.fileExtensions.length;
    case 'tagPresence':
      return filters.tagPresence ? 1 : 0;
    case 'dateAdded':
      return filters.dateAdded.length;
    case 'fileWeight':
      return filters.fileWeight.length;
    case 'resolution':
      return filters.resolution.length;
    case 'duration':
      return filters.duration.length;
    case 'rating':
      return filters.rating.length;
    case 'annotations': {
      if (!filters.annotations) return 0;
      let n = 1;
      if (filters.annotations.keywords?.trim()) n++;
      return n;
    }
    default:
      return 0;
  }
}

export function countCustomFilterSelections(
  filters: GalleryAdvancedFilters,
  fieldId: string
): number {
  const value = filters.custom?.[fieldId];
  if (!value) return 0;
  if (isCustomPresenceFilter(value)) {
    let n = 1;
    if (value.keywords?.trim()) n++;
    return n;
  }
  if (isCustomSelectFilter(value)) return value.values.length;
  if (isCustomDateFilter(value)) return value.ranges.length;
  return 0;
}

export function layoutToPresetItems(layout: GalleryFilterLayoutState): GalleryFilterLayoutItem[] {
  return layout.order.map((id) => ({ id, visible: layout.visible[id] }));
}

export function presetItemsToLayout(
  items: GalleryFilterLayoutItem[],
  current?: GalleryFilterLayoutState
): GalleryFilterLayoutState {
  const order: GalleryFilterId[] = [];
  const visible = Object.fromEntries(GALLERY_FILTER_IDS.map((id) => [id, true])) as Record<
    GalleryFilterId,
    boolean
  >;
  for (const item of items) {
    if (!(GALLERY_FILTER_IDS as readonly string[]).includes(item.id)) continue;
    if (order.includes(item.id)) continue;
    order.push(item.id);
    visible[item.id] = item.visible !== false;
  }
  for (const id of GALLERY_FILTER_IDS) {
    if (!order.includes(id)) order.push(id);
  }
  return current?.userVisible ? { order, visible, userVisible: current.userVisible } : { order, visible };
}
