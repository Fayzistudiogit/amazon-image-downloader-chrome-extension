import { build, context } from 'esbuild';
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AMAZON_MATCHES, CDN_MATCHES } from './hosts.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');
const watch = process.argv.includes('--watch');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const manifest = {
  manifest_version: 3,
  name: 'Amazon Variation Media Downloader',
  short_name: 'Variation Media DL',
  version: pkg.version,
  description:
    'Download Amazon listing images and videos, packaged per variation as ZIPs named ASIN + variation.',
  minimum_chrome_version: '116',
  permissions: ['downloads', 'storage', 'offscreen', 'scripting'],
  host_permissions: [...AMAZON_MATCHES, ...CDN_MATCHES],
  background: { service_worker: 'background.js', type: 'module' },
  action: {
    default_popup: 'popup.html',
    default_title: 'Download listing media',
    default_icon: { 16: 'icons/16.png', 32: 'icons/32.png', 48: 'icons/48.png' },
  },
  // No static content_scripts: the popup injects content.js on demand (chrome.scripting), so the
  // extension never needs a page reload and runs nothing on Amazon until the user clicks it.
  icons: { 16: 'icons/16.png', 32: 'icons/32.png', 48: 'icons/48.png', 128: 'icons/128.png' },
};

writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));

for (const f of ['popup/popup.html', 'popup/popup.css', 'offscreen/offscreen.html', 'help/help.html']) {
  cpSync(join(root, 'src', f), join(out, f.split('/').pop()));
}
cpSync(join(root, 'icons'), join(out, 'icons'), { recursive: true });

const options = {
  entryPoints: {
    background: join(root, 'src/background/service-worker.ts'),
    content: join(root, 'src/content/content.ts'),
    offscreen: join(root, 'src/offscreen/offscreen.ts'),
    popup: join(root, 'src/popup/popup.ts'),
  },
  outdir: out,
  bundle: true,
  format: 'esm',
  target: 'chrome116',
  minify: false,
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'info',
};

// Content scripts can't be ES modules: build that one as an IIFE.
const contentOpts = {
  ...options,
  entryPoints: { content: options.entryPoints.content },
  format: 'iife',
};
const otherOpts = {
  ...options,
  entryPoints: { ...options.entryPoints },
};
delete otherOpts.entryPoints.content;

if (watch) {
  const a = await context(contentOpts);
  const b = await context(otherOpts);
  await Promise.all([a.watch(), b.watch()]);
  console.log('watching…');
} else {
  await Promise.all([build(contentOpts), build(otherOpts)]);
}
