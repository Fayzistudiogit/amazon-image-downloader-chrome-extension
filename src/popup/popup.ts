// Popup UI (context.md §9). Holds no job state of its own: jobs live in the service worker +
// offscreen document and are mirrored to chrome.storage.session, so closing the popup is safe (R8).

import { asinFromUrl, isAmazonUrl } from '../extract/asin';
import { buildPlan, classifyVideos, planToCsv, type Plan, type PlanMode } from '../plan/plan';
import { padIndex, renderFileName, sanitizeFolder, variationSlug } from '../naming/naming';
import {
  JOB_KEY, LISTING_PORT, type FromContent, type JobState, type ToContent, type ToWorker,
} from '../shared/messages';
import { loadSettings, saveSettings } from '../shared/storage';
import { DEFAULT_SETTINGS, type Listing, type MediaVideo, type Settings, type Variation } from '../shared/types';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const ICON = {
  tag: '<svg class="tag" viewBox="0 0 24 24"><path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.3"/></svg>',
  dl: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14"/></svg>',
  csv: '<svg viewBox="0 0 24 24" class="ico"><path d="M5 3h10l4 4v14H5zM14 3v5h5M8 13l2.5 3L8 19M12 19h4"/></svg>',
  page: '<svg viewBox="0 0 24 24" class="big"><path d="M4 5h16v14H4zM4 9h16M8 13h5M8 16h8"/></svg>',
  warn: '<svg viewBox="0 0 24 24" class="big"><path d="M12 3 2 20h20zM12 10v4M12 17h.01"/></svg>',
  plug: '<svg viewBox="0 0 24 24" class="big"><path d="M8 3v5M16 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/></svg>',
};

let settings: Settings = { ...DEFAULT_SETTINGS };
let listing: Listing | null = null;
let job: JobState | null = null;
let port: chrome.runtime.Port | null = null;
let tabId: number | null = null;
let activeTab: 'images' | 'videos' = 'images';
const selected = new Set<string>();
const cardSig = new Map<string, string>();

// ---------------------------------------------------------------- helpers

function send<T = { ok: boolean; error?: string }>(msg: ToWorker): Promise<T> {
  return chrome.runtime.sendMessage(msg) as Promise<T>;
}

function toContent(msg: ToContent) {
  try {
    port?.postMessage(msg);
  } catch {
    /* disconnected */
  }
}

const ready = () => listing?.variations.filter((v) => v.status === 'ready') ?? [];
const jobRunning = () => !!job && !['done', 'cancelled', 'error'].includes(job.phase);

function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

