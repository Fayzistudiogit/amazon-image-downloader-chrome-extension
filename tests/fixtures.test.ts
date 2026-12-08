// Fixture tests (context.md §13.2). The bundled fixtures are SYNTHETIC: see tests/fixtures/README.md.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildListing } from '../src/extract/listing';
import { isCaptchaResponse, parsePage, scriptTextFromHtml } from '../src/extract/page';

const dir = join(__dirname, 'fixtures');

function load(name: string, url: string, viewAsin?: string) {
  const html = readFileSync(join(dir, name), 'utf8');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const page = parsePage(scriptTextFromHtml(html), doc, url);
  const u = new URL(url);
  const listing = buildListing(page, {
    url,
    origin: u.origin,
    marketplace: u.hostname.replace(/^.*?amazon\./, ''),
    viewAsin: viewAsin ?? null,
    useEmbeddedImageMap: true,
  });
  return { page, listing, html };
}

describe('fixture: no variations', () => {
  const { listing } = load('no-variations.html', 'https://www.amazon.com/dp/B0NOVAR001', 'B0NOVAR001');
  it('creates one "default" variation that is ready', () => {
    expect(listing.variations).toHaveLength(1);
    const v = listing.variations[0];
    expect(v).toMatchObject({ asin: 'B0NOVAR001', slug: 'default', isCurrent: true, status: 'ready' });
    expect(v.images).toHaveLength(7);
    expect(v.images[0]).toMatchObject({ slot: 'MAIN', url: 'https://m.media-amazon.com/images/I/NV00abc.jpg', ext: 'jpg' });
    expect(listing.title).toBe('Stainless Steel Water Bottle, 32 oz');
    expect(listing.debug.imageSource).toBe('colorImages.initial');
  });
});

describe('fixture: two dimensions (competitor screenshot shape)', () => {
  const { listing, page } = load('two-dimensions.html', 'https://www.amazon.com/Notebook/dp/B0DHGF9KV5?th=1', 'B0DHGF9KV5');
  it('finds 8 variations, current first, in Amazon value order', () => {
    expect(listing.variations).toHaveLength(8);
    expect(listing.variations[0]).toMatchObject({ asin: 'B0DHGF9KV5', isCurrent: true, status: 'ready' });
    expect(listing.variations.map((v) => v.displayName).slice(0, 4)).toEqual([
      'Black 5.7" x 8.3"', 'Black 8.5" x 11"', 'Tiffani Blue 5.7" x 8.3"', 'Tiffani Blue 8.5" x 11"',
    ]);
    expect(listing.parentAsin).toBe('B0DHGPARNT');
    expect(listing.variations[0].dimLabels).toEqual(['Color', 'Size']);
  });
  it('shows real quotes and never a backslash', () => {
    for (const v of listing.variations) {
      expect(v.displayName).not.toContain('\\');
      expect(v.slug).not.toContain('\\');
    }
    expect(listing.variations[0].slug).toBe('Black_5.7in-x-8.3in');
    expect(listing.variations[3].slug).toBe('Tiffani-Blue_8.5in-x-11in');
  });
  it('reads 9 hi-res images for the current variation and leaves siblings pending', () => {
    expect(listing.variations[0].images).toHaveLength(9);
    expect(listing.variations[0].images.every((i) => !/\._[A-Z]/.test(i.url))).toBe(true);
    expect(listing.variations.slice(1).every((v) => v.status === 'pending')).toBe(true);
  });
  it('reads the HLS video with its metadata', () => {
    expect(page.videos).toHaveLength(1);
    expect(page.videos[0]).toMatchObject({ kind: 'hls', durationSec: 42, width: 1920, height: 1080, title: 'Notebook overview' });
  });
});

