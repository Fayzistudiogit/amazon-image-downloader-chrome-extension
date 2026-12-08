// Zips dist/ into release/<name>-<version>.zip (the file you upload to the Chrome Web Store).
import { zipSync } from 'fflate';
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));

const files = {};
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else files[relative(dist, p).split('\\').join('/')] = readFileSync(p);
  }
})(dist);

mkdirSync(join(root, 'release'), { recursive: true });
const outFile = join(root, 'release', `amazon-variation-media-downloader-${manifest.version}.zip`);
writeFileSync(outFile, zipSync(files, { level: 9 }));
console.log('wrote', relative(root, outFile));