function fmtDuration(s?: number) {
  if (!s) return '';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.round(s % 60)).padStart(2, '0')}`;
}

function showState(html: string | null) {
  const el = $('#state');
  if (html === null) {
    el.hidden = true;
    $('#content').hidden = false;
    return;
  }
  el.innerHTML = html;
  el.hidden = false;
  $('#content').hidden = true;
}

// ---------------------------------------------------------------- views / rail

function setView(view: 'home' | 'settings') {
  document.querySelectorAll<HTMLElement>('.rail-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $('#view-home').hidden = view !== 'home';
  $('#view-settings').hidden = view !== 'settings';
  if (view === 'settings') renderPreview();
}

document.querySelectorAll<HTMLButtonElement>('.rail-btn').forEach((b) =>
  b.addEventListener('click', () => {
    if (b.dataset.view === 'help') {
      chrome.tabs.create({ url: chrome.runtime.getURL('help.html') });
      return;
    }
    setView(b.dataset.view as 'home' | 'settings');
  }),
);

document.querySelectorAll<HTMLButtonElement>('.tab').forEach((t) =>
  t.addEventListener('click', () => {
    activeTab = t.dataset.tab as 'images' | 'videos';
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
    $('#panel-images').hidden = activeTab !== 'images';
    $('#panel-videos').hidden = activeTab !== 'videos';
    renderToolbar();
  }),
);

// ---------------------------------------------------------------- connecting to the page
//
// The page script (content.js) is injected on demand every time the popup opens. Injection is
// idempotent (content.js guards against running twice), so this works on tabs opened before the
// extension was installed or updated, on pages still loading, and after moving to another ASIN.

const AMAZON_ORIGINS = (chrome.runtime.getManifest().host_permissions ?? []).filter((o: string) => /amazon\./.test(o) && !/media-amazon|ssl-images/.test(o));
let connectSeq = 0;
let lastAsin: string | null = null;

async function getTargetTab(): Promise<chrome.tabs.Tab | undefined> {
  // `popup.html?tabId=N` lets automated tests open the popup as a page aimed at a given tab.
  const forced = Number(new URLSearchParams(location.search).get('tabId'));
  if (forced) return chrome.tabs.get(forced).catch(() => undefined);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function showAccessNeeded() {
  showState(
    `${ICON.plug}<h3>Allow access to Amazon</h3><p>Chrome is blocking this extension from reading Amazon pages. Allow it once and it works on every product page.</p><div class="actions"><button class="btn primary" id="grant">Allow on Amazon sites</button></div>`,
  );
  $('#grant').addEventListener('click', async () => {
    const ok = await chrome.permissions.request({ origins: [...AMAZON_ORIGINS, 'https://*.media-amazon.com/*', 'https://*.ssl-images-amazon.com/*'] }).catch(() => false);
    if (ok) connect();
  });
}

function resetListing() {
  listing = null;
  selected.clear();
  cardSig.clear();
  $('#cards').innerHTML = '';
}

async function connect(): Promise<void> {
  const seq = ++connectSeq;
  try {
    port?.disconnect();
  } catch {
    /* already gone */
  }
  port = null;

  const tab = await getTargetTab();
  if (seq !== connectSeq) return;
  tabId = tab?.id ?? null;

  // No URL means Chrome is withholding site access (or it isn't an Amazon tab at all).
  const hasAccess = await chrome.permissions.contains({ origins: AMAZON_ORIGINS.slice(0, 1) }).catch(() => true);
  if (!tab?.id || !isAmazonUrl(tab.url)) {
    if (tab?.id && !tab.url && !hasAccess) return showAccessNeeded();
    showState(`${ICON.page}<h3>Open an Amazon product page</h3><p>Go to any product page on a supported Amazon store, then click this button again.</p>`);
    return;
  }
  const asin = asinFromUrl(tab.url!);
  if (asin !== lastAsin) resetListing();
  lastAsin = asin;
  if (!listing) showState(`<div class="spinner" style="margin:0 auto"></div><p style="margin-top:12px">Reading this page…</p>`);

  // Inject (or confirm) the page script. Retry briefly while the page is still loading.
  let injectError = '';
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      injectError = '';
      break;
    } catch (e) {
      injectError = String((e as Error)?.message || e);
      if (/permission|cannot access/i.test(injectError) && !(await chrome.permissions.contains({ origins: AMAZON_ORIGINS.slice(0, 1) }).catch(() => true))) {
        return showAccessNeeded();
      }
      await new Promise((r) => setTimeout(r, 500));
      if (seq !== connectSeq) return;
    }
  }
  if (seq !== connectSeq) return;
  if (injectError) {
    showState(
      `${ICON.plug}<h3>Can't read this tab yet</h3><p>${esc(injectError)}</p><div class="actions"><button class="btn" id="reload-tab">Reload page</button><button class="btn primary" id="retry-connect">Try again</button></div>`,
    );
    $('#reload-tab').addEventListener('click', () => tabId && chrome.tabs.reload(tabId));
    $('#retry-connect').addEventListener('click', () => connect());
    return;
  }

  const p = chrome.tabs.connect(tab.id, { name: LISTING_PORT });
  port = p;
  p.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // reading it silences "Receiving end does not exist"
    if (port === p) port = null;
    // The page navigated or reloaded. tabs.onUpdated reconnects when it finishes loading.
  });
  p.onMessage.addListener((msg: FromContent) => {
    if (port !== p) return;
    if (msg.type === 'listing') {
      listing = msg.listing;
      for (const a of [...selected]) if (!listing.variations.some((v) => v.asin === a)) selected.delete(a);
      showState(null);
      render();
    } else if (msg.type === 'notProduct') {
      showState(`${ICON.page}<h3>Open an Amazon product page</h3><p>This page isn't a product page. Open a product (its address contains <code>/dp/</code>) and try again.</p>`);
    } else if (msg.type === 'fatal') {
      if (msg.error === 'captcha') {
        showState(`${ICON.warn}<h3>Amazon asked for a CAPTCHA</h3><p>Open any Amazon page, solve it, then reopen this popup.</p>`);
        return;
      }
      const debug = JSON.stringify({ error: msg.error, debug: msg.debug, version: chrome.runtime.getManifest().version, ua: navigator.userAgent }, null, 2);
      showState(
        `${ICON.warn}<h3>Couldn't read this page</h3><p>${esc(msg.error)}</p><div class="actions"><button class="btn" id="copy-debug">Copy debug info</button><button class="btn primary" id="retry-read">Try again</button></div>`,
      );
      $('#copy-debug').addEventListener('click', async (e) => {
        await navigator.clipboard.writeText(debug);
        (e.target as HTMLButtonElement).textContent = 'Copied';
      });
      $('#retry-read').addEventListener('click', () => {
        toContent({ type: 'reload' });
        requestListing();
      });
    }
  });
  requestListing();
}

