// Executes a Plan: fetch every file, build one ZIP per variation, wrap them (context.md §8).
// Environment-agnostic (fetch and output are injected) so it is unit-tested in Node.

import { zipSync, type Zippable } from 'fflate';
import type { Plan, PlanFile, PlanPackage } from '../plan/plan';
import type { JobState } from '../shared/messages';
import { dedupeName } from '../naming/naming';
import { downloadHls } from './hls';

export const MEMORY_LIMIT_BYTES = 500 * 1024 * 1024;
export const MAX_NESTED_VARIATIONS = 40;

export type RunnerDeps = {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** Hand one finished file (ZIP or raw media) to the downloader. `name` is relative to plan.folder. */
  output: (name: string, data: Uint8Array, mime: string) => Promise<void> | void;
  progress: (state: JobState) => void;
  signal: AbortSignal;
  memoryLimit?: number;
};

type Fetched = { path: string; data: Uint8Array };

function newState(plan: Plan): JobState {
  const perVariation: JobState['perVariation'] = {};
  let total = 0;
  for (const p of plan.packages) {
    perVariation[p.asin] = { done: 0, total: p.files.length, failed: 0 };
    total += p.files.length;
  }
  total += plan.shared?.files.length ?? 0;
  return {
    id: plan.id,
    title: plan.title,
    phase: 'starting',
    done: 0,
    total,
    bytes: 0,
    perVariation,
    failures: [],
    outputs: [],
    retryAsins: [],
    startedAt: Date.now(),
  };
}

async function fetchBytes(deps: RunnerDeps, url: string): Promise<Uint8Array> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= 2; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 700 * attempt));
    if (deps.signal.aborted) throw new DOMException('aborted', 'AbortError');
    try {
      const r = await deps.fetch(url, { signal: deps.signal, credentials: 'omit' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = new Uint8Array(await r.arrayBuffer());
      if (!buf.length) throw new Error('empty file');
      return buf;
    } catch (e) {
      lastErr = e;
      if (deps.signal.aborted) throw e;
      if (/HTTP 4\d\d/.test(String((e as Error)?.message)) && !/HTTP 429/.test(String((e as Error)?.message))) break;
    }
  }
  throw lastErr;
}

