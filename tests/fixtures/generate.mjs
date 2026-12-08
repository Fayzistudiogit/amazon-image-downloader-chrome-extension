// Generates SYNTHETIC fixture pages that mimic the Amazon markup described in context.md §6.
// They exercise the extractors' logic. They are NOT a substitute for real saved pages:
// save live listings next to these (see tests/fixtures/README.md) and add assertions for them.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const img = (id, mod = '_AC_SL1500_') => `https://m.media-amazon.com/images/I/${id}.${mod}.jpg`;

function entry(id, variant) {
  return {
    hiRes: img(id),
    thumb: img(id, '_AC_US40_'),
    large: img(id, '_AC_'),
    main: { [img(id, '_AC_SX679_')]: [679, 679], [img(id, '_AC_SX425_')]: [425, 425] },
    variant,
    lowRes: null,
    shoppableScene: null,
  };
}

function gallery(prefix, n) {
  return Array.from({ length: n }, (_, i) => entry(`${prefix}${String(i).padStart(2, '0')}abc`, i === 0 ? 'MAIN' : `PT${String(i).padStart(2, '0')}`));
}

function atf(entries, { videos = [], landing = 'initial' } = {}) {
  // Mimics ImageBlockATF: single-quoted keys around strict-JSON values.
  return `P.when('A').register("ImageBlockATF", function(A){
    var data = {
      'enableS2WithoutS1': false,
      'notShowVideoCount': false,
      'colorImages': { '${landing}': ${JSON.stringify(entries)}},
      'colorToAsin': {'initial': {}},
      'holderRatio': 1.0,
      'holderMaxHeight': 700,
      'heroImage': {'initial': []},
      'heroVideo': {'initial': []},
      'spin360ColorData': {'initial': {}},
      'spin360ColorEnabled': {'initial': 0},
      'spin360ConfigEnabled': false,
      'spin360LazyLoadEnabled': false,
      'dimensionIngressEnabled': false,
      'dimensionIngressThumbURL': {'initial': ''},
      'playVideoInImmersiveView': true,
      'useTabbedImmersiveView': true,
      'totalVideoCount': '${videos.length}',
      'videoIngressATFSlateThumbURL': '',
      'mediaTypeCount': '${videos.length}',
      'atfEnhancedHoverOverlay': true,
      'winningAsin': 'X',
      'weblabs': {},
      'aibExp3Layout': 1,
      'aibRuleName': 'frank-powered',
      'acEnabled': true,
      'dp60VideoPosition': 0,
      'dp60VariantList': '',
      'dp60VideoThumb': '',
      'dp60MainImage': '',
      'imageBlockRenderingStartTime': Date.now(),
      'additionalNumberOfImageAlts': 0,
      'shoppableSceneWeblabEnabled': false,
      'unrolledImageBlockTreatment': 0,
      'additionalImagesTreatment': 1,
      'landingAsinColor': '${landing}',
      'videos': ${JSON.stringify(videos)}
    };
    A.trigger('P.AboveTheFold');
    return data;
  });`;
}

function twister({ current, parent, dims, labels, values, display, avv }) {
  const data = {
    currentAsin: current,
    parentAsin: parent,
    dimensions: dims,
    dimensionsDisplay: labels,
    variationDisplayLabels: Object.fromEntries(dims.map((d, i) => [d, labels[i]])),
    variationValues: values,
  };
  if (display) data.dimensionValuesDisplayData = display;
  if (avv) data.asinVariationValues = avv;
  // JSON.stringify produces the escaped quotes (\") that tripped the competitor.
  return `P.register('twister-js-init-dpx-data', function() {
    var dataToReturn = ${JSON.stringify(data, null, 1)};
    return dataToReturn;
  });`;
}

