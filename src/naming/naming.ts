// File and ZIP naming (context.md §7, Appendix A).

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_SEGMENT = 120;

/** Slugify one dimension value: `5.7" x 8.3"` -> `5.7in-x-8.3in`. Keeps non-Latin letters and emoji. */
export function slugify(value: unknown, maxLen = 60): string {
  let s = String(value ?? '')
    .replace(/\\"/g, '"') // undo leftover JSON escaping (\" -> ")
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip accents
    .normalize('NFC') // re-compose scripts like Japanese kana that NFKD split apart
    .replace(/(\d+(?:\.\d+)?)\s*["”″]/g, '$1in') // 5.7" -> 5.7in
    .replace(/(\d+(?:\.\d+)?)\s*['’′]/g, '$1ft') // 6'   -> 6ft
    .replace(/&/g, 'and')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '') // illegal on Windows/macOS
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  if ([...s].length > maxLen) s = [...s].slice(0, maxLen).join('').replace(/[-.]+$/g, '');
  if (RESERVED.test(s)) s = '_' + s;
  return s;
}

/** ["Black", "5.7\" x 8.3\""] -> "Black_5.7in-x-8.3in"; [] -> "default". */
export function variationSlug(dims: string[] | undefined | null): string {
  const parts = (dims || []).map((d) => slugify(d)).filter(Boolean);
  return parts.length ? parts.join('_') : 'default';
}

/** Give later duplicates `_2`, `_3`, ... (§7.4). Returns slugs in the same order. */
export function uniqueSlugs(slugs: string[]): string[] {
  const seen = new Map<string, number>();
  return slugs.map((s) => {
    const key = s.toLowerCase();
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n === 1 ? s : `${s}_${n}`;
  });
}

export function padIndex(i: number, total: number): string {
  return String(i).padStart(total > 99 ? 3 : 2, '0');
}

export type TemplateCtx = Partial<
  Record<
    'asin' | 'variation' | 'index' | 'slot' | 'ext' | 'parent_asin' | 'marketplace' | 'date' | 'count',
    string | number
  >
>;

export function renderTemplate(tpl: string, ctx: TemplateCtx): string {
  return tpl.replace(/\{(\w+)\}/g, (_, k: string) => String((ctx as Record<string, unknown>)[k] ?? ''));
}

/**
 * Render a template into a safe single path segment: drops illegal characters, collapses the
 * separators left behind by empty tokens (`B0X__video-01` -> `B0X_video-01`) and caps the length
 * while keeping the extension.
 */
export function renderFileName(tpl: string, ctx: TemplateCtx): string {
  let name = renderTemplate(tpl, ctx)
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/_{2,}/g, '_')
    .replace(/-{2,}/g, '-')
    .replace(/[_-]+\./g, '.')
    .replace(/^[_\-.\s]+|[_\-\s]+$/g, '');
  return capSegment(name || 'file');
}

export function capSegment(name: string, max = MAX_SEGMENT): string {
  const chars = [...name];
  if (chars.length <= max) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : '';
  const base = [...name.slice(0, name.length - ext.length)].slice(0, max - [...ext].length).join('');
  return base.replace(/[_\-.]+$/g, '') + ext;
}

/** Inside one ZIP: `x.jpg`, `x.jpg` -> `x.jpg`, `x_2.jpg`. Case-insensitive like Windows/macOS. */
export function dedupeName(name: string, used: Set<string>): string {
  let candidate = name;
  let n = 2;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  while (used.has(candidate.toLowerCase())) candidate = `${base}_${n++}${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

/** Folder name typed by the user in Settings -> safe relative path for chrome.downloads. */
export function sanitizeFolder(folder: string): string {
  return String(folder || '')
    .split(/[\\/]+/)
    .map((p) => p.replace(/[<>:"|?*\u0000-\u001f]/g, '').trim().replace(/^\.+|\.+$/g, ''))
    .filter((p) => p && p !== '..')
    .map((p) => (RESERVED.test(p) ? '_' + p : p))
    .join('/');
}

export function todayIso(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
