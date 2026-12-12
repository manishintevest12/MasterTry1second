/**
 * OWN VISION (owner 12 Dec 2026: "maine phle hi bola hai hum kissi gemini pr depend ni hai, humera sb khud ka hai").
 *
 * Image search with NO hosted model, NO API key and NO third party deciding what the photo is. Two engines, both ours:
 *
 *   1. FINGERPRINT (always on) - decode the photo and compute a difference hash (dHash64) plus an average hash. This is
 *      compared against the fingerprints of the product photos this site has already shown (imageIndex.ts). A shopper
 *      who uploads a screenshot of a product we list gets that EXACT product back, because it is the same picture.
 *   2. OCR (self-hosted, open-source tesseract) - read the words printed in the photo (a screenshot's title, a pack's
 *      brand and weight, a laptop's model line) and turn them into the query a shopper would type. The engine is the
 *      open-source tesseract wasm build, run on our own server; there is no network call to any model provider. When the
 *      package is not installed on the host, this engine reports itself unavailable and the fingerprint engine still
 *      works.
 *
 * WHAT IS NEVER DONE: guessing a product. A photo that matches nothing and reads no text returns ok:false with an
 * honest reason, and the UI asks for a link or a name instead.
 */
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { log } from '../common/logger';

export interface Gray9x8 { width: number; height: number; data: Uint8Array }

export interface Fingerprint {
  /** 64-bit difference hash, 16 hex chars. Stable across resize/compression. */
  dhash: string;
  /** 64-bit average hash, 16 hex chars: coarse brightness layout, used as a second opinion. */
  ahash: string;
  /** Average colour of the photo (0-255 per channel), for the "is this even a photo" sanity check. */
  rgb: [number, number, number];
  /** Standard deviation of the 8x8 grayscale grid: a flat photo has almost none, a real picture has plenty. */
  spread: number;
  width: number;
  height: number;
}

export interface OwnVisionResult {
  ok: boolean;
  /** What the engines understood, when they did. */
  query?: string;
  brand?: string;
  vertical?: string;
  /** Which engine produced the answer. */
  via?: 'fingerprint' | 'ocr';
  /** OCR's own confidence (0..1), or the fingerprint's similarity (1 - hamming/64). */
  confidence?: number;
  /** Raw text lines the OCR read (kept for the admin/debug view, never shown as a product name). */
  text?: string[];
  reason?: 'bad_image' | 'no_text' | 'no_match' | 'ocr_unavailable';
  note?: string;
}

const MAX_DIM = 1600;

function magicOf(buf: Buffer): 'jpeg' | 'png' | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  return null;
}

interface Rgba { width: number; height: number; data: Uint8Array }

/** Decode a JPEG or PNG into RGBA. Pure JS (jpeg-js / pngjs), so it runs anywhere Node runs. */
export function decodeRgba(buf: Buffer): Rgba | null {
  const kind = magicOf(buf);
  try {
    if (kind === 'jpeg') {
      const out: any = (jpeg as any).decode(buf, { useTArray: true, maxMemoryUsageInMB: 512, maxResolutionInMP: 40 });
      return { width: out.width, height: out.height, data: out.data as Uint8Array };
    }
    if (kind === 'png') {
      const out: any = PNG.sync.read(buf);
      return { width: out.width, height: out.height, data: out.data as Uint8Array };
    }
  } catch (e: any) {
    log.warn('OwnVision', 'decode failed', { kind, error: String(e?.message || e).slice(0, 120) });
  }
  return null;
}

/** Box-average resize straight into a small grayscale grid (9x8 for dHash, 8x8 for aHash). */
function resizeGray(img: Rgba, w: number, h: number): Gray9x8 {
  const data = new Uint8Array(w * h);
  const sw = img.width / w;
  const sh = img.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sh);
    const y1 = Math.min(img.height, Math.max(y0 + 1, Math.floor((y + 1) * sh)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sw);
      const x1 = Math.min(img.width, Math.max(x0 + 1, Math.floor((x + 1) * sw)));
      let sum = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * img.width + xx) * 4;
          // Rec. 601 luma, integer maths: 0.299R + 0.587G + 0.114B
          sum += (img.data[i] * 77 + img.data[i + 1] * 150 + img.data[i + 2] * 29) >> 8;
          n++;
        }
      }
      data[y * w + x] = n ? Math.round(sum / n) : 0;
    }
  }
  return { width: w, height: h, data };
}

