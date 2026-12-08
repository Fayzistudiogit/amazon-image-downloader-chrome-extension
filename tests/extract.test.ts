import { describe, expect, it } from 'vitest';
import { asinFromUrl, marketplaceFromHost, isProductUrl } from '../src/extract/asin';
import { extractJsonAfterKey, extractAllJsonAfterKey, parseLooseObject, unescapeJsString, decodeParseJsonLiterals } from '../src/extract/json';
import { toOriginalImageUrl, imageId, normaliseImages, extFromUrl } from '../src/extract/images';
import { videoKind } from '../src/extract/videos';

describe('asin + marketplace', () => {
  it('extracts ASINs from product URLs', () => {
    expect(asinFromUrl('https://www.amazon.com/Some-Name/dp/B0DHGF9KV5/ref=sr_1_1?th=1')).toBe('B0DHGF9KV5');
    expect(asinFromUrl('https://www.amazon.com/gp/product/b0dhgf9kv5')).toBe('B0DHGF9KV5');
    expect(asinFromUrl('https://www.amazon.co.uk/gp/aw/d/B0DHGF9KV5?psc=1')).toBe('B0DHGF9KV5');
    expect(asinFromUrl('https://www.amazon.de/-/en/dp/B0DHGF9KV5#customerReviews')).toBe('B0DHGF9KV5');
    expect(asinFromUrl('https://www.amazon.com/s?k=notebook')).toBeNull();
    expect(asinFromUrl('https://www.amazon.com/dp/B0DHGF9KV5X')).toBeNull();
  });

  it('detects marketplaces, longest TLD first', () => {
    expect(marketplaceFromHost('www.amazon.com')).toBe('com');
    expect(marketplaceFromHost('www.amazon.com.au')).toBe('com.au');
    expect(marketplaceFromHost('www.amazon.co.uk')).toBe('co.uk');
    expect(marketplaceFromHost('smile.amazon.de')).toBe('de');
    expect(marketplaceFromHost('amazon.co.jp')).toBe('co.jp');
    expect(marketplaceFromHost('notamazon.com')).toBeNull();
    expect(marketplaceFromHost('www.amazon.cn')).toBeNull();
    expect(isProductUrl('https://www.amazon.com/dp/B0DHGF9KV5')).toBe(true);
    expect(isProductUrl('http://www.amazon.com/dp/B0DHGF9KV5')).toBe(false);
  });
});

describe('extractJsonAfterKey', () => {
  it('parses escaped-quote twister data into real quotes', () => {
    const src = 'var d = {"dimensionValuesDisplayData" : {"B0DHGF9KV5":["Black","5.7\\" x 8.3\\""]}, "x":1};';
    const v = extractJsonAfterKey<Record<string, string[]>>(src, 'dimensionValuesDisplayData');
    expect(v?.B0DHGF9KV5).toEqual(['Black', '5.7" x 8.3"']);
  });

  it('reads the strict-JSON initial array inside single-quoted colorImages', () => {
    const src = "var data = { 'colorImages': { 'initial': [{\"hiRes\":\"https://m.media-amazon.com/images/I/71a._AC_SL1500_.jpg\",\"variant\":\"MAIN\"}]}, 'x': 1 };";
    const v = extractJsonAfterKey<{ hiRes: string }[]>(src, 'initial', src.indexOf('colorImages'));
    expect(v?.[0].hiRes).toContain('71a');
  });

  it('returns null for non-JSON values and finds later valid occurrences', () => {
    const src = "'videos': [ { 'bad': 1 } ], \"videos\": [{\"url\":\"u\"}]";
    expect(extractJsonAfterKey(src, 'videos')).toBeNull();
    expect(extractAllJsonAfterKey(src, 'videos')).toEqual([[{ url: 'u' }]]);
  });

  it('does not get confused by brackets or quotes inside strings', () => {
    const src = `"k": {"a":"}]'{[","b":["x\\"]"]}`;
    expect(extractJsonAfterKey(src, 'k')).toEqual({ a: "}]'{[", b: ['x"]'] });
  });
});