function page({ title, scripts, body = '', asinInput }) {
  return `<!doctype html><html lang="en-us"><head><meta charset="utf-8"><title>${title}</title>
<script src="https://images-na.ssl-images-amazon.com/images/I/fake.js"></script></head>
<body>
<input type="hidden" id="ASIN" name="ASIN" value="${asinInput ?? ''}">
<span id="productTitle" class="a-size-large">   ${title}   </span>
${body}
${scripts.map((s) => `<script type="text/javascript">${s}</script>`).join('\n')}
</body></html>`;
}

// 1. No variations ------------------------------------------------------------
writeFileSync(
  join(dir, 'no-variations.html'),
  page({ title: 'Stainless Steel Water Bottle, 32 oz', asinInput: 'B0NOVAR001', scripts: [atf(gallery('NV', 7))] }),
);

// 2. One dimension (color), with an embedded name->gallery map in parseJSON('…') --------
{
  const colors = ['Black', "Baby's Breath", 'Rosé Pink'];
  const asins = ['B0COLOR001', 'B0COLOR002', 'B0COLOR003'];
  const btf = {
    dataInJson: null,
    airyConfigEnabled: false,
    colorImages: Object.fromEntries(colors.map((c, i) => [c, gallery(`C${i}`, 5)])),
    colorToAsin: Object.fromEntries(colors.map((c, i) => [c, { asin: asins[i] }])),
    heroImages: {},
  };
  const literal = JSON.stringify(btf).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  writeFileSync(
    join(dir, 'one-dimension.html'),
    page({
      title: 'Cotton Throw Pillow Cover',
      asinInput: asins[1],
      scripts: [
        atf(gallery('C1', 5)),
        `P.when('A').register("ImageBlockBTF", function(A){ var obj = jQuery.parseJSON('${literal}'); return obj; });`,
        twister({
          current: asins[1],
          parent: 'B0COLORPAR',
          dims: ['color_name'],
          labels: ['Color'],
          values: { color_name: colors },
          display: Object.fromEntries(asins.map((a, i) => [a, [colors[i]]])),
        }),
      ],
    }),
  );
}

// 3. Two dimensions like the competitor screenshot (8 children, 9 images each) ------
{
  const colors = ['Black', 'Tiffani Blue', 'Pink', 'Green'];
  const sizes = ['5.7" x 8.3"', '8.5" x 11"'];
  const asins = ['B0DHGF9KV5', 'B0DHGG5633', 'B0DHGG7NN1', 'B0DHGG7NN2', 'B0DHGG7NN3', 'B0DHGG7NN4', 'B0DHGG7NN5', 'B0DHGG7NN6'];
  const display = {};
  // Deliberately shuffled key order: the extractor must sort by Amazon's value order.
  const combos = [];
  for (const c of colors) for (const s of sizes) combos.push([c, s]);
  combos.forEach((cv, i) => (display[asins[i]] = cv));
  const shuffled = Object.fromEntries(Object.entries(display).reverse());
  writeFileSync(
    join(dir, 'two-dimensions.html'),
    page({
      title: 'Spiral Notebook Planner',
      asinInput: asins[0],
      scripts: [
        atf(gallery('TD0', 9), {
          videos: [
            {
              creatorType: 'Seller',
              title: 'Notebook overview',
              isVideo: true,
              durationTimestamp: '0:42',
              durationSeconds: 42,
              url: 'https://m.media-amazon.com/images/S/vse-vms-transcoding-artifact-us-east-1-prod/abc123/default.jobtemplate.hls.m3u8',
              slateUrl: 'https://m.media-amazon.com/images/I/VIDslate01.SX522_.jpg',
              videoHeight: 1080,
              videoWidth: 1920,
              mediaObjectId: 'amzn1.vse.video.0abc',
            },
          ],
        }),
        twister({
          current: asins[0],
          parent: 'B0DHGPARNT',
          dims: ['color_name', 'size_name'],
          labels: ['Color', 'Size'],
          values: { color_name: colors, size_name: sizes },
          display: shuffled,
        }),
      ],
    }),
  );
}

