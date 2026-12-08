// ASIN and marketplace detection (context.md §6.1).

export const AMAZON_TLDS = [
  'com', 'ca', 'com.mx', 'com.br', 'co.uk', 'de', 'fr', 'it', 'es', 'nl', 'se', 'pl', 'ie',
  'com.be', 'com.tr', 'ae', 'sa', 'eg', 'in', 'co.jp', 'sg', 'com.au',
] as const;

export function asinFromUrl(url: string): string | null {
  const m = String(url).match(
    /(?:\/dp\/|\/gp\/product\/|\/gp\/aw\/d\/|\/ASIN\/)([A-Z0-9]{10})(?:[/?#]|$)/i,
  );
  return m ? m[1].toUpperCase() : null;
}

export function isAsin(s: unknown): s is string {
  return typeof s === 'string' && /^[A-Z0-9]{10}$/.test(s);
}

/** "www.amazon.co.uk" -> "co.uk"; null if not a supported Amazon storefront. */
export function marketplaceFromHost(host: string): string | null {
  const h = host.toLowerCase();
  // Longest TLD first so "com.au" wins over "com".
  const sorted = [...AMAZON_TLDS].sort((a, b) => b.length - a.length);
  for (const tld of sorted) {
    if (h === `amazon.${tld}` || h.endsWith(`.amazon.${tld}`)) return tld;
  }
  return null;
}

export function isAmazonUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && marketplaceFromHost(u.hostname) !== null;
  } catch {
    return false;
  }
}

export function isProductUrl(url: string): boolean {
  return isAmazonUrl(url) && asinFromUrl(url) !== null;
}

export function productUrl(origin: string, asin: string): string {
  return `${origin}/dp/${asin}?th=1&psc=1`;
}
