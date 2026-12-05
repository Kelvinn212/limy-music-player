import { buildProxiedImageUrl, nativeGetStreamServerPort } from '../services/nativeBridge';

type RGB = [number, number, number];
export type AmbientPalette = [RGB, RGB, RGB, RGB];

const DEFAULT_PALETTE: AmbientPalette = [
  [0.24, 0.25, 0.34], [0.18, 0.21, 0.3], [0.3, 0.22, 0.31], [0.15, 0.19, 0.27],
];

const cache = new Map<string, AmbientPalette>();
let source = DEFAULT_PALETTE;
let target = DEFAULT_PALETTE;
let started = -Infinity;
let latestRequest = 0;

export function copyAmbientPalette(): AmbientPalette {
  return target.map(rgb => [...rgb]) as AmbientPalette;
}

// A new canvas and an interrupted transition both start at the displayed color.
export function sampleAmbientPalette(now: number, out: AmbientPalette) {
  const t = Math.max(0, Math.min(1, (now - started) / 1000));
  const progress = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
  for (let i = 0; i < 4; i++) {
    for (let channel = 0; channel < 3; channel++) {
      out[i][channel] = source[i][channel] + (target[i][channel] - source[i][channel]) * progress;
    }
  }
}

function showPalette(next: AmbientPalette) {
  if (next === target) return;
  const now = performance.now();
  const current = copyAmbientPalette();
  sampleAmbientPalette(now, current);
  source = current;
  target = next;
  started = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? -Infinity : now;
  next.slice(0, 2).forEach((rgb, i) => {
    document.documentElement.style.setProperty(i ? '--ambient-secondary-rgb' : '--ambient-rgb',
      rgb.map(v => Math.round(v * 255)).join(', '));
  });
}

function extractPalette(data: Uint8ClampedArray): AmbientPalette {
  const buckets = new Map<number, { sum: RGB; count: number }>();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const bucket = buckets.get(key) ?? { sum: [0, 0, 0] as RGB, count: 0 };
    bucket.sum[0] += r;
    bucket.sum[1] += g;
    bucket.sum[2] += b;
    bucket.count++;
    buckets.set(key, bucket);
  }
  if (!buckets.size) return DEFAULT_PALETTE;
  const colors = [...buckets.values()].map(({ sum, count }) => {
    const rgb = sum.map(v => v / (255 * count)) as RGB;
    const max = Math.max(...rgb);
    const chroma = max - Math.min(...rgb);
    return { rgb, chroma, weight: Math.sqrt(count) * (0.12 + chroma) * (0.4 + 0.6 * max) };
  });
  const vivid = colors.filter(c => c.chroma > 0.11);
  const candidates = vivid.length ? vivid : colors;
  const selected: RGB[] = [];
  while (selected.length < 4 && candidates.length) {
    let best = 0, bestScore = -1;
    candidates.forEach(({ rgb: [r, g, b], weight }, i) => {
      const distance = selected.length ? Math.min(...selected.map(([a, c, e]) => Math.hypot(r - a, g - c, b - e))) : 1;
      const score = weight * distance;
      if (score > bestScore) { best = i; bestScore = score; }
    });
    selected.push(candidates.splice(best, 1)[0].rgb);
  }
  const shades = [1, 0.78, 1.18, 0.63];
  return shades.map((shade, i) => {
    const rgb = selected[i % selected.length];
    const gray = rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11;
    const light = Math.max(0.18, gray);
    return rgb.map(channel => Math.max(0.035, Math.min(0.96,
      (light + (channel - gray) * 1.15) * (i < selected.length ? 1 : shade)))) as RGB;
  }) as AmbientPalette;
}

export async function extractAmbientColorsFromArtwork(
  artworkUrl?: string,
  meta?: { title?: string; artist?: string; videoId?: string },
): Promise<AmbientPalette> {
  const request = ++latestRequest;
  const key = artworkUrl || meta?.videoId || [meta?.artist, meta?.title].join('::');
  let palette = cache.get(key);
  if (!palette && (artworkUrl || meta?.videoId || meta?.title)) {
    try {
      await nativeGetStreamServerPort();
      if (request !== latestRequest) return target;
      const url = buildProxiedImageUrl({ url: artworkUrl, ...meta });
      if (url) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.referrerPolicy = 'no-referrer';
        img.src = url;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, 32, 32);
          palette = extractPalette(ctx.getImageData(0, 0, 32, 32).data);
          cache.set(key, palette);
        }
      }
    } catch {
      // A missing or cross-origin image still gets the default atmosphere.
    }
  }
  const result = palette ?? DEFAULT_PALETTE;
  if (request === latestRequest) showPalette(result);
  return result;
}
