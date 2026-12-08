import { describe, expect, it } from 'vitest';
import {
  capSegment, dedupeName, padIndex, renderFileName, renderTemplate, sanitizeFolder, slugify, uniqueSlugs, variationSlug,
} from '../src/naming/naming';

describe('variationSlug (context.md §7.3)', () => {
  it('matches the screenshot examples', () => {
    expect(variationSlug(['Black', '5.7" x 8.3"'])).toBe('Black_5.7in-x-8.3in');
    expect(variationSlug(['Black', '8.5" x 11"'])).toBe('Black_8.5in-x-11in');
    expect(variationSlug(['Tiffani Blue', '8.5" x 11"'])).toBe('Tiffani-Blue_8.5in-x-11in');
    expect(variationSlug([])).toBe('default');
    expect(variationSlug(undefined)).toBe('default');
  });

  it('repairs leaked JSON escapes like the competitor bug', () => {
    expect(variationSlug(['Black', '5.7\\" x 8.3\\"'])).toBe('Black_5.7in-x-8.3in');
  });

  it('handles feet, ampersands, accents and illegal characters', () => {
    expect(slugify("6' Cable")).toBe('6ft-Cable');
    expect(slugify('Black & White')).toBe('Black-and-White');
    expect(slugify('Rosé Crème')).toBe('Rose-Creme');
    expect(slugify('a<b>c:d"e/f\\g|h?i*j')).toBe('abcdefghij');
    expect(slugify('  ..Pack of 2..  ')).toBe('Pack-of-2');
  });

  it('prefixes Windows reserved names', () => {
    expect(slugify('CON')).toBe('_CON');
    expect(slugify('nul')).toBe('_nul');
    expect(slugify('com1')).toBe('_com1');
    expect(slugify('Console')).toBe('Console');
  });

  it('keeps non-Latin text and emoji (§11)', () => {
    expect(variationSlug(['ブラック', 'A4 サイズ'])).toBe('ブラック_A4-サイズ');
    expect(variationSlug(['أسود', 'كبير'])).toBe('أسود_كبير');
    expect(variationSlug(['Pink 💗', 'XL'])).toBe('Pink-💗_XL');
  });

  it('caps each value at 60 characters', () => {
    const s = slugify('x'.repeat(100));
    expect(s.length).toBe(60);
  });
});

describe('templates and collisions', () => {
  it('renders tokens', () => {
    expect(renderTemplate('{asin}_{variation}_{index}.{ext}', { asin: 'B0DHGF9KV5', variation: 'Black_5.7in-x-8.3in', index: '01', ext: 'jpg' }))
      .toBe('B0DHGF9KV5_Black_5.7in-x-8.3in_01.jpg');
  });

  it('collapses separators left by empty tokens', () => {
    expect(renderFileName('{asin}_{variation}_video-{index}.{ext}', { asin: 'B0DHGF9KV5', variation: '', index: '01', ext: 'mp4' }))
      .toBe('B0DHGF9KV5_video-01.mp4');
    expect(renderFileName('{asin}_{variation}.zip', { asin: 'B0X', variation: '' })).toBe('B0X.zip');
  });

  it('pads the index to 3 digits above 99 items', () => {
    expect(padIndex(1, 9)).toBe('01');
    expect(padIndex(7, 99)).toBe('07');
    expect(padIndex(7, 100)).toBe('007');
    expect(padIndex(120, 150)).toBe('120');
  });

  it('de-duplicates file names case-insensitively', () => {
    const used = new Set<string>();
    expect(dedupeName('a.jpg', used)).toBe('a.jpg');
    expect(dedupeName('A.jpg', used)).toBe('A_2.jpg');
    expect(dedupeName('a.jpg', used)).toBe('a_3.jpg');
  });

  it('suffixes identical variation slugs', () => {
    expect(uniqueSlugs(['Black', 'Red', 'black', 'Black'])).toEqual(['Black', 'Red', 'black_2', 'Black_3']);
  });

  it('caps a path segment at 120 chars keeping the extension', () => {
    const name = capSegment('B0X_' + 'y'.repeat(200) + '.jpg');
    expect(name.length).toBeLessThanOrEqual(120);
    expect(name.endsWith('.jpg')).toBe(true);
  });

  it('sanitises the download folder', () => {
    expect(sanitizeFolder('Amazon-Media')).toBe('Amazon-Media');
    expect(sanitizeFolder('../a//b\\c:')).toBe('a/b/c');
    expect(sanitizeFolder('  ')).toBe('');
    expect(sanitizeFolder('CON/x')).toBe('_CON/x');
  });
});
