// Gallery image extraction and URL normalisation (context.md §6.2, §6.6).
// Every key name here is a VERIFY item: Amazon controls the markup.

import type { MediaImage } from '../shared/types';
import { extractAllJsonAfterKey, extractAllLooseObjects, extractStringAfterKey } from './json';

/** https://m.media-amazon.com/images/I/71abc._AC_SL1500_.jpg -> https://m.media-amazon.com/images/I/71abc.jpg */
export const toOriginalImageUrl = (u: string): string =>
  u.replace(/\._[A-Za-z0-9,_\-]+_(\.[a-z0-9]+)(\?.*)?$/i, '$1');

/** Small version for the popup grid (longest side 160 px). */
export function thumbFromOriginal(original: string): string {
  return original.replace(/(\.[a-z0-9]+)$/i, '._SL160_$1');
}

/** "…/images/I/71abc+XYZ._AC_SL1500_.jpg" -> "71abc+XYZ" (stable id for de-duplication). */
export function imageId(url: string): string {
  const last = url.split('?')[0].split('/').pop() || url;
  let id = last.split('.')[0];
  try {
    id = decodeURIComponent(id);
  } catch {
    /* keep raw */
  }
  return id;
}

export function extFromUrl(url: string): string {
  const m = url.split('?')[0].match(/\.([a-z0-9]{2,5})$/i);
  const ext = (m ? m[1] : 'jpg').toLowerCase();
  return ext === 'jpeg' ? 'jpg' : ext;
}

/** Only real product-image URLs (not sprites, pixels, play buttons). */
export function isProductImageUrl(url: unknown): url is string {
  return (
    typeof url === 'string' &&
    /^https:\/\/[^/]*(media-amazon\.com|ssl-images-amazon\.com)\/images\/I\//i.test(url) &&
    !/grey-pixel|transparent-pixel|play-button|PKplay|360_icon/i.test(url)
  );
}

export type RawImageEntry = {
  hiRes?: string | null;
  large?: string | null;
  thumb?: string | null;
  mainUrl?: string | null;
  thumbUrl?: string | null;
  variant?: string | null;
  main?: Record<string, [number, number]> | null;
  dimensions?: [number, number] | { width: number; height: number } | null;
};

/** Turn raw gallery entries into MediaImage[], in gallery order, de-duplicated by image id. */
export function normaliseImages(entries: RawImageEntry[]): MediaImage[] {
  const out: MediaImage[] = [];
  const seen = new Set<string>();
  for (const e of entries || []) {
    if (!e || typeof e !== 'object') continue;
    const src = [e.hiRes, e.large, e.mainUrl, e.thumb, e.thumbUrl].find(isProductImageUrl);
    if (!src) continue;
    const url = toOriginalImageUrl(src);
    const id = imageId(url);
    if (seen.has(id)) continue;
    seen.add(id);
    let width: number | undefined;
    let height: number | undefined;
    if (Array.isArray(e.dimensions)) [width, height] = e.dimensions;
    else if (e.dimensions && typeof e.dimensions === 'object') ({ width, height } = e.dimensions);
    out.push({
      position: out.length + 1,
      slot: typeof e.variant === 'string' ? e.variant : '',
      id,
      url,
      thumbUrl: thumbFromOriginal(url),
      width,
      height,
      ext: extFromUrl(url),
    });
  }
  return out;
}

export type ColorImageMaps = {
  /** The landing gallery from ImageBlockATF (`'colorImages': { 'initial': [...] }`). */
  landing: RawImageEntry[] | null;
  /** Galleries keyed by variation display value(s), when Amazon ships them (BTF / twister data). */
  byName: Record<string, RawImageEntry[]>;
  /** Variation display value -> ASIN, when present (`colorToAsin`). */
  nameToAsin: Record<string, string>;
};

