/**
 * TRAFFIC TRUTH (owner 2 Dec 2026: "why visitor is more in united nation, when India is our priority").
 *
 * The hosting dashboard counts every HTTP request, so a crawler or a monitoring probe is a "visitor" there. Googlebot,
 * Bingbot, the AI crawlers, SEO audit tools and uptime monitors all run from US data centres, which is why a site whose
 * real shoppers are in India shows a United States majority. This module keeps our OWN counters, split by country AND
 * by traffic class, so the question "how many real people came from India" has a real answer instead of a proxy log.
 *
 * Honest by construction: a request with no country header is counted as 'unknown' (never guessed), and every class is
 * derived from the User-Agent the client actually sent.
 */
export type TrafficClass = 'human' | 'search' | 'ai' | 'seo-tool' | 'monitor' | 'social' | 'bot';

const SEARCH_RE = /(googlebot|bingbot|adsbot-google|google-inspectiontool|yandexbot|duckduckbot|baiduspider|applebot|slurp)/i;
const AI_RE = /(gptbot|oai-searchbot|chatgpt-user|claudebot|claude-web|anthropic-ai|perplexitybot|perplexity-user|ccbot|bytespider|amazonbot|meta-externalagent|youbot|cohere-ai|diffbot|imagesiftbot|omgili)/i;
const SEO_TOOL_RE = /(semrushbot|ahrefsbot|mj12bot|dotbot|dataforseobot|blexbot|serpstatbot|screaming frog|sitebulb|seobility|linkdexbot|majestic|rogerbot|megaindex|serpstat)/i;
const MONITOR_RE = /(uptimerobot|pingdom|statuscake|site24x7|betteruptime|newrelicpinger|datadog|freshping|hetrixtools|Uptime-Kuma)/i;
const SOCIAL_RE = /(facebookexternalhit|twitterbot|linkedinbot|whatsapp|telegrambot|slackbot|discordbot|pinterest|embedly|redditbot)/i;
const GENERIC_BOT_RE = /(bot\b|crawler|spider|scraper|headlesschrome|phantomjs|python-requests|curl\/|wget\/|go-http-client|axios\/|node-fetch|okhttp|java\/)/i;

export function classifyUserAgent(ua: string): TrafficClass {
  const s = String(ua || '');
  if (!s.trim()) return 'bot';
  if (SEARCH_RE.test(s)) return 'search';
  if (AI_RE.test(s)) return 'ai';
  if (SEO_TOOL_RE.test(s)) return 'seo-tool';
  if (MONITOR_RE.test(s)) return 'monitor';
  if (SOCIAL_RE.test(s)) return 'social';
  if (GENERIC_BOT_RE.test(s)) return 'bot';
  return 'human';
}

/** Country from the edge's own header, when the host provides one. Never guessed from the IP. */
export function countryFromHeaders(headers: Record<string, any>): string {
  const h = headers || {};
  const raw = h['cf-ipcountry'] || h['x-vercel-ip-country'] || h['x-country-code'] || h['x-geo-country'] ||
    h['x-real-country'] || h['x-hostinger-country'] || '';
  const code = String(Array.isArray(raw) ? raw[0] : raw).trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : 'XX';
}

type Bucket = { day: string; country: string; cls: TrafficClass; hits: number };
const buckets = new Map<string, Bucket>();
const KEEP_DAYS = 14;

const dayOf = (d = new Date()) => d.toISOString().slice(0, 10);

function prune() {
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400_000).toISOString().slice(0, 10);
  for (const [k, b] of buckets) if (b.day < cutoff) buckets.delete(k);
}

export function recordPageHit(country: string, cls: TrafficClass, _path = ''): void {
  const day = dayOf();
  const key = `${day}|${country}|${cls}`;
  const b = buckets.get(key);
  if (b) b.hits += 1;
  else buckets.set(key, { day, country, cls, hits: 1 });
  if (buckets.size > 4000) prune();
}

/** Snapshot for the admin panel: per country, per class, plus the human-only India share. */
export function trafficSnapshot(days = 1): {
  windowDays: number;
  totalHits: number;
  humanHits: number;
  botHits: number;
  byCountry: { country: string; hits: number; human: number; bot: number }[];
  byClass: Record<string, number>;
  indiaHumanShare: number | null;
  note: string;
} {
  const since = new Date(Date.now() - Math.max(1, days) * 86400_000).toISOString().slice(0, 10);
  const byCountry = new Map<string, { country: string; hits: number; human: number; bot: number }>();
  const byClass: Record<string, number> = {};
  let totalHits = 0; let humanHits = 0;
  for (const b of buckets.values()) {
    if (b.day < since) continue;
    totalHits += b.hits;
    byClass[b.cls] = (byClass[b.cls] || 0) + b.hits;
    const c = byCountry.get(b.country) || { country: b.country, hits: 0, human: 0, bot: 0 };
    c.hits += b.hits;
    if (b.cls === 'human') { c.human += b.hits; humanHits += b.hits; } else { c.bot += b.hits; }
    byCountry.set(b.country, c);
  }
  const india = byCountry.get('IN');
  return {
    windowDays: days,
    totalHits,
    humanHits,
    botHits: totalHits - humanHits,
    byCountry: Array.from(byCountry.values()).sort((a, b) => b.hits - a.hits).slice(0, 20),
    byClass,
    indiaHumanShare: humanHits > 0 ? Math.round(((india?.human || 0) / humanHits) * 100) : null,
    note: 'Counted by this server since its last restart: country from the edge header, class from the User-Agent. ' +
      'Search engines, AI crawlers, SEO tools and uptime monitors are listed as bots, not visitors.',
  };
}

/** Express middleware: counts HTML page requests only (API polls and asset fetches are not visitors). */
export function trafficTruth(req: any, res: any, next: any): void {
  try {
    const p = String(req.path || '');
    const accept = String(req.headers?.accept || '');
    const isPage = req.method === 'GET' && !p.startsWith('/api') && !p.startsWith('/assets') &&
      !/\.(?:png|jpe?g|webp|avif|gif|svg|ico|css|js|json|xml|txt|woff2?|ttf|otf|map)$/i.test(p) &&
      (accept.includes('text/html') || accept === '' || accept.includes('*/*'));
    if (isPage) {
      recordPageHit(countryFromHeaders(req.headers || {}), classifyUserAgent(String(req.headers?.['user-agent'] || '')), p);
    }
  } catch { /* counting must never break a page */ }
  next();
}
