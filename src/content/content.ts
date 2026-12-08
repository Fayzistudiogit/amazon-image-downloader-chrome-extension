// Runs on Amazon pages. Idle until the popup asks; then reads the page and fetches sibling
// variation pages (same origin, with the user's cookies), politely and with CAPTCHA detection.
// context.md §5.3, §6.4.

import { asinFromUrl, isAsin, marketplaceFromHost, productUrl } from '../extract/asin';
import { assignSlugs, buildListing } from '../extract/listing';
import { isCaptchaResponse, parsePage, scriptTextFromDocument, scriptTextFromHtml, type PageData } from '../extract/page';
import { CACHE_PREFIX, LISTING_PORT, type FromContent, type ToContent } from '../shared/messages';
import type { Listing, MediaImage, MediaVideo, Variation } from '../shared/types';

const REQUEST_TIMEOUT_MS = 15_000;
const RETRIES = 2;
const LOAD_STEP = 40;

class CaptchaError extends Error {}
class NotFoundError extends Error {}

type CacheEntry = { images: MediaImage[]; videos: MediaVideo[]; dimValues?: string[]; ts: number };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = () => 250 + Math.random() * 350;

class Engine {
  listing: Listing;
  private concurrency: number;
  private running = 0;
  private generation = 0;
  private lastStart = 0;
  private postTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(listing: Listing, concurrency: number) {
    this.listing = listing;
    this.concurrency = Math.min(3, Math.max(1, concurrency || 2));
  }

  setConcurrency(n: number) {
    this.concurrency = Math.min(3, Math.max(1, n || 2));
  }

  private cacheKey(asin: string) {
    return `${CACHE_PREFIX}${this.listing.marketplace}:${asin}`;
  }

  /** Variations we are allowed to fetch now (first `loadLimit`, in listing order). */
  private wanted(): Variation[] {
    return this.listing.variations.slice(0, this.listing.loadLimit).filter((v) => v.status === 'pending');
  }

  start() {
    if (this.listing.captcha) return;
    const gen = this.generation;
    while (this.running < this.concurrency && this.wanted().length) {
      const v = this.wanted()[0];
      v.status = 'loading';
      this.running++;
      this.load(v, gen).finally(() => {
        this.running--;
        if (gen === this.generation) this.start();
        this.schedulePost();
      });
    }
    this.schedulePost();
  }

  stop() {
    this.generation++;
  }

  private async load(v: Variation, gen: number) {
    try {
      const cached = await this.readCache(v.asin);
      if (cached) {
        this.apply(v, cached.images, cached.videos, cached.dimValues);
        v.fromCache = true;
        return;
      }
      // Human-paced: random gap between request starts.
      const wait = Math.max(0, this.lastStart + jitter() - Date.now());
      this.lastStart = Date.now() + wait;
      if (wait) await sleep(wait);
      if (gen !== this.generation || this.listing.captcha) {
        if (v.status === 'loading') v.status = 'pending';
        return;
      }
      const page = await fetchProductPage(this.listing.origin, v.asin);
      if (gen !== this.generation) return;
      const child = page.twister.children.find((c) => c.asin === v.asin);
      this.apply(v, page.images, page.videos, child?.dimValues);
      if (v.status === 'ready' && !v.sharedImages) {
        this.writeCache(v.asin, { images: v.images, videos: v.videos, dimValues: v.dimValues, ts: Date.now() });
      }
    } catch (e) {
      if (e instanceof CaptchaError) {
        this.listing.captcha = true;
        this.stop();
        for (const x of this.listing.variations) {
          if (x.status === 'pending' || x.status === 'loading') {
            x.status = 'error';
            x.errorCode = 'captcha';
            x.error = 'Amazon asked for a CAPTCHA.';
          }
        }
        return;
      }
      v.status = 'error';
      if (e instanceof NotFoundError) {
        v.errorCode = 'not-found';
        v.error = 'This variation is unavailable (404).';
      } else if ((e as Error)?.name === 'AbortError' || (e as Error)?.name === 'TimeoutError') {
        v.errorCode = 'timeout';
        v.error = 'Timed out loading this variation.';
      } else {
        v.errorCode = 'network';
        v.error = `Couldn't load this variation (${(e as Error)?.message || 'network error'}).`;
      }
    }
  }