// Follow the tab: when it finishes loading a new page (another ASIN, a reload, a variation switch),
// re-inject and refresh the list without the user reopening the popup.
chrome.tabs.onUpdated.addListener((id, info, tab) => {
  if (id !== tabId) return;
  const urlAsin = tab.url ? asinFromUrl(tab.url) : null;
  if (info.status === 'complete' || (info.url && urlAsin && urlAsin !== lastAsin)) {
    if (info.status === 'complete' || !port) connect();
    else requestListing(); // same document, address changed in place: the page script handles it
  }
});

function requestListing() {
  toContent({ type: 'getListing', settings: { useEmbeddedImageMap: settings.useEmbeddedImageMap, pageConcurrency: settings.pageConcurrency } });
}

// ---------------------------------------------------------------- rendering

function render() {
  if (!listing) return;
  renderToolbar();
  renderCards();
  renderVideos();
  $('#captcha').hidden = !listing.captcha;
}

function counts() {
  const r = ready();
  const images = r.reduce((n, v) => n + v.images.length, 0);
  const unique = new Set(r.flatMap((v) => v.images.map((i) => i.id))).size;
  const vids = allVideos();
  return { images, unique, videos: vids.length };
}

function allVideos(): { v: MediaVideo; owner: Variation | null }[] {
  const r = ready();
  if (!r.length) return [];
  const { common, perVariation } = classifyVideos(r);
  return [
    ...common.map((v) => ({ v, owner: null })),
    ...[...perVariation].flatMap(([asin, vids]) => vids.map((v) => ({ v, owner: r.find((x) => x.asin === asin) ?? null }))),
  ];
}

function renderToolbar() {
  if (!listing) return;
  const c = counts();
  const tImg = $('#tab-images');
  tImg.textContent = `Images (${c.images})`;
  tImg.title = `${c.unique} unique image${c.unique === 1 ? '' : 's'} across ${ready().length} loaded variation${ready().length === 1 ? '' : 's'}`;
  $('#tab-videos').textContent = `Videos (${c.videos})`;

  const isVideos = activeTab === 'videos';
  const n = isVideos ? c.videos : c.images;
  $('#export-all span').textContent = `Export (${n})`;
  $('#dl-main span').textContent = `Download (${n})`;
  const busy = jobRunning();
  ($('#dl-main') as HTMLButtonElement).disabled = busy || n === 0;
  ($('#dl-caret') as HTMLButtonElement).disabled = busy || isVideos || c.images === 0;
  ($('#export-all') as HTMLButtonElement).disabled = n === 0;
  $('#export-all').title = isVideos ? 'Export every video as a CSV (opens in Excel)' : 'Export every image as a CSV (opens in Excel)';
  $('#dl-main').title = isVideos ? 'Download every video' : `Download all loaded variations as ${settings.packaging === 'separate' ? 'separate ZIPs' : 'one ZIP'}`;
  const sel = [...selected].filter((a) => ready().some((v) => v.asin === a)).length;
  $('#sel-count').textContent = `(${sel})`;
  (document.querySelector('[data-dl="selected"]') as HTMLButtonElement).disabled = sel === 0;
  ($('#dl-videos') as HTMLButtonElement).disabled = busy || c.videos === 0;
}

