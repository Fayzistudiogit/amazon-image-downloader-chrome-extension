// Offscreen document (reason: BLOBS). Runs download jobs and hands blob URLs to the service worker,
// because service workers can't create blob URLs and may be suspended (context.md §5.3).

import type { FromOffscreen, ToOffscreen } from '../shared/messages';
import { runPlan } from './runner';

let controller: AbortController | null = null;
const urls = new Set<string>();

function send(msg: FromOffscreen) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg: ToOffscreen, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;
  switch (msg.type) {
    case 'ping':
      sendResponse({ ok: true });
      return;
    case 'cancel':
      controller?.abort();
      return;
    case 'revoke':
      if (urls.has(msg.url)) {
        URL.revokeObjectURL(msg.url);
        urls.delete(msg.url);
      }
      return;
    case 'runJob': {
      if (controller) {
        sendResponse({ ok: false, error: 'busy' });
        return;
      }
      controller = new AbortController();
      const plan = msg.plan;
      sendResponse({ ok: true });
      runPlan(plan, {
        fetch: (u, init) => fetch(u, init),
        signal: controller.signal,
        progress: (state) => send({ target: 'worker', type: 'progress', state }),
        output: (name, data, mime) => {
          const url = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }));
          urls.add(url);
          send({ target: 'worker', type: 'output', jobId: plan.id, url, filename: name });
        },
      })
        .then((state) => send({ target: 'worker', type: 'finished', state }))
        .finally(() => {
          controller = null;
        });
      return;
    }
  }
});