  private apply(v: Variation, images: MediaImage[], videos: MediaVideo[], dimValues?: string[]) {
    if (dimValues && dimValues.length && dimValues.length >= v.dimValues.length && dimValues.join(' ') !== v.displayName) {
      v.dimValues = dimValues;
      v.displayName = dimValues.join(' ');
      assignSlugs(this.listing.variations);
    }
    v.videos = videos;
    if (images.length) {
      v.images = images;
      v.sharedImages = false;
      v.status = 'ready';
      v.error = undefined;
      v.errorCode = undefined;
      return;
    }
    // No gallery of its own: fall back to the current variation's images and flag it (context.md §11).
    const cur = this.listing.variations.find((x) => x.isCurrent && x.images.length);
    if (cur && cur !== v) {
      v.images = cur.images;
      v.sharedImages = true;
      v.status = 'ready';
    } else {
      v.status = 'error';
      v.errorCode = 'no-media';
      v.error = 'No images found for this variation.';
    }
  }

  private async readCache(asin: string): Promise<CacheEntry | null> {
    try {
      const key = this.cacheKey(asin);
      const got = await chrome.storage.session.get(key);
      const e = got[key] as CacheEntry | undefined;
      return e && Date.now() - e.ts < 6 * 3600_000 ? e : null;
    } catch {
      return null; // session storage not exposed to content scripts: just refetch
    }
  }

  private writeCache(asin: string, entry: CacheEntry) {
    try {
      chrome.storage.session.set({ [this.cacheKey(asin)]: entry }).catch(() => {});
    } catch {
      /* ignore */
    }
  }

  retry(asins?: string[]) {
    this.generation++;
    this.listing.captcha = false;
    const set = asins ? new Set(asins) : null;
    for (const v of this.listing.variations) {
      if (v.status === 'error' && (!set || set.has(v.asin))) {
        v.status = 'pending';
        v.error = undefined;
        v.errorCode = undefined;
        // Make sure retried variations are inside the load window.
        const idx = this.listing.variations.indexOf(v);
        if (idx >= this.listing.loadLimit) this.listing.loadLimit = idx + 1;
      }
    }
    this.start();
  }

  loadMore() {
    this.listing.loadLimit += LOAD_STEP;
    this.start();
  }

  setCurrent(asin: string) {
    if (this.listing.currentAsin === asin) return;
    this.listing.currentAsin = asin;
    for (const v of this.listing.variations) v.isCurrent = v.asin === asin;
    const vs = this.listing.variations;
    const i = vs.findIndex((v) => v.asin === asin);
    if (i > 0) vs.unshift(...vs.splice(i, 1));
  }

  schedulePost() {
    if (this.postTimer) return;
    this.postTimer = setTimeout(() => {
      this.postTimer = null;
      broadcast({ type: 'listing', listing: this.listing });
    }, 120);
  }
}

// ---------- page fetching ----------

