// @vitest-environment node
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { runPlan } from '../src/offscreen/runner';
import { parseMaster, parseMedia, downloadHls } from '../src/offscreen/hls';
import { buildPlan, planToCsv } from '../src/plan/plan';
import { assignSlugs, makeVariation } from '../src/extract/listing';
import { DEFAULT_SETTINGS, type Listing, type Settings } from '../src/shared/types';

function listing(n = 3, imgs = 3, videos: { url: string; kind: 'mp4' | 'hls' }[] = []): Listing {
  const variations = Array.from({ length: n }, (_, k) => {
    const v = makeVariation(`B0TEST000${k}`, ['Color'], [`Color ${k}`], k === 0);
    v.images = Array.from({ length: imgs }, (_, i) => ({
      position: i + 1, slot: i ? `PT0${i}` : 'MAIN', id: `${k}-${i}`, url: `https://m.media-amazon.com/images/I/${k}-${i}.jpg`, thumbUrl: '', ext: 'jpg',
    }));
    v.videos = videos.map((x, i) => ({ id: `v${i}`, ...x }));
    v.status = 'ready';
    return v;
  });
  assignSlugs(variations);
  return {
    marketplace: 'com', origin: 'https://www.amazon.com', currentAsin: 'B0TEST0000', title: 'T', variations,
    totalChildren: n, loadLimit: 40, captcha: false,
    debug: { url: '', imageSource: '', twisterSource: '', videoSource: '', scriptBytes: 0, notes: [] },
  };
}

function fakeFetch(fail: (url: string) => boolean = () => false, routes: Record<string, string | Uint8Array> = {}) {
  return async (url: string) => {
    if (fail(url)) return new Response('nope', { status: 404 });
    if (url in routes) return new Response(routes[url] as BodyInit);
    return new Response(new TextEncoder().encode(`bytes of ${url}`));
  };
}

async function run(plan: ReturnType<typeof buildPlan>, opts: { fail?: (u: string) => boolean; memoryLimit?: number; routes?: Record<string, string | Uint8Array> } = {}) {
  const outputs: { name: string; data: Uint8Array }[] = [];
  const state = await runPlan(plan, {
    fetch: fakeFetch(opts.fail, opts.routes),
    output: (name, data) => void outputs.push({ name, data }),
    progress: () => {},
    signal: new AbortController().signal,
    memoryLimit: opts.memoryLimit,
  });
  return { state, outputs };
}

const s = (o: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...o });

