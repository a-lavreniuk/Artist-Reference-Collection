import { expect, it } from 'vitest';
import { layoutMasonryFull } from './masonryLayoutEngine';
import { groupColumns, visibleInColumns } from './useMasonryVirtualRange';
import { clearMeasuredMasonryHeights, peekMeasuredMasonryHeight, recordMeasuredMasonryHeight } from './masonryItemHeight';

it('matches a full scan across irregular columns and inclusive viewport edges', () => {
  const inputs = Array.from({ length: 100_000 }, (_, i) => ({
    id: String(i), height: 100 + (i * 43) % 310
  }));
  const { items, totalHeight } = layoutMasonryFull(inputs, 6, 1440, 12);
  const start = performance.now();
  const columns = groupColumns(items);
  const setup = performance.now() - start;
  let scan = 0;
  let lookup = 0;
  for (const top of [-500, 0, 100, 112, 5000, totalHeight, totalHeight + 1,
    ...Array.from({ length: 50 }, (_, i) => Math.round(i * totalHeight / 50))]) {
    const bottom = top + 2400;
    const before = performance.now();
    const expected = new Set<string>();
    for (const [id, item] of items) {
      if (item.y + item.height >= top && item.y <= bottom) expected.add(id);
    }
    const middle = performance.now();
    const actual = visibleInColumns(columns, top, bottom);
    const after = performance.now();
    scan += middle - before;
    lookup += after - middle;
    expect(actual).toEqual(expected);
  }
  console.info('100k cards, 57 ranges (ms)', { setup, scan, lookup });
});

it('bounds the height cache while keeping recent measurements', () => {
  clearMeasuredMasonryHeights();
  for (let i = 0; i <= 16_384; i++) recordMeasuredMasonryHeight(String(i), 200, 150);
  expect(peekMeasuredMasonryHeight('0', 200)).toBeUndefined();
  expect(peekMeasuredMasonryHeight('16384', 200)).toBe(150);
  clearMeasuredMasonryHeights();
});