function hex64(bits: boolean[]): string {
  let out = '';
  for (let i = 0; i < 64; i += 4) {
    const nibble = (bits[i] ? 8 : 0) | (bits[i + 1] ? 4 : 0) | (bits[i + 2] ? 2 : 0) | (bits[i + 3] ? 1 : 0);
    out += nibble.toString(16);
  }
  return out;
}

/** The fingerprint of a photo: dHash (adjacent-pixel gradient) + aHash (vs the mean) + average colour. */
export function fingerprintOf(buf: Buffer): Fingerprint | null {
  const img = decodeRgba(buf);
  if (!img || !img.width || !img.height) return null;
  const d = resizeGray(img, 9, 8);
  const dBits: boolean[] = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      dBits.push(d.data[y * 9 + x] > d.data[y * 9 + x + 1]);
    }
  }
  const a = resizeGray(img, 8, 8);
  let mean = 0;
  for (let i = 0; i < a.data.length; i++) mean += a.data[i];
  mean /= a.data.length;
  let variance = 0;
  for (let i = 0; i < a.data.length; i++) variance += (a.data[i] - mean) ** 2;
  variance /= a.data.length;
  const aBits: boolean[] = [];
  for (let i = 0; i < a.data.length; i++) aBits.push(a.data[i] > mean);
  // Average colour over a coarse 4x4 grid (cheap, and only used for the "blank photo" check).
  const c = resizeGray(img, 4, 4);
  let r = 0; let g = 0; let b = 0; let n = 0;
  for (let i = 0; i < img.data.length; i += 4 * 97) { r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; n++; }
  return {
    dhash: hex64(dBits),
    ahash: hex64(aBits),
    rgb: [n ? Math.round(r / n) : 0, n ? Math.round(g / n) : 0, n ? Math.round(b / n) : 0],
    spread: Math.sqrt(variance),
    width: img.width,
    height: img.height,
  };
}

/** Hamming distance between two 64-bit hex hashes. */
export function hamming(a: string, b: string): number {
  if (!a || !b || a.length !== b.length) return 64;
  let dist = 0;
  for (let i = 0; i < a.length; i++) {
    const x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    if (!x) continue;
    dist += (x & 1) + ((x >> 1) & 1) + ((x >> 2) & 1) + ((x >> 3) & 1);
  }
  return dist;
}

/**
 * A blank/one-colour photo (a screenshot of a white page, a pocket shot) cannot identify anything: the hash of a flat
 * image matches every other flat image. This keeps those out of the index and out of the results.
 */
export function isBlankPhoto(fp: Fingerprint): boolean {
  // A one-colour photo (a blank page, a pocket shot, a white screenshot) has almost no brightness spread. The hash
  // itself cannot tell: a flat image hashes to the same all-zero pattern as a simple two-tone graphic.
  return !Number.isFinite(fp.spread) || fp.spread < 6;
}

let ocrWorker: any = null;
let ocrTried = false;
let ocrInit: Promise<any> | null = null;

/**
 * Start the OCR engine in the background so the FIRST shopper who uploads a photo does not pay the engine's start-up
 * cost (measured: ~6-10 s of worker init on a cold process, then ~1-2 s per photo). Safe to call more than once; it
 * never throws and does nothing when the package is not installed on the host.
 */
export function warmOcr(): void {
  if (ocrWorker || ocrTried) return;
  void (async () => {
    try {
      const mod: any = await import('tesseract.js').catch(() => null);
      if (!mod?.createWorker) { ocrTried = true; return; }
      ocrInit = mod.createWorker('eng', 1, {
        ...(process.env.TESSDATA_PATH ? { langPath: process.env.TESSDATA_PATH } : {}),
        ...(process.env.TESS_CACHE_PATH ? { cachePath: process.env.TESS_CACHE_PATH } : {}),
        logger: () => { /* quiet */ },
      });
      ocrWorker = await ocrInit;
    } catch { ocrTried = true; }
  })();
}

