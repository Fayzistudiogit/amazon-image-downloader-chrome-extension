// Single source of truth for the marketplaces the extension runs on (context.md §6.1).
export const AMAZON_TLDS = [
  'com', 'ca', 'com.mx', 'com.br', 'co.uk', 'de', 'fr', 'it', 'es', 'nl', 'se', 'pl', 'ie',
  'com.be', 'com.tr', 'ae', 'sa', 'eg', 'in', 'co.jp', 'sg', 'com.au',
];

export const AMAZON_MATCHES = AMAZON_TLDS.map((t) => `https://*.amazon.${t}/*`);

// Amazon's media CDNs. media-amazon.com is the current one; ssl-images-amazon.com still
// appears on some older listings.
export const CDN_MATCHES = ['https://*.media-amazon.com/*', 'https://*.ssl-images-amazon.com/*'];