// 4. Large apparel family (60 children) using asinVariationValues only ---------------
{
  const colors = ['Black', 'White', 'Heather Grey', 'Navy', 'Red', 'Forest Green', 'Maroon', 'Royal Blue', 'Gold', 'Purple'];
  const sizes = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];
  const avv = {};
  let n = 0;
  for (let c = 0; c < colors.length; c++)
    for (let s = 0; s < sizes.length; s++) avv[`B0APPAR${String(n++).padStart(3, '0')}`] = { color_name: String(c), size_name: String(s) };
  writeFileSync(
    join(dir, 'large-apparel.html'),
    page({
      title: "Men's Crew Neck T-Shirt",
      asinInput: 'B0APPAR014',
      scripts: [
        atf(gallery('AP', 6)),
        twister({ current: 'B0APPAR014', parent: 'B0APPARPAR', dims: ['color_name', 'size_name'], labels: ['Color', 'Size'], values: { color_name: colors, size_name: sizes }, avv }),
      ],
    }),
  );
}

// 5. Listing with an MP4 video found only by URL scan --------------------------------
writeFileSync(
  join(dir, 'with-video.html'),
  page({
    title: 'Electric Kettle',
    asinInput: 'B0VIDEO001',
    scripts: [
      atf(gallery('VD', 4)),
      `var vseData = {"related":"https:\\/\\/m.media-amazon.com\\/images\\/S\\/vse-vms-transcoding-artifact-us-east-1-prod\\/zz9\\/kettle_720.mp4","other":"x"};`,
    ],
  }),
);

// 6. Non-US marketplaces ------------------------------------------------------------
// .co.uk: newer imageGalleryData shape, no colorImages.
writeFileSync(
  join(dir, 'co-uk-gallery-data.html'),
  page({
    title: 'Ceramic Mug Set',
    asinInput: 'B0UKMUG001',
    scripts: [
      `var dpGallery = {"imageGalleryData":[{"mainUrl":"${img('UK01xyz', '_AC_SL1200_')}","thumbUrl":"${img('UK01xyz', '_AC_US40_')}","dimensions":[1200,1200]},{"mainUrl":"${img('UK02xyz', '_AC_SL1200_')}","thumbUrl":"${img('UK02xyz', '_AC_US40_')}","dimensions":[1200,900]}]};`,
    ],
  }),
);
// .de: no script data at all, DOM fallback only.
writeFileSync(
  join(dir, 'de-dom-only.html'),
  page({
    title: 'Küchenwaage Digital',
    asinInput: 'B0DEWAAGE1',
    scripts: ['var unrelated = 1;'],
    body: `<div id="imgTagWrapperId"><img id="landingImage" src="${img('DE01qwe', '_AC_SX425_')}"
      data-old-hires="${img('DE01qwe', '_AC_SL1500_')}"
      data-a-dynamic-image='{"${img('DE01qwe', '_AC_SX425_')}":[425,425],"${img('DE01qwe', '_AC_SX679_')}":[679,679]}'></div>
    <div id="altImages"><ul>
      <li class="item imageThumbnail"><img src="${img('DE01qwe', '_AC_US40_')}"></li>
      <li class="item imageThumbnail"><img src="${img('DE02qwe', '_AC_US40_')}"></li>
      <li class="item videoThumbnail"><img src="${img('DEvid1', '_AC_US40_')}"></li>
      <li class="item imageThumbnail"><img src="${img('DE03qwe', '_SX38_SY50_CR,0,0,38,50_')}"></li>
    </ul></div>`,
  }),
);

// CAPTCHA page ---------------------------------------------------------------------
writeFileSync(
  join(dir, 'captcha.html'),
  `<!doctype html><html><body><h4>Enter the characters you see below</h4>
<form method="get" action="/errors/validateCaptcha" name=""><input type=hidden name="amzn" value="x"></form>
<p>For automated access to price change or offer listing change events, please refer to our MWS Subscription API. api-services-support@amazon.com</p></body></html>`,
);

console.log('fixtures written to', dir);
