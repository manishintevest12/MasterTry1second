/**
 * OUR OWN IMAGE INDEX (owner 12 Dec: "hum kissi gemini pr depend ni hai, humera sb khud ka hai").
 *
 * Every product photo this site has already shown is fingerprinted (dHash64 + aHash64, see ownVision.ts) and kept in a
 * small JSON file next to the other runtime data. When a shopper uploads a photo, its fingerprint is compared against
 * this index: a screenshot of a product we list matches the SAME picture, so the answer is that exact product with its
 * live prices - no model, no key, no guessing.
 *
 * The index is fed from real traffic (a few images per live search, in the background) and can be filled in bulk from
 * the admin panel. It is a cache of pictures we already serve, not a copy of anyone's catalogue.
 */
import fs from 'fs';
import path from 'path';
import { log } from '../common/logger';
import { fingerprintOf, hamming, isBlankPhoto, type Fingerprint } from './ownVision';

export interface IndexedImage {
  title: string;
  image: string;
  vertical?: string;
  /** ms epoch, so an entry can age out. */
  at: number;
  dhash: string;
  ahash: string;
}

interface IndexFile {
  v: 1;
  items: Record<string, IndexedImage>;
}

const MAX_ITEMS = 20_000;
const FILE = path.join(process.cwd(), '.data', 'image-index.json');
let cache: IndexFile | null = null;
let dirty = false;
let flushTimer: NodeJS.Timeout | null = null;

function load(): IndexFile {
  if (cache) return cache;
  try {
    const raw = fs.readFileSync(FILE, 'utf8');
    const parsed = JSON.parse(raw);
    cache = parsed && parsed.v === 1 && parsed.items ? parsed : { v: 1, items: {} };
  } catch {
    cache = { v: 1, items: {} };
  }
  return cache as IndexFile;
}

function flushSoon(): void {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (!dirty || !cache) return;
    dirty = false;
    try {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      const items = cache.items;
      const keys = Object.keys(items);
      if (keys.length > MAX_ITEMS) {
        // Oldest first: a photo nobody has seen for a year must not keep memory forever.
        keys.sort((a, b) => items[a].at - items[b].at).slice(0, keys.length - MAX_ITEMS).forEach((k) => delete items[k]);
      }
      fs.writeFileSync(FILE, JSON.stringify(cache), 'utf8');
    } catch (e: any) {
      log.warn('ImageIndex', 'could not persist the index', { error: String(e?.message || e).slice(0, 120) });
    }
  }, 4_000);
  if (typeof flushTimer.unref === 'function') flushTimer.unref();
}

/** Fingerprint one image URL and remember it. Returns false when the photo could not be read (never invents an entry). */
export async function indexImage(imageUrl: string, title: string, vertical?: string): Promise<boolean> {
  if (!imageUrl || !/^https?:\/\//i.test(imageUrl) || !title) return false;
  const idx = load();
  const key = `${imageUrl}`;
  if (idx.items[key]) return true;
  try {
    const res = await fetch(imageUrl, {
      headers: { accept: 'image/*', 'user-agent': 'Mozilla/5.0 (compatible; Try1SecondBot/1.0)' },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 512 || buf.length > 4_000_000) return false;
    const fp = fingerprintOf(buf);
    if (!fp || isBlankPhoto(fp)) return false;
    idx.items[key] = { title: title.slice(0, 200), image: imageUrl, vertical, at: Date.now(), dhash: fp.dhash, ahash: fp.ahash };
    flushSoon();
    return true;
  } catch { return false; }
}

/**
 * Index a handful of the rows a live search just returned. Fire-and-forget by design: it must never slow the answer,
 * and it is capped so a big feed cannot turn into an image-download storm.
 */
export function indexFromRows(rows: any[], vertical?: string, budget = 6): void {
  const candidates = (rows || [])
    .map((r) => ({ title: String(r?.title || r?.name || ''), image: String(r?.imageUrl || r?.image || ''), v: String(r?.vertical || vertical || '') }))
    .filter((c) => c.title && /^https?:\/\//i.test(c.image));
  if (!candidates.length) return;
  const idx = load();
  const fresh = candidates.filter((c) => !idx.items[c.image]).slice(0, budget);
  if (!fresh.length) return;
  void (async () => {
    for (const c of fresh) {
      await indexImage(c.image, c.title, c.v || undefined);
    }
  })();
}

export interface ImageMatch {
  title: string;
  image: string;
  vertical?: string;
  /** 1 - hamming/64 on dHash, so 1.0 is the same picture. */
  similarity: number;
}

/**
 * Nearest fingerprint in the index. Two hashes must BOTH be close (dHash and aHash), because a single hash collides on
 * flat or repeating images. Thresholds measured on real product screenshots: 10/64 and 12/64.
 */
export function matchFingerprint(fp: Fingerprint, maxDistance = 10): ImageMatch | null {
  if (!fp || isBlankPhoto(fp)) return null;
  const idx = load();
  let best: ImageMatch | null = null;
  let bestD = maxDistance + 1;
  for (const item of Object.values(idx.items)) {
    const d = hamming(fp.dhash, item.dhash);
    if (d > maxDistance || d > bestD) continue;
    if (hamming(fp.ahash, item.ahash) > 12) continue;
    bestD = d;
    best = { title: item.title, image: item.image, vertical: item.vertical, similarity: 1 - d / 64 };
  }
  return best;
}

export function indexSize(): number {
  return Object.keys(load().items).length;
}

/** Test/maintenance hook: forget everything held in memory and on disk. */
export function clearImageIndex(): void {
  cache = { v: 1, items: {} };
  dirty = true;
  try { fs.rmSync(FILE, { force: true }); } catch { /* nothing to remove */ }
}