function cardHtml(v: Variation): string {
  const count = v.images.length;
  const zipName = previewZipName(v);
  const per = jobRunning() || job?.phase === 'done' ? job?.perVariation[v.asin] : undefined;
  const busy = jobRunning();
  const head = `
    <div class="card-top">
      <input type="checkbox" class="sel" data-asin="${v.asin}" ${selected.has(v.asin) ? 'checked' : ''} ${v.status !== 'ready' ? 'disabled' : ''} aria-label="Select ${esc(v.asin)}">
      ${ICON.tag}<span class="asin">ASIN: ${esc(v.asin)}</span>${v.isCurrent ? '<span class="cur">(Current)</span>' : ''}
      <span class="card-actions">
        <button class="icon-btn" data-act="csv" data-asin="${v.asin}" title="Export this variation as CSV" ${v.status !== 'ready' ? 'disabled' : ''}>${ICON.csv}</button>
        <button class="icon-btn dl" data-act="dl" data-asin="${v.asin}" title="Download ${esc(zipName)}" ${v.status !== 'ready' || busy ? 'disabled' : ''}>${ICON.dl}</button>
      </span>
    </div>
    <div class="name">${esc(v.displayName || 'No variation')} ${v.status === 'ready' ? `<span class="count">(${count})</span>` : ''}${v.sharedImages ? '<span class="flag" title="Amazon showed no images of its own for this variation">uses shared images</span>' : ''}${v.fromCache ? '' : ''}</div>`;
  let body = '';
  if (per && per.total && (busy || per.done < per.total)) {
    const pct = Math.round((per.done / per.total) * 100);
    body += `<div class="bar"><i style="width:${pct}%"></i></div>`;
  }
  if (v.status === 'loading' || (v.status === 'pending' && listing && listing.variations.indexOf(v) < listing.loadLimit)) {
    body += `<div class="card-state"><span class="spinner"></span>Loading images…</div>`;
  } else if (v.status === 'pending') {
    body += `<div class="card-state">Not loaded yet</div>`;
  } else if (v.status === 'error') {
    body += `<div class="card-state err">${esc(v.error || 'Failed to load.')} ${v.errorCode === 'captcha' ? '' : `<button class="btn small" data-act="retry" data-asin="${v.asin}">Retry</button>`}</div>`;
  } else {
    body += `<div class="grid">${v.images
      .map(
        (im) =>
          `<a href="${esc(im.url)}" target="_blank" rel="noopener" title="${esc(im.slot || `Image ${im.position}`)}"><img src="${esc(im.thumbUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer"></a>`,
      )
      .join('')}</div>`;
  }
  return head + body;
}

function renderCards() {
  if (!listing) return;
  const box = $('#cards');
  const vs = listing.variations;
  const r = ready().length;
  $('#var-count').textContent = `Variations (${vs.length})`;
  const loading = vs.filter((v) => v.status === 'loading' || (v.status === 'pending' && vs.indexOf(v) < listing!.loadLimit)).length;
  $('#load-status').textContent = loading ? `${r} of ${Math.min(vs.length, listing.loadLimit)} loaded` : '';
  const sa = $('#select-all') as HTMLInputElement;
  const readyAsins = ready().map((v) => v.asin);
  sa.checked = readyAsins.length > 0 && readyAsins.every((a) => selected.has(a));
  sa.indeterminate = !sa.checked && readyAsins.some((a) => selected.has(a));
  sa.disabled = readyAsins.length === 0;

  // Keyed update: only re-render cards whose content changed (keeps thumbnails from flickering).
  const existing = new Map<string, HTMLElement>();
  box.querySelectorAll<HTMLElement>('.card').forEach((c) => existing.set(c.dataset.asin!, c));
  let prev: HTMLElement | null = null;
  for (const v of vs) {
    const per = job?.perVariation[v.asin];
    const sig = JSON.stringify([v.status, v.images.length, v.images[0]?.id, v.displayName, v.isCurrent, v.error, selected.has(v.asin), per, jobRunning(), v.slug, v.sharedImages, listing.loadLimit > vs.indexOf(v)]);
    let card = existing.get(v.asin);
    if (!card) {
      card = document.createElement('div');
      card.className = 'card';
      card.dataset.asin = v.asin;
    }
    existing.delete(v.asin);
    if (cardSig.get(v.asin) !== sig) {
      card.innerHTML = cardHtml(v);
      card.classList.toggle('current', v.isCurrent);
      cardSig.set(v.asin, sig);
    }
    const want: Element | null = prev ? prev.nextElementSibling : box.firstElementChild;
    if (want !== card) box.insertBefore(card, want);
    prev = card;
  }
  for (const [asin, el] of existing) {
    el.remove();
    cardSig.delete(asin);
  }

  const notLoaded = vs.length - Math.min(vs.length, listing.loadLimit);
  const more = $('#load-more') as HTMLButtonElement;
  more.hidden = notLoaded <= 0;
  more.textContent = `Load ${Math.min(40, notLoaded)} more variation${notLoaded === 1 ? '' : 's'} (${notLoaded} not loaded)`;
}

