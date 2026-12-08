// Video extraction (context.md §6.5). VERIFY everything here against live listings.

import type { MediaVideo } from '../shared/types';
import { extractAllJsonAfterKey } from './json';

type RawVideo = {
  url?: string;
  videoUrl?: string;
  slateUrl?: string;
  thumbUrl?: string;
  thumb?: string;
  title?: string;
  durationSeconds?: number | string;
  durationTimestamp?: string;
  videoWidth?: number | string;
  videoHeight?: number | string;
  mediaObjectId?: string;
  isVideo?: boolean;
};

export function videoKind(url: string): MediaVideo['kind'] | null {
  const path = url.split('?')[0].toLowerCase();
  if (path.endsWith('.m3u8')) return 'hls';
  if (path.endsWith('.mp4')) return 'mp4';
  return null;
}

function parseDuration(v: RawVideo): number | undefined {
  const n = Number(v.durationSeconds);
  if (Number.isFinite(n) && n > 0) return n;
  if (typeof v.durationTimestamp === 'string') {
    const parts = v.durationTimestamp.split(':').map(Number);
    if (parts.every(Number.isFinite)) return parts.reduce((acc, p) => acc * 60 + p, 0);
  }
  return undefined;
}

function shortHash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

export type VideoResult = { videos: MediaVideo[]; source: string };

export function extractVideos(scriptText: string): VideoResult {
  const out: MediaVideo[] = [];
  const seen = new Set<string>();
  const add = (v: MediaVideo) => {
    if (seen.has(v.url)) return;
    seen.add(v.url);
    out.push(v);
  };

  for (const arr of extractAllJsonAfterKey<RawVideo[]>(scriptText, 'videos')) {
    if (!Array.isArray(arr)) continue;
    for (const raw of arr) {
      if (!raw || typeof raw !== 'object') continue;
      const url = [raw.url, raw.videoUrl].find((u) => typeof u === 'string' && videoKind(u));
      if (!url || !/^https:\/\//.test(url)) continue;
      add({
        id: raw.mediaObjectId || shortHash(url),
        title: typeof raw.title === 'string' ? raw.title.trim() : undefined,
        url,
        kind: videoKind(url)!,
        thumbUrl: raw.slateUrl || raw.thumbUrl || raw.thumb || undefined,
        durationSec: parseDuration(raw),
        width: num(raw.videoWidth),
        height: num(raw.videoHeight),
      });
    }
  }
  if (out.length) return { videos: out, source: 'videos[]' };

  // Fallback: bare media URLs in script text (often JSON-escaped as https:\/\/…).
  const re = /https:(?:\\?\/){2}[a-z0-9.-]*media-amazon\.com(?:\\?\/[^"'\s<>\\]+)+?\.(?:mp4|m3u8)/gi;
  for (const m of scriptText.match(re) ?? []) {
    const url = m.replace(/\\\//g, '/');
    add({ id: shortHash(url), url, kind: videoKind(url)! });
  }
  // A listing often carries both an HLS playlist and MP4 renditions of the same clip: keep MP4s if any.
  if (out.some((v) => v.kind === 'mp4')) {
    return { videos: out.filter((v) => v.kind === 'mp4'), source: 'url-scan' };
  }
  return { videos: out, source: out.length ? 'url-scan' : 'none' };
}