/**
 * Self-hosted OCR. Returns the recognised lines, or null when the engine is not installed on this host (the caller
 * then answers honestly instead of pretending the photo was read).
 */
export async function readText(buf: Buffer, timeoutMs = 15_000): Promise<{ lines: string[]; confidence: number } | null> {
  try {
    if (!ocrWorker) {
      if (ocrInit) {
        ocrWorker = await ocrInit;
      } else {
        if (ocrTried) return null;
        ocrTried = true;
        const mod: any = await import('tesseract.js').catch(() => null);
        if (!mod?.createWorker) {
          log.info('OwnVision', 'OCR engine not installed on this host; fingerprint engine only');
          return null;
        }
        ocrWorker = await mod.createWorker('eng', 1, {
          ...(process.env.TESSDATA_PATH ? { langPath: process.env.TESSDATA_PATH } : {}),
          ...(process.env.TESS_CACHE_PATH ? { cachePath: process.env.TESS_CACHE_PATH } : {}),
          logger: () => { /* quiet: the request log already carries the latency */ },
        });
      }
    }
    const job = ocrWorker.recognize(buf);
    const res: any = await Promise.race([
      job,
      new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!res) return null;
    const text = String(res?.data?.text || '');
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length >= 3).slice(0, 40);
    const confidence = Number(res?.data?.confidence);
    return { lines, confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence / 100)) : 0.5 };
  } catch (e: any) {
    log.warn('OwnVision', 'OCR failed', { error: String(e?.message || e).slice(0, 140) });
    return null;
  }
}

const NOISE = /^(?:₹|rs\.?|mrp|price|offer|%|off|\d+%|\d+[.,]?\d*|free|delivery|add to cart|buy now|buy at|buy with|size|select|colour|color|rating|reviews?|in stock|out of stock|size chart|wishlist|share|visit store)$/i;
/** Store chrome that carries a price or a verb: never a product name, however many letters it has. */
const CHROME = /^(?:add to cart|buy\b|select\b|size chart|wishlist|share|visit store|delivery|emi\b|save\b|off\b|inclusive|taxes|selected colou?r|select colou?r|select size|match (?:green|black|blue|red|white|brown|pink|yellow)|similar products|you may also like|ratings?\b|reviews?\b|free delivery|easy returns?|bank offer|best price|price details)/i;

/**
 * Turn recognised lines into the words a shopper would type. Screenshots carry the product title on its own line and a
 * pile of chrome around it (price, "Add to cart", ratings), so the longest informative line wins and the junk is dropped.
 */
/** Brands we already price, used to split words OCR glues together ("ASUSROG" -> "ASUS ROG"). */
const KNOWN_BRANDS = [
  'asus', 'acer', 'apple', 'samsung', 'sony', 'lenovo', 'dell', 'hp', 'msi', 'xiaomi', 'redmi', 'realme',
  'oneplus', 'oppo', 'vivo', 'motorola', 'nokia', 'google', 'nothing', 'boat', 'noise', 'boult', 'jbl',
  'nike', 'adidas', 'puma', 'reebok', 'levis', 'zara', 'hm', 'myntra', 'ajio', 'fabindia', 'biba', 'w',
  'amul', 'tata', 'nestle', 'maggi', 'britannia', 'parle', 'mdh', 'everest', 'dabur', 'himalaya', 'nivea',
  'philips', 'bosch', 'lg', 'whirlpool', 'haier', 'godrej', 'voltas', 'crompton', 'havells', 'prestige',
  'pigeon', 'butterfly', 'bajaj', 'mahindra', 'titan', 'fastrack', 'casio', 'fossil',
];

/**
 * OCR glues adjacent words together and sprinkles quote/tilde artefacts ("~ASUSROG SirixG18"). This repairs what can be
 * repaired with evidence we already hold (a brand list of the products we price) and drops the noise, without inventing
 * a model number that was not read.
 */