function renderVideos() {
  const list = allVideos();
  $('#video-count').textContent = `Videos (${list.length})`;
  const box = $('#videos');
  if (!list.length) {
    box.innerHTML = `<p class="muted" style="text-align:center;padding:24px 0">${ready().length ? 'No videos found on this listing.' : 'Loading…'}</p>`;
    return;
  }
  const busy = jobRunning();
  box.innerHTML = list
    .map(({ v, owner }, i) => {
      const hls = v.kind === 'hls';
      const disabled = busy || (hls && !settings.hlsDownload);
      const where = owner ? `Only on ${esc(owner.displayName || owner.asin)}` : 'All variations';
      const dims = v.width && v.height ? ` · ${v.width}×${v.height}` : '';
      return `<div class="video">
        ${v.thumbUrl ? `<img src="${esc(v.thumbUrl)}" alt="" referrerpolicy="no-referrer">` : '<div class="poster"></div>'}
        <div class="meta">
          <div class="title">${esc(v.title || `Video ${i + 1}`)}</div>
          <div class="sub">${[fmtDuration(v.durationSec), where].filter(Boolean).join(' · ')}${dims} ${hls ? `<span class="badge" title="Streaming video: downloaded by joining its segments">${settings.hlsDownload ? 'HLS beta' : 'HLS (v1.1)'}</span>` : '<span class="badge" style="color:#1f8a4c;background:#e7f5ec">MP4</span>'}</div>
        </div>
        <button class="icon-btn dl" data-act="video" data-url="${esc(v.url)}" title="${hls && !settings.hlsDownload ? 'Turn on HLS downloads in Settings' : 'Download this video'}" ${disabled ? 'disabled' : ''}>${ICON.dl}</button>
      </div>`;
    })
    .join('');
}

function renderJob() {
  const el = $('#job');
  if (!job) {
    el.hidden = true;
    return;
  }
  const running = jobRunning();
  const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
  const label: Record<string, string> = {
    starting: 'Starting…',
    fetching: `Downloading files ${job.done}/${job.total}`,
    zipping: 'Building ZIP…',
    saving: 'Saving…',
    done: job.failures.length ? `Saved with ${job.failures.length} failed file${job.failures.length === 1 ? '' : 's'}` : 'Download complete',
    cancelled: 'Download cancelled',
    error: job.error || 'Download failed',
  };
  el.hidden = false;
  el.innerHTML = `
    <div class="job-row">
      ${running ? '<span class="spinner"></span>' : ''}
      <span class="job-title">${esc(label[job.phase])}</span>
      ${running ? '<button class="btn small" id="job-cancel">Cancel</button>' : '<button class="btn small" id="job-dismiss">Dismiss</button>'}
    </div>
    <div class="bar ${job.phase === 'done' ? 'ok' : ''}"><i style="width:${running ? pct : job.phase === 'done' ? 100 : pct}%"></i></div>
    <div class="muted" style="margin-top:5px">${fmtBytes(job.bytes)}${job.outputs.length ? ` · ${job.outputs.map(esc).join(', ')}` : ''}</div>
    ${job.notice ? `<div class="notice">${esc(job.notice)}</div>` : ''}
    ${!running && job.failures.length ? `<ul>${job.failures.slice(0, 50).map((f) => `<li>${esc(f.file)}: ${esc(f.error)}</li>`).join('')}</ul>${job.retryAsins.length ? '<button class="btn small" id="job-retry" style="margin-top:6px">Retry failed</button>' : ''}` : ''}`;
  $('#job-cancel')?.addEventListener('click', () => send({ type: 'cancelJob' }));
  $('#job-dismiss')?.addEventListener('click', async () => {
    await send({ type: 'clearJob' });
    job = null;
    renderJob();
    render();
  });
  $('#job-retry')?.addEventListener('click', () => {
    const asins = job!.retryAsins;
    startDownload(asins.length === 1 ? 'single' : 'selected', asins);
  });
}

