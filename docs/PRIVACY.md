# Privacy policy: Amazon Variation Media Downloader

_Last updated: 6 December 2026_

- The extension runs entirely in your browser. It has no server and sends nothing to its developer or any third party.
- It reads the Amazon product page you open and, when you click the toolbar button, the pages of that product's variations on the same Amazon site, to find image and video addresses.
- It downloads those images and videos from Amazon's media servers and saves the files you ask for to your computer.
- It stores your settings in Chrome's extension storage. It keeps a short-lived cache of image addresses per product and the state of the current download in session storage, which Chrome clears when the browser closes.
- It collects, sells and shares no personal data, browsing history or analytics.

Not affiliated with, endorsed by, or sponsored by Amazon.

## Permission justifications (for the Chrome Web Store form)

| Permission | Why |
|---|---|
| `downloads` | Save the ZIP, image, video and CSV files the user asks for |
| `storage` | Keep settings, the per-product image cache and download progress |
| `offscreen` | Build ZIP files outside the service worker, which can't create blob URLs |
| `scripting` | When the user clicks the toolbar button, add the extension's page reader to the open Amazon product tab. Nothing runs on Amazon pages until the user clicks. |
| Amazon storefront hosts | Read the product page and its variation pages |
| `*.media-amazon.com`, `*.ssl-images-amazon.com` | Download product images and videos from Amazon's CDN |
