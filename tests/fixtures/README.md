# Fixtures

The `*.html` files here (except `real-*`) are **synthetic**. `generate.mjs` produced them from the markup
described in context.md §6. They test the extractors' logic: single-quoted `colorImages`, escaped-quote twister
data, `jQuery.parseJSON('…')` payloads, `asinVariationValues`, `imageGalleryData`, the DOM fallback and CAPTCHA pages.
They do not prove that live Amazon pages still look like this.

Add real pages:

1. Open a listing on Amazon and save it as **Webpage, HTML only**.
2. Name it `real-<short-description>.html` and put it in this folder.
3. `npm test` checks every `real-*.html` file. Each must yield a gallery for the current variation, and no variation name may contain a backslash.
   For the cases in context.md §13.2 (no variations, one dimension, two dimensions, 50+ children, video,
   two non-US stores), add exact assertions to `tests/fixtures.test.ts`.

Regenerate the synthetic set with `node tests/fixtures/generate.mjs`.