function repairOcrLine(line: string): string {
  let out = line
    .replace(/^[~^`'"|_=+*•·]+\s*/g, '')
    .replace(/[`'"]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  // Split a glued run that starts or ends with a brand we know: "ASUSROG" -> "ASUS ROG", "SamsungGalaxy" -> "Samsung Galaxy".
  out = out.replace(/\b([A-Za-z]{4,})\b/g, (word) => {
    const lower = word.toLowerCase();
    for (const b of KNOWN_BRANDS) {
      if (lower.startsWith(b) && word.length > b.length + 1) {
        return `${word.slice(0, b.length)} ${word.slice(b.length)}`;
      }
      if (lower.endsWith(b) && word.length > b.length + 1) {
        return `${word.slice(0, word.length - b.length)} ${word.slice(word.length - b.length)}`;
      }
    }
    // Generic CamelCase split, but never inside an all-caps acronym.
    if (/[a-z]/.test(word)) return word.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
    return word;
  });
  return out.replace(/\s{2,}/g, ' ').trim();
}

export function queryFromText(lines: string[]): { query: string; brand?: string } | null {
  const clean = lines
    .map((l) => repairOcrLine(l))
    .map((l) => l.replace(/[|•·]+/g, ' ').replace(/\s{2,}/g, ' ').trim())
    .filter((l) => l.length >= 4 && l.replace(/[^a-z]/gi, '').length >= 4 && !NOISE.test(l) && !CHROME.test(l));
  if (!clean.length) return null;
  const scored = clean
    .map((l) => {
      const words = l.split(' ').filter(Boolean);
      const letters = l.replace(/[^a-z]/gi, '').length;
      // Prefer a line with real words, a brand-ish capitalised token and some length, and penalise all-caps chrome.
      const brandish = /(^|\s)[A-Z][a-z]{2,}/.test(l) ? 6 : 0;
      const caps = l === l.toUpperCase() ? -4 : 0;
      return { l, score: letters + brandish + caps + Math.min(words.length, 12) };
    })
    .sort((a, b) => b.score - a.score);
  const best = scored[0].l.replace(/[^\p{L}\p{N}\s.,'"&+/()-]/gu, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 110);
  /**
   * OWNER 12 Dec (screenshot: a photo of a green dress answered the AI with the query "ie i p" and then "main andaaza
   * nahi lagaunga"). A photo with no printed text still yields a few stray letter shapes, and the old check - "four
   * letters somewhere" - happily turned "ie i p" into a search. A query is only accepted when it looks like words a
   * shopper would type: at least two tokens of two or more letters, at least one real word (three letters with a
   * vowel), and not the same one or two letters repeated.
   */
  const tokens = best.split(/\s+/).map((t) => t.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean);
  const realWords = tokens.filter((t) => t.length >= 2);
  const wordLike = tokens.filter((t) => t.length >= 3 && /[aeiouy]/i.test(t));
  const distinct = new Set(tokens.map((t) => t.toLowerCase()));
  if (realWords.length < 2 || wordLike.length < 1 || distinct.size < 2) return null;
  if (best.replace(/[^a-z0-9]/gi, '').length < 5) return null;
  /**
   * A photo of a garment carries no printed title, and OCR answers with letter confetti ("Gs bri Doms AE A le") that
   * still passes a "two words with a vowel" test. A line is only a product name when it contains something a title
   * always has: a word of five or more letters, or a brand we already price. Short fragments alone are refused.
   */
  const longWords = tokens.filter((t) => t.length >= 5);
  const knownBrandInLine = KNOWN_BRANDS.some((b) => b.length >= 3 && new RegExp(`\\b${b}\\b`, 'i').test(best));
  if (!knownBrandInLine && (longWords.length < 1 || tokens.filter((t) => t.length >= 3).length < 2)) return null;
  const knownBrand = KNOWN_BRANDS.find((b) => new RegExp(`\\b${b}\\b`, 'i').test(best));
  const brand = knownBrand
    ? best.match(new RegExp(`\\b${knownBrand}\\b`, 'i'))?.[0]
    : /(^|\s)([A-Z][A-Za-z0-9&]{2,})/.exec(best)?.[2];
  return { query: best, brand: brand || undefined };
}

/** Vertical hint from the recognised words, using the same lexicon the typed-query brain uses. */
export function verticalFromText(text: string): string | undefined {
  try {
    // Lazy so the image module never drags the whole brain into a cold path.
    const { detectCategoryVertical } = require('../lens/verticalLexicon');
    const v = detectCategoryVertical?.(text);
    return v ? String(v) : undefined;
  } catch { return undefined; }
}
