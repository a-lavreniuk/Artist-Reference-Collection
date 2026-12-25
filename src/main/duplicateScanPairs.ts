import type { ImageDupFingerprint } from './storage/types';
import {
  combinedScore,
  histogramSimilarityPct,
  matchKindFromSimilarity,
  meetsScanThreshold,
  similarityCombined
} from './duplicateMatch';

export type DuplicateScanLibrary = {
  id: string;
  name: string;
  path: string;
};

export type DuplicateScanScope = {
  mode: 'current' | 'all' | 'ids';
  libraryIds?: string[];
};

export type DuplicateScanIndexItem = {
  libraryId: string;
  libraryName: string;
  libraryRoot: string;
  id: string;
  type: 'image' | 'video';
  originalAbs: string;
  phash: ImageDupFingerprint | null;
  sha256: string | null;
  fileSize?: number;
};

export type DuplicatePairDto = {
  cardIdA: string;
  cardIdB: string;
  similarity: number;
  matchKind: 'exact' | 'similar';
  libraryIdA: string;
  libraryIdB: string;
  libraryNameA: string;
  libraryNameB: string;
  libraryRootA: string;
  libraryRootB: string;
};

export const FALLBACK_SCAN_LIBRARY_ID = 'active';

export function similarityForPair(
  shaA: string | null,
  shaB: string | null,
  phashA: ImageDupFingerprint | null,
  phashB: ImageDupFingerprint | null
): { similarity: number; exactSha256: boolean } {
  const exactSha256 = Boolean(shaA && shaB && shaA === shaB);
  if (exactSha256) return { similarity: 100, exactSha256: true };
  if (phashA && phashB) {
    return { similarity: similarityCombined(phashA, phashB), exactSha256: false };
  }
  return { similarity: 0, exactSha256: false };
}

function toPairDto(
  a: DuplicateScanIndexItem,
  b: DuplicateScanIndexItem,
  similarity: number,
  exactSha256: boolean
): DuplicatePairDto {
  return {
    cardIdA: a.id,
    cardIdB: b.id,
    similarity: exactSha256 ? 100 : Math.round(similarity * 10) / 10,
    matchKind: matchKindFromSimilarity(similarity, exactSha256),
    libraryIdA: a.libraryId,
    libraryIdB: b.libraryId,
    libraryNameA: a.libraryName,
    libraryNameB: b.libraryName,
    libraryRootA: a.libraryRoot,
    libraryRootB: b.libraryRoot
  };
}

// A 64-bit ARC hash fits in two JS bitwise operands. Keep the string
// comparison for older fingerprints with a different representation.
function packHashes(phash: ImageDupFingerprint): number[] | null {
  const packed: number[] = [];
  for (const hash of phash.rotHashes) {
    if (!/^[01]{64}$/.test(hash)) return null;
    packed.push(parseInt(hash.slice(0, 32), 2), parseInt(hash.slice(32), 2));
  }
  return packed;
}

function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

type PreparedFingerprint = {
  fingerprint: ImageDupFingerprint;
  hashes: number[] | null;
};

type ImageEntry = PreparedFingerprint & { item: DuplicateScanIndexItem };

export function prepareFingerprint(fingerprint: ImageDupFingerprint): PreparedFingerprint {
  return { fingerprint, hashes: packHashes(fingerprint) };
}

export function visualScore(a: PreparedFingerprint, b: PreparedFingerprint, threshold: number): number {
  if (!a.hashes || !b.hashes) return similarityCombined(a.fingerprint, b.fingerprint);
  let distance = 64;
  for (let i = 0; i < a.hashes.length; i += 2) {
    for (let j = 0; j < b.hashes.length; j += 2) {
      const d = popcount(a.hashes[i]! ^ b.hashes[j]!) + popcount(a.hashes[i + 1]! ^ b.hashes[j + 1]!);
      if (d < distance) distance = d;
    }
  }
  const structural = 100 * (1 - distance / 64);
  if (combinedScore(structural, 100) < threshold) return 0;
  return combinedScore(structural, histogramSimilarityPct(a.fingerprint.hist, b.fingerprint.hist));
}

export function createDuplicateMatcher(
  thresholdPct: number,
  isSkipped: (a: DuplicateScanIndexItem, b: DuplicateScanIndexItem) => boolean
) {
  const pairs: DuplicatePairDto[] = [];
  const shaGroups = new Map<string, DuplicateScanIndexItem[]>();
  const images: ImageEntry[] = [];
  const rotations = new Map<string, ImageEntry[]>();
  const legacy: ImageEntry[] = [];
  const blocks = new Map<number, ImageEntry | ImageEntry[]>();

  function add(item: DuplicateScanIndexItem): void {
    if (item.sha256) {
      const group = shaGroups.get(item.sha256) ?? [];
      for (const other of group) {
        if (!isSkipped(other, item)) pairs.push(toPairDto(other, item, 100, true));
      }
      group.push(item);
      shaGroups.set(item.sha256, group);
    }
    if (item.type !== 'image' || !item.phash) return;
    const entry = { item, ...prepareFingerprint(item.phash) };
    let candidates: Iterable<ImageEntry> = images;
    if (thresholdPct >= 95 && entry.hashes) {
      const matches = new Set<ImageEntry>(legacy);
      if (thresholdPct >= 100) {
        for (const hash of new Set(item.phash.rotHashes)) {
          const group = rotations.get(hash) ?? [];
          for (const other of group) matches.add(other);
          group.push(entry);
          rotations.set(hash, group);
        }
      } else {
        // At 95% at most four bits can differ. Split each rotation into
        // 21/21/22 bits: at least one block differs by at most one bit.
        const keys = new Set<number>();
        for (let i = 0; i < entry.hashes.length; i += 2) {
          const hi = entry.hashes[i]!;
          const lo = entry.hashes[i + 1]!;
          keys.add(hi >>> 11);
          keys.add((1 << 22) | ((hi & 2047) << 10) | (lo >>> 22));
          keys.add((2 << 22) | (lo & 0x3fffff));
        }
        const visit = (key: number) => {
          const bucket = blocks.get(key);
          if (Array.isArray(bucket)) {
            for (const other of bucket) matches.add(other);
          } else if (bucket) matches.add(bucket);
        };
        for (const key of keys) {
          visit(key);
          const width = key >= (2 << 22) ? 22 : 21;
          for (let bit = 0; bit < width; bit++) visit(key ^ (1 << bit));
        }
        for (const key of keys) {
          const bucket = blocks.get(key);
          if (Array.isArray(bucket)) bucket.push(entry);
          else blocks.set(key, bucket ? [bucket, entry] : entry);
        }
      }
      candidates = matches;
    } else if (!entry.hashes) {
      legacy.push(entry);
    }
    for (const other of candidates) {
      if (item.sha256 && other.item.sha256 === item.sha256) continue;
      const similarity = visualScore(other, entry, thresholdPct);
      if (!meetsScanThreshold(similarity, false, thresholdPct) || isSkipped(other.item, item)) continue;
      pairs.push(toPairDto(other.item, item, similarity, false));
    }
    images.push(entry);
  }

  return {
    add,
    get count() { return pairs.length; },
    finish: () => pairs.sort((x, y) => y.similarity - x.similarity)
  };
}

export function collectDuplicatePairsFromIndex(
  index: DuplicateScanIndexItem[],
  thresholdPct: number,
  isSkipped: (a: DuplicateScanIndexItem, b: DuplicateScanIndexItem) => boolean
): DuplicatePairDto[] {
  const matcher = createDuplicateMatcher(thresholdPct, isSkipped);
  for (const item of index) matcher.add(item);
  return matcher.finish();
}
