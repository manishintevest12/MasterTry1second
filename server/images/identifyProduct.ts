/**
 * IMAGE → PRODUCT (owner 12 Dec 2026: "home page pr jaha product link daal rahe hai, yaa product ke naam se search kr
 * rahe hai, waha image upload kr ke v product ko dhoonde. aur ask try1second ai ke andar v image upload kr ke dhoonde").
 *
 * The comparison engine already accepts two inputs: a product URL and a product name. This adds the third one - a photo
 * of the thing. The photo is not matched against a private image index (we hold no such index, and pretending to would
 * be invented data). It is read by a vision model into the words a shopper would have typed, and those words then go
 * through the SAME live metasearch as a typed query, so every price on the screen is still a real seller row.
 *
 * Nothing here fabricates a product: when no vision key is configured, or the model is not sure, the answer says so
 * (reason: 'vision_unconfigured' / 'no_match') instead of guessing a name.
 */
import { log } from '../common/logger';

export interface ImageIdentification {
  ok: boolean;
  /** Search-ready text, e.g. "ASUS ROG Strix G16 Ryzen 9 16GB 1TB". */
  query?: string;
  brand?: string;
  model?: string;
  /** Our own vertical id when the photo clearly belongs to one. */
  vertical?: string;
  attributes?: Record<string, string>;
  /** 0..1, the model's own confidence. Shown to the user, never used to invent a match. */
  confidence?: number;
  provider?: 'gemini' | 'openai';
  reason?: 'vision_unconfigured' | 'bad_image' | 'provider_error' | 'no_match';
  note?: string;
}

const VERTICALS = new Set([
  'ecommerce', 'grocery', 'food', 'movie', 'hotels', 'flights', 'bus', 'cab',
  'creditcards', 'loans', 'insurance', 'banking', 'nearby', 'giftcards', 'coupons',
]);

const PROMPT = `You identify a product from a shopper's photo for an Indian price-comparison site.

Return STRICT JSON only, no prose, in this shape:
{"query":"<the words a shopper would type to find THIS exact product>","brand":"<brand or empty>","model":"<model/name or empty>","vertical":"ecommerce|grocery|food|movie|hotels|flights|bus|cab|creditcards|loans|insurance|banking|giftcards|coupons","attributes":{"color":"","size":"","capacity":"","type":""},"confidence":0.0}

Rules:
- "query" must be what an Indian shopping search needs: brand + product type + the distinguishing details visible in the
  photo (model number, capacity, colour, size, material). Keep it under 90 characters. No prices, no seller names, no
  marketing words.
- Only state what the photo shows. If a detail is unreadable (a size label, a model number), leave it out rather than
  guessing.
- A clothing or footwear photo: include the type and the visible colour/pattern ("green embroidered button-down midi
  dress"), never the model's identity.
- A laptop/phone/electronics photo: include the brand and model only when they are actually readable or unmistakable.
- If the photo does not contain a shoppable product (a person's face only, a landscape, a screenshot of text), set
  "query" to "" and "confidence" to 0.
- "vertical" is the closest of the listed ids; use "ecommerce" for general products.`;

function sanitizeQuery(q: unknown): string {
  return String(q || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, 120);
}

function parseJsonLoose(text: string): any | null {
  const raw = String(text || '').trim();
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { /* fall through to the fenced/embedded object */ }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced) { try { return JSON.parse(fenced[1]); } catch { /* keep trying */ } }
  const brace = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (brace >= 0 && last > brace) {
    try { return JSON.parse(raw.slice(brace, last + 1)); } catch { /* give up */ }
  }
  return null;
}

function shape(j: any, provider: 'gemini' | 'openai'): ImageIdentification {
  const query = sanitizeQuery(j?.query);
  if (!query) {
    return { ok: false, reason: 'no_match', provider, note: 'The photo did not show a product we can price.' };
  }
  const vertical = String(j?.vertical || '').toLowerCase();
  const attrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(j?.attributes || {})) {
    const val = String(v ?? '').trim().slice(0, 40);
    if (val) attrs[String(k).slice(0, 24)] = val;
  }
  const confidence = Number(j?.confidence);
  return {
    ok: true,
    query,
    brand: String(j?.brand || '').trim().slice(0, 60) || undefined,
    model: String(j?.model || '').trim().slice(0, 80) || undefined,
    vertical: VERTICALS.has(vertical) ? vertical : 'ecommerce',
    attributes: Object.keys(attrs).length ? attrs : undefined,
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : undefined,
    provider,
  };
}

