// Core data types (context.md §5.4).

export type MediaImage = {
  position: number; // 1-based order in the gallery
  slot: string; // "MAIN", "PT01".."PT08", or ''
  id: string; // Amazon image id (path segment before size modifiers) for de-duplication
  url: string; // original-size URL (size modifiers stripped)
  thumbUrl: string; // small URL for the popup grid
  width?: number;
  height?: number;
  ext: string; // "jpg" | "png" | "webp" | ...
};

export type MediaVideo = {
  id: string;
  title?: string;
  url: string;
  kind: 'mp4' | 'hls';
  thumbUrl?: string;
  durationSec?: number;
  width?: number;
  height?: number;
};

export type VariationStatus = 'pending' | 'loading' | 'ready' | 'error';

export type Variation = {
  asin: string;
  isCurrent: boolean;
  dimLabels: string[]; // ["Color", "Size"]
  dimValues: string[]; // ["Black", "5.7\" x 8.3\""] (real quotes)
  displayName: string; // dimValues.join(" ")
  slug: string; // variationSlug(dimValues), de-duplicated across the listing
  images: MediaImage[];
  videos: MediaVideo[];
  status: VariationStatus;
  error?: string;
  errorCode?: 'captcha' | 'not-found' | 'timeout' | 'network' | 'no-media' | 'parse';
  sharedImages?: boolean; // true when the variation had no images of its own
  fromCache?: boolean;
};

export type Listing = {
  marketplace: string; // "com", "co.uk", "de", ...
  origin: string; // https://www.amazon.com
  currentAsin: string;
  parentAsin?: string;
  title: string;
  variations: Variation[]; // current first, then Amazon's order
  totalChildren: number; // number of child ASINs Amazon reported
  loadLimit: number; // how many children we fetch before asking the user ("load more")
  captcha: boolean;
  debug: ExtractDebug;
};

export type ExtractDebug = {
  url: string;
  imageSource: string; // which extractor produced the current gallery
  twisterSource: string;
  videoSource: string;
  scriptBytes: number;
  notes: string[];
};

export type Packaging = 'nested' | 'folders' | 'separate';

export type Settings = {
  imageTemplate: string;
  videoTemplate: string;
  zipTemplate: string;
  masterTemplate: string;
  packaging: Packaging;
  includeVideos: boolean;
  videosInEveryVariationZip: boolean;
  dedupeAcrossVariations: boolean;
  includeManifestCsv: boolean;
  useEmbeddedImageMap: boolean;
  hlsDownload: boolean;
  pageConcurrency: number; // sibling product-page fetches (1-3)
  mediaConcurrency: number; // media file fetches (1-8)
  saveAs: boolean;
  downloadFolder: string;
};

export const DEFAULT_SETTINGS: Settings = {
  imageTemplate: '{asin}_{variation}_{index}.{ext}',
  videoTemplate: '{asin}_{variation}_video-{index}.{ext}',
  zipTemplate: '{asin}_{variation}.zip',
  masterTemplate: '{asin}_all-variations.zip',
  packaging: 'nested',
  includeVideos: true,
  videosInEveryVariationZip: false,
  dedupeAcrossVariations: false,
  includeManifestCsv: true,
  useEmbeddedImageMap: true,
  hlsDownload: true,
  pageConcurrency: 2,
  mediaConcurrency: 6,
  saveAs: false,
  downloadFolder: 'Amazon-Media',
};
