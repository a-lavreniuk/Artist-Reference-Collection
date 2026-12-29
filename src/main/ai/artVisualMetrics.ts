import sharp from 'sharp';

export type ArtVisualMetrics = {
  meanRgb: [number, number, number];
  brightness: number;
  contrast: number;
  saturation: number;
  monochromeFraction: number;
  lineDensity: number;
};

/** Measures visible pixels at a fixed resolution. Alpha is composited onto white. */
export async function analyzeVisualMetrics(file: string): Promise<ArtVisualMetrics> {
  const width = 128;
  const height = 128;
  const data = await sharp(file).rotate().flatten({ background: '#fff' })
    .resize(width, height, { fit: 'fill' }).toColourspace('srgb').removeAlpha().raw().toBuffer();
  const luma = new Float32Array(width * height);
  let r = 0, g = 0, b = 0, sum = 0, squared = 0, sat = 0, mono = 0, edges = 0;
  for (let i = 0; i < luma.length; i++) {
    const red = data[i * 3]!, green = data[i * 3 + 1]!, blue = data[i * 3 + 2]!;
    r += red; g += green; b += blue;
    const y = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
    luma[i] = y; sum += y; squared += y * y;
    const max = Math.max(red, green, blue), min = Math.min(red, green, blue);
    sat += max ? (max - min) / max : 0;
    if (max - min <= 10) mono++;
  }
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x;
    const gx = luma[i + 1]! - luma[i - 1]!;
    const gy = luma[i + width]! - luma[i - width]!;
    if (Math.hypot(gx, gy) > 0.2) edges++;
  }
  const n = luma.length, mean = sum / n;
  return {
    meanRgb: [Math.round(r / n), Math.round(g / n), Math.round(b / n)],
    brightness: mean, contrast: Math.sqrt(Math.max(0, squared / n - mean * mean)),
    saturation: sat / n, monochromeFraction: mono / n,
    lineDensity: edges / ((width - 2) * (height - 2))
  };
}