async function callGemini(key: string, mime: string, base64: string): Promise<ImageIdentification> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: PROMPT }, { inline_data: { mime_type: mime, data: base64 } }] }],
      generationConfig: { temperature: 0.1, responseMimeType: 'application/json', maxOutputTokens: 400 },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    log.warn('ImageSearch', 'gemini vision call failed', { status: res.status, body: body.slice(0, 160) });
    return { ok: false, reason: 'provider_error', provider: 'gemini' };
  }
  const j: any = await res.json().catch(() => null);
  const text = (j?.candidates?.[0]?.content?.parts || []).map((p: any) => p?.text || '').join('');
  const parsed = parseJsonLoose(text);
  if (!parsed) return { ok: false, reason: 'provider_error', provider: 'gemini' };
  return shape(parsed, 'gemini');
}

async function callOpenAI(key: string, mime: string, base64: string): Promise<ImageIdentification> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: PROMPT },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } },
        ],
      }],
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    log.warn('ImageSearch', 'openai vision call failed', { status: res.status, body: body.slice(0, 160) });
    return { ok: false, reason: 'provider_error', provider: 'openai' };
  }
  const j: any = await res.json().catch(() => null);
  const parsed = parseJsonLoose(j?.choices?.[0]?.message?.content || '');
  if (!parsed) return { ok: false, reason: 'provider_error', provider: 'openai' };
  return shape(parsed, 'openai');
}

/** True when at least one vision provider is configured, so the UI can hide the button instead of offering a dead one. */
export function visionConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY);
}

/**
 * Read a shopper's photo into the words a search needs.
 * `dataUrl` may be a full data: URL or raw base64; `mime` is the declared type.
 */
export async function identifyProductFromImage(dataUrl: string, mime?: string): Promise<ImageIdentification> {
  const raw = String(dataUrl || '');
  let declaredMime = String(mime || '').toLowerCase();
  let base64 = raw;
  const dataMatch = /^data:([a-z0-9.+/-]+);base64,(.*)$/i.exec(raw);
  if (dataMatch) {
    declaredMime = dataMatch[1].toLowerCase();
    base64 = dataMatch[2];
  }
  base64 = base64.replace(/\s+/g, '');
  const allowed = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
  if (!allowed.has(declaredMime)) {
    return { ok: false, reason: 'bad_image', note: 'Upload a JPEG, PNG or WebP photo.' };
  }
  // A 6 MB base64 blob is ~4.5 MB of image: past that the phone camera export is the problem, not the product.
  if (!base64 || base64.length < 256 || base64.length > 8_000_000) {
    return { ok: false, reason: 'bad_image', note: 'That image is empty or too large. Try a smaller photo.' };
  }
  const gemini = process.env.GEMINI_API_KEY || '';
  const openai = process.env.OPENAI_API_KEY || '';
  if (!gemini && !openai) {
    return {
      ok: false,
      reason: 'vision_unconfigured',
      note: 'Image search needs a vision key (GEMINI_API_KEY). Until it is set, paste the product link or type the name.',
    };
  }
  try {
    if (gemini) {
      const out = await callGemini(gemini, declaredMime, base64);
      if (out.ok || out.reason === 'no_match') return out;
      // A configured-but-failing Gemini falls through to OpenAI when that key exists.
      if (!openai) return out;
    }
    return await callOpenAI(openai, declaredMime, base64);
  } catch (e: any) {
    log.warn('ImageSearch', 'vision provider threw', { error: String(e?.message || e).slice(0, 160) });
    return { ok: false, reason: 'provider_error', note: 'The vision service did not answer. Try again in a moment.' };
  }
}
