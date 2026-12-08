// Turns a Listing + selection + Settings into the exact files and ZIPs to produce (context.md §7).
// Pure and fully unit-tested: the offscreen job runner just executes a Plan.

import type { Listing, MediaVideo, Packaging, Settings, Variation } from '../shared/types';
import { capSegment, dedupeName, padIndex, renderFileName, sanitizeFolder, todayIso, type TemplateCtx } from '../naming/naming';

export type PlanFile = {
  path: string; // name inside its package (or inside the master ZIP for shared files)
  url: string;
  kind: 'image' | 'video';
  videoKind?: MediaVideo['kind'];
  asin: string;
  variation: string; // display name
  position: number;
  slot: string;
  width?: number;
  height?: number;
};

export type PlanPackage = {
  asin: string;
  variation: string;
  zipName: string | null; // null = save the files as-is (no ZIP)
  folderName: string;
  files: PlanFile[];
};

export type Plan = {
  id: string;
  title: string;
  currentAsin: string;
  packaging: Packaging;
  masterName: string | null; // set for nested/folders with more than one package
  packages: PlanPackage[];
  shared: PlanPackage | null; // listing-level videos (master `videos/` folder or its own ZIP)
  includeManifestCsv: boolean;
  manifestCsv?: string; // filled by the caller with planToCsv() when includeManifestCsv is on
  folder: string;
  saveAs: boolean;
  mediaConcurrency: number;
  hlsDownload: boolean;
};

export type PlanMode = 'all' | 'selected' | 'single' | 'videos' | 'video';

export type PlanRequest = {
  listing: Listing;
  settings: Settings;
  mode: PlanMode;
  asins?: string[]; // for 'selected' / 'single'
  videoUrls?: string[]; // for 'video' (one or more individual videos, saved without a ZIP)
  now?: Date;
};

const IMAGE = 'image' as const;
const VIDEO = 'video' as const;

function baseCtx(listing: Listing, now: Date): TemplateCtx {
  return {
    parent_asin: listing.parentAsin ?? '',
    marketplace: listing.marketplace,
    date: todayIso(now),
  };
}

/** Videos keyed by URL, split into "on every variation" (listing-level) and per-variation extras. */
export function classifyVideos(variations: Variation[]): { common: MediaVideo[]; perVariation: Map<string, MediaVideo[]> } {
  const perVariation = new Map<string, MediaVideo[]>();
  const counts = new Map<string, { v: MediaVideo; n: number }>();
  for (const vr of variations) {
    const uniq = new Map(vr.videos.map((v) => [v.url, v]));
    perVariation.set(vr.asin, [...uniq.values()]);
    for (const v of uniq.values()) {
      const c = counts.get(v.url);
      if (c) c.n++;
      else counts.set(v.url, { v, n: 1 });
    }
  }
  const common = [...counts.values()].filter((c) => c.n === variations.length && variations.length > 0).map((c) => c.v);
  const commonUrls = new Set(common.map((v) => v.url));
  for (const [asin, vids] of perVariation) perVariation.set(asin, vids.filter((v) => !commonUrls.has(v.url)));
  return { common, perVariation };
}

// Every video is planned as .mp4. The runner renames an HLS download to .ts when its segments
// turn out to be MPEG-TS rather than fragmented MP4.
function videoExt(_v: MediaVideo): string {
  return 'mp4';
}

