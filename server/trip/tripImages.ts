/**
 * PLAN MY TRIP - sightseeing photos for the quotation.
 *
 * OWNER 3 Dec: "images v add krna sightseeing ka jiss se pdf wonderful dikhe".
 *
 * Rules:
 *  - a photo must be of the real place we name. Nothing stock, nothing generated: the picture is looked up by
 *    the attraction's own name on Wikipedia and served from Wikimedia Commons;
 *  - the licence travels with the picture. We read the Commons metadata and print the author and licence under
 *    the photo, because most Commons images are CC BY-SA and attribution is part of using them;
 *  - a miss is normal. Many small sights have no article, and a plan is still a plan without a photo, so the
 *    caller draws nothing rather than a grey box;
 *  - the lookup runs in a CHILD process. Measured on the real pipeline: after the metasearch sweep the parent
 *    process cannot complete an outbound fetch at all (22 s then TypeError, while a fresh process answers in
 *    under a second), because the sweep leaves the shared undici pool saturated. A short-lived child keeps the
 *    photo step reliable and cannot stall the plan itself.
 */
import { execFile } from 'node:child_process';
import { cacheGet, cachePut } from '../common/cache';
import { log } from '../common/logger';

export interface SightImage {
  /** What the photo shows (the attraction name we asked for). */
  label: string;
  bytes: Buffer;
  /** Ready-to-print attribution line. */
  credit: string;
  /** Where a reader can check it. */
  pageUrl: string;
}

interface Hit { name: string; title?: string; url?: string; credit?: string; pageUrl?: string; b64?: string; err?: string }

const CACHE_TTL = 30 * 24 * 60 * 60;
const CHILD_TIMEOUT_MS = 130_000;
const MAX_IMAGES = 5;

/** The worker: search Wikipedia, read the Commons licence, download the bytes, answer as JSON on stdout. */
const CHILD_CODE = `
const UA = 'Try1SecondBot/1.0 (+https://www.try1second.com; trip planning photos)';
const names = JSON.parse(process.argv[1] || '[]');
const j = async (url) => {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), 9000);
  try { const r = await fetch(url, { headers: { 'User-Agent': UA } }); clearTimeout(t); return r.ok ? await r.json() : null; }
  catch { clearTimeout(t); return null; }
};
const strip = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/\\s+/g, ' ').trim();
const creditOf = async (fileTitle) => {
  if (!fileTitle) return null;
  const api = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=extmetadata' +
    '&iiextmetadatafilter=Artist|LicenseShortName|Credit&titles=' + encodeURIComponent(fileTitle);
  const json = await j(api);
  const info = Object.values(json?.query?.pages || {})[0] || {};
  const meta = info?.imageinfo?.[0]?.extmetadata || {};
  const artist = strip(meta.Artist?.value || meta.Credit?.value || '')
    .replace(/^original image:\\s*/i, '').replace(/^(photo|image)\\s*(by|:)\\s*/i, '')
    .split(/\\.\\s|,\\s(?=[A-Z])/)[0].slice(0, 48).trim();
  const licence = strip(meta.LicenseShortName?.value || '');
  return 'Photo: ' + (artist || 'Wikimedia Commons') + ' \\u00b7 ' + (licence || 'Wikimedia Commons');
};
const STOP = new Set(['and','the','with','from','tour','day','beach','walk','city','fort','temple','island','islands','park','lake','palace','museum','market','garden','viewpoint','sunset']);
const words = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9\\s]/g, ' ').split(/\\s+/).filter((w) => w.length >= 3);
const same = (title, asked) => {
  const tw = new Set(words(title)); const aw = words(asked);
  if (!tw.size || !aw.length) return false;
  const d = aw.filter((w) => !STOP.has(w)); const pool = d.length ? d : aw;
  if (pool.some((w) => tw.has(w))) return true;
  const t = String(title || '').toLowerCase();
  return pool.some((w) => w.length >= 4 && t.includes(w));
};
const fetchPhoto = async (q) => {
  const search = 'https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search' +
    '&gsrsearch=' + encodeURIComponent(q) + '&gsrlimit=3&prop=pageimages&piprop=thumbnail|name' +
    '&pithumbsize=900&pilicense=any';
  const json = await j(search);
  const pages = Object.values(json?.query?.pages || {}).sort((a, b) => (a.index || 9) - (b.index || 9));
  return pages.filter((p) => p?.thumbnail?.source);
};
const one = async (name) => {
  try {
    const queries = Array.isArray(name) ? name : [name];
    for (const q of queries) {
      const pages = await fetchPhoto(q);
      for (const page of pages) {
        // A film or an article that merely mentions the place is not a photo of the place: fall through.
        if (!same(String(page?.title || ''), q)) continue;
        const url = page.thumbnail.source;
        const credit = await creditOf(page?.pageimage ? 'File:' + page.pageimage : '');
        const c = new AbortController(); const t = setTimeout(() => c.abort(), 12000);
        let b64 = null;
        try {
          const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: c.signal });
          clearTimeout(t);
          if (r.ok) { const buf = Buffer.from(await r.arrayBuffer()); if (buf.length > 20000 && buf.length < 3000000) b64 = buf.toString('base64'); }
        } catch { clearTimeout(t); }
        if (!b64) continue;
        return { name: queries[0], query: q, title: String(page?.title || ''), url, credit,
          pageUrl: page?.title ? 'https://en.wikipedia.org/wiki/' + encodeURIComponent(String(page.title).replace(/ /g, '_')) : '', b64 };
      }
    }
    return { name: queries[0], err: 'no photo' };
  } catch (e) { return { name: Array.isArray(name) ? name[0] : name, err: String(e && e.message || e) }; }
};
(async () => {
  const out = [];
  for (let i = 0; i < names.length; i += 4) {
    const batch = await Promise.all(names.slice(i, i + 4).map(one));
    out.push(...batch);
  }
  process.stdout.write(JSON.stringify(out));
})();
`;

