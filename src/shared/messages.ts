// Message shapes between popup, content script, service worker and offscreen document.

import type { Listing } from './types';
import type { Plan } from '../plan/plan';

// ---------- popup <-> content script (long-lived port named "listing") ----------
export const LISTING_PORT = 'listing';

export type ToContent =
  | { type: 'getListing'; settings: { useEmbeddedImageMap: boolean; pageConcurrency: number } }
  | { type: 'retry'; asins?: string[] } // retry errored variations (all if no list)
  | { type: 'loadMore' }
  | { type: 'reload' }; // discard and rebuild from the page

export type FromContent =
  | { type: 'listing'; listing: Listing }
  | { type: 'notProduct'; url: string }
  | { type: 'fatal'; error: string; debug?: unknown };

// ---------- popup -> service worker ----------
export type ToWorker =
  | { type: 'startJob'; plan: Plan }
  | { type: 'cancelJob' }
  | { type: 'clearJob' }
  | { type: 'downloadText'; filename: string; text: string; mime: string; saveAs: boolean }
  | { type: 'downloadUrl'; url: string; filename: string; saveAs: boolean };

// ---------- worker <-> offscreen ----------
export type ToOffscreen =
  | { target: 'offscreen'; type: 'runJob'; plan: Plan }
  | { target: 'offscreen'; type: 'cancel' }
  | { target: 'offscreen'; type: 'revoke'; url: string }
  | { target: 'offscreen'; type: 'ping' };

export type FromOffscreen =
  | { target: 'worker'; type: 'progress'; state: JobState }
  | { target: 'worker'; type: 'output'; jobId: string; url: string; filename: string }
  | { target: 'worker'; type: 'finished'; state: JobState };

// ---------- job state (mirrored to chrome.storage.session so a reopened popup re-attaches) ----------
export type JobPhase = 'starting' | 'fetching' | 'zipping' | 'saving' | 'done' | 'cancelled' | 'error';

export type JobFailure = { asin: string; file: string; url: string; error: string };

export type JobState = {
  id: string;
  title: string;
  phase: JobPhase;
  done: number; // files fetched (ok or failed)
  total: number;
  bytes: number;
  perVariation: Record<string, { done: number; total: number; failed: number }>;
  failures: JobFailure[];
  outputs: string[]; // file names handed to chrome.downloads
  notice?: string; // e.g. "switched to separate ZIPs to save memory"
  error?: string;
  retryAsins: string[]; // variations with failures (for "Retry failed")
  startedAt: number;
  finishedAt?: number;
};

export const JOB_KEY = 'job';
export const PENDING_DL_KEY = 'pendingDownloads';
export const SETTINGS_KEY = 'settings';
export const CACHE_PREFIX = 'media:';