describe('parseLooseObject', () => {
  it('reads single-quoted keys with strict JSON values', () => {
    const src = `{ 'initial': [1,2], "Black 5.7\\" x": [3], bare: {"a":1}, 'str': 'it\\'s', n: 5 }`;
    expect(parseLooseObject(src, 0)).toEqual({ initial: [1, 2], 'Black 5.7" x': [3], bare: { a: 1 }, str: "it's", n: 5 });
  });

  it('decodes JS string literals and parseJSON payloads', () => {
    expect(unescapeJsString("a\\'b\\\\c\\u00e9\\n")).toBe("a'b\\cé\n");
    const json = JSON.stringify({ colorImages: { "Kid's": [] }, n: '5.7" x' });
    const literal = json.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    expect(JSON.parse(decodeParseJsonLiterals(`x = jQuery.parseJSON('${literal}');`))).toEqual(JSON.parse(json));
  });
});

describe('image URLs', () => {
  it('strips size modifiers to get the original', () => {
    expect(toOriginalImageUrl('https://m.media-amazon.com/images/I/71abc._AC_SL1500_.jpg')).toBe('https://m.media-amazon.com/images/I/71abc.jpg');
    expect(toOriginalImageUrl('https://m.media-amazon.com/images/I/71abc._AC_UF894,1000_QL80_.jpg')).toBe('https://m.media-amazon.com/images/I/71abc.jpg');
    expect(toOriginalImageUrl('https://m.media-amazon.com/images/I/41x+Y._SX38_SY50_CR,0,0,38,50_.jpg')).toBe('https://m.media-amazon.com/images/I/41x+Y.jpg');
    expect(toOriginalImageUrl('https://m.media-amazon.com/images/I/71abc.jpg')).toBe('https://m.media-amazon.com/images/I/71abc.jpg');
    expect(toOriginalImageUrl('https://m.media-amazon.com/images/I/71abc._AC_SL1500_.png?x=1')).toBe('https://m.media-amazon.com/images/I/71abc.png');
  });

  it('derives ids and extensions', () => {
    expect(imageId('https://m.media-amazon.com/images/I/71ab%2BC._AC_.jpg')).toBe('71ab+C');
    expect(extFromUrl('https://x/images/I/a.JPEG')).toBe('jpg');
    expect(extFromUrl('https://x/images/I/a.png')).toBe('png');
  });

  it('normalises entries: hiRes first, large fallback, de-dup by id, skips junk', () => {
    const imgs = normaliseImages([
      { hiRes: null, large: 'https://m.media-amazon.com/images/I/A1._AC_.jpg', variant: 'MAIN' },
      { hiRes: 'https://m.media-amazon.com/images/I/A1._AC_SL1500_.jpg', variant: 'PT01' },
      { hiRes: 'https://m.media-amazon.com/images/I/B2._AC_SL1500_.jpg', variant: 'PT02' },
      { large: 'https://m.media-amazon.com/images/G/01/grey-pixel.gif' },
      { large: 'https://example.com/images/I/C3.jpg' },
    ]);
    expect(imgs.map((i) => [i.position, i.slot, i.url])).toEqual([
      [1, 'MAIN', 'https://m.media-amazon.com/images/I/A1.jpg'],
      [2, 'PT02', 'https://m.media-amazon.com/images/I/B2.jpg'],
    ]);
    expect(imgs[0].thumbUrl).toBe('https://m.media-amazon.com/images/I/A1._SL160_.jpg');
  });

  it('classifies video URLs', () => {
    expect(videoKind('https://m.media-amazon.com/x/default.jobtemplate.hls.m3u8')).toBe('hls');
    expect(videoKind('https://m.media-amazon.com/x/a.mp4?y=1')).toBe('mp4');
    expect(videoKind('https://m.media-amazon.com/x/a.jpg')).toBeNull();
  });
});
