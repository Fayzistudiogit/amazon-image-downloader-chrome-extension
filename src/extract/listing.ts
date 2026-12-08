// Build the initial Listing skeleton from the open page (context.md §6.3, §6.4).

import type { Listing, Variation } from '../shared/types';
import { uniqueSlugs, variationSlug } from '../naming/naming';
import { imagesFromMaps, type PageData } from './page';

export const DEFAULT_LOAD_LIMIT = 40;

export function makeVariation(asin: string, dimLabels: string[], dimValues: string[], isCurrent: boolean): Variation {
  return {
    asin,
    isCurrent,
    dimLabels,
    dimValues,
    displayName: dimValues.join(' '),
    slug: variationSlug(dimValues),
    images: [],
    videos: [],
    status: 'pending',
  };
}

/** Re-apply unique slugs after the variation list changes (§7.4). */
export function assignSlugs(variations: Variation[]): void {
  const slugs = uniqueSlugs(variations.map((v) => variationSlug(v.dimValues)));
  variations.forEach((v, i) => (v.slug = slugs[i]));
}

export type BuildOptions = {
  url: string;
  origin: string;
  marketplace: string;
  /** ASIN the user is looking at (from the address bar). May differ from page.asin after in-page switching. */
  viewAsin: string | null;
  useEmbeddedImageMap: boolean;
  loadLimit?: number;
};

export function buildListing(page: PageData, opts: BuildOptions): Listing {
  const pageAsin = page.asin ?? opts.viewAsin ?? '';
  const currentAsin = opts.viewAsin ?? pageAsin;
  const { twister } = page;
  const notes: string[] = [];

  let variations: Variation[];
  if (twister.children.length) {
    variations = twister.children.map((c) => makeVariation(c.asin, twister.dimLabels, c.dimValues, c.asin === currentAsin));
    if (!variations.some((v) => v.asin === currentAsin) && currentAsin) {
      notes.push('current ASIN missing from twister data');
      variations.unshift(makeVariation(currentAsin, twister.dimLabels, [], true));
    }
  } else {
    variations = [makeVariation(currentAsin, [], [], true)]; // R6: no variations -> one called "default"
  }

  // Current first, then Amazon's order.
  variations.sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));
  assignSlugs(variations);

  // The page's own gallery belongs to pageAsin (the variation Amazon rendered the HTML for).
  const own = variations.find((v) => v.asin === pageAsin);
  if (own) {
    own.images = page.images;
    own.videos = page.videos;
    own.status = page.images.length ? 'ready' : 'error';
    if (!page.images.length) {
      own.error = "Couldn't find images on this page.";
      own.errorCode = 'no-media';
    }
  }

  // Embedded name->gallery maps can fill other variations without fetching their pages.
  if (opts.useEmbeddedImageMap) {
    for (const v of variations) {
      if (v.status === 'ready' || !v.displayName) continue;
      const imgs = imagesFromMaps(page.colorMaps, v.asin, v.displayName);
      if (imgs) {
        v.images = imgs;
        v.videos = page.videos; // listing-level videos; refined if the page is fetched later
        v.status = 'ready';
      }
    }
  }

  return {
    marketplace: opts.marketplace,
    origin: opts.origin,
    currentAsin,
    parentAsin: twister.parentAsin ?? undefined,
    title: page.title,
    variations,
    totalChildren: variations.length,
    loadLimit: opts.loadLimit ?? DEFAULT_LOAD_LIMIT,
    captcha: false,
    debug: {
      url: opts.url,
      imageSource: page.imageSource,
      twisterSource: twister.source,
      videoSource: page.videoSource,
      scriptBytes: page.scriptBytes,
      notes,
    },
  };
}
