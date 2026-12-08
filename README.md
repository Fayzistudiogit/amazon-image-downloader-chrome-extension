# Amazon Variation Media Downloader (Chrome extension, MV3)

On any Amazon product page, lists every image and video for the current ASIN **and every sibling
variation**, and downloads them as ZIPs named `ASIN + variation`.

**Website:** https://fayzistudiogit.github.io/amazon-image-downloader-chrome-extension/ · **Privacy policy:** https://fayzistudiogit.github.io/amazon-image-downloader-chrome-extension/privacy.html

```
Amazon-Media/B0DHGF9KV5_all-variations.zip
├─ B0DHGF9KV5_Black_5.7in-x-8.3in.zip
│   ├─ B0DHGF9KV5_Black_5.7in-x-8.3in_01.jpg … _09.jpg
├─ B0DHGG5633_Black_8.5in-x-11in.zip
├─ …one ZIP per variation
├─ videos/B0DHGF9KV5_video-01.mp4      (videos shared by every variation)
└─ manifest.csv
```

## Install (unpacked)

1. Build it with `npm install && npm run build` (output in `dist/`), or download a prebuilt ZIP from this repository's **Releases** page when one is published, and unzip it.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the unzipped folder (or `dist/`).
3. Open an Amazon product page and click the toolbar button.

`npm run package` writes `release/amazon-variation-media-downloader-<version>.zip` for the Chrome Web Store.

## Scripts

| Command | What it does |
|---|---|
| `npm run build` | Bundles `src/` into `dist/` with esbuild and writes `manifest.json` (host list in `scripts/hosts.mjs`) |
| `npm run watch` | Rebuild on change |
| `npm test` | Vitest: naming, extraction, fixture pages, plan, ZIP runner, HLS (58 tests) |
| `npm run typecheck` | `tsc --noEmit` |
| `sudo python3 tests/e2e/run_e2e.py` | End-to-end in real Chrome against a local fake amazon.com (34 checks, screenshots in `tests/e2e/out/`). Needs Python Playwright + Pillow and a Chrome that honours `--load-extension` (Chrome for Testing / Chromium). |

## Layout (matches context.md §5.2)

```
src/
  background/service-worker.ts  job lifecycle, chrome.downloads, offscreen document lifetime
  content/content.ts            injected by the popup on demand (no static content script); reads the page, fetches sibling /dp/{ASIN}?th=1&psc=1 pages (2-3 at a time, jittered, retries, CAPTCHA stop)
  extract/                      asin, json (extractJsonAfterKey + loose JS objects), images, twister, videos, page, listing
  naming/naming.ts              slugify, variationSlug, templates, collisions, length caps
  plan/plan.ts                  Listing + selection + Settings -> exact files/ZIPs (pure, used by Export and Download)
  offscreen/runner.ts, hls.ts   fetch media (pool of 6), build ZIPs (store, no recompression), memory guard, HLS join
  popup/                        UI: Images/Videos tabs, variation cards, split Download button, Export, Settings
  help/help.html                FAQ opened from the left rail
tests/                          unit + fixture tests, tests/fixtures/*.html, tests/e2e/
```

## Decisions taken on the spec's open questions (§15)

| # | Question | What was built |
|---|---|---|
| 1 | Packaging | `nested` default (master ZIP of variation ZIPs); `folders` and `separate` in Settings |
| 2 | Separators | `ASIN_Variation_NN.ext`, `-` inside words, `_` between dimensions |
| 3 | Name | Kept the working title "Amazon Variation Media Downloader". §12 suggests not leading with "Amazon": change `name` in `scripts/build.mjs` before publishing |
| 4 | Monetization | None, no login |
| 5 | Videos | Videos on every variation go once into `videos/`; videos only on some variations go into those ZIPs; option to put them in every ZIP |
| 6 | Dedupe | Off by default (every variation ZIP is complete); toggle in Settings |
| 7 | Shell | Popup |
| 8 | Stack | TypeScript + esbuild (instead of Vite, simpler for 4 entry points) + fflate + Vitest |

Extras beyond the MVP list:
- **HLS download (beta, on by default):** picks the best rendition and joins segments (fMP4 → `.mp4`, MPEG-TS → `.ts`). It doesn't remux, decrypt or merge separate audio tracks, and it warns when the audio is a separate track.
- Embedded per-variation galleries (`colorImages` keyed by name, incl. `jQuery.parseJSON('…')` payloads) are used when they match a variation exactly, to skip page loads.
- Above 40 variations the list loads 40 at a time ("Load more"), and Download All switches to separate ZIPs. Above 500 MB it also switches to separate ZIPs mid-job.

## VERIFY status (important)

Every Amazon-controlled detail (script keys, gallery shapes, video fields) is isolated in `src/extract/` and
covered by tests, **but the fixtures in `tests/fixtures/` are synthetic**: they were written from the spec, not
saved from live pages. The build environment couldn't reach amazon.com. Before relying on it:

1. Save real product pages (Ctrl+S, "Webpage, HTML only") as `tests/fixtures/real-<name>.html`. `npm test`
   automatically checks each one yields a gallery and backslash-free names. Then add exact assertions per §13.2.
2. Run through the acceptance list in context.md §13.3 on a live listing.
3. If a page can't be read, the popup shows **Copy debug info** (which extractor ran, script size, URL).

## Permissions

`downloads`, `storage`, `offscreen`, `scripting`, and host access to the 22 Amazon storefronts plus Amazon's media CDNs
(`*.media-amazon.com`, and `*.ssl-images-amazon.com`, which older listings still use). `scripting` is used only to add the page reader to
the Amazon tab when you click the toolbar button, so nothing runs on Amazon until then and a page reload is never needed.
The extension uses no `tabs`, `cookies` or `<all_urls>` permission and runs no remote code. See [`docs/privacy.html`](docs/privacy.html) (the public privacy policy page) and `docs/PRIVACY.md`.