/** Does the article title plausibly describe the attraction we asked for? */
function sameSubject(title: string, asked: string): boolean {
  const STOP = new Set(['and', 'the', 'with', 'from', 'tour', 'day', 'beach', 'walk', 'city', 'fort', 'temple',
    'island', 'islands', 'park', 'lake', 'palace', 'museum', 'market', 'garden', 'viewpoint', 'sunset']);
  const words = (t: string) => String(t || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  const titleWords = new Set(words(title));
  const askedWords = words(asked);
  if (!titleWords.size || !askedWords.length) return false;
  // "Wat Pho reclining Buddha" -> article "Wat Pho": a short proper name is a real match, so do not require
  // four letters and do not throw away short place words. Only generic travel words are ignored.
  const distinctive = askedWords.filter((w) => !STOP.has(w));
  const pool = distinctive.length ? distinctive : askedWords;
  if (pool.some((w) => titleWords.has(w))) return true;
  // Fall back to a containment test, which catches "Phi Phi islands" vs "Ko Phi Phi Le".
  const t = String(title || '').toLowerCase();
  return pool.some((w) => w.length >= 4 && t.includes(w));
}

/**
 * An itinerary line is a sentence ("Calangute and Baga beach evening", "Dudhsagar Falls day trip"), and Wikipedia
 * has articles for places, not sentences. Try the line as written, then with the filler stripped, then each
 * named place on its own, always keeping the destination out of it so a wrong city cannot slip in.
 */
export function photoQueries(line: string): string[] {
  const clean = String(line || '').replace(/\s+/g, ' ').trim();
  const FILLER = /\b(day trip|half day|full day|evening|morning|sunset|sunrise|afternoon|night|visit|tour|walk|stroll|experience|excursion|ride|cruise|transfer|and the lighthouse)\b/gi;
  const stripped = clean.replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
  const parts = stripped.split(/\s+(?:and|&)\s+|,\s*/i).map((p) => p.trim()).filter((p) => p.length >= 4);
  // "Calangute and Baga beach": the trailing generic word belongs to every part.
  const tail = (stripped.match(/\b(beach|falls|fort|temple|market|lake|palace|museum|church|cliffs?)\s*$/i) || [])[1];
  const withTail = parts.map((p) => (tail && !new RegExp(`\\b${tail}\\b`, 'i').test(p) ? `${p} ${tail}` : p));
  return [...new Set([clean, stripped, ...withTail, ...parts].filter((q) => q.length >= 4))].slice(0, 5);
}

/** The caption is the sight, not the schedule slot: "Dudhsagar Falls day trip" -> "Dudhsagar Falls". */
export function photoLabel(line: string): string {
  const cleaned = String(line || '').replace(/\s+\b(day trip|half day|full day|evening|morning|sunset|sunrise|afternoon|night)\b\s*$/i, '').trim();
  return cleaned.length >= 3 ? cleaned : String(line || '').trim();
}

function runChild(names: Array<string[] | string>): Promise<Hit[]> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['-e', CHILD_CODE, JSON.stringify(names)],
      { timeout: CHILD_TIMEOUT_MS, maxBuffer: 40 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          log.warn('Trip', 'photo child failed', { error: err.message.slice(0, 160) });
          return resolve([]);
        }
        try {
          const parsed = JSON.parse(String(stdout || '[]'));
          resolve(Array.isArray(parsed) ? parsed : []);
        } catch {
          resolve([]);
        }
      },
    );
  });
}

/** Photos for a list of attraction names, in order, best effort, at most `limit`. */
export async function sightImages(names: string[], limit = MAX_IMAGES): Promise<SightImage[]> {
  const wanted = [...new Set(names.map((n) => String(n || '').trim()).filter((n) => n.length >= 3))].slice(0, Math.min(limit, MAX_IMAGES));
  if (!wanted.length) return [];

  // Photos are stable; a repeat plan for the same sights must not hit the network again.
  const cacheKey = `trip:photos:${wanted.map((n) => n.toLowerCase().slice(0, 40)).join('|')}`.slice(0, 180);
  const cached = await cacheGet<Array<{ label: string; credit: string; pageUrl: string; b64: string }>>(cacheKey);
  if (cached.value?.length) {
    return cached.value.map((c) => ({ label: c.label, credit: c.credit, pageUrl: c.pageUrl, bytes: Buffer.from(c.b64, 'base64') }));
  }

  const hits = await runChild(wanted.map((n) => photoQueries(n)));
  const good: SightImage[] = [];
  for (const hit of hits) {
    if (!hit?.b64 || !hit.url) continue;
    // A fuzzy search happily returns SOME article for nonsense, and a photo of the wrong place is worse than none.
    if (!sameSubject(String(hit.title || ''), String((hit as any).query || hit.name))) continue;
    good.push({
      label: photoLabel(hit.name),
      bytes: Buffer.from(hit.b64, 'base64'),
      credit: hit.credit || 'Photo: Wikimedia Commons',
      pageUrl: hit.pageUrl || '',
    });
  }
  if (good.length) {
    cachePut(cacheKey, good.map((g) => ({ label: g.label, credit: g.credit, pageUrl: g.pageUrl, b64: g.bytes.toString('base64') })), CACHE_TTL, CACHE_TTL);
  }
  return good;
}