describe('fixture: one dimension with embedded colour map', () => {
  const { listing } = load('one-dimension.html', 'https://www.amazon.com/dp/B0COLOR002', 'B0COLOR002');
  it('fills every variation from the embedded map without fetching', () => {
    expect(listing.variations.map((v) => v.asin)).toEqual(['B0COLOR002', 'B0COLOR001', 'B0COLOR003']);
    expect(listing.variations.every((v) => v.status === 'ready')).toBe(true);
    const black = listing.variations.find((v) => v.asin === 'B0COLOR001')!;
    expect(black.images[0].url).toBe('https://m.media-amazon.com/images/I/C000abc.jpg');
    const babys = listing.variations.find((v) => v.asin === 'B0COLOR002')!;
    expect(babys.displayName).toBe("Baby's Breath");
    expect(babys.images[0].url).toContain('C100abc');
    const rose = listing.variations.find((v) => v.asin === 'B0COLOR003')!;
    expect(rose.slug).toBe('Rose-Pink');
    expect(rose.images[0].url).toContain('C200abc');
  });
});

describe('fixture: large apparel family via asinVariationValues', () => {
  const { listing } = load('large-apparel.html', 'https://www.amazon.com/dp/B0APPAR014', 'B0APPAR014');
  it('finds all 60 children with names from variationValues', () => {
    expect(listing.variations).toHaveLength(60);
    expect(listing.debug.twisterSource).toBe('asinVariationValues');
    expect(listing.variations[0]).toMatchObject({ asin: 'B0APPAR014', displayName: 'Heather Grey M', isCurrent: true });
    expect(listing.variations[1].displayName).toBe('Black XS');
    expect(new Set(listing.variations.map((v) => v.slug)).size).toBe(60);
  });
});

describe('fixture: video found by URL scan', () => {
  const { page } = load('with-video.html', 'https://www.amazon.com/dp/B0VIDEO001', 'B0VIDEO001');
  it('unescapes the URL and prefers MP4', () => {
    expect(page.videos).toEqual([
      expect.objectContaining({ kind: 'mp4', url: 'https://m.media-amazon.com/images/S/vse-vms-transcoding-artifact-us-east-1-prod/zz9/kettle_720.mp4' }),
    ]);
  });
});

describe('fixtures: non-US marketplaces', () => {
  it('.co.uk imageGalleryData', () => {
    const { listing } = load('co-uk-gallery-data.html', 'https://www.amazon.co.uk/dp/B0UKMUG001', 'B0UKMUG001');
    expect(listing.marketplace).toBe('co.uk');
    expect(listing.debug.imageSource).toBe('imageGalleryData');
    expect(listing.variations[0].images.map((i) => [i.url, i.width, i.height])).toEqual([
      ['https://m.media-amazon.com/images/I/UK01xyz.jpg', 1200, 1200],
      ['https://m.media-amazon.com/images/I/UK02xyz.jpg', 1200, 900],
    ]);
  });
  it('.de DOM fallback skips video thumbnails and de-duplicates', () => {
    const { listing } = load('de-dom-only.html', 'https://www.amazon.de/dp/B0DEWAAGE1', 'B0DEWAAGE1');
    expect(listing.debug.imageSource).toBe('dom');
    expect(listing.title).toBe('Küchenwaage Digital');
    expect(listing.variations[0].images.map((i) => i.id)).toEqual(['DE01qwe', 'DE02qwe', 'DE03qwe']);
    expect(listing.variations[0].images[0].slot).toBe('MAIN');
  });
});

describe('captcha detection', () => {
  it('detects the robot-check page and not normal pages', () => {
    const html = readFileSync(join(dir, 'captcha.html'), 'utf8');
    expect(isCaptchaResponse('https://www.amazon.com/dp/B0X', html)).toBe(true);
    expect(isCaptchaResponse('https://www.amazon.com/errors/validateCaptcha?x', '')).toBe(true);
    expect(isCaptchaResponse('https://www.amazon.com/dp/B0X', readFileSync(join(dir, 'two-dimensions.html'), 'utf8'))).toBe(false);
  });
});

// Drop real saved pages in tests/fixtures as real-<anything>.html and they are checked here too.
const real = readdirSync(dir).filter((f) => f.startsWith('real-') && f.endsWith('.html'));
describe.skipIf(!real.length)('real saved pages', () => {
  it.each(real.length ? real : ['none'])('%s yields a current variation with images', (f) => {
    const { listing } = load(f, 'https://www.amazon.com/dp/B000000000');
    const cur = listing.variations.find((v) => v.isCurrent) ?? listing.variations[0];
    expect(cur.images.length).toBeGreaterThan(0);
    for (const v of listing.variations) expect(v.displayName).not.toContain('\\');
  });
});
