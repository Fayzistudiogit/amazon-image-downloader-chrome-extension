// Parse one product page (live document or fetched HTML) into the pieces the listing needs.

import type { MediaImage, MediaVideo } from '../shared/types';
import { asinFromUrl, isAsin } from './asin';
import { decodeParseJsonLiterals } from './json';
import { extractGallery, normaliseImages, readColorImages, type ColorImageMaps } from './images';
import { extractTwister, type TwisterResult } from './twister';
import { extractVideos } from './videos';

export type PageData = {
  asin: string | null; // the variation this page's gallery belongs to
  title: string;
  twister: TwisterResult;
  images: MediaImage[];
  imageSource: string;
  videos: MediaVideo[];
  videoSource: string;
  colorMaps: ColorImageMaps;
  scriptBytes: number;
};

/** All inline <script> bodies of an HTML string, joined. Includes decoded parseJSON('…') payloads. */
export function scriptTextFromHtml(html: string): string {
  const parts: string[] = [];
  const re = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) if (m[1].trim()) parts.push(m[1]);
  return withDecodedLiterals(parts.join('\n;\n'));
}

export function scriptTextFromDocument(doc: Document): string {
  const parts: string[] = [];
  doc.querySelectorAll('script:not([src])').forEach((s) => {
    const t = s.textContent;
    if (t && t.trim()) parts.push(t);
  });
  return withDecodedLiterals(parts.join('\n;\n'));
}

function withDecodedLiterals(text: string): string {
  const decoded = decodeParseJsonLiterals(text);
  return decoded ? `${text}\n;\n${decoded}` : text;
}

export function titleFrom(doc: Document | null, scriptText: string): string {
  const t = doc?.querySelector('#productTitle')?.textContent?.trim();
  if (t) return t.replace(/\s+/g, ' ');
  const m = scriptText.match(/["']title["']\s*:\s*"([^"]{5,300})"/);
  return m ? m[1] : '';
}

export function parsePage(scriptText: string, doc: Document | null, url: string): PageData {
  const twister = extractTwister(scriptText, doc);
  const gallery = extractGallery(scriptText, doc);
  const videos = extractVideos(scriptText);
  const inputAsin = doc?.querySelector<HTMLInputElement>('#ASIN, input[name="ASIN"]')?.value;
  const asin = twister.currentAsin || asinFromUrl(url) || (isAsin(inputAsin) ? inputAsin : null);
  return {
    asin,
    title: titleFrom(doc, scriptText),
    twister,
    images: gallery.images,
    imageSource: gallery.source,
    videos: videos.videos,
    videoSource: videos.source,
    colorMaps: readColorImages(scriptText),
    scriptBytes: scriptText.length,
  };
}

/** Amazon's robot check. Never solve or bypass it: stop and ask the user (context.md §6.4). */
export function isCaptchaResponse(responseUrl: string, html: string): boolean {
  if (/\/errors\/validateCaptcha/i.test(responseUrl)) return true;
  return (
    /action=["'][^"']*validateCaptcha/i.test(html) ||
    /<form[^>]+action=["'][^"']*\/errors\/validateCaptcha/i.test(html) ||
    /api-services-support@amazon\.com/i.test(html)
  );
}

/** Images for a variation from an embedded name->gallery map, if one matches exactly. */
export function imagesFromMaps(maps: ColorImageMaps, asin: string, displayName: string): MediaImage[] | null {
  let entries = maps.byName[displayName];
  if (!entries) {
    const name = Object.keys(maps.nameToAsin).find((k) => maps.nameToAsin[k] === asin);
    if (name) entries = maps.byName[name];
  }
  if (!entries) return null;
  const images = normaliseImages(entries);
  return images.length ? images : null;
}