// ---------------------------------------------------------------- actions

function previewZipName(v: Variation): string {
  if (!listing) return '';
  try {
    return renderFileName(settings.zipTemplate, { asin: v.asin, variation: v.slug, marketplace: listing.marketplace, parent_asin: listing.parentAsin ?? '' });
  } catch {
    return '';
  }
}

function makePlan(mode: PlanMode, asins?: string[], videoUrls?: string[]): Plan | null {
  if (!listing) return null;
  const plan = buildPlan({ listing, settings, mode, asins, videoUrls });
  if (plan.includeManifestCsv && plan.masterName) plan.manifestCsv = planToCsv(plan, listing);
  const files = plan.packages.reduce((n, p) => n + p.files.length, 0) + (plan.shared?.files.length ?? 0);
  return files ? plan : null;
}

async function startDownload(mode: PlanMode, asins?: string[], videoUrls?: string[]) {
  const plan = makePlan(mode, asins, videoUrls);
  if (!plan) return;
  const res = await send({ type: 'startJob', plan });
  if (!res?.ok) alert(res?.error || 'Could not start the download.');
}

async function downloadVideo(url: string) {
  const entry = allVideos().find((x) => x.v.url === url);
  if (!entry || !listing) return;
  if (entry.v.kind === 'hls') return startDownload('video', undefined, [url]);
  const plan = makePlan('video', undefined, [url]);
  const name = plan?.packages[0]?.files[0]?.path;
  if (!name) return;
  const folder = sanitizeFolder(settings.downloadFolder);
  await send({ type: 'downloadUrl', url, filename: folder ? `${folder}/${name}` : name, saveAs: settings.saveAs });
}

/** CSV of what the matching download would produce: images on the Images tab, videos on the Videos tab. */
async function exportCsv(mode: PlanMode, asins?: string[]) {
  if (!listing) return;
  const plan = buildPlan({ listing, settings: { ...settings, includeVideos: false }, mode, asins });
  const csv = planToCsv(plan, listing);
  const folder = sanitizeFolder(settings.downloadFolder);
  const base =
    mode === 'single' && asins?.[0]
      ? `${asins[0]}_images.csv`
      : mode === 'videos'
        ? `${listing.currentAsin}_videos.csv`
        : `${listing.currentAsin}_all-variations_images.csv`;
  const res = await send({ type: 'downloadText', filename: folder ? `${folder}/${base}` : base, text: csv, mime: 'text/csv', saveAs: settings.saveAs });
  if (!res?.ok) alert(res?.error || 'Export failed.');
}

$('#dl-main').addEventListener('click', () => {
  if (activeTab === 'videos') startDownload('videos');
  else startDownload('all');
});
$('#dl-caret').addEventListener('click', (e) => {
  e.stopPropagation();
  $('#dl-menu').hidden = !$('#dl-menu').hidden;
});
document.addEventListener('click', () => ($('#dl-menu').hidden = true));
$('#dl-menu').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-dl]');
  if (!b || b.disabled || !listing) return;
  $('#dl-menu').hidden = true;
  const kind = b.dataset.dl;
  if (kind === 'all') startDownload('all');
  else if (kind === 'selected') {
    const asins = ready().filter((v) => selected.has(v.asin)).map((v) => v.asin);
    startDownload(asins.length === 1 ? 'single' : 'selected', asins);
  } else if (kind === 'current') startDownload('single', [listing.currentAsin]);
});
$('#export-all').addEventListener('click', () => exportCsv(activeTab === 'videos' ? 'videos' : 'all'));
$('#dl-videos').addEventListener('click', () => startDownload('videos'));
$('#load-more').addEventListener('click', () => toContent({ type: 'loadMore' }));
$('#captcha-retry').addEventListener('click', () => toContent({ type: 'retry' }));
$('#select-all').addEventListener('change', (e) => {
  const on = (e.target as HTMLInputElement).checked;
  for (const v of ready()) on ? selected.add(v.asin) : selected.delete(v.asin);
  render();
});
$('#cards').addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement;
  if (!t.classList.contains('sel')) return;
  t.checked ? selected.add(t.dataset.asin!) : selected.delete(t.dataset.asin!);
  render();
});
$('#cards').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
  if (!b || b.disabled) return;
  const asin = b.dataset.asin!;
  if (b.dataset.act === 'dl') startDownload('single', [asin]);
  else if (b.dataset.act === 'csv') exportCsv('single', [asin]);
  else if (b.dataset.act === 'retry') toContent({ type: 'retry', asins: [asin] });
});
$('#videos').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act="video"]');
  if (b && !b.disabled) downloadVideo(b.dataset.url!);
});

