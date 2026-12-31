import sharp from 'sharp';
import type { ImageDupFingerprint } from './types';
import { computeImagePalette, type PaletteSwatch } from './palette';
import { THUMB_L_MAX, THUMB_M_MAX, THUMB_S_MAX } from './types';

const SAMPLE = 32;
const HASH = 8;
const HIST_BINS = 32;

function gray(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function averageHashFromGray8x8(vals: number[]): string {
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  return vals.map((v) => (v > avg ? '1' : '0')).join('');
}

function luminanceHistogram(data: Buffer, channels: number): number[] {
  const h = new Array<number>(HIST_BINS).fill(0);
  for (let i = 0; i < data.length; i += channels) {
    const y = gray(data[i]!, data[i + 1]!, data[i + 2]!);
    const idx = Math.min(HIST_BINS - 1, Math.floor((y / 256) * HIST_BINS));
    h[idx] += 1;
  }
  const sum = h.reduce((a, b) => a + b, 0) || 1;
  return h.map((x) => x / sum);
}

async function hashFromRotatedBuffer(input: Buffer | string, rotate: number): Promise<{ hash: string; hist?: number[] }> {
  const pipeline = sharp(input).timeout({ seconds: 45 }).rotate(rotate).resize(SAMPLE, SAMPLE, { fit: 'inside' });
  const sampled = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const small = await sharp(sampled.data, {
    raw: { width: sampled.info.width, height: sampled.info.height, channels: sampled.info.channels }
  })
    .resize(HASH, HASH, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const vals: number[] = [];
  const ch = small.info.channels;
  for (let i = 0; i < small.data.length; i += ch) {
    vals.push(gray(small.data[i]!, small.data[i + 1]!, small.data[i + 2]!));
  }
  const hash = averageHashFromGray8x8(vals);
  const hist = rotate === 0 ? luminanceHistogram(sampled.data, sampled.info.channels) : undefined;
  return { hash, hist };
}

export async function computeImagePhash(inputAbs: string | Buffer): Promise<ImageDupFingerprint | null> {
  try {
    const rots = [0, 90, 180, 270] as const;
    const rotHashes: [string, string, string, string] = ['', '', '', ''];
    let hist: number[] | null = null;
    for (let i = 0; i < rots.length; i++) {
      const { hash, hist: h } = await hashFromRotatedBuffer(inputAbs, rots[i]!);
      rotHashes[i] = hash;
      if (h) hist = h;
    }
    if (!hist) return null;
    return { rotHashes, hist };
  } catch {
    return null;
  }
}


async function dominantStats(input: string, pixels: number) {
  if (pixels <= 16_000_000) return sharp(input).stats();
  const sample = await sharp(input).timeout({ seconds: 45 }).resize(512, 512, { fit: 'inside' }).png().toBuffer();
  return sharp(sample).stats();
}

function dominantFromStats(stats: { dominant: { r: number; g: number; b: number } }): string {
  const d = stats.dominant;
  if (!d) return '#2a2a2a';
  const r = Math.round(d.r);
  const g = Math.round(d.g);
  const b = Math.round(d.b);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

async function writeThumbWebp(input: Buffer | string, outputAbs: string, maxSide: number): Promise<void> {
  const quality = maxSide <= THUMB_S_MAX ? 88 : 85;
  await sharp(input)
    .timeout({ seconds: 45 })
    .rotate()
    .resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true, kernel: 'lanczos3' })
    .webp({ quality, effort: 6, smartSubsample: false })
    .toFile(outputAbs);
}

export type ThumbnailResult = {
  dominantColorHex: string;
  palette: PaletteSwatch[];
  width: number;
  height: number;
  phash?: ImageDupFingerprint;
};

export async function generateImageThumbnails(
  sourceAbs: string,
  thumbSAbs: string,
  thumbMAbs: string,
  thumbLAbs: string,
  computePhash: boolean
): Promise<ThumbnailResult> {
  const meta = await sharp(sourceAbs).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const stats = await dominantStats(sourceAbs, width * height);
  const dominantColorHex = dominantFromStats(stats);

  // Avoid three concurrent full-size decoders for large sources.
  const sizes = [[thumbSAbs, THUMB_S_MAX], [thumbMAbs, THUMB_M_MAX], [thumbLAbs, THUMB_L_MAX]] as const;
  if (width * height > 16_000_000) {
    for (const [file, side] of sizes) await writeThumbWebp(sourceAbs, file, side);
  } else {
    await Promise.all(sizes.map(([file, side]) => writeThumbWebp(sourceAbs, file, side)));
  }

  const phash = computePhash ? await computeImagePhash(sourceAbs) : undefined;
  const palette = await computeImagePalette(sourceAbs);
  return { dominantColorHex, palette, width, height, ...(phash ? { phash } : {}) };
}

export async function generateVideoThumbnailsFromFrame(
  frameJpegAbs: string,
  thumbSAbs: string,
  thumbMAbs: string,
  thumbLAbs: string
): Promise<ThumbnailResult> {
  return generateImageThumbnails(frameJpegAbs, thumbSAbs, thumbMAbs, thumbLAbs, false);
}