describe('runPlan', () => {
  it('nested: one master ZIP holding one ZIP per variation plus manifest.csv', async () => {
    const l = listing();
    const plan = buildPlan({ listing: l, settings: s(), mode: 'all' });
    plan.manifestCsv = planToCsv(plan, l);
    const { state, outputs } = await run(plan);
    expect(state.phase).toBe('done');
    expect(outputs.map((o) => o.name)).toEqual(['B0TEST0000_all-variations.zip']);
    const master = unzipSync(outputs[0].data);
    expect(Object.keys(master).sort()).toEqual([
      'B0TEST0000_Color-0.zip', 'B0TEST0001_Color-1.zip', 'B0TEST0002_Color-2.zip', 'manifest.csv',
    ]);
    const inner = unzipSync(master['B0TEST0001_Color-1.zip']);
    expect(Object.keys(inner)).toEqual(['B0TEST0001_Color-1_01.jpg', 'B0TEST0001_Color-1_02.jpg', 'B0TEST0001_Color-1_03.jpg']);
    expect(new TextDecoder().decode(inner['B0TEST0001_Color-1_01.jpg'])).toBe('bytes of https://m.media-amazon.com/images/I/1-0.jpg');
  });

  it('folders mode and listing-level videos/ folder', async () => {
    const l = listing(2, 2, [{ url: 'https://m.media-amazon.com/v.mp4', kind: 'mp4' }]);
    const plan = buildPlan({ listing: l, settings: s({ packaging: 'folders', includeManifestCsv: false }), mode: 'all' });
    const { outputs } = await run(plan);
    const master = unzipSync(outputs[0].data);
    expect(Object.keys(master).sort()).toEqual([
      'B0TEST0000_Color-0/B0TEST0000_Color-0_01.jpg', 'B0TEST0000_Color-0/B0TEST0000_Color-0_02.jpg',
      'B0TEST0001_Color-1/B0TEST0001_Color-1_01.jpg', 'B0TEST0001_Color-1/B0TEST0001_Color-1_02.jpg',
      'videos/B0TEST0000_video-01.mp4',
    ]);
  });

  it('separate mode emits one ZIP per variation', async () => {
    const plan = buildPlan({ listing: listing(), settings: s({ packaging: 'separate' }), mode: 'all' });
    const { outputs } = await run(plan);
    expect(outputs.map((o) => o.name)).toEqual(['B0TEST0000_Color-0.zip', 'B0TEST0001_Color-1.zip', 'B0TEST0002_Color-2.zip']);
  });

  it('records failures, continues, and lists variations to retry', async () => {
    const plan = buildPlan({ listing: listing(), settings: s(), mode: 'all' });
    const { state, outputs } = await run(plan, { fail: (u) => u.endsWith('/1-1.jpg') });
    expect(state.phase).toBe('done');
    expect(state.failures).toEqual([expect.objectContaining({ asin: 'B0TEST0001', file: 'B0TEST0001_Color-1_02.jpg' })]);
    expect(state.retryAsins).toEqual(['B0TEST0001']);
    expect(state.perVariation.B0TEST0001).toEqual({ done: 3, total: 3, failed: 1 });
    const inner = unzipSync(unzipSync(outputs[0].data)['B0TEST0001_Color-1.zip']);
    expect(Object.keys(inner)).toHaveLength(2);
  });

  it('falls back to separate ZIPs above the memory limit', async () => {
    const plan = buildPlan({ listing: listing(3, 3), settings: s(), mode: 'all' });
    const { state, outputs } = await run(plan, { memoryLimit: 200 });
    expect(state.notice).toMatch(/500 MB/);
    expect(outputs.map((o) => o.name)).toEqual(['B0TEST0000_Color-0.zip', 'B0TEST0001_Color-1.zip', 'B0TEST0002_Color-2.zip']);
  });

  it('switches to separate ZIPs above 40 variations', async () => {
    const plan = buildPlan({ listing: listing(41, 1), settings: s(), mode: 'all' });
    const { state, outputs } = await run(plan);
    expect(outputs).toHaveLength(41);
    expect(state.notice).toMatch(/40 variations/);
  });

  it('cancels', async () => {
    const plan = buildPlan({ listing: listing(), settings: s(), mode: 'all' });
    const ctrl = new AbortController();
    ctrl.abort();
    const state = await runPlan(plan, { fetch: fakeFetch(), output: () => {}, progress: () => {}, signal: ctrl.signal });
    expect(state.phase).toBe('cancelled');
  });

  it('downloads an fMP4 HLS stream and a TS stream (renamed .ts)', async () => {
    const base = 'https://m.media-amazon.com/v/';
    const routes: Record<string, string> = {
      [`${base}master.m3u8`]: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\nhigh.m3u8\n',
      [`${base}high.m3u8`]: '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\nseg1.m4s\n#EXTINF:4,\nseg2.m4s\n#EXT-X-ENDLIST\n',
      [`${base}init.mp4`]: 'I', [`${base}seg1.m4s`]: 'A', [`${base}seg2.m4s`]: 'B',
      [`${base}ts.m3u8`]: '#EXTM3U\n#EXTINF:4,\na.ts\n#EXTINF:4,\nb.ts\n',
      [`${base}a.ts`]: 'x', [`${base}b.ts`]: 'y',
    };
    const fmp4 = await downloadHls(`${base}master.m3u8`, new AbortController().signal, fakeFetch(() => false, routes));
    expect([new TextDecoder().decode(fmp4.data), fmp4.ext]).toEqual(['IAB', 'mp4']);

    const l = listing(1, 1, [{ url: `${base}ts.m3u8`, kind: 'hls' }]);
    const plan = buildPlan({ listing: l, settings: s(), mode: 'video', videoUrls: [`${base}ts.m3u8`] });
    const { outputs } = await run(plan, { routes });
    expect(outputs.map((o) => [o.name, new TextDecoder().decode(o.data)])).toEqual([['B0TEST0000_video-01.ts', 'xy']]);
  });

  it('parses HLS playlists: byte ranges, encryption, audio groups', () => {
    const m = parseMedia('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXT-X-BYTERANGE:100@0\nv.mp4\n#EXT-X-BYTERANGE:50\nv.mp4\n', 'https://x/a/p.m3u8');
    expect(m.encrypted).toBe(true);
    expect(m.segments).toEqual([{ url: 'https://x/a/v.mp4', range: [0, 99] }, { url: 'https://x/a/v.mp4', range: [100, 149] }]);
    const master = parseMaster('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",URI="a.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="aud"\nv.m3u8', 'https://x/m.m3u8');
    expect(master.audioGroups.has('aud')).toBe(true);
    expect(master.variants[0]).toMatchObject({ url: 'https://x/v.m3u8', audioGroup: 'aud' });
  });
});