/** Read every `colorImages` / `colorToAsin` block in the page's script text. */
export function readColorImages(scriptText: string): ColorImageMaps {
  const landingKey = extractStringAfterKey(scriptText, 'landingAsinColor') || 'initial';
  let landing: RawImageEntry[] | null = null;
  const byName: Record<string, RawImageEntry[]> = {};
  for (const obj of extractAllLooseObjects(scriptText, 'colorImages')) {
    const keys = Object.keys(obj).filter((k) => Array.isArray(obj[k]));
    for (const k of keys) {
      const arr = obj[k] as RawImageEntry[];
      if (k === 'initial' || k === landingKey) {
        if (!landing && arr.length) landing = arr;
      } else if (arr.length && !byName[k]) {
        byName[k] = arr;
      }
    }
    // Single-key block whose key is a variation name (landingAsinColor not found): treat as landing.
    if (!landing && keys.length === 1 && keys[0] === landingKey) landing = obj[keys[0]] as RawImageEntry[];
  }
  const nameToAsin: Record<string, string> = {};
  for (const obj of extractAllLooseObjects(scriptText, 'colorToAsin')) {
    for (const [k, v] of Object.entries(obj)) {
      const asin = (v as { asin?: string } | null)?.asin;
      if (k !== 'initial' && typeof asin === 'string') nameToAsin[k] = asin;
    }
  }
  return { landing, byName, nameToAsin };
}

/** Newer gallery shape: `imageGalleryData: [{ mainUrl, thumbUrl, dimensions }]`. VERIFY key names. */
export function readImageGalleryData(scriptText: string): RawImageEntry[] | null {
  for (const arr of extractAllJsonAfterKey<RawImageEntry[]>(scriptText, 'imageGalleryData')) {
    if (Array.isArray(arr) && arr.length) return arr;
  }
  return null;
}

/** DOM fallback: main image dynamic-image map + #altImages thumbnails. Loses slot labels. */
export function readGalleryFromDom(doc: Document | null): RawImageEntry[] {
  if (!doc) return [];
  const out: RawImageEntry[] = [];
  const main = doc.querySelector<HTMLImageElement>('#landingImage, #imgBlkFront, #main-image');
  if (main) {
    const hires = main.getAttribute('data-old-hires');
    if (isProductImageUrl(hires)) out.push({ hiRes: hires, variant: 'MAIN' });
    const dyn = main.getAttribute('data-a-dynamic-image');
    if (dyn) {
      try {
        const map = JSON.parse(dyn) as Record<string, [number, number]>;
        // Largest rendition first.
        const best = Object.entries(map).sort((a, b) => b[1][0] * b[1][1] - a[1][0] * a[1][1])[0];
        if (best && isProductImageUrl(best[0])) out.push({ large: best[0], variant: 'MAIN' });
      } catch {
        /* ignore */
      }
    }
    const src = main.getAttribute('src');
    if (isProductImageUrl(src)) out.push({ large: src, variant: 'MAIN' });
  }
  const thumbs = doc.querySelectorAll<HTMLElement>('#altImages li, #imageBlockThumbs li, #imageBlock_feature_div li');
  thumbs.forEach((li) => {
    if (/video|360/i.test(li.className)) return;
    const img = li.querySelector('img');
    const src = img?.getAttribute('src') || img?.getAttribute('data-src');
    if (isProductImageUrl(src)) out.push({ large: src });
  });
  return out;
}

export type GalleryResult = { images: MediaImage[]; source: string };

/** Gallery for the page's landing variation, trying extractors in the order of §6.2. */
export function extractGallery(scriptText: string, doc: Document | null): GalleryResult {
  const maps = readColorImages(scriptText);
  if (maps.landing) {
    const images = normaliseImages(maps.landing);
    if (images.length) return { images, source: 'colorImages.initial' };
  }
  const gallery = readImageGalleryData(scriptText);
  if (gallery) {
    const images = normaliseImages(gallery);
    if (images.length) return { images, source: 'imageGalleryData' };
  }
  const dom = normaliseImages(readGalleryFromDom(doc));
  if (dom.length) return { images: dom, source: 'dom' };
  return { images: [], source: 'none' };
}
