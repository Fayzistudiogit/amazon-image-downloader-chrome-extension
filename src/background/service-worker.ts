// Service worker: owns the job lifecycle and chrome.downloads (context.md §5.3, §8).
// Keeps no important state in memory: everything is mirrored to chrome.storage.session because
// the worker can be suspended between events.

import {
  JOB_KEY, PENDING_DL_KEY, type FromOffscreen, type JobState, type ToOffscreen, type ToWorker,
} from '../shared/messages';
import type { Plan } from '../plan/plan';

const OFFSCREEN_URL = 'offscreen.html';
const META_KEY = 'jobMeta';

type JobMeta = { id: string; folder: string; saveAs: boolean; finished: boolean };
type Pending = Record<string, { url: string; jobId: string }>; // downloadId -> blob url

const TERMINAL = new Set(['done', 'cancelled', 'error']);

// Event handlers interleave at every await; run storage read-modify-write sequences one at a time.
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

function exposeSessionToContentScripts() {
  // Lets the content script use the per-ASIN cache in chrome.storage.session (§6.4.7).
  chrome.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }).catch(() => {});
}
exposeSessionToContentScripts();
chrome.runtime.onInstalled.addListener(exposeSessionToContentScripts);
chrome.runtime.onStartup.addListener(async () => {
  exposeSessionToContentScripts();
  await markStaleJob();
});

async function getSession<T>(key: string): Promise<T | undefined> {
  return (await chrome.storage.session.get(key))[key] as T | undefined;
}
const setSession = (key: string, value: unknown) => chrome.storage.session.set({ [key]: value });

async function hasOffscreen(): Promise<boolean> {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  return contexts.length > 0;
}

let creating: Promise<void> | null = null;
async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_URL,
        reasons: [chrome.offscreen.Reason.BLOBS],
        justification: 'Build ZIP files of listing media and create blob URLs for chrome.downloads.',
      })
      .finally(() => {
        creating = null;
      });
  }
  await creating;
}

async function closeOffscreenIfIdle() {
  const meta = await getSession<JobMeta>(META_KEY);
  const pending = (await getSession<Pending>(PENDING_DL_KEY)) ?? {};
  if (meta && !meta.finished) return;
  if (Object.keys(pending).length) return;
  if (await hasOffscreen()) await chrome.offscreen.closeDocument().catch(() => {});
}

/** A job that says it's running but has no offscreen document was killed (browser restart, crash). */
async function markStaleJob() {
  const job = await getSession<JobState>(JOB_KEY);
  if (job && !TERMINAL.has(job.phase) && !(await hasOffscreen())) {
    await setSession(JOB_KEY, { ...job, phase: 'error', error: 'The download was interrupted. Start it again.', finishedAt: Date.now() });
    await setSession(PENDING_DL_KEY, {});
  }
}

function toOffscreen(msg: ToOffscreen) {
  return chrome.runtime.sendMessage(msg);
}

async function startJob(plan: Plan): Promise<{ ok: boolean; error?: string }> {
  await markStaleJob();
  const job = await getSession<JobState>(JOB_KEY);
  if (job && !TERMINAL.has(job.phase)) return { ok: false, error: 'A download is already running. Cancel it or wait for it to finish.' };
  await ensureOffscreen();
  const initial: JobState = {
    id: plan.id,
    title: plan.title,
    phase: 'starting',
    done: 0,
    total: plan.packages.reduce((n, p) => n + p.files.length, 0) + (plan.shared?.files.length ?? 0),
    bytes: 0,
    perVariation: Object.fromEntries(plan.packages.map((p) => [p.asin, { done: 0, total: p.files.length, failed: 0 }])),
    failures: [],
    outputs: [],
    retryAsins: [],
    startedAt: Date.now(),
  };
  await setSession(JOB_KEY, initial);
  await setSession(META_KEY, { id: plan.id, folder: plan.folder, saveAs: plan.saveAs, finished: false } satisfies JobMeta);
  const res = (await toOffscreen({ target: 'offscreen', type: 'runJob', plan })) as { ok: boolean; error?: string } | undefined;
  if (!res?.ok) {
    await setSession(JOB_KEY, { ...initial, phase: 'error', error: res?.error || 'Could not start the download.' });
    return { ok: false, error: res?.error };
  }
  return { ok: true };
}

function joinPath(folder: string, name: string) {
  return folder ? `${folder}/${name}` : name;
}