async function fetchProductPage(origin: string, asin: string): Promise<PageData> {
  const url = productUrl(origin, asin);
  let lastErr: unknown;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (attempt) await sleep(1000 * 2 ** (attempt - 1) + Math.random() * 400);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(url, { credentials: 'include', signal: ctrl.signal, cache: 'no-store' });
      if (res.status === 404 || res.status === 410) throw new NotFoundError();
      const html = await res.text();
      if (isCaptchaResponse(res.url, html)) throw new CaptchaError();
      if (res.status === 503 && /captcha/i.test(html)) throw new CaptchaError();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const doc = new DOMParser().parseFromString(html, 'text/html'); // inert: nothing runs or loads
      return parsePage(scriptTextFromHtml(html), doc, res.url || url);
    } catch (e) {
      lastErr = e;
      if (e instanceof CaptchaError || e instanceof NotFoundError) throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

// ---------- wiring ----------

let engine: Engine | null = null;
const ports = new Set<chrome.runtime.Port>();

function broadcast(msg: FromContent) {
  for (const p of ports) {
    try {
      p.postMessage(msg);
    } catch {
      ports.delete(p);
    }
  }
}

async function buildEngine(useEmbeddedImageMap: boolean, concurrency: number): Promise<Engine | FromContent> {
  const url = location.href;
  const marketplace = marketplaceFromHost(location.hostname);
  if (!marketplace) return { type: 'notProduct', url };
  const viewAsin =
    asinFromUrl(url) ||
    (isAsin(document.querySelector<HTMLInputElement>('#ASIN')?.value) ? document.querySelector<HTMLInputElement>('#ASIN')!.value : null);
  if (!viewAsin) return { type: 'notProduct', url };

  let page = parsePage(scriptTextFromDocument(document), document, url);
  const knowsView = page.asin === viewAsin || page.twister.children.some((c) => c.asin === viewAsin);
  if (!knowsView) {
    // The address bar moved to an ASIN the page's original HTML doesn't describe: read it fresh.
    try {
      page = await fetchProductPage(location.origin, viewAsin);
    } catch (e) {
      if (e instanceof CaptchaError) return { type: 'fatal', error: 'captcha' };
    }
  }
  const listing = buildListing(page, {
    url,
    origin: location.origin,
    marketplace,
    viewAsin,
    useEmbeddedImageMap,
    loadLimit: LOAD_STEP,
  });
  if (!page.twister.children.length && !page.images.length) {
    return {
      type: 'fatal',
      error: "Couldn't read this page. Amazon may have changed its layout.",
      debug: listing.debug,
    };
  }
  return new Engine(listing, concurrency);
}

async function handle(msg: ToContent, port: chrome.runtime.Port) {
  switch (msg.type) {
    case 'getListing': {
      const viewAsin = asinFromUrl(location.href);
      if (engine && viewAsin && engine.listing.variations.some((v) => v.asin === viewAsin)) {
        engine.setCurrent(viewAsin);
      } else {
        engine?.stop();
        engine = null;
        const built = await buildEngine(msg.settings.useEmbeddedImageMap, msg.settings.pageConcurrency);
        if (!(built instanceof Engine)) {
          port.postMessage(built);
          return;
        }
        engine = built;
      }
      engine.setConcurrency(msg.settings.pageConcurrency);
      port.postMessage({ type: 'listing', listing: engine.listing } satisfies FromContent);
      engine.start();
      return;
    }
    case 'retry':
      engine?.retry(msg.asins);
      return;
    case 'loadMore':
      engine?.loadMore();
      return;
    case 'reload':
      engine?.stop();
      engine = null;
      return;
  }
}

// The popup injects this file every time it opens. Run once per page, but do take over from a copy
// left behind by a previous version of the extension (its chrome.runtime is dead after an update).
type Guarded = typeof globalThis & { __vmdAlive?: () => boolean };
const g = globalThis as Guarded;
const alreadyRunning = (() => {
  try {
    return !!g.__vmdAlive?.();
  } catch {
    return false;
  }
})();
if (!alreadyRunning) {
  g.__vmdAlive = () => {
    try {
      return !!chrome.runtime?.id;
    } catch {
      return false;
    }
  };
  register();
}

function register() {
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== LISTING_PORT) return;
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  port.onMessage.addListener((msg: ToContent) => {
    handle(msg, port).catch((e) => {
      try {
        port.postMessage({ type: 'fatal', error: String((e as Error)?.message || e) } satisfies FromContent);
      } catch {
        /* popup closed */
      }
    });
  });
});
}
