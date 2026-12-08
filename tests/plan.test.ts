import { describe, expect, it } from 'vitest';
import { buildPlan, classifyVideos, planToCsv } from '../src/plan/plan';
import { makeVariation, assignSlugs } from '../src/extract/listing';
import { DEFAULT_SETTINGS, type Listing, type MediaImage, type MediaVideo, type Settings } from '../src/shared/types';

const img = (id: string, i: number): MediaImage => ({
  position: i + 1, slot: i === 0 ? 'MAIN' : `PT0${i}`, id, url: `https://m.media-amazon.com/images/I/${id}.jpg`,
  thumbUrl: '', ext: 'jpg',
});
const video = (n: number): MediaVideo => ({ id: `v${n}`, url: `https://m.media-amazon.com/v${n}.mp4`, kind: 'mp4' });

function listing(opts: { videos?: MediaVideo[]; extraVideoOn?: string } = {}): Listing {
  const combos: [string, string[]][] = [
    ['B0DHGF9KV5', ['Black', '5.7" x 8.3"']],
    ['B0DHGG5633', ['Black', '8.5" x 11"']],
    ['B0DHGG7NN1', ['Tiffani Blue', '5.7" x 8.3"']],
  ];
  const variations = combos.map(([asin, dims], k) => {
    const v = makeVariation(asin, ['Color', 'Size'], dims, k === 0);
    v.images = Array.from({ length: 9 }, (_, i) => img(`${asin}-${i}`, i));
    v.videos = [...(opts.videos ?? [])];
    if (opts.extraVideoOn === asin) v.videos.push(video(99));
    v.status = 'ready';
    return v;
  });
  assignSlugs(variations);
  return {
    marketplace: 'com', origin: 'https://www.amazon.com', currentAsin: 'B0DHGF9KV5', parentAsin: 'B0PARENT00',
    title: 'Notebook', variations, totalChildren: 3, loadLimit: 40, captcha: false,
    debug: { url: '', imageSource: '', twisterSource: '', videoSource: '', scriptBytes: 0, notes: [] },
  };
}

const s = (o: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...o });
const now = new Date('2026-12-06T10:00:00Z');

