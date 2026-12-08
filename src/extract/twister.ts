// Variation discovery from Amazon's "twister" data (context.md §6.3). All keys are VERIFY items.

import { isAsin } from './asin';
import { extractAllJsonAfterKey, extractStringAfterKey } from './json';

export type TwisterChild = { asin: string; dimValues: string[] };

export type TwisterResult = {
  currentAsin: string | null;
  parentAsin: string | null;
  dimLabels: string[];
  children: TwisterChild[]; // Amazon's order (sorted by dimension value order when known)
  source: 'dimensionValuesDisplayData' | 'asinVariationValues' | 'dom' | 'none';
};

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function firstObject<T>(src: string, key: string, ok: (v: unknown) => boolean): T | null {
  for (const v of extractAllJsonAfterKey(src, key)) if (ok(v)) return v as T;
  return null;
}

export function extractTwister(scriptText: string, doc: Document | null = null): TwisterResult {
  const currentAsin = extractStringAfterKey(scriptText, 'currentAsin');
  const parentAsin = extractStringAfterKey(scriptText, 'parentAsin');

  const variationValues =
    firstObject<Record<string, string[]>>(
      scriptText,
      'variationValues',
      (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(isStringArray),
    ) ?? {};
  // "dimensions" is a generic key name; only accept the array whose entries are variationValues keys.
  const vvKeys = Object.keys(variationValues);
  const dimensions =
    firstObject<string[]>(
      scriptText,
      'dimensions',
      (v) => isStringArray(v) && v.length > 0 && (!vvKeys.length || v.every((d) => vvKeys.includes(d))),
    ) ?? [];
  const displayLabelsMap =
    firstObject<Record<string, string>>(
      scriptText,
      'variationDisplayLabels',
      (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    ) ?? {};
  let dimLabels = firstObject<string[]>(scriptText, 'dimensionsDisplay', isStringArray) ?? [];
  if (!dimLabels.length && dimensions.length) dimLabels = dimensions.map((d) => displayLabelsMap[d] ?? d);

  let children: TwisterChild[] = [];
  let source: TwisterResult['source'] = 'none';

  const display = firstObject<Record<string, string[]>>(
    scriptText,
    'dimensionValuesDisplayData',
    (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(isStringArray),
  );
  if (display && Object.keys(display).length) {
    children = Object.entries(display)
      .filter(([asin]) => isAsin(asin))
      .map(([asin, dimValues]) => ({ asin, dimValues }));
    source = 'dimensionValuesDisplayData';
  } else {
    // { "B0…": { "color_name": "0", "size_name": "2" } } -> indexes into variationValues.
    const avv = firstObject<Record<string, Record<string, string>>>(
      scriptText,
      'asinVariationValues',
      (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    );
    if (avv && dimensions.length) {
      children = Object.entries(avv)
        .filter(([asin]) => isAsin(asin))
        .map(([asin, idx]) => ({
          asin,
          dimValues: dimensions.map((d) => {
            const raw = idx?.[d];
            const n = Number(raw);
            return Number.isInteger(n) && variationValues[d]?.[n] !== undefined ? variationValues[d][n] : String(raw ?? '');
          }),
        }));
      if (children.length) source = 'asinVariationValues';
    }
  }

  if (!children.length && doc) {
    children = readTwisterFromDom(doc);
    if (children.length) source = 'dom';
  }

  // Sort by the position of each value in Amazon's own value lists (matches the page's swatch order).
  if (dimensions.length && Object.keys(variationValues).length && source !== 'dom') {
    const rank = (c: TwisterChild) =>
      c.dimValues.map((v, k) => {
        const list = variationValues[dimensions[k]] ?? [];
        const i = list.indexOf(v);
        return i < 0 ? 1e6 : i;
      });
    const original = new Map(children.map((c, i) => [c.asin, i]));
    children.sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      for (let k = 0; k < Math.max(ra.length, rb.length); k++) {
        const d = (ra[k] ?? 0) - (rb[k] ?? 0);
        if (d) return d;
      }
      return original.get(a.asin)! - original.get(b.asin)!;
    });
  }

  return { currentAsin: isAsin(currentAsin) ? currentAsin : null, parentAsin: isAsin(parentAsin) ? parentAsin : null, dimLabels, children, source };
}

/** Last-resort: swatches in the twister markup. Gives one dimension value per ASIN. */
export function readTwisterFromDom(doc: Document): TwisterChild[] {
  const seen = new Set<string>();
  const out: TwisterChild[] = [];
  const nodes = doc.querySelectorAll<HTMLElement>(
    '#twister li[data-defaultasin], #twister_feature_div li[data-defaultasin], [id^="inline-twister"] li[data-asin], [id^="inline-twister"] [data-csa-c-item-id]',
  );
  nodes.forEach((el) => {
    const asin = (el.getAttribute('data-defaultasin') || el.getAttribute('data-asin') || el.getAttribute('data-csa-c-item-id') || '').trim();
    if (!isAsin(asin) || seen.has(asin)) return;
    seen.add(asin);
    const title = (el.getAttribute('title') || '').replace(/^click to select\s*/i, '');
    const name =
      title ||
      el.querySelector('img')?.getAttribute('alt') ||
      el.querySelector('.swatch-title-text-display, .a-size-base')?.textContent ||
      el.textContent ||
      '';
    const value = name.replace(/\s+/g, ' ').trim();
    out.push({ asin, dimValues: value ? [value] : [] });
  });
  return out;
}
