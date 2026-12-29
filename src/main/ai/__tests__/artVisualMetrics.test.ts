import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyzeVisualMetrics } from '../artVisualMetrics';

describe('visual analysis', () => {
  it('distinguishes flat gray from saturated pixels and detects a strong boundary', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'arc-art-'));
    try {
      const gray = path.join(dir, 'gray.png');
      const edge = path.join(dir, 'edge.png');
      await sharp({ create: { width: 128, height: 128, channels: 3, background: '#777777' } }).png().toFile(gray);
      const pixels = Buffer.alloc(128 * 128 * 3);
      for (let y = 0; y < 128; y++) for (let x = 64; x < 128; x++) pixels[(y * 128 + x) * 3] = 255;
      await writeFile(edge, await sharp(pixels, { raw: { width: 128, height: 128, channels: 3 } }).png().toBuffer());
      const flat = await analyzeVisualMetrics(gray), divided = await analyzeVisualMetrics(edge);
      expect(flat.monochromeFraction).toBe(1);
      expect(flat.lineDensity).toBe(0);
      expect(divided.lineDensity).toBeGreaterThan(0);
      expect(divided.saturation).toBeGreaterThan(flat.saturation);
      expect(divided.contrast).toBeGreaterThan(flat.contrast);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
