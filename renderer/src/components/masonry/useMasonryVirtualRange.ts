import { useEffect, useMemo, useState } from 'react';
import type { MasonryItemLayout } from './masonryTypes';

// Both grids insert items from top to bottom within each column.
export function groupColumns(layouts: Map<string, MasonryItemLayout>) {
  const columns: MasonryItemLayout[][] = [];
  for (const item of layouts.values()) {
    (columns[item.column] ??= []).push(item);
  }
  return columns;
}

export function visibleInColumns(columns: MasonryItemLayout[][], minY: number, maxY: number) {
  const ids = new Set<string>();
  for (const column of columns) {
    if (!column) continue;
    let low = 0;
    let high = column.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const item = column[mid]!;
      if (item.y + item.height < minY) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < column.length && column[i]!.y <= maxY; i++) {
      ids.add(column[i]!.id);
    }
  }
  return ids;
}

export function useRenderedIndices(
  items: readonly (string | { id: string })[],
  visible: Set<string>,
  virtualize: boolean,
  skeletonCount: number
) {
  const positions = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((item, index) => map.set(typeof item === 'string' ? item : item.id, index));
    return map;
  }, [items]);

  return useMemo(() => {
    if (!virtualize) return items.map((_, index) => index);
    const indices: number[] = [];
    const end = items.length - skeletonCount;
    for (const id of visible) {
      const index = positions.get(id);
      if (index !== undefined && index < end) indices.push(index);
    }
    indices.sort((a, b) => a - b);
    for (let i = end; i < items.length; i++) indices.push(i);
    return indices;
  }, [items, positions, visible, virtualize, skeletonCount]);
}

export function useMasonryVirtualRange(
  layouts: Map<string, MasonryItemLayout>,
  scrollRoot: HTMLElement | null,
  enabled: boolean,
  overscanFactor = 1
) {
  const [range, setRange] = useState(() => ({ visibleIds: new Set<string>() }));

  useEffect(() => {
    if (!enabled || !scrollRoot) {
      setRange({ visibleIds: new Set(layouts.keys()) });
      return;
    }

    const columns = groupColumns(layouts);
    const update = () => {
      const top = scrollRoot.scrollTop;
      const height = scrollRoot.clientHeight;
      const margin = height * overscanFactor;
      const visibleIds = visibleInColumns(columns, top - margin, top + height + margin);
      setRange((prev) => {
        if (prev.visibleIds.size === visibleIds.size) {
          for (const id of visibleIds) {
            if (!prev.visibleIds.has(id)) return { visibleIds };
          }
          return prev;
        }
        return { visibleIds };
      });
    };

    update();
    scrollRoot.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(scrollRoot);
    return () => {
      scrollRoot.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, [enabled, layouts, overscanFactor, scrollRoot]);

  return range;
}
