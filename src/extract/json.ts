// Pull JSON values out of inline <script> text (context.md Appendix A).
// Amazon mixes quote styles for KEYS ('colorImages' vs "colorImages"); the VALUE we take must be strict JSON.

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Index of the matching close bracket for the `{`/`[` at `start`, or -1.
 * Understands both "double" and 'single' quoted strings, so it works on strict JSON and on
 * JS object literals with single-quoted keys (a `'` never appears outside a string in JSON).
 */
export function matchBracket(src: string, start: number): number {
  const open = src[start];
  const close = open === '{' ? '}' : open === '[' ? ']' : null;
  if (!close) return -1;
  let depth = 0;
  let quote = '';
  let esc = false;
  for (let j = start; j < src.length; j++) {
    const c = src[j];
    if (quote) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) return c === close ? j : -1;
    }
  }
  return -1;
}

function tryParse<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** First JSON object/array following `"key":` (or `'key':`) at or after `from`. Null if absent or not strict JSON. */
export function extractJsonAfterKey<T = unknown>(src: string, key: string, from = 0): T | null {
  const re = new RegExp(`["']${escapeRe(key)}["']\\s*:\\s*`, 'g');
  re.lastIndex = Math.max(0, from);
  const m = re.exec(src);
  if (!m) return null;
  const i = m.index + m[0].length;
  const end = matchBracket(src, i);
  if (end < 0) return null;
  return tryParse<T>(src.slice(i, end + 1));
}

/** Every strict-JSON object/array that follows `key:` anywhere in `src`, in source order. */
export function extractAllJsonAfterKey<T = unknown>(src: string, key: string): T[] {
  const re = new RegExp(`["']${escapeRe(key)}["']\\s*:\\s*`, 'g');
  const out: T[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const i = m.index + m[0].length;
    const end = matchBracket(src, i);
    if (end < 0) continue;
    const v = tryParse<T>(src.slice(i, end + 1));
    if (v !== null) out.push(v);
  }
  return out;
}

/**
 * Read the top-level entries of a JS object literal starting at `start` (a `{`).
 * Keys may be 'single' or "double" quoted (or bare identifiers); each value is returned
 * parsed when it is strict JSON, otherwise skipped. Used for blocks like
 * `'colorImages': { 'initial': [ ...strict JSON... ] }` that JSON.parse rejects as a whole.
 */
export function parseLooseObject(src: string, start: number): Record<string, unknown> | null {
  if (src[start] !== '{') return null;
  const end = matchBracket(src, start);
  if (end < 0) return null;
  const out: Record<string, unknown> = {};
  let i = start + 1;
  const ws = () => {
    while (i < end && /[\s,]/.test(src[i])) i++;
  };
  while (i < end) {
    ws();
    if (i >= end) break;
    let key: string;
    const q = src[i];
    if (q === '"' || q === "'") {
      let j = i + 1;
      while (j < end && src[j] !== q) j += src[j] === '\\' ? 2 : 1;
      const body = src.slice(i + 1, j);
      key = q === '"' ? (tryParse<string>(`"${body}"`) ?? unescapeJsString(body)) : unescapeJsString(body);
      i = j + 1;
    } else {
      const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, i + 200));
      if (!m) return out;
      key = m[0];
      i += m[0].length;
    }
    while (i < end && /\s/.test(src[i])) i++;
    if (src[i] !== ':') return out;
    i++;
    while (i < end && /\s/.test(src[i])) i++;
    let valEnd: number;
    if (src[i] === '{' || src[i] === '[') {
      valEnd = matchBracket(src, i);
      if (valEnd < 0) return out;
    } else if (src[i] === '"' || src[i] === "'") {
      const vq = src[i];
      let j = i + 1;
      while (j < end && src[j] !== vq) j += src[j] === '\\' ? 2 : 1;
      valEnd = j;
    } else {
      let j = i;
      while (j < end && src[j] !== ',' && src[j] !== '}') j++;
      valEnd = j - 1;
    }
    const raw = src.slice(i, valEnd + 1).trim();
    let v: unknown = tryParse(raw);
    if (v === null && raw.startsWith("'")) v = unescapeJsString(raw.slice(1, -1));
    if (v !== null || raw === 'null') out[key] = v;
    i = valEnd + 1;
  }
  return out;
}

/** Every object literal that follows `key:` (loose keys allowed), parsed with parseLooseObject. */
export function extractAllLooseObjects(src: string, key: string): Record<string, unknown>[] {
  const re = new RegExp(`["']${escapeRe(key)}["']\\s*:\\s*(?=\\{)`, 'g');
  const out: Record<string, unknown>[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const obj = parseLooseObject(src, m.index + m[0].length);
    if (obj) out.push(obj);
  }
  return out;
}

/** Scalar string value following `"key":` (e.g. "currentAsin" : "B0..."). */
export function extractStringAfterKey(src: string, key: string): string | null {
  const re = new RegExp(`["']${escapeRe(key)}["']\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*')`);
  const m = re.exec(src);
  if (!m) return null;
  const raw = m[1];
  if (raw.startsWith('"')) return tryParse<string>(raw);
  return unescapeJsString(raw.slice(1, -1));
}

/** Decode the body of a JS string literal (without the surrounding quotes). */
export function unescapeJsString(body: string): string {
  return body.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_, e: string) => {
    if (e[0] === 'u') {
      const hex = e[1] === '{' ? e.slice(2, -1) : e.slice(1);
      return String.fromCodePoint(parseInt(hex, 16));
    }
    if (e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
    switch (e) {
      case 'n': return '\n';
      case 'r': return '\r';
      case 't': return '\t';
      case 'b': return '\b';
      case 'f': return '\f';
      case 'v': return '\v';
      case '0': return '\0';
      case '\n': return '';
      default: return e; // \\ \' \" \/ and anything else
    }
  });
}

/**
 * Some image data is shipped as `jQuery.parseJSON('{...}')`: JSON inside a single-quoted JS string,
 * so its escapes are doubled. Decode those string literals so the normal extractors can read them.
 * VERIFY against live pages (context.md §6.4 alternative).
 */
export function decodeParseJsonLiterals(src: string): string {
  const out: string[] = [];
  const re = /parseJSON\(\s*'((?:[^'\\]|\\[\s\S])*)'\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) out.push(unescapeJsString(m[1]));
  return out.join('\n');
}