async function handleOutput(msg: Extract<FromOffscreen, { type: 'output' }>) {
  const meta = await getSession<JobMeta>(META_KEY);
  try {
    const id = await chrome.downloads.download({
      url: msg.url,
      filename: joinPath(meta?.folder ?? '', msg.filename),
      saveAs: meta?.saveAs ?? false,
      conflictAction: 'uniquify',
    });
    const pending = (await getSession<Pending>(PENDING_DL_KEY)) ?? {};
    pending[String(id)] = { url: msg.url, jobId: msg.jobId };
    await setSession(PENDING_DL_KEY, pending);
  } catch (e) {
    toOffscreen({ target: 'offscreen', type: 'revoke', url: msg.url }).catch(() => {});
    const job = await getSession<JobState>(JOB_KEY);
    if (job) {
      job.failures.push({ asin: '', file: msg.filename, url: '', error: `Chrome refused to save the file: ${(e as Error)?.message || e}` });
      await setSession(JOB_KEY, job);
    }
  }
}

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta.state || (delta.state.current !== 'complete' && delta.state.current !== 'interrupted')) return;
  serial(() => onDownloadSettled(delta.id));
});

async function onDownloadSettled(downloadId: number) {
  const delta = { id: downloadId };
  const pending = (await getSession<Pending>(PENDING_DL_KEY)) ?? {};
  const entry = pending[String(delta.id)];
  if (!entry) return;
  delete pending[String(delta.id)];
  await setSession(PENDING_DL_KEY, pending);
  if (await hasOffscreen()) toOffscreen({ target: 'offscreen', type: 'revoke', url: entry.url }).catch(() => {});
  await closeOffscreenIfIdle();
}

chrome.runtime.onMessage.addListener((msg: ToWorker | FromOffscreen, sender, sendResponse) => {
  // Messages from the offscreen document.
  if ((msg as FromOffscreen).target === 'worker') {
    const m = msg as FromOffscreen;
    serial(async () => {
      if (m.type === 'progress') {
        const job = await getSession<JobState>(JOB_KEY);
        if (job && job.id === m.state.id && TERMINAL.has(job.phase)) return; // late message after finish
        // Keep failures the worker added (e.g. chrome.downloads refusals).
        const extra = job?.failures.filter((f) => !f.asin && !m.state.failures.some((x) => x.file === f.file)) ?? [];
        await setSession(JOB_KEY, { ...m.state, failures: [...m.state.failures, ...extra] });
      } else if (m.type === 'output') {
        await handleOutput(m);
      } else if (m.type === 'finished') {
        const job = await getSession<JobState>(JOB_KEY);
        const extra = job?.failures.filter((f) => !f.asin) ?? [];
        await setSession(JOB_KEY, { ...m.state, failures: [...m.state.failures, ...extra] });
        const meta = await getSession<JobMeta>(META_KEY);
        if (meta) await setSession(META_KEY, { ...meta, finished: true });
        await closeOffscreenIfIdle();
      }
    });
    return;
  }

  // Messages from the popup (only our own extension pages).
  if (sender.id !== chrome.runtime.id) return;
  const m = msg as ToWorker;
  if (!('type' in m)) return;
  (async () => {
    switch (m.type) {
      case 'startJob':
        return serial(() => startJob(m.plan));
      case 'cancelJob': {
        if (await hasOffscreen()) await toOffscreen({ target: 'offscreen', type: 'cancel' }).catch(() => {});
        else await markStaleJob();
        return { ok: true };
      }
      case 'clearJob': {
        const job = await getSession<JobState>(JOB_KEY);
        if (job && TERMINAL.has(job.phase)) await chrome.storage.session.remove(JOB_KEY);
        return { ok: true };
      }
      case 'downloadText': {
        const url = `data:${m.mime};charset=utf-8,${encodeURIComponent('﻿' + m.text)}`;
        await chrome.downloads.download({ url, filename: m.filename, saveAs: m.saveAs, conflictAction: 'uniquify' });
        return { ok: true };
      }
      case 'downloadUrl': {
        await chrome.downloads.download({ url: m.url, filename: m.filename, saveAs: m.saveAs, conflictAction: 'uniquify' });
        return { ok: true };
      }
    }
  })()
    .then((r) => sendResponse(r ?? { ok: true }))
    .catch((e) => sendResponse({ ok: false, error: String((e as Error)?.message || e) }));
  return true; // async response
});