// ---------------------------------------------------------------- settings form

const form = $('#settings') as HTMLFormElement;

function fillForm() {
  for (const [k, v] of Object.entries(settings)) {
    const els = form.querySelectorAll<HTMLInputElement | HTMLSelectElement>(`[name="${k}"]`);
    els.forEach((el) => {
      if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = !!v;
      else if (el instanceof HTMLInputElement && el.type === 'radio') el.checked = el.value === v;
      else el.value = String(v);
    });
  }
}

function readForm(): Settings {
  const s: Settings = { ...settings };
  const rec = s as unknown as Record<string, unknown>;
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const els = form.querySelectorAll<HTMLInputElement | HTMLSelectElement>(`[name="${k}"]`);
    if (!els.length) continue;
    const first = els[0];
    if (first instanceof HTMLInputElement && first.type === 'checkbox') rec[k] = first.checked;
    else if (first instanceof HTMLInputElement && first.type === 'radio') {
      const on = [...els].find((e) => (e as HTMLInputElement).checked);
      if (on) rec[k] = on.value;
    } else if (typeof DEFAULT_SETTINGS[k] === 'number') rec[k] = Number(first.value) || (DEFAULT_SETTINGS[k] as number);
    else rec[k] = first.value.trim() || DEFAULT_SETTINGS[k];
  }
  return s;
}

function renderPreview() {
  const v = listing?.variations.find((x) => x.isCurrent) ?? null;
  const asin = v?.asin ?? 'B0DHGF9KV5';
  const slug = v?.slug ?? variationSlug(['Black', '5.7" x 8.3"']);
  const ctx = { asin, variation: slug, marketplace: listing?.marketplace ?? 'com', parent_asin: listing?.parentAsin ?? '', slot: 'MAIN', count: 9 };
  const folder = sanitizeFolder(settings.downloadFolder);
  const lines = [
    `${folder ? folder + '/' : ''}${renderFileName(settings.masterTemplate, { ...ctx, variation: '' })}`,
    `  └ ${renderFileName(settings.zipTemplate, ctx)}`,
    `      └ ${renderFileName(settings.imageTemplate, { ...ctx, index: padIndex(1, 9), ext: 'jpg' })}`,
    `      └ ${renderFileName(settings.videoTemplate, { ...ctx, index: padIndex(1, 1), ext: 'mp4' })}`,
  ];
  $('#name-preview').innerHTML = lines.map(esc).join('<br>');
}

let savedTimer: ReturnType<typeof setTimeout> | undefined;
async function persist() {
  settings = readForm();
  await saveSettings(settings);
  renderPreview();
  cardSig.clear(); // file-name tooltips depend on templates
  render();
  $('#saved-note').textContent = 'Saved';
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => ($('#saved-note').textContent = ''), 1200);
}
form.addEventListener('input', persist);
form.addEventListener('change', persist);
$('#reset-settings').addEventListener('click', async () => {
  settings = { ...DEFAULT_SETTINGS };
  fillForm();
  await persist();
});

// ---------------------------------------------------------------- job state sync

chrome.storage.session.onChanged.addListener((changes) => {
  if (!changes[JOB_KEY]) return;
  job = (changes[JOB_KEY].newValue as JobState | undefined) ?? null;
  renderJob();
  if (listing) render();
});

// ---------------------------------------------------------------- boot

(async () => {
  $('#version').textContent = `v${chrome.runtime.getManifest().version}`;
  settings = await loadSettings();
  fillForm();
  try {
    job = ((await chrome.storage.session.get(JOB_KEY))[JOB_KEY] as JobState | undefined) ?? null;
  } catch {
    job = null;
  }
  renderJob();
  await connect();
})();