describe('buildPlan', () => {
  it('Download All -> nested master ZIP of variation ZIPs (acceptance §13.3)', () => {
    const p = buildPlan({ listing: listing(), settings: s(), mode: 'all', now });
    expect(p.packaging).toBe('nested');
    expect(p.masterName).toBe('B0DHGF9KV5_all-variations.zip');
    expect(p.packages.map((x) => x.zipName)).toEqual([
      'B0DHGF9KV5_Black_5.7in-x-8.3in.zip',
      'B0DHGG5633_Black_8.5in-x-11in.zip',
      'B0DHGG7NN1_Tiffani-Blue_5.7in-x-8.3in.zip',
    ]);
    const first = p.packages[0].files.map((f) => f.path);
    expect(first).toHaveLength(9);
    expect(first[0]).toBe('B0DHGF9KV5_Black_5.7in-x-8.3in_01.jpg');
    expect(first[8]).toBe('B0DHGF9KV5_Black_5.7in-x-8.3in_09.jpg');
    expect(p.folder).toBe('Amazon-Media');
  });

  it('single card download -> one variation ZIP, no master', () => {
    const p = buildPlan({ listing: listing(), settings: s(), mode: 'single', asins: ['B0DHGG5633'], now });
    expect(p.masterName).toBeNull();
    expect(p.packaging).toBe('separate');
    expect(p.packages).toHaveLength(1);
    expect(p.packages[0].zipName).toBe('B0DHGG5633_Black_8.5in-x-11in.zip');
  });

  it('no-variation listing -> {ASIN}_default.zip', () => {
    const l = listing();
    l.variations = [l.variations[0]];
    l.variations[0].dimValues = [];
    assignSlugs(l.variations);
    const p = buildPlan({ listing: l, settings: s(), mode: 'all', now });
    expect(p.masterName).toBeNull();
    expect(p.packages[0].zipName).toBe('B0DHGF9KV5_default.zip');
    expect(p.packages[0].files[0].path).toBe('B0DHGF9KV5_default_01.jpg');
  });

  it('listing-level videos go once into the master videos/ folder', () => {
    const p = buildPlan({ listing: listing({ videos: [video(1)], extraVideoOn: 'B0DHGG5633' }), settings: s(), mode: 'all', now });
    expect(p.shared?.files.map((f) => f.path)).toEqual(['B0DHGF9KV5_video-01.mp4']);
    expect(p.packages[0].files.some((f) => f.kind === 'video')).toBe(false);
    expect(p.packages[1].files.filter((f) => f.kind === 'video').map((f) => f.path)).toEqual(['B0DHGG5633_Black_8.5in-x-11in_video-01.mp4']);
  });

  it('single variation download keeps its videos inside the ZIP', () => {
    const p = buildPlan({ listing: listing({ videos: [video(1)] }), settings: s(), mode: 'single', asins: ['B0DHGF9KV5'], now });
    expect(p.shared).toBeNull();
    expect(p.packages[0].files.filter((f) => f.kind === 'video')).toHaveLength(1);
  });

  it('respects includeVideos=false and selected mode', () => {
    const p = buildPlan({ listing: listing({ videos: [video(1)] }), settings: s({ includeVideos: false }), mode: 'selected', asins: ['B0DHGF9KV5', 'B0DHGG7NN1'], now });
    expect(p.shared).toBeNull();
    expect(p.packages.map((x) => x.asin)).toEqual(['B0DHGF9KV5', 'B0DHGG7NN1']);
    expect(p.masterName).toBe('B0DHGF9KV5_all-variations.zip');
  });

  it('dedupes across variations when asked', () => {
    const l = listing();
    l.variations[1].images = [...l.variations[0].images.slice(0, 3), img('unique', 3)];
    const p = buildPlan({ listing: l, settings: s({ dedupeAcrossVariations: true }), mode: 'all', now });
    expect(p.packages[1].files.map((f) => f.url)).toEqual(['https://m.media-amazon.com/images/I/unique.jpg']);
  });

  it('pads to 3 digits for 100+ images and supports custom templates', () => {
    const l = listing();
    l.variations[0].images = Array.from({ length: 105 }, (_, i) => img(`big${i}`, i));
    const p = buildPlan({ listing: l, settings: s({ imageTemplate: '{marketplace}-{asin}-{slot}-{index}.{ext}' }), mode: 'single', asins: ['B0DHGF9KV5'], now });
    expect(p.packages[0].files[0].path).toBe('com-B0DHGF9KV5-MAIN-001.jpg');
    expect(p.packages[0].files[104].path).toBe('com-B0DHGF9KV5-PT0104-105.jpg');
  });

  it('de-duplicates colliding names from a template without {index}', () => {
    const p = buildPlan({ listing: listing(), settings: s({ imageTemplate: '{asin}.{ext}' }), mode: 'single', asins: ['B0DHGF9KV5'], now });
    expect(p.packages[0].files.slice(0, 3).map((f) => f.path)).toEqual(['B0DHGF9KV5.jpg', 'B0DHGF9KV5_2.jpg', 'B0DHGF9KV5_3.jpg']);
  });

  it('skips variations that are not ready', () => {
    const l = listing();
    l.variations[2].status = 'error';
    const p = buildPlan({ listing: l, settings: s(), mode: 'all', now });
    expect(p.packages).toHaveLength(2);
  });

  it('videos mode zips all videos; video mode saves files directly', () => {
    const l = listing({ videos: [video(1), video(2)] });
    const all = buildPlan({ listing: l, settings: s(), mode: 'videos', now });
    expect(all.packages[0].zipName).toBe('B0DHGF9KV5_videos.zip');
    expect(all.packages[0].files.map((f) => f.path)).toEqual(['B0DHGF9KV5_video-01.mp4', 'B0DHGF9KV5_video-02.mp4']);
    const one = buildPlan({ listing: l, settings: s(), mode: 'video', videoUrls: [video(2).url], now });
    expect(one.packages[0].zipName).toBeNull();
    expect(one.packages[0].files).toHaveLength(1);
  });
});

describe('classifyVideos', () => {
  it('splits common and per-variation videos', () => {
    const l = listing({ videos: [video(1)], extraVideoOn: 'B0DHGG7NN1' });
    const { common, perVariation } = classifyVideos(l.variations);
    expect(common.map((v) => v.id)).toEqual(['v1']);
    expect(perVariation.get('B0DHGG7NN1')!.map((v) => v.id)).toEqual(['v99']);
    expect(perVariation.get('B0DHGF9KV5')).toEqual([]);
  });
});

describe('planToCsv', () => {
  it('writes the §13.3 columns with real quotes escaped for CSV', () => {
    const l = listing();
    const csv = planToCsv(buildPlan({ listing: l, settings: s(), mode: 'all', now }), l);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('marketplace,parent_asin,asin,is_current,variation,position,slot,file_name,url,width,height,type');
    expect(lines).toHaveLength(1 + 27);
    expect(lines[1]).toBe(
      'com,B0PARENT00,B0DHGF9KV5,yes,"Black 5.7"" x 8.3""",1,MAIN,B0DHGF9KV5_Black_5.7in-x-8.3in_01.jpg,https://m.media-amazon.com/images/I/B0DHGF9KV5-0.jpg,,,image',
    );
  });
});
