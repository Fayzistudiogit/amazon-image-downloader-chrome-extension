// Minimal HLS downloader: picks the best rendition and concatenates its segments.
// fMP4 segments (init + fragments) concatenate into a playable .mp4; MPEG-TS segments into a .ts.
// No remuxing and no decryption: encrypted streams are reported as failures. (Beta; context.md §4 v1.1.)

export type HlsResult = { data: Uint8Array; ext: 'mp4' | 'ts'; warning?: string };

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

function resolve(base: string, ref: string): string {
  return new URL(ref, base).toString();
}

function attr(line: string, name: string): string | null {
  const m = new RegExp(`${name}=("([^"]*)"|[^,]*)`).exec(line);
  return m ? (m[2] ?? m[1]) : null;
}

export type MediaPlaylist = {
  init: { url: string; range?: [number, number] } | null;
  segments: { url: string; range?: [number, number] }[];
  encrypted: boolean;
};

export type MasterVariant = { url: string; bandwidth: number; height: number; audioGroup: string | null };

export function parseMaster(text: string, base: string): { variants: MasterVariant[]; audioGroups: Set<string> } {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const variants: MasterVariant[] = [];
  const audioGroups = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-MEDIA:') && /TYPE=AUDIO/.test(l) && attr(l, 'URI')) {
      const g = attr(l, 'GROUP-ID');
      if (g) audioGroups.add(g);
    }
    if (l.startsWith('#EXT-X-STREAM-INF:')) {
      const next = lines.slice(i + 1).find((x) => x && !x.startsWith('#'));
      if (!next) continue;
      const res = attr(l, 'RESOLUTION');
      variants.push({
        url: resolve(base, next),
        bandwidth: Number(attr(l, 'BANDWIDTH')) || 0,
        height: res ? Number(res.split('x')[1]) || 0 : 0,
        audioGroup: attr(l, 'AUDIO'),
      });
    }
  }
  return { variants, audioGroups };
}

function parseRange(v: string, lastEnd: number): [number, number] {
  const [len, off] = v.split('@');
  const start = off !== undefined ? Number(off) : lastEnd;
  return [start, start + Number(len) - 1];
}

export function parseMedia(text: string, base: string): MediaPlaylist {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const out: MediaPlaylist = { init: null, segments: [], encrypted: false };
  let pendingRange: [number, number] | undefined;
  let lastEnd = 0;
  for (const l of lines) {
    if (!l) continue;
    if (l.startsWith('#EXT-X-KEY:')) {
      const method = attr(l, 'METHOD');
      if (method && method !== 'NONE') out.encrypted = true;
    } else if (l.startsWith('#EXT-X-MAP:')) {
      const uri = attr(l, 'URI');
      const br = attr(l, 'BYTERANGE');
      if (uri) out.init = { url: resolve(base, uri), range: br ? parseRange(br, 0) : undefined };
    } else if (l.startsWith('#EXT-X-BYTERANGE:')) {
      pendingRange = parseRange(l.slice('#EXT-X-BYTERANGE:'.length), lastEnd);
      lastEnd = pendingRange[1] + 1;
    } else if (!l.startsWith('#')) {
      out.segments.push({ url: resolve(base, l), range: pendingRange });
      pendingRange = undefined;
    }
  }
  return out;
}

async function getText(fetcher: Fetcher, url: string, signal: AbortSignal): Promise<string> {
  const r = await fetcher(url, { signal });
  if (!r.ok) throw new Error(`playlist HTTP ${r.status}`);
  return r.text();
}

async function getBytes(fetcher: Fetcher, url: string, signal: AbortSignal, range?: [number, number]): Promise<Uint8Array> {
  const headers: Record<string, string> = range ? { Range: `bytes=${range[0]}-${range[1]}` } : {};
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetcher(url, { signal, headers });
      if (!r.ok) throw new Error(`segment HTTP ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) {
      if (signal.aborted || attempt >= 2) throw e;
      await new Promise((res) => setTimeout(res, 600 * (attempt + 1)));
    }
  }
}

const isMp4Path = (u: string) => /\.(mp4|m4s|m4v|cmfv|fmp4)(\?|$)/i.test(u);

export async function downloadHls(url: string, signal: AbortSignal, fetcher: Fetcher = fetch, concurrency = 4): Promise<HlsResult> {
  let text = await getText(fetcher, url, signal);
  let base = url;
  let warning: string | undefined;
  if (/#EXT-X-STREAM-INF/.test(text)) {
    const { variants, audioGroups } = parseMaster(text, url);
    if (!variants.length) throw new Error('empty HLS master playlist');
    variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
    const best = variants[0];
    if (best.audioGroup && audioGroups.has(best.audioGroup)) {
      warning = 'audio is a separate HLS track and was not merged; the video may be silent';
    }
    base = best.url;
    text = await getText(fetcher, base, signal);
  }
  const pl = parseMedia(text, base);
  if (pl.encrypted) throw new Error('encrypted HLS stream (not supported)');
  if (!pl.segments.length) throw new Error('no HLS segments');

  // Single-file playlists (byte ranges into one MP4): just download that file once.
  const uris = new Set([...pl.segments.map((s) => s.url), ...(pl.init ? [pl.init.url] : [])]);
  if (uris.size === 1) {
    const only = [...uris][0];
    return { data: await getBytes(fetcher, only, signal), ext: isMp4Path(only) ? 'mp4' : 'ts', warning };
  }

  const parts: Uint8Array[] = new Array(pl.segments.length);
  let next = 0;
  const worker = async () => {
    while (next < pl.segments.length) {
      const i = next++;
      parts[i] = await getBytes(fetcher, pl.segments[i].url, signal, pl.segments[i].range);
    }
  };
  const initBytes = pl.init ? await getBytes(fetcher, pl.init.url, signal, pl.init.range) : null;
  await Promise.all(Array.from({ length: Math.min(concurrency, pl.segments.length) }, worker));

  const all = initBytes ? [initBytes, ...parts] : parts;
  const size = all.reduce((n, p) => n + p.length, 0);
  const data = new Uint8Array(size);
  let off = 0;
  for (const p of all) {
    data.set(p, off);
    off += p.length;
  }
  const fmp4 = !!pl.init || isMp4Path(pl.segments[0].url);
  return { data, ext: fmp4 ? 'mp4' : 'ts', warning };
}