export function buildPlan(req: PlanRequest): Plan {
  const { listing, settings } = req;
  const now = req.now ?? new Date();
  const ctx0 = baseCtx(listing, now);
  const ready = listing.variations.filter((v) => v.status === 'ready');

  let chosen: Variation[];
  if (req.mode === 'all') chosen = ready;
  else if (req.mode === 'selected' || req.mode === 'single') {
    const set = new Set(req.asins ?? []);
    chosen = ready.filter((v) => set.has(v.asin));
  } else chosen = [];

  const id = `${listing.currentAsin}-${now.getTime()}`;
  const plan: Plan = {
    id,
    title: listing.title,
    currentAsin: listing.currentAsin,
    packaging: settings.packaging,
    masterName: null,
    packages: [],
    shared: null,
    includeManifestCsv: settings.includeManifestCsv,
    folder: sanitizeFolder(settings.downloadFolder),
    saveAs: settings.saveAs,
    mediaConcurrency: Math.min(8, Math.max(1, settings.mediaConcurrency | 0 || 6)),
    hlsDownload: settings.hlsDownload,
  };

  // ---------- video-only modes ----------
  if (req.mode === 'videos' || req.mode === 'video') {
    const { common, perVariation } = classifyVideos(ready.length ? ready : listing.variations);
    const wanted = req.videoUrls ? new Set(req.videoUrls) : null;
    const files: PlanFile[] = [];
    const used = new Set<string>();
    const all: { v: MediaVideo; owner: Variation | null }[] = [
      ...common.map((v) => ({ v, owner: null })),
      ...[...perVariation].flatMap(([asin, vids]) =>
        vids.map((v) => ({ v, owner: listing.variations.find((x) => x.asin === asin) ?? null })),
      ),
    ].filter(({ v }) => !wanted || wanted.has(v.url));
    all.forEach(({ v, owner }, i) => {
      const name = renderFileName(settings.videoTemplate, {
        ...ctx0,
        asin: owner?.asin ?? listing.currentAsin,
        variation: owner?.slug ?? '',
        index: padIndex(i + 1, all.length),
        slot: 'VIDEO',
        ext: videoExt(v),
        count: all.length,
      });
      files.push({
        path: dedupeName(name, used),
        url: v.url,
        kind: VIDEO,
        videoKind: v.kind,
        asin: owner?.asin ?? listing.currentAsin,
        variation: owner?.displayName ?? '',
        position: i + 1,
        slot: 'VIDEO',
        width: v.width,
        height: v.height,
      });
    });
    const zip = req.mode === 'videos' && files.length > 1;
    plan.packaging = 'separate';
    plan.includeManifestCsv = false;
    plan.packages = [
      {
        asin: listing.currentAsin,
        variation: '',
        zipName: zip ? capSegment(`${listing.currentAsin}_videos.zip`) : null,
        folderName: `${listing.currentAsin}_videos`,
        files,
      },
    ];
    return plan;
  }

  // ---------- image (+ video) modes ----------
  const single = chosen.length === 1;
  if (single) plan.packaging = 'separate';

  const { common, perVariation } = settings.includeVideos
    ? classifyVideos(chosen)
    : { common: [] as MediaVideo[], perVariation: new Map<string, MediaVideo[]>() };
  // Shared videos go inside each variation ZIP when the user asks, or when there is no master ZIP to hold them once.
  const videosInsideEach = settings.videosInEveryVariationZip || single;

  const seenImageIds = new Set<string>();
  const usedZipNames = new Set<string>();

  for (const vr of chosen) {
    const ctxV: TemplateCtx = { ...ctx0, asin: vr.asin, variation: vr.slug };
    let images = vr.images;
    if (settings.dedupeAcrossVariations) {
      images = images.filter((im) => !seenImageIds.has(im.id));
      images.forEach((im) => seenImageIds.add(im.id));
    }
    const vids = [...(videosInsideEach ? common : []), ...(perVariation.get(vr.asin) ?? [])];
    const used = new Set<string>();
    const files: PlanFile[] = images.map((im, i) => ({
      path: dedupeName(
        renderFileName(settings.imageTemplate, {
          ...ctxV,
          index: padIndex(i + 1, images.length),
          slot: im.slot,
          ext: im.ext,
          count: images.length,
        }),
        used,
      ),
      url: im.url,
      kind: IMAGE,
      asin: vr.asin,
      variation: vr.displayName,
      position: i + 1,
      slot: im.slot,
      width: im.width,
      height: im.height,
    }));
    vids.forEach((v, i) => {
      files.push({
        path: dedupeName(
          renderFileName(settings.videoTemplate, {
            ...ctxV,
            index: padIndex(i + 1, vids.length),
            slot: 'VIDEO',
            ext: videoExt(v),
            count: vids.length,
          }),
          used,
        ),
        url: v.url,
        kind: VIDEO,
        videoKind: v.kind,
        asin: vr.asin,
        variation: vr.displayName,
        position: i + 1,
        slot: 'VIDEO',
        width: v.width,
        height: v.height,
      });
    });
    if (!files.length) continue;
    const zipName = dedupeName(renderFileName(settings.zipTemplate, { ...ctxV, count: files.length }), usedZipNames);
    plan.packages.push({
      asin: vr.asin,
      variation: vr.displayName,
      zipName: /\.zip$/i.test(zipName) ? zipName : `${zipName}.zip`,
      folderName: zipName.replace(/\.zip$/i, ''),
      files,
    });
  }

  if (!videosInsideEach && common.length) {
    const used = new Set<string>();
    const files = common.map((v, i) => ({
      path: dedupeName(
        renderFileName(settings.videoTemplate, {
          ...ctx0,
          asin: listing.currentAsin,
          variation: '',
          index: padIndex(i + 1, common.length),
          slot: 'VIDEO',
          ext: videoExt(v),
          count: common.length,
        }),
        used,
      ),
      url: v.url,
      kind: VIDEO,
      videoKind: v.kind,
      asin: listing.currentAsin,
      variation: '',
      position: i + 1,
      slot: 'VIDEO',
      width: v.width,
      height: v.height,
    }));
    plan.shared = {
      asin: listing.currentAsin,
      variation: '',
      zipName: capSegment(`${listing.currentAsin}_videos.zip`),
      folderName: 'videos',
      files,
    };
  }

  if (plan.packaging !== 'separate' && (plan.packages.length > 1 || plan.shared)) {
    const m = renderFileName(settings.masterTemplate, { ...ctx0, asin: listing.currentAsin, variation: '', count: plan.packages.length });
    plan.masterName = /\.zip$/i.test(m) ? m : `${m}.zip`;
  } else if (plan.packaging !== 'separate') {
    plan.packaging = 'separate'; // one variation, nothing to wrap
  }
  return plan;
}

// ---------- CSV (Export button and manifest.csv) ----------

export const CSV_HEADER = [
  'marketplace', 'parent_asin', 'asin', 'is_current', 'variation', 'position', 'slot',
  'file_name', 'url', 'width', 'height', 'type',
];

function csvCell(v: unknown): string {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\r\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s;
}

export function planToCsv(plan: Plan, listing: Listing): string {
  const rows: string[][] = [CSV_HEADER];
  const push = (f: PlanFile) =>
    rows.push(
      [
        listing.marketplace,
        listing.parentAsin ?? '',
        f.asin,
        f.asin === listing.currentAsin ? 'yes' : 'no',
        f.variation,
        f.position,
        f.slot,
        f.path,
        f.url,
        f.width ?? '',
        f.height ?? '',
        f.kind,
      ].map(csvCell),
    );
  for (const p of plan.packages) p.files.forEach(push);
  plan.shared?.files.forEach(push);
  return rows.map((r) => r.join(',')).join('\r\n') + '\r\n';
}