export async function runPlan(plan: Plan, deps: RunnerDeps): Promise<JobState> {
  const state = newState(plan);
  let lastPost = 0;
  const post = (force = false) => {
    const now = Date.now();
    if (force || now - lastPost > 250) {
      lastPost = now;
      deps.progress(structuredClone(state));
    }
  };
  const limit = deps.memoryLimit ?? MEMORY_LIMIT_BYTES;
  let packaging = plan.packaging;
  if (packaging !== 'separate' && plan.packages.length > MAX_NESTED_VARIATIONS) {
    packaging = 'separate';
    state.notice = `More than ${MAX_NESTED_VARIATIONS} variations: saved one ZIP per variation instead of one big ZIP.`;
  }

  const emit = async (name: string, data: Uint8Array, mime = 'application/zip') => {
    state.phase = 'saving';
    post(true);
    await deps.output(name, data, mime);
    state.outputs.push(name);
  };

  // Fetch one package's files with a concurrency pool. Failed files are recorded and skipped.
  const fetchPackage = async (pkg: PlanPackage): Promise<Fetched[]> => {
    state.phase = 'fetching';
    const results: (Fetched | null)[] = new Array(pkg.files.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < pkg.files.length) {
        const i = next++;
        const f: PlanFile = pkg.files[i];
        try {
          let data: Uint8Array;
          let path = f.path;
          if (f.kind === 'video' && f.videoKind === 'hls') {
            if (!plan.hlsDownload) throw new Error('HLS video download is turned off in Settings');
            const r = await downloadHls(f.url, deps.signal, deps.fetch);
            data = r.data;
            if (r.ext === 'ts') path = path.replace(/\.mp4$/i, '.ts');
            if (r.warning) state.notice = `${f.path}: ${r.warning}`;
          } else {
            data = await fetchBytes(deps, f.url);
          }
          results[i] = { path, data };
          state.bytes += data.length;
        } catch (e) {
          if (deps.signal.aborted) throw e;
          state.failures.push({ asin: f.asin, file: f.path, url: f.url, error: String((e as Error)?.message || e) });
          if (state.perVariation[f.asin]) state.perVariation[f.asin].failed++;
          if (!state.retryAsins.includes(f.asin) && pkg !== plan.shared) state.retryAsins.push(f.asin);
        } finally {
          state.done++;
          if (state.perVariation[pkg.asin] && pkg !== plan.shared) state.perVariation[pkg.asin].done++;
          post();
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(plan.mediaConcurrency, pkg.files.length) }, worker));
    return results.filter((r): r is Fetched => r !== null);
  };

  const zipOf = (files: Fetched[], prefix = ''): Uint8Array => {
    const used = new Set<string>();
    const z: Zippable = {};
    for (const f of files) z[prefix + dedupeName(f.path, used)] = [f.data, { level: 0 }];
    return zipSync(z, { level: 0 });
  };

  // Held for the master ZIP (nested: variation ZIP bytes; folders: raw files under a folder).
  const held: { name: string; data: Uint8Array }[] = [];
  let heldBytes = 0;

  const flushHeldAsSeparate = async (reason: string) => {
    packaging = 'separate';
    state.notice = reason;
    for (const h of held.splice(0)) await emit(h.name, h.data);
    heldBytes = 0;
  };

  try {
    const all: PlanPackage[] = [...plan.packages, ...(plan.shared ? [plan.shared] : [])];
    for (const pkg of all) {
      const files = await fetchPackage(pkg);
      if (!files.length) continue;
      const isShared = pkg === plan.shared;

      if (pkg.zipName === null) {
        // Raw files (single video downloads).
        for (const f of files) await emit(f.path, f.data, f.path.endsWith('.ts') ? 'video/mp2t' : 'video/mp4');
        continue;
      }

      state.phase = 'zipping';
      post(true);
      if (packaging === 'separate') {
        await emit(pkg.zipName, zipOf(files));
        continue;
      }
      if (packaging === 'folders' || isShared) {
        const folder = isShared ? 'videos/' : `${pkg.folderName}/`;
        for (const f of files) {
          held.push({ name: folder + f.path, data: f.data });
          heldBytes += f.data.length;
        }
      } else {
        const z = zipOf(files);
        held.push({ name: pkg.zipName, data: z });
        heldBytes += z.length;
      }
      if (heldBytes > limit) {
        // Too big to wrap in memory: save what we have as separate files and continue that way.
        if (packaging === 'folders') {
          // Re-zip held folders per package before flushing.
          const byFolder = new Map<string, Fetched[]>();
          for (const h of held.splice(0)) {
            const [folder, ...rest] = h.name.split('/');
            if (!byFolder.has(folder)) byFolder.set(folder, []);
            byFolder.get(folder)!.push({ path: rest.join('/'), data: h.data });
          }
          heldBytes = 0;
          for (const [folder, fs] of byFolder) held.push({ name: `${folder === 'videos' ? `${plan.currentAsin}_videos` : folder}.zip`, data: zipOf(fs) });
        }
        await flushHeldAsSeparate('The download was over 500 MB, so it was saved as one ZIP per variation instead of one big ZIP.');
      }
    }

    if (packaging !== 'separate' && held.length) {
      state.phase = 'zipping';
      post(true);
      const z: Zippable = {};
      const used = new Set<string>();
      for (const h of held) z[dedupeName(h.name, used)] = [h.data, { level: 0 }];
      if (plan.includeManifestCsv && plan.manifestCsv) z['manifest.csv'] = [new TextEncoder().encode('﻿' + plan.manifestCsv), { level: 6 }];
      const master = zipSync(z, { level: 0 });
      held.length = 0;
      await emit(plan.masterName ?? `${plan.currentAsin}_all-variations.zip`, master);
    } else if (packaging === 'separate' && held.length) {
      for (const h of held.splice(0)) await emit(h.name, h.data);
    }

    state.phase = state.outputs.length ? 'done' : 'error';
    if (!state.outputs.length) state.error = state.failures.length ? 'Every file failed to download.' : 'Nothing to download.';
  } catch (e) {
    if (deps.signal.aborted) {
      state.phase = 'cancelled';
    } else {
      state.phase = 'error';
      state.error = String((e as Error)?.message || e);
    }
  }
  state.finishedAt = Date.now();
  post(true);
  return state;
}
