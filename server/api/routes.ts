/**
 * API routes: end-to-end backend wiring.
 * Legacy-compatible endpoints (/api/scrape/live, /api/scan/url, /api/catalogue,
 * /api/provenance) now run through the real orchestrator — fabricated deals are gone.
 */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { VerticalId } from '../types';
import { normalizeVerticalId } from '../search/verticalAlias';
import { sameCityTrip } from '../workers/verticals/cab';
import { awaitSettledAnswer, awaitFinalAnswer, catalogueFloorAnswer, peekCachedAnswer, runSearch, runSearchPolled, runSearchFast, type SearchInput } from '../search/searchOrchestrator';
import { runLiveSearch, liveGateStats } from '../search/liveSearchGate';
import { clampSweepMs, RESPONSE_WALL_MS } from '../common/wallBudget';
import { fillMoviePricesFromBand, movieAnswerIsUnpricedSnapshot } from '../search/moviesPriceFill';
import { cachedRead } from './readPathCache';
import { enforceAccountKind, requestedAccountKind } from '../search/accountTypeGate';
import { proxyPoolStatus } from '../common/proxyRotator';
import { registerDevice, pollJob, completeJob, devicePoolStatus, verifyDeviceToken, harvestStatus } from '../egress/devicePool';
import { runProxyDiscovery, listStoredProxies } from '../common/proxyDiscovery';
import { resolveEcomDepartment } from '../lens/ecomDepartments';
import { recallGood, recallGoodForVertical, rememberGood } from '../search/lastKnownGood';
import { buildFlightSellerPresence } from '../search/sellerPresence';
import { dropUnpricedRows, enforceRequestedTravelDate, reconcileVerifiedSources } from '../search/travelDateGate';
import { attachIntentHubs } from '../search/deepLinkHub';
import { allowPending, forgetPending, pollKey } from './pollBudget';
import { refreshMovieDestination } from '../movies/freshMovieLink';
import { refreshSeatDestination } from '../movies/liveSeatSession';
import { handleAlexaRequest, type AlexaRequestEnvelope } from '../alexa/handler';
import { liveSearchForVoice } from '../alexa/searchClient';
import { orderFlightRowsLast } from '../search/feedOrder';
import { resultDeadlineMs } from '../search/latencyBudget';
import { isAccessoryOfQuery, isFlavouredFormOfProduce } from '../search/queryRelevance';
import { basketVerdict, bestUnitPricesPerStore, computeStoreTotals, unitPriceOf, type BasketItemIn, type ItemCompare, type StoreOfferIn } from '../smartcart/basket';
import { sourcesStatusReport } from '../sources/registry';
import { parseRouteQuery, resolveCabQuery } from '../verticals/verticalEngine';
import { enforceRequestedMovieCity } from '../search/movieCityGate';
import { enforceRequestedRoute } from '../search/routeGate';
import { geoSearch, geoReverse, geoSuggest } from '../common/geoProxy';
import { canonicalCity, isKnownCity } from '../common/cityAlias';
import { groupSameProduct } from '../pipeline/productGrouping';
import { getAllHealth } from '../sources/health';
import { authMiddleware, requireAuth, requireAdmin, loginUser, registerUser, SESSION_TTL_SEC, issueSessionToken } from '../auth/authService';
import { resolveCatalogueImage, ogImageFromUrl } from '../lens/productImage';
import { rowPhotos } from '../lens/relatedRowImages';
import { requestAdminOtp, verifyAdminOtp, verifyAdminRecovery } from '../auth/otpService';
import { verifyFirebaseIdTokenDetailed, verifyGoogleIdToken } from '../auth/firebaseAuth';
import crypto from 'crypto';

import {
  claimSpinEligibility, eligibleSpinCount, executeSpin, getSpinResult,
  registerReferral, submitFulfilmentDetails, validPointBalance,
} from '../rewards/rewardsEngine';
import { resolveRedirect, validateDestination } from '../affiliate/affiliateNetwork';
import { addSpendEntry, listSpendEntries, deleteSpendEntry, spendSummary } from '../spend/spendLens';
import { isDeepOfferUrl } from '../affiliate/merchantLinks';
import { createMaskingPointer, resolveMaskingPointer, resolveMaskingPointerGrace, buildSecureDeeplink, recordPointerClick, merchantSearchFallback, repairAirlineDeepLink } from '../affiliate/deeplink';
import { isCabAppScheme } from '../affiliate/cabLinks';
import { APP_CAMPAIGNS, appInstallExitEnabled, appInstallTrackingUrl, appCampaignFor } from '../affiliate/appCampaigns';
import { createInterstitialPointer, isInAppWebView, adBlockHtml } from '../redirect/interstitial';
import { directAppTarget, androidIntentUrl, isAndroid, keepsWebviewExit } from '../affiliate/appTargets';
import { getCabDeeplinkConfig, saveCabDeeplinkConfig, buildUberBookUrl, buildOlaBookUrl, buildRapidoBookUrl, geocodeCabPlace, numParam, buildUberAppSchemeUrl, buildOlaAppSchemeUrl, cabWebUrlToAppScheme } from '../common/cabDeeplink';
import { buildShowcase, fetchAffiliateRows, realMerchantDomain, nameDomainOf } from '../home/showcase';
import { selfPingStats } from '../common/selfPing';
import { cachedSection } from './cachedSections';
import { beginScrape, send429, withDeadline, sessionKeyOf } from './requestGuard';
import { getStore } from '../common/db';
import { runMigrations, resetToFileStore, recoverMysqlWithLocalHost } from '../common/db';
import { initCache, cacheStats } from '../common/cache';
import { liveAnswerMemoStats, memoComparisonItem, memoRelevanceHit } from './liveAnswerMemo';
import { liveReplayStats, readLiveReplay, writeLiveReplay } from './liveReplay';
import { jsonMemoStats } from '../common/jsonMemo';
import { assertProductionReadiness, settings } from '../common/settings';
import { loadSourcesFromDb } from '../sources/registry';
import { withCabCityCoverage } from '../workers/parsers/cabCoverage';
import { fingerprintOf, readText, queryFromText, verticalFromText, isBlankPhoto } from '../images/ownVision';
import { matchFingerprint, indexFromRows } from '../images/imageIndex';
import { resolveProductFromLink, extractUrl, isSafePublicUrl, searchableTitle, normalizeTypedProductQuery, slugSearchQuery } from '../lens/productLink';
import { interpretAssistantQuestion } from '../lens/assistantIntent';
import { buildAssistantSearch, shapeAssistantAnswer, toAssistantRows, altShelfQuery } from '../lens/assistantAnswer';
import { dualReply, mergeDualRows } from '../lens/dualVertical';
import { parseRequestedQuantity } from '../lens/quantityIntent';
import { qualifyReferral } from '../rewards/referralQualification';
import { mintShareToken, readShareToken, resultsPath } from '../share/shareLinks';
import { userForToken } from '../auth/authService';
import { aiRouteQuestion, mergeAiIntent } from '../lens/assistantAi';
import { recordEvents, withinBudget } from '../growth/funnel';

import {
  classifyFollowUp, readSubject, refineSubjectQuery, shapeFollowUpAnswer, subjectFromAnswer, writeSubject,
} from '../lens/assistantThread';
import { readConversation, unknownReply } from '../lens/conversationBrain';
import { learnedAnswers, recordUnknown, resolveUnknown, countLearnedUse, brainDigest, teach } from '../lens/brainLearning';
import { findPlaces } from '../lens/questionNormalizer';
import { boostByReliability, ensureSearchMemoryTable, memoryNotice, questionSignature, recallAnswer, recallQuestionRoute, rememberAnswer, rememberQuestionRoute, sellerReliability } from '../lens/searchMemory';
import { isSameProduct, sharesIdentity } from '../lens/sameProduct';
import { dropImplausiblePrices } from '../lens/pricePlausibility';
import { fixSpelling } from '../lens/spellFix';
import { analyseDeal } from '../lens/dealScore';
import { merchantKeyOf } from '../marketing/deals';
import { createAlert, listAlerts, deleteAlert } from '../lens/priceAlerts';
import { userNotifications, broadcastNotifications, markRead, markAllRead } from '../notifications/notifications';
import { pushPublicKey, saveWebSubscription, saveFcmToken, removeSubscription } from '../push/push';
import { getCatalogueState, recordProvenance, saveItemToCatalogue } from '../../src/server/catalogueStore';
import { log } from '../common/logger';
import { pythonDiagnostics, cffiFetch } from '../common/curlCffiFetch';
import { resolveProxiedImage } from '../nearby/webImages';
import { YATRA_HOTELS_API_KEY } from '../workers/parsers/yatraHotels';
import { parseMmtAutosuggest } from '../workers/parsers/mmtAutosuggest';
import { bmsUpcomingUrl, bmsDiscoverUrl, bmsDiscoverHeaders, parseUpcomingCards, resolveBmsRegion, bmsPosterLikes, bmsPageGenres, parseNowShowingCards } from '../workers/parsers/bookmyshow';

export const apiRouter = Router();
/**
 * CLIENT TRANSPORT DIAGNOSTICS (owner 31 Oct: "1.8.47 dikha pr error abhi v wahi hai").
 *
 * We have been fixing the app's "Connection reset by peer" blind, because the failure happens
 * between the phone and the Hostinger edge — Node never sees the request, so no server log can
 * describe it. The app now reports its own transport failures here (endpoint, error text,
 * platform, which address family it dialled, retry count) and the owner's admin console can
 * read them. In-memory ring buffer only: no PII, no tokens, capped at 200 entries / 24h.
 */
interface ClientDiagEntry {
  at: number;
  endpoint: string;
  error: string;
  platform: string;
  addressFamily: string;
  appVersion: string;
  retries: number;
  network: string;
}
const clientDiag: ClientDiagEntry[] = [];
import { listBadRequests } from '../common/badRequestLog';
import { withGromoRow } from '../marketing/financeSponsor';
apiRouter.post('/client-diag', (req, res) => {
  const b = req.body || {};
  const clip = (v: unknown, n: number) => String(v ?? '').slice(0, n);
  clientDiag.push({
    at: Date.now(),
    endpoint: clip(b.endpoint, 120),
    error: clip(b.error, 300),
    platform: clip(b.platform, 120),
    addressFamily: clip(b.addressFamily, 20),
    appVersion: clip(b.appVersion, 40),
    retries: Number(b.retries) || 0,
    network: clip(b.network, 60),
  });
  const cutoff = Date.now() - 24 * 3600_000;
  while (clientDiag.length > 200 || (clientDiag[0] && clientDiag[0].at < cutoff)) clientDiag.shift();
  res.json({ ok: true });
});
/**
 * THE BRAIN'S OWN LEARNING SYSTEM (owner 3 Dec: "iska khud ka ek aisa system batao jiss se ye learn kr ke khud ko
 * devlop krta rahe").
 *
 * GET  /api/admin/brain        what it has learned, what it could not answer, and the ranked gaps worth teaching next
 * POST /api/admin/brain/teach  {question, answer} -> live immediately (5-minute cache), no rebuild, no restart
 *
 * The loop: an unknown question is logged once with a counter -> the team reads the ranked list -> teaches an answer
 * -> the next identical (or closely worded) question is answered from it. A question the pipeline itself later
 * answers closes its own gap automatically, so the assistant also learns from its own successes.
 */
apiRouter.get('/admin/brain', authMiddleware, requireAdmin, async (_req, res) => {
  try {
    const digest = await brainDigest(40);
    res.json({ ok: true, ...digest });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: String(e?.message || e).slice(0, 200) });
  }
});

apiRouter.post('/admin/brain/teach', authMiddleware, requireAdmin, async (req, res) => {
  const question = String(req.body?.question || '').slice(0, 250);
  const answer = String(req.body?.answer || '').slice(0, 4000);
  if (question.trim().length < 2 || answer.trim().length < 2) {
    return res.status(400).json({ ok: false, error: 'question and answer are both required' });
  }
  try {
    const stored = await teach(question, answer, 'admin');
    res.json({ ok: stored, question, live: stored });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: String(e?.message || e).slice(0, 200) });
  }
});

apiRouter.get('/admin/client-diag', authMiddleware, requireAdmin, (_req, res) => {
  const cutoff = Date.now() - 24 * 3600_000;
  // OWNER 31 Oct: `badRequests` proves WHERE an HTTP 400 came from. Anything listed here was
  // rejected by this process (with the bytes the client sent); if the app still shows HTTP 400
  // while this list stays empty, the request never reached us and the 400 is LiteSpeed/relay.
  res.json({
    entries: clientDiag.filter((e) => e.at >= cutoff).slice(-200),
    badRequests: listBadRequests(),
  });
});

/**
 * OWNER 4 Dec ("har partner ko alag chala kar uska exact failure dekhna hai"): one admin call runs every cab source
 * on ITS OWN, on this very host, and reports rows, priced rows, timing and the exact error code per source.
 *
 * Why this exists: from outside, a cab search only says "0 rows, sourcesSucceeded []". That cannot tell an invalid
 * key from an IP-blocked host from a deadline cut, and the sandbox is not the production network. This endpoint
 * answers it with production's own IP, credentials and latency.
 */
apiRouter.get('/admin/cab-diag', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const from = String(req.query.from || 'Indore').slice(0, 80);
    const to = String(req.query.to || 'Bhopal').slice(0, 80);
    const city = String(req.query.city || from).slice(0, 80);
    const only = String(req.query.source || '').slice(0, 60);
    const budgetMs = Math.min(30_000, Math.max(2_000, Number(req.query.budgetMs) || 12_000));
    const { cabWorker } = await import('../workers/verticals/cab');
    const tasks = (cabWorker.tasks || []).filter((t) => !only || t.sourceId === only);
    const out: any[] = [];
    for (const t of tasks) {
      const started = Date.now();
      const ctx: any = {
        source: { id: t.sourceId, name: t.name, vertical: 'cab', priority: t.priority, maxPerMinute: t.maxPerMinute },
        query: { rawQuery: `${from} to ${to} cab`, vertical: 'cab', location: { city } },
      };
      try {
        const rows = (await Promise.race([
          Promise.resolve(t.run(ctx)),
          new Promise((_r, rej) => setTimeout(() => rej(Object.assign(new Error(`deadline ${budgetMs}ms`), { code: 'DEADLINE_CUT' })), budgetMs)),
        ])) as any[];
        const list = Array.isArray(rows) ? rows : [];
        const priced = list.filter((r) => Number(r?.price) > 0);
        out.push({
          source: t.sourceId, ms: Date.now() - started, rows: list.length, pricedRows: priced.length,
          cheapest: priced.length ? Math.min(...priced.map((r) => Number(r.price))) : null,
          sample: priced[0] ? { brand: priced[0].brand, price: priced[0].price, title: String(priced[0].title || '').slice(0, 80) } : (list[0] ? { brand: list[0].brand, title: String(list[0].title || '').slice(0, 80), note: 'row has no price' } : null),
        });
      } catch (e: any) {
        out.push({
          source: t.sourceId, ms: Date.now() - started, rows: 0, pricedRows: 0, cheapest: null,
          error: { code: String(e?.code || e?.name || 'ERROR'), message: String(e?.message || e).slice(0, 220) },
        });
      }
    }
    const totalPriced = out.reduce((n, r) => n + (r.pricedRows || 0), 0);
    res.json({ success: true, route: `${from} to ${to}`, city, budgetMs, totalPriced, sources: out });
  } catch (e: any) {
    res.status(500).json({ success: false, error: String(e?.message || e).slice(0, 200) });
  }
});

/** Process start, reported by /api/version so a restart is provable. */
const startedAtIso = new Date().toISOString();

// ============ System ============
// Owner 25 Oct: public probe answers 'online' only. Store/redis/production
// internals are admin-only so nothing about our stack leaks to the frontend.
/** Deployed commit, so "is the new code actually live?" is answered by one request. */
function deployedCommit(): string {
  try {
    const head = require('fs').readFileSync(require('path').join(process.cwd(), '.git', 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return head.slice(0, 7);
    const ref = require('path').join(process.cwd(), '.git', head.replace('ref:', '').trim());
    return require('fs').readFileSync(ref, 'utf8').trim().slice(0, 7);
  } catch { return process.env.BUILD_COMMIT || 'unknown'; }
}

// OWNER 27 Oct: "frontend se hide rakho, mai kuch bhi expose nahi karna chahta".
// The public probe is liveness and NOTHING else — no commit hash, no build info, no
// uptime, no timestamps. Everything diagnostic lives behind requireAdmin below.
apiRouter.get('/health', authMiddleware, async (req: any, res: Response) => {
  const admin = req.user?.role === 'admin';
  if (!admin) { res.setHeader('Cache-Control', 'no-store'); return res.json({ status: 'online' }); }
  const store = getStore();
  const missing = assertProductionReadiness();
  res.json({
    status: 'online',
    commit: deployedCommit(),
    nodeUptimeSec: Math.round(process.uptime()),
    engine: 'Try1Second Independent Metasearch Engine v1.0',
    dataSource: store.kind === 'mysql' ? 'mysql' : 'file-fallback (set MYSQL_URL for production)',
    l2Cache: settings.redisUrl ? 'redis' : (settings.redisRestUrl ? 'redis-rest (Upstash HTTPS)' : 'disabled (set REDIS_URL or UPSTASH_REDIS_REST_URL/TOKEN)'),
    searchApi: settings.searchApi.enabled ? 'optional-adapter-enabled' : 'optional-adapter-disabled',
    productionWarnings: missing,
    timestamp: new Date().toISOString(),
  });
});

/** Which Python interpreters the host offers and whether curl_cffi loads in them (shared-hosting diagnostics). */
apiRouter.get('/health/transport', authMiddleware, requireAdmin, async (_req: Request, res: Response) => {
  try { res.json({ ok: true, ...(await pythonDiagnostics()) }); } catch (e: any) { res.status(500).json({ ok: false, error: String(e?.message || e) }); }
});


// Hotel destination + property-name autocomplete (hotels vertical). Yatra's
// hotel platform (TravelGuru) autosuggest returns LIVE hotel names, cities and
// localities — the same registry their own site uses. Browserless curl_cffi,
// cached in-process 24h. Fixes: hotel search previously suggested AIRPORTS
// ("New Delhi (DEL)" with plane icons) because it shared the flights city pool.
const hotelLocationCache = new Map<string, { at: number; docs: any[] }>();
apiRouter.get('/hotels/locations', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ locations: [] });
  const key = q.toLowerCase();
  const hit = hotelLocationCache.get(key);
  if (hit && Date.now() - hit.at < 24 * 3600 * 1000) return res.json({ locations: hit.docs });
  try {
    // LIVE registries in parallel: TravelGuru (Yatra hotels) + MakeMyTrip mapi
    // autosuggest (t=hotel gives real property ids + star ratings; t=city gives
    // destinations). Both verified browserless; both India-only.
    const [tg, mmtH, mmtC] = await Promise.all([
      cffiFetch(
        `https://cdn.travelguru.com/api/v4/autosuggest?key=${encodeURIComponent(q)}&filter=all&count=12&propertyType=all`,
        { impersonate: 'chrome', timeoutMs: 15_000, headers: { Accept: 'application/json', 'x-api-key': YATRA_HOTELS_API_KEY, Referer: 'https://hotel.yatra.com/', Origin: 'https://hotel.yatra.com' } },
      ).catch(() => null),
      cffiFetch(
        `https://mapi.makemytrip.com/autosuggest/v5/search?t=hotel&q=${encodeURIComponent(q)}`,
        { impersonate: 'chrome', timeoutMs: 15_000, headers: { Accept: 'application/json', Referer: 'https://www.makemytrip.com/' } },
      ).catch(() => null),
      cffiFetch(
        `https://mapi.makemytrip.com/autosuggest/v5/search?t=city&q=${encodeURIComponent(q)}`,
        { impersonate: 'chrome', timeoutMs: 15_000, headers: { Accept: 'application/json', Referer: 'https://www.makemytrip.com/' } },
      ).catch(() => null),
    ]);
    const hotels: any[] = (tg && tg.status === 200) ? ((JSON.parse(tg.body || '{}').hotels) || []) : [];
    const mmtHotels = mmtH && mmtH.status === 200 ? parseMmtAutosuggest(mmtH.body, 'hotel') : [];
    const mmtCities = mmtC && mmtC.status === 200 ? parseMmtAutosuggest(mmtC.body, 'city') : [];
    if (!hotels.length && !mmtHotels.length && !mmtCities.length) {
      const errBits = [`TravelGuru ${tg ? tg.status : 'ERR'}`, `MMT ${mmtH ? mmtH.status : 'ERR'}`];
      return res.json({ locations: [], error: errBits.join(' · ') });
    }
    // Cities/areas first (destinations), then individual properties (hotel names).
    // MMT destination rows carry cityCode; MMT property rows carry hotelId + starRating.
    const cities: any[] = [];
    const props: any[] = [];
    const seenDest = new Set<string>();
    for (const c of mmtCities) {
      const key = c.name.toLowerCase();
      if (!c.name || seenDest.has(key)) continue;
      seenDest.add(key);
      cities.push({ name: c.name, type: 'CITY', cityName: c.cityName, stateName: c.stateName || '', cityCode: c.cityCode || '', registry: 'makemytrip' });
    }
    for (const h of hotels) {
      const cc = String(h?.countryCode || '').toUpperCase();
      if (cc && cc !== 'IND') continue; // India stays only
      const doc = {
        name: String(h?.displayName || ''),
        type: h?.type === 'HOTEL' ? 'HOTEL' : 'CITY',
        cityName: String(h?.cityName || ''),
        stateName: String(h?.stateName || ''),
        propertyType: String(h?.propertyType || ''),
        sourceId: String(h?.sourceID || ''),
        registry: 'yatra',
      };
      if (!doc.name) continue;
      if (doc.type === 'CITY' && seenDest.has(doc.name.toLowerCase())) continue;
      (doc.type === 'HOTEL' ? props : cities).push(doc);
    }
    const seenHotel = new Set<string>();
    for (const p of props) seenHotel.add(`${p.name.toLowerCase()}|${String(p.cityName).toLowerCase()}`);
    for (const mh of mmtHotels) {
      // MMT displayName repeats the city ('The Taj Mahal Palace, Mumbai, Mumbai, Maharashtra') —
      // dedupe comma segments keeping order ('The Taj Mahal Palace, Mumbai').
      const segs = mh.name.split(',').map((x) => x.trim()).filter(Boolean);
      const dedup: string[] = [];
      for (const seg of segs) if (!dedup.some((d) => d.toLowerCase() === seg.toLowerCase())) dedup.push(seg);
      const display = dedup.join(', ');
      const key = `${mh.name.toLowerCase()}|${mh.cityName.toLowerCase()}`;
      if (!mh.name || seenHotel.has(key)) continue;
      seenHotel.add(key);
      props.push({ name: display, type: 'HOTEL', cityName: mh.cityName, stateName: mh.stateName || '', hotelId: mh.hotelId || '', starRating: mh.starRating, lat: mh.lat, lng: mh.lng, registry: 'makemytrip' });
    }
    const locations = [...cities, ...props].slice(0, 14);
    hotelLocationCache.set(key, { at: Date.now(), docs: locations });
    if (hotelLocationCache.size > 500) {
      const oldest = [...hotelLocationCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) hotelLocationCache.delete(oldest[0]);
    }
    return res.json({ locations });
  } catch (e: any) {
    return res.json({ locations: [], error: String(e?.message || e).slice(0, 120) });
  }
});

// Bus deep-location autocomplete: redBus's own Solr registry covers tier-1/2/3
// towns (Harda, etc.) AND area-level boarding points (BpList per city, the same
// "Popular Boarding Points" data the redBus app shows). Cached in-process 24h.
const busLocationCache = new Map<string, { at: number; docs: any[] }>();
apiRouter.get('/bus/locations', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ locations: [] });
  const key = q.toLowerCase();
  const hit = busLocationCache.get(key);
  if (hit && Date.now() - hit.at < 24 * 3600 * 1000) return res.json({ locations: hit.docs });
  try {
    const r = await cffiFetch(`https://www.redbus.in/rpw/api/citySuggestion?search=${encodeURIComponent(q)}&limit=20`, {
      impersonate: 'chrome', timeoutMs: 15_000, headers: { Accept: 'application/json' },
    });
    if (r.status !== 200) return res.json({ locations: [], error: `redBus citySuggestion HTTP ${r.status}` });
    const docs: any[] = (JSON.parse(r.body || '{}').response?.docs) || [];
    const locations = docs
      .filter((d: any) => Number(d?.ID) > 0)
      // India only (owner: tier-1/2/3 towns where buses actually run) — redBus
      // marks country in `cc`; keep unknown-cc rows only if cc is absent.
      .filter((d: any) => !d?.cc || String(d.cc).toUpperCase() === 'IND')
      .sort((a: any, b: any) => Number(b?.rank || 0) - Number(a?.rank || 0))
      .slice(0, 20)
      .map((d: any) => ({
        id: Number(d.ID),
        name: String(d.Name || ''),
        type: String(d.locationType || 'CITY').toUpperCase(), // CITY | AREA (AREA = specific boarding locality)
        region: String(d.region || ''),
        parentName: String(d.parentLocationName || ''),
        // Popular boarding points for this city (redBus's own BpList) — shown in the
        // From dropdown exactly like the reference UI ("Board at" rows).
        boardingPoints: (Array.isArray(d.BpList) ? d.BpList : []).slice(0, 20).map((bp: any) => ({
          id: Number(bp?.ID), name: String(bp?.Name || ''), parentName: String(bp?.parentLocationName || ''),
        })),
      }));
    busLocationCache.set(key, { at: Date.now(), docs: locations });
    if (busLocationCache.size > 500) {
      const oldest = [...busLocationCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) busLocationCache.delete(oldest[0]);
    }
    return res.json({ locations });
  } catch (e: any) {
    return res.json({ locations: [], error: String(e?.message || e).slice(0, 120) });
  }
});

// City boarding / dropping points picker data (owner 29 Oct, reference screenshots: after
// typing a city the app must list THAT city's points — "All boarding points" for the origin,
// "All dropping points" for the destination — with the city header, the point rows and the
// popular-destinations footer).
//
// Source: redBus's own Solr citySuggestion registry, whose BpList is exactly the list the redBus
// app shows under "Popular Boarding Points". Verified 29 Oct for Indore: 20 points, the first
// seven are Vijay Nagar, Teen Imli Square, AICTSL Campus, Sarwate Bus Stand, Navlakha, Rajendra
// Nagar, Chhotigwaltoli — the same order as the owner's screenshot. Same registry serves the
// dropping side (redBus keeps one point list per city), so kind only changes the label.
const busStopsCache = new Map<string, { at: number; payload: any }>();
apiRouter.get('/bus/stops', async (req, res) => {
  const city = String(req.query.city || '').trim().slice(0, 60);
  const kind = String(req.query.kind || 'boarding').toLowerCase() === 'dropping' ? 'dropping' : 'boarding';
  if (city.length < 2) return res.json({ city: '', kind, points: [] });
  const key = `${city.toLowerCase()}|${kind}`;
  const hit = busStopsCache.get(key);
  if (hit && Date.now() - hit.at < 24 * 3600 * 1000) return res.json(hit.payload);
  try {
    const r = await cffiFetch(`https://www.redbus.in/rpw/api/citySuggestion?search=${encodeURIComponent(city)}&limit=25`, {
      impersonate: 'chrome', timeoutMs: 15_000, headers: { Accept: 'application/json' },
    });
    if (r.status !== 200) return res.json({ city, kind, points: [], error: `redBus citySuggestion HTTP ${r.status}` });
    const docs: any[] = (JSON.parse(r.body || '{}').response?.docs) || [];
    const flat: any[] = [];
    for (const g of docs) flat.push(...(g?.doclist?.docs || [g]));
    const cities = flat.filter((d: any) => String(d?.locationType || '').toUpperCase() === 'CITY' && Number(d?.ID) > 0)
      .filter((d: any) => !d?.cc || String(d.cc).toUpperCase() === 'IND');
    const lower = city.toLowerCase();
    const chosen = cities.find((d: any) => String(d?.Name || '').toLowerCase() === lower) || cities[0];
    if (!chosen) return res.json({ city, kind, points: [] });
    const cityName = String(chosen.Name || city);
    const points = (Array.isArray(chosen.BpList) ? chosen.BpList : [])
      .filter((bp: any) => bp && String(bp.Name || '').trim())
      .slice(0, 20)
      .map((bp: any) => ({
        id: Number(bp.ID) || null,
        name: String(bp.Name || '').split(',').slice(0, -1).join(',') || String(bp.Name || ''),
        fullName: String(bp.Name || ''),
        city: cityName,
      }));
    const payload = { city: cityName, cityId: Number(chosen.ID) || null, kind, points };
    busStopsCache.set(key, { at: Date.now(), payload });
    if (busStopsCache.size > 400) {
      const oldest = [...busStopsCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) busStopsCache.delete(oldest[0]);
    }
    return res.json(payload);
  } catch (e: any) {
    return res.json({ city, kind, points: [], error: String(e?.message || e).slice(0, 120) });
  }
});

// ---- Upcoming movies for the homepage Upcoming section (owner 22 Oct) ----
// BMS's own upcoming-discovery tab, browserless cffi like the movies worker.
// Trailer = YouTube search deeplink (real link, never a fabricated stream URL).
const upcomingCache = new Map<string, { at: number; movies: any[] }>();
apiRouter.get('/movies/upcoming', async (req, res) => {
  // OWNER 9 Nov (429 on this rail in the 4xx analytics): a burst of concurrent misses used to fan out
  // into N BookMyShow fetches, and an edge/rate answer surfaced to the browser as a red 429. The rail is
  // now single-flight with stale-while-revalidate, and it answers 200 with its last good catalogue
  // instead of an error the user can see.
  const city = String(req.query.city || '').slice(0, 60).trim();
  const cacheKey = (city || 'default').toLowerCase();
  const hit = upcomingCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 30 * 60_000) return res.json({ movies: hit.movies });
  try {
    const moviesOut = await cachedRead(`movies:upcoming:${cacheKey}`, 10 * 60_000, async () => {
      const cold = await fetchUpcomingMovies(city, cacheKey);
      return cold;
    }, { maxStaleMs: 24 * 60 * 60_000 });
    return res.json({ movies: moviesOut });
  } catch (e: any) {
    return res.json({ movies: [], error: String(e?.message || e).slice(0, 120) });
  }
});

/** The BookMyShow upcoming sweep for one city, kept as its own function so the read cache can single-flight it. */
async function fetchUpcomingMovies(city: string, cacheKey: string): Promise<any[]> {
  {
    const fetchJson = async (url: string) => {
      const r = await cffiFetch(url, { impersonate: 'safari', timeoutMs: 15_000, headers: { Accept: 'application/json' } });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      return JSON.parse(r.body || '{}');
    };
    const region = await resolveBmsRegion(city || undefined, fetchJson);
    // Akamai occasionally 403s a fresh request (edge jitter): one honest retry, then report.
    let r = await cffiFetch(bmsUpcomingUrl(region), { impersonate: 'safari', timeoutMs: 15_000, headers: bmsDiscoverHeaders(region) });
    if (r.status !== 200) r = await cffiFetch(bmsUpcomingUrl(region), { impersonate: 'chrome', timeoutMs: 15_000, headers: bmsDiscoverHeaders(region) });
    if (r.status !== 200) throw new Error(`BookMyShow upcoming HTTP ${r.status}`);
    const parsed = parseUpcomingCards(JSON.parse(r.body || '{}'), region);
    const movies = parsed.map((m) => ({
      title: m.title,
      genres: m.genres,
      likes: m.likes,
      releaseDate: m.releaseDate, // exactly what BMS prints on the poster overlay; null when BMS does not show one
      poster: m.poster,
      pageUrl: m.pageUrl,
      eventCode: m.eventCode,
      trailerUrl: `https://www.youtube.com/results?search_query=${encodeURIComponent(m.title + ' official trailer')}`,
      // merchant redirect policy: every exit routes through /api/out via a masking pointer
      goUrl: createMaskingPointer(m.pageUrl, { offerId: String(m.eventCode || m.title) }),
    }));
    if (movies.length) upcomingCache.set(cacheKey, { at: Date.now(), movies });
    if (!movies.length) throw new Error('BookMyShow returned no upcoming cards');
    return movies;
  }
}

// ---- Currently showing (owner 31 Oct: homepage "Currently Showing" section) ----
// BookMyShow's own NOW-SHOWING discovery for the visitor's region, parsed with the same
// strict card reader as the upcoming tab (only BMS movie pages, never promo cards). This is
// real in-theatre inventory: title, genres, the likes count BMS prints, the poster and a
// per-movie Book page. Cached 30 minutes like the upcoming tab; honest empty state.
const nowShowingCache = new Map<string, { at: number; movies: any[] }>();
/**
 * OWNER 5 Dec (production SlowRequest: `GET /api/movies/currently-showing -> 200 in 6663 ms`,
 * `loop lag 0 ms`): the loop was never blocked, the request was WAITING on the genre fan-out -
 * 12 BookMyShow movie pages at 3-wide with a 5 s budget, run inside the handler. So the first
 * visitor after every 30-minute expiry paid ~6 s for a line of text. Genres barely change, so
 * they are memoised per movie page for a day and filled AFTER the response; the request now
 * only waits for the one discovery call it genuinely cannot avoid. An expired list is still
 * real inventory, so it is served immediately (stale-while-revalidate) while a rebuild runs.
 */
const genreMemo = new Map<string, { at: number; genre: string | null }>();
const GENRE_TTL_MS = 24 * 60 * 60_000;
const NOW_SHOWING_FRESH_MS = 30 * 60_000;
const nowShowingRefreshing = new Set<string>();

/** The BMS discovery + card build for one city. Genres come from the memo only. */
async function buildNowShowing(city: string, cacheKey: string): Promise<{ movies: any[]; cityName: string }> {
  const fetchJson = async (url: string) => {
    const r = await cffiFetch(url, { impersonate: 'safari', timeoutMs: 15_000, headers: { Accept: 'application/json' } });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    return JSON.parse(r.body || '{}');
  };
  const region = await resolveBmsRegion(city || undefined, fetchJson);
  let r = await cffiFetch(bmsDiscoverUrl(region), { impersonate: 'safari', timeoutMs: 15_000, headers: bmsDiscoverHeaders(region) });
  if (r.status !== 200) r = await cffiFetch(bmsDiscoverUrl(region), { impersonate: 'chrome', timeoutMs: 15_000, headers: bmsDiscoverHeaders(region) });
  if (r.status !== 200) {
    const err: any = new Error(`BookMyShow now-showing HTTP ${r.status}`);
    err.httpStatus = r.status;
    throw err;
  }
  const parsed = parseNowShowingCards(JSON.parse(r.body || '{}'), region).slice(0, 12);
  // Genres: memo only. A miss is filled after the response (fillGenresInBackground), never in
  // front of this visitor. A card with no memo yet falls back to the certification+languages
  // line BMS itself prints - the same honest fallback the blocking version used on a timeout.
  const now = Date.now();
  const genres: Array<string | null> = parsed.map((m: any) => {
    const g = genreMemo.get(m.pageUrl);
    return g && now - g.at < GENRE_TTL_MS ? g.genre : null;
  });
  const movies = parsed.map((m: any, i: number) => ({
    title: m.title,
    genres: genres[i] || [m.certification, m.languages].filter(Boolean).join(' · ') || null,
    likes: bmsPosterLikes(m.poster || ''),
    poster: m.poster,
    pageUrl: m.pageUrl,
    eventCode: m.eventCode,
    // Every exit routes through /api/out (affiliate + interstitial policy).
    goUrl: createMaskingPointer(m.pageUrl, { offerId: String(m.eventCode || m.title) }),
  }));
  const missing = parsed.filter((m: any, i: number) => genres[i] == null);
  if (missing.length) fillGenresInBackground(cacheKey, missing);
  return { movies, cityName: region.regionName || city };
}

/**
 * Read the 12 movie pages off the request path and memoise what they publish. Bounded exactly
 * like the old inline version (3 at a time, one fingerprint retry, 8 s each) so BMS sees the
 * same traffic; it just no longer blocks anyone. Once a pass finishes the cached list is marked
 * stale so the next call rebuilds with the real genre lines.
 */
function fillGenresInBackground(cacheKey: string, missing: any[]): void {
  void (async () => {
    const deadline = Date.now() + 5_000;
    const genreOf = async (url: string): Promise<string | null> => {
      if (Date.now() > deadline) return null;
      for (const fp of ['safari', 'chrome'] as const) {
        try {
          const p = await cffiFetch(url, { impersonate: fp, timeoutMs: 8_000, headers: { Accept: 'text/html' } });
          if (p.status === 200) {
            const g = bmsPageGenres(p.body || '');
            if (g) return g;
          }
        } catch { /* next fingerprint */ }
      }
      return null;
    };
    let cursor = 0;
    const worker = async () => {
      while (cursor < missing.length) {
        const m = missing[cursor++];
        const g = await genreOf(m.pageUrl);
        if (g) genreMemo.set(m.pageUrl, { at: Date.now(), genre: g });
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    const cached = nowShowingCache.get(cacheKey);
    if (cached) nowShowingCache.set(cacheKey, { at: 0, movies: cached.movies });
  })().catch(() => undefined);
}

// OWNER 22 Nov (access logs full of 5xx/404): installed app builds and cached web bundles still call the OLD
// path `/api/store/currently-showing`. One handler answers both, so an old client gets real films instead of a
// 404 forever (and the log stops filling with errors nobody can fix by updating).
apiRouter.get(['/movies/currently-showing', '/store/currently-showing'], async (req, res) => {
  // OWNER 2 Nov ("homepage pr currently showing ni aa raha"): the homepage rail calls this
  // path with NO city at all (web CurrentlyShowing.tsx and the app's rail both call
  // '/api/movies/currently-showing'). An empty city sent BMS down the slowest path - measured
  // cold it never answered inside the 40s curl budget, so the section sat on 'loading' and
  // rendered nothing. The site's own default seed city is Indore, so use it instead of ''.
  const city = (String(req.query.city || '').slice(0, 60).trim() || 'Indore');
  const cacheKey = (city || 'default').toLowerCase();
  const hit = nowShowingCache.get(cacheKey);
  if (hit && Date.now() - hit.at < NOW_SHOWING_FRESH_MS) return res.json({ movies: hit.movies, city });

  // Expired but non-empty: answer now, rebuild behind the response. One rebuild per city at a
  // time - and a request that arrives WHILE that rebuild runs still gets the stale list, never
  // the inline build (that fall-through was a second 8 s wait behind a refresh already running).
  if (hit?.movies?.length) {
    if (!nowShowingRefreshing.has(cacheKey)) {
    nowShowingRefreshing.add(cacheKey);
    void buildNowShowing(city, cacheKey)
      .then(({ movies, cityName }) => {
        if (movies.length) nowShowingCache.set(cacheKey, { at: Date.now(), movies });
        if (cacheKey === 'indore') nowShowingCache.set('indore', { at: Date.now(), movies });
        void cityName;
      })
      .catch(() => undefined)
      .finally(() => nowShowingRefreshing.delete(cacheKey));
    }
    return res.json({ movies: hit.movies, city, stale: true });
  }

  try {
    const { movies, cityName } = await buildNowShowing(city, cacheKey);
    if (movies.length) nowShowingCache.set(cacheKey, { at: Date.now(), movies });
    if (cacheKey === 'indore') nowShowingCache.set('indore', { at: Date.now(), movies });
    return res.json({ movies, city: cityName });
  } catch (e: any) {
    // Never hide the section because one BMS call failed: a recently verified list is real
    // inventory (30-min cache), so serve it with stale:true instead of an empty payload that
    // makes both the web rail and the app rail render nothing.
    const last = nowShowingCache.get(cacheKey) || nowShowingCache.get('indore');
    if (last?.movies?.length) return res.json({ movies: last.movies, city, stale: true });
    return res.json({ movies: [], city, error: String(e?.message || e).slice(0, 120) });
  }
});

/**
 * OWNER 5 Dec: warm the default city's now-showing list at boot, so the first visitor after a
 * restart or deploy reads a cached list instead of paying BookMyShow's own latency. Best effort:
 * a failure here costs nothing, the first request simply builds it as before.
 */
export async function warmNowShowing(city = 'Indore'): Promise<void> {
  const cacheKey = city.toLowerCase();
  const hit = nowShowingCache.get(cacheKey);
  if (hit && Date.now() - hit.at < NOW_SHOWING_FRESH_MS) return;
  const { movies } = await buildNowShowing(city, cacheKey);
  if (movies.length) nowShowingCache.set(cacheKey, { at: Date.now(), movies });
}

// ---- Open geo proxy for the Uber-style drag-and-drop map pin (Cab & Ride, 17 Oct) ----
// Leaflet + OSM tiles in the browser; the backend proxies Nominatim (UA + 1 req/s
// throttle + 24h cache in common/geoProxy). Open data, no keys, no fabrication.
apiRouter.get('/geo/search', async (req, res) => {
  const q = String(req.query.q || '').slice(0, 120);
  if (q.trim().length < 2) return res.json({ results: [] });
  const results = await geoSearch(q, 6);
  res.json({ results });
});

// GET /geo/suggest — colony/street-level address typeahead (Photon/OSM, owner 24 Oct).
// q + optional user lat/lng (bias + distance). Used by the 10-min delivery, food
// and cab address inputs on web + Flutter: rows carry name + granular structured
// address (street, colony, city, pincode) plus exact coordinates.
apiRouter.get('/geo/suggest', async (req, res) => {
  const q = String(req.query.q || '').slice(0, 120);
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const limit = Number(req.query.limit) || undefined;
  if (q.trim().length < 2) return res.json({ results: [] });
  const results = await geoSuggest(q, {
    lat: Number.isFinite(lat) ? lat : undefined,
    lng: Number.isFinite(lng) ? lng : undefined,
    limit: Number.isFinite(limit as number) ? limit : undefined,
  });
  res.json({ results });
});

// OWNER 22 Nov: `/api/find-location?lat=&lng=` is the old path an installed build still asks for. Same handler,
// plus a `city` field the old contract read, so those clients stop 404-ing.
apiRouter.get(['/geo/reverse', '/find-location'], async (req, res) => {
  const lat = Number(req.query.lat), lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(400).json({ error: 'lat and lng are required numbers' });
  }
  const place = await geoReverse(lat, lng);
  // place: null when Nominatim has no answer — never invented
  res.json({ place, city: place?.city || place?.locality || '', pincode: place?.pincode || '' });
});

// OWNER 2 Dec 2026 ("location chip use my current location deta hai, city nahi"): an installed app
// keeps whatever city string it saved last time, and that string can be an address ("Juni Indore
// Tahsil", "Tillore Khurd") because the reverse lookup used to prefer the revenue village. This
// names the CITY for any such saved value, from the shared city vocabulary, so a client can repair
// its own stored label without a rebuild. Pure string work: no external call, nothing invented.
apiRouter.get('/geo/city', async (req, res) => {
  const raw = String(req.query.q || req.query.city || '').trim().slice(0, 120);
  if (!raw) return res.status(400).json({ error: 'q is required' });
  const canon = canonicalCity(raw);
  // Only a result the vocabulary actually knows is a repair ("Juni Indore Tahsil" -> "Indore").
  // A string it cannot place is handed back untouched: a half-stripped fragment ("Khurd") is not
  // a city, and naming one would be inventing it.
  const city = canon && isKnownCity(canon) ? canon : raw;
  res.json({ city, input: raw, known: isKnownCity(city) });
});

// QUICK APPS (owner 22 Oct): the hub listed only ~29 curated companies and
// opened them DIRECTLY — bypassing /api/out, so no affiliate injection and no
// click tracking. GET returns every live affiliate-registry merchant as extra
// quick-app entries (masked launch). POST mints masking pointers for partner
// webUrls so launches redirect through /api/out. Domains are allow-listed
// (curated partners + live registry merchants) — no open-redirect minting.
const QUICK_APP_ALLOW_DOMAINS = new Set([
  'cred.club', 'groww.in', 'bookmyshow.com', 'agoda.com', 'amazon.in', 'bankbazaar.com',
  'bigbasket.com', 'blinkit.com', 'booking.com', 'cleartrip.com', 'dominos.co.in',
  'easemytrip.com', 'flipkart.com', 'hdfcbank.com', 'makemytrip.com', 'microsoft.com',
  'myntra.com', 'nykaa.com', 'olacabs.com', 'oyorooms.com', 'paisabazaar.com',
  'policybazaar.com', 'redbus.in', 'swiggy.com', 'tataneu.com', 'uber.com',
  'yatra.com', 'zeptonow.com', 'zomato.com',
]);

function domainHost(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}

import { resolveMerchantCrispLogo } from '../pipeline/merchantCrispLogo';

async function quickAppAllowList(): Promise<Set<string>> {
  const allow = new Set(QUICK_APP_ALLOW_DOMAINS);
  for (const row of await fetchAffiliateRows(600)) {
    const dom = realMerchantDomain([row.original_url, row.affiliate_url]) || nameDomainOf(String(row.merchant_name || ''));
    if (dom) allow.add(dom);
  }
  return allow;
}

// GET /api/quick-apps — every live affiliate-registry merchant as a quick-app entry.
// Owner 23 Oct (screenshot): the home rail must show exactly 6 partner/seller
// logos; everything else stays behind View All. The OLD APK renders entries in
// server order, so the server pins the six curated partner domains FIRST and
// the rail shows those tiles; the View All screen (same endpoint) still lists
// the full catalogue. Crisp logos via the Wikidata P154 resolver replace the
// blurry DuckDuckGo fallback wherever one exists (owner logo rule).
const QUICK_APP_HOME_SIX = ['zomato.com', 'flipkart.com', 'amazon.in', 'swiggy.com', 'bookmyshow.com', 'myntra.com'];

/** Favicon host for admin-added custom quick apps (best-effort, never throws). */
function safeHostIcon(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'example.com'; }
}

/** Owner 23 Oct: partner-first ordering for /api/quick-apps — the home rail
 * (old APK renders server order) shows exactly the six curated partner
 * domains; every other seller keeps registry order behind them. */
export function quickAppsPartnerFirst<T extends { dom: string }>(rows: T[]): T[] {
  const pinned = new Map(QUICK_APP_HOME_SIX.map((d, i) => [d, i]));
  return [...rows].sort((a, z) => (pinned.get(a.dom) ?? QUICK_APP_HOME_SIX.length) - (pinned.get(z.dom) ?? QUICK_APP_HOME_SIX.length));
}
apiRouter.get('/quick-apps', async (_req, res) => {
  try {
    // Owner 23 Oct: 24h cache (quick-app logo resolution + registry reads are
    // expensive on every home load); admin custom-app edits purge instantly.
    const affiliates = await cachedSection('home:quick-apps', buildQuickAppsList);
    res.json({ success: true, affiliates });
  } catch {
    res.status(500).json({ success: false, error: 'quick_apps_unavailable' });
  }
});

/** Full quick-apps payload (curated six + curated catalogue + admin customs + registry).
 *  A failed build THROWS (never cached): the endpoint's catch answers 500 and the
 *  next request retries the build. */
async function buildQuickAppsList(): Promise<any[]> {
  try {

    // Owner 23 Oct: the six CURATED partners (Zomato, Flipkart, Amazon, Swiggy,
    // BookMyShow, Myntra) are not registry sellers — the registry holds niche
    // merchants (Libas, Asus, ...). The home rail must show the six partner
    // logos, so they are prepended from the curated catalogue (same source as
    // the web rail) with crisp logos + masking pointers; registry sellers follow.
    const CURATED_HOME_SIX_IDS = ['qapp-zomato', 'qapp-flipkart', 'qapp-amazon', 'qapp-swiggy', 'qapp-bookmyshow', 'qapp-myntra'];
    const { INITIAL_QUICK_APP_PARTNERS } = await import('../../src/data/quickAppsData');
    const curatedSix = CURATED_HOME_SIX_IDS
      .map((id) => INITIAL_QUICK_APP_PARTNERS.find((q) => q.id === id))
      .filter((q): q is NonNullable<typeof q> => !!q);
    const curatedLogos = await Promise.all(curatedSix.map((q) => resolveMerchantCrispLogo(q.name).catch(() => null)));
    const homeSix = curatedSix.map((q, i) => ({
      id: q.id,
      name: q.name,
      iconUrl: curatedLogos[i] || q.iconUrl,
      category: q.category || 'Partner',
      type: 'CPS',
      deepLink: '',
      webUrl: q.webUrl,
      description: q.description || `Try1Second partner: live prices from ${q.name}.`,
      payoutRate: 'Affiliate commission on every tracked sale',
      payoutAmount: 0,
      status: 'active',
      rating: q.rating || 4.2,
      downloadsOrUsers: q.downloadsOrUsers || '',
      badge: q.badge || 'Partner',
      bgColor: 'bg-slate-700',
      createdAt: q.createdAt || new Date().toISOString().split('T')[0],
      goUrl: createMaskingPointer(q.webUrl, { offerId: q.id, trusted: true }), // curated partner allow-list
    }));
    const curatedDomains = new Set(QUICK_APP_HOME_SIX);
    const rows = await fetchAffiliateRows(600);
    const seen = new Set<string>();
    const byName = new Map<string, { domains: Set<string>; category: string }>();
    for (const row of rows) {
      const name = String(row.merchant_name || '').trim();
      if (name.length < 2) continue;
      const dom = realMerchantDomain([row.original_url, row.affiliate_url]) || nameDomainOf(name);
      const bucket = byName.get(name) || { domains: new Set<string>(), category: String(row.categories || '').split(',')[0].trim() };
      if (dom) bucket.domains.add(dom);
      byName.set(name, bucket);
      seen.add(name.toLowerCase());
    }
    const entries = Array.from(byName.entries()).map(([name, b]) => {
      const dom = Array.from(b.domains)[0] || nameDomainOf(name) || 'example.com';
      const homepage = `https://${dom}`;
      return { name, dom,
        payload: {
        id: `qa-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`,
        name: name.slice(0, 60),
        iconUrl: `https://icons.duckduckgo.com/ip3/${dom}.ico`,
        category: b.category || 'Shopping',
        type: 'CPS',
        deepLink: '',
        webUrl: homepage,
        description: `Live-tracked coupons and cashback offers from ${name} via Try1Second.`,
        payoutRate: 'Affiliate commission on every tracked sale',
        payoutAmount: 0,
        status: 'active',
        rating: 0,
        downloadsOrUsers: '',
        badge: 'Live Coupons',
        bgColor: 'bg-slate-700',
        createdAt: new Date().toISOString().split('T')[0],
        goUrl: createMaskingPointer(homepage, { offerId: `qa-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, trusted: true }), // affiliate registry
        },
      };
    });
    // Owner 23 Oct (screenshot follow-up): the FULL curated catalogue ships —
    // the app's Quick Apps screen must list EVERY partner (Blinkit, Instamart,
    // Zepto, BigBasket, Ola, ...), not just the six home-rail pins. The six
    // pinned partners stay first; the rest of the curated catalogue follows.
    const curatedRest = INITIAL_QUICK_APP_PARTNERS.filter((q) => !CURATED_HOME_SIX_IDS.includes(q.id));
    const restLogos = await Promise.all(curatedRest.map((q) => resolveMerchantCrispLogo(q.name).catch(() => null)));
    const curatedExtra = curatedRest.map((q, i) => ({
      id: q.id,
      name: q.name,
      iconUrl: restLogos[i] || q.iconUrl,
      category: q.category || 'Partner',
      type: 'CPS',
      deepLink: '',
      webUrl: q.webUrl,
      description: q.description || `Try1Second partner: live prices from ${q.name}.`,
      payoutRate: 'Affiliate commission on every tracked sale',
      payoutAmount: 0,
      status: 'active',
      rating: q.rating || 4.2,
      downloadsOrUsers: q.downloadsOrUsers || '',
      badge: q.badge || 'Partner',
      bgColor: 'bg-slate-700',
      createdAt: q.createdAt || new Date().toISOString().split('T')[0],
      goUrl: createMaskingPointer(q.webUrl, { offerId: q.id, trusted: true }), // curated partner allow-list
    }));
    // Owner 23 Oct: admin-managed manual Quick Apps (quick_apps_custom, MySQL)
    let customApps: any[] = [];
    try {
      const rows = await getStore().query<any>('SELECT * FROM quick_apps_custom');
      customApps = rows
        .filter((r) => Number(r.is_active ?? 1) === 1)
        .sort((a, z) => Number(a.id) - Number(z.id))
        .map((r) => ({
          id: `qac-${r.id}`,
          name: String(r.name).slice(0, 60),
          iconUrl: r.icon_url ? String(r.icon_url) : `https://icons.duckduckgo.com/ip3/${safeHostIcon(String(r.web_url))}.ico`,
          category: r.category ? String(r.category) : 'Partner',
          type: 'CPS',
          deepLink: '',
          webUrl: String(r.web_url),
          description: r.description ? String(r.description) : `Try1Second partner: live prices from ${r.name}.`,
          payoutRate: 'Affiliate commission on every tracked sale',
          payoutAmount: 0,
          status: 'active',
          rating: 4.2,
          downloadsOrUsers: '',
          badge: r.badge ? String(r.badge) : 'Partner',
          bgColor: 'bg-slate-700',
          createdAt: String(r.created_at || '').slice(0, 10),
          goUrl: createMaskingPointer(String(r.web_url), { offerId: `qac-${r.id}`, trusted: true }), // owner-added merchant
        }));
    } catch { /* honest: table not present on pre-migration deploys */ }
    const knownNames = new Set<string>([...homeSix, ...curatedExtra, ...customApps].map((x) => String(x.name).toLowerCase()));
    // Partner-first order (owner 23 Oct): the six curated partner domains lead
    // the array so the home rail shows them; remaining sellers keep registry order.
    const ordered = quickAppsPartnerFirst(entries.filter((e) => !knownNames.has(e.name.toLowerCase())));
    // Crisp logo upgrade: admin/Wikidata P154 official art where available.
    const logos = await Promise.all(ordered.map((e) => resolveMerchantCrispLogo(e.name).catch(() => null)));
    const registryAffiliates = ordered
      // curated partners are already first as homeSix — drop registry dupes
      .filter((e) => !curatedDomains.has(e.dom))
      .map((e, i) => ({
        ...e.payload,
        iconUrl: logos[i] || e.payload.iconUrl,
      }));
    return [...homeSix, ...curatedExtra, ...customApps, ...registryAffiliates];
  } catch {
    throw new Error('quick_apps_build_failed');
  }
}

// POST /api/quick-apps/go — masking pointers for allow-listed partner webUrls.
apiRouter.post('/quick-apps/go', async (req: any, res) => {
  try {
    const items: Array<{ id?: string; url?: string }> = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500) : [];
    const allow = await quickAppAllowList();
    const goUrls: Record<string, string> = {};
    for (const it of items) {
      const url = String(it.url || '');
      const id = String(it.id || '');
      const host = domainHost(url);
      if (!id || !/^https:\/\//.test(url) || !allow.has(host)) continue; // unknown domain: direct launch stays client-side
      goUrls[id] = createMaskingPointer(url, { offerId: `qapp-${id}`, trusted: true }); // allow-listed admin partner
    }
    res.json({ success: true, goUrls });
  } catch {
    res.status(400).json({ success: false, error: 'bad_request' });
  }
});

// GET /api/home/showcase — the 8 curated homepage sections (owner spec 21 Oct).
// Real rows only; empty sections are omitted. Cached in-process for 10 min.
// GET /api/home/hero-banners — mixed-content hero carousel slides (owner 23
// Oct: slide 1 movie, slide 2 food, slide 3 ecom deal — composed from LIVE
// data, admin customs first). Web + Flutter consume the same payload.
apiRouter.get('/home/hero-banners', async (_req, res) => {
  try {
    // Owner 23 Oct: 24h cache — the carousel payload is MySQL + live-catalogue
    // composition that holds for a day; admin edits purge it instantly.
    const slides = await cachedSection('home:hero-banners', async () => {
      const { buildHeroBanners } = await import('../home/heroBanners');
      return buildHeroBanners();
    });
    res.json({ success: true, slides });
  } catch {
    res.json({ success: true, slides: [] }); // honest: carousel hidden until data exists
  }
});

apiRouter.get('/home/showcase', async (_req, res) => {
  try {
    // Owner 23 Oct: 24h cache — home sections are curated MySQL/catalogue reads;
    // admin banner edits purge this instantly via purgeSectionCache().
    const sections = await cachedSection('home:showcase', () => buildShowcase());
    res.json({ success: true, sections });
  } catch (e: any) {
    res.status(500).json({ success: false, error: 'showcase_unavailable' });
  }
});

// Owner 24 Oct ("kabhi band na ho"): automatic source-recovery audit trail —
// every source the background scanner re-activated on its own, newest first.
// Owner 25 Oct: recovery internals (source ids, failure classes, probes) admin-only.
apiRouter.get('/sources/recovery-log', authMiddleware, requireAdmin, async (_req, res) => {
  try {
    const { getStore } = await import('../common/db');
    const rows = await getStore().query(
      `SELECT source_id, source_name, vertical, prior_state, prior_failure_class, probe_query, rows_found, detected_at
       FROM source_recovery_log ORDER BY detected_at DESC LIMIT 100`,
    );
    res.json({ success: true, recoveries: rows });
  } catch (e: any) {
    res.status(500).json({ success: false, error: String(e?.message || e).slice(0, 120) });
  }
});

// Owner 25 Oct: engine/source internals are admin-only — the public radar views were
// removed; unauthenticated calls (old app builds) now get 401 with no internals.
apiRouter.get('/status', authMiddleware, requireAdmin, (_req, res) => {
  res.json({
    success: true,
    sources: sourcesStatusReport(),
    health: getAllHealth(),
    cache: cacheStats(),
    // Owner 4 Nov (CPU): proof of the savings, not a claim - how many responses were served from
    // the serialisation memo instead of re-running JSON.stringify over the same answer.
    jsonMemo: jsonMemoStats(),
    liveAnswer: liveAnswerMemoStats(),
    liveReplay: liveReplayStats(),
    // OWNER 4 Dec: proof that the process is being kept warm, and whether the ping is going
    // through the public edge (what resets lsnode's idle timer) or falling back to loopback.
    selfPing: selfPingStats(),
  });
});

// ============ Real price history per canonical entity ============
apiRouter.get('/history', async (req, res) => {
  const entity = Number(req.query.entity);
  if (!entity || entity <= 0) return res.status(400).json({ success: false, error: 'entity (canonical id) is required' });
  const limit = Math.min(Math.max(Number(req.query.limit) || 60, 1), 120);
  try {
    const { priceHistoryForEntity } = await import('../catalogue/catalogueService');
    const rows = await priceHistoryForEntity(entity, limit);
    const points = rows
      .map((r: any) => ({ price: Number(r.effective_price), capturedAt: r.captured_at }))
      .filter((p: any) => Number.isFinite(p.price) && p.price > 0);
    res.json({ success: true, points });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'history lookup failed' });
  }
});

// ============ Search pipeline (Section 6) ============

/**
 * LAST-CHANCE ROWS (owner 28 Oct, "hotels loading bahut der, results nahi aa rahe"):
 * when the 2.4s acquisition race times out the endpoint used to answer with an EMPTY
 * result set and pendingRefresh:true. The client then kept polling, and between polls the
 * screen had nothing to draw — an endless skeleton. Catalogue rows for this query are real,
 * previously verified prices, so we now spend one short bounded attempt to fetch them and
 * answer with rows. Costs at most `ms` (default 500ms), keeping the whole response inside
 * the owner's 3s ceiling.
 */
/**
 * LAST line of date defence for every answer that does not come from the pipeline
 * (owner 3 Nov: "returns cached or misaligned results from entirely different dates ...
 * desktop web, mobile web and app"). `lastChanceRows`, `recallGood` and
 * `recallGoodForVertical` all replay rows that were verified for SOME search; none of them
 * used to check that the day still matches THIS one. Measured on production 3 Nov: flights
 * IDR-DEL asked for 2026-11-27 returned 31 rows all dated 2026-11-03, twice in a row, because
 * the answer came from these paths. Rows provably dated another day are removed here; the
 * caller skips the fallback when nothing honest is left, so the client gets the "still
 * scanning" state for its own date instead of another date's prices.
 */
/** Header honesty on every exit path: verified sources must equal the shops on screen. */

/**
 * OWNER 27 Nov ("bengaluru select kiya response indore ka aa raha hai ... website mai ni aa raha"):
 * the web feed sends the picked destination in `query` and the profile city in `city`. Every catalogue
 * lookup, floor and presence check keyed off `city`, so the page kept answering Indore whatever was
 * picked - while the app (which sends the destination AS the city) was already correct.
 * The typed city therefore replaces the profile city at the API boundary, for both /api/search/live and
 * /api/scrape/live, so every downstream layer sees the same destination.
 */
// Verticals whose TYPED QUERY names a place. For every other vertical the query is a product/movie/service
// name and the client's own `city` is the truth (owner 2 Dec: a movie search in the app answered with Mumbai
// rows and only BookMyShow, because "Yeh Prem Mol Liya" was scraped into a city string).
const PLACE_IN_QUERY_VERTICALS = new Set(['hotels', 'hotel', 'flights', 'flight', 'bus', 'cab', 'trains', 'train', 'nearby']);

function cityForVertical(vertical: unknown, query: unknown, fallback: unknown): string {
  const v = String(vertical || '').toLowerCase();
  if (PLACE_IN_QUERY_VERTICALS.has(v)) return cityFromTypedQuery(query, fallback);
  const own = String(fallback || '').trim();
  return own.slice(0, 60);
}

function cityFromTypedQuery(query: unknown, fallback: unknown): string {
  const raw = String(query ?? '');
  const cleaned = raw
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}[\/.-]\d{1,2}([\/.-]\d{2,4})?\b/g, ' ')
    .replace(/\b(hotels?|stays?|rooms?|resorts?|hostels?|villas?|flights?|buses?|in|near|at|for|book|booking|cheap|best|budget|luxury|tonight|night|nights|today|tomorrow|this|next|weekend|under|price|from|to|compare|search|find|show|get|see|and|with|the)\b/gi, ' ')
    .replace(/[^a-zA-Z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const city = cleaned.split(' ').filter((t) => t.length >= 3).slice(0, 3).join(' ').trim();
  if (city.length >= 3 && city.length <= 40) return city;
  return String(fallback ?? '');
}

/**
 * The city a /api/scrape/live request is FOR. Only a hotel/stay query is a bare destination ("New Delhi", "hotels in
 * Goa"), so only there does the typed place replace the client's profile city. A route query ("indore to mumbai",
 * "Vijay Nagar to Rajwada") names TWO places, and cityFromTypedQuery would glue them into "indore mumbai", so
 * flights, bus and cab keep the client's city and carry their own route in `query`/`from`/`to`.
 */
function typedDestinationCity(vertical: unknown, query: unknown, fallback: unknown): string {
  const v = String(vertical || '').toLowerCase();
  const own = String(fallback ?? '');
  if (v !== 'hotels' && v !== 'hotel') return own;
  const q = String(query ?? '');
  if (/\bto\b|→|->/i.test(q)) return own;
  return cityFromTypedQuery(q, own);
}

function reconcileResponseSources<T extends Record<string, any>>(response: any): any {
  if (!response) return response;
  const state = (response.state || {}) as any;
  const verified = reconcileVerifiedSources((response.results || []) as any[], state.sourcesSucceeded);
  if (verified.length !== (state.sourcesSucceeded || []).length) {
    log.info('Search', 'verified-source count reconciled to the rows in the answer', {
      vertical: String(response?.query?.vertical || ''), claimed: (state.sourcesSucceeded || []).length, visible: verified.length,
    });
    response.state = { ...state, sourcesSucceeded: verified };
  }
  return response;
}

function gateRowsForDate<T extends Record<string, any>>(
  rows: T[],
  vertical: string,
  dates: { depart?: string; return?: string; checkin?: string; checkout?: string } | undefined,
): { rows: T[]; dropped: number; droppedOn: Record<string, number> } {
  // Owner 3 Nov: nothing price-less may be shown while live prices are missing.
  const priced = dropUnpricedRows(rows as any[], vertical);
  rows = priced.kept as T[];
  const g = enforceRequestedTravelDate(rows, vertical, dates || {}, {
    strictUndated: true,
    // hotels keep their undated property rows as price-less presence cards so the first poll is
    // never empty (owner 3 Nov); every other vertical still drops undated rows.
    undatedAsPresence: false,
  });
  return {
    rows: g.kept as T[],
    dropped: g.dropped + priced.dropped,
    droppedOn: { ...g.droppedOn, ...(priced.dropped ? { unpriced: priced.dropped } : {}) },
  };
}

/**
 * OWNER 3 Nov (desktop web flights screenshot: "Price unavailable" cards, 83 offers, no fares):
 * the web feed reads /api/scrape/live, and that path had NO date gate and NO price gate - the gates
 * lived on /api/search only, so every unpriced presence row reached desktop/mobile web while the app
 * (which reads /api/search) stayed clean. Same rules, same helpers, applied at the one place the web
 * gets its rows, so web and app can never disagree again: no price, no card; wrong date, no card;
 * and "N sources verified" only counts shops whose row survives.
 */
/**
 * The partner row must survive EVERY exit from the search handler, including the early ones that return
 * cached / last-known-good / last-chance rows without passing through finaliseLiveAnswer (owner 10 Nov:
 * "gromo abhi v ni aa raha ... app and site dono pr"). Applied on every branch that ships results.
 */
/**
 * Every answer exit funnels here: admin-typed finance entries (DB rows, source_id admin_manual) go first,
 * then the GroMo partner row. Owner 11 Nov: entries were saved but never reached the site because the
 * catalogue answer path skips the live-sweep merge entirely.
 */
async function withPartnerRow(response: any, vertical: string): Promise<any> {
  try {
    const v = String(vertical);
    if (response && Array.isArray(response.results)) {
      if (['loans', 'creditcards', 'insurance', 'account', 'banking'].includes(v)) {
        const { manualFinanceFeedRows, withManualFinanceRows } = await import('../marketing/financeOffers');
        const manual = await manualFinanceFeedRows(v);
        if (manual.length) {
          const before = response.results.length;
          response.results = withManualFinanceRows(response.results, v, manual);
          log.info('Search', 'manual finance entries attached to the answer', {
            vertical: v, manual: manual.length, before, after: response.results.length,
          });
        }
      }
      response.results = withGromoRow(response.results as any[], v);
    }
  } catch (e: any) {
    log.warn('Search', 'partner row attach failed', { error: String(e?.message || e).slice(0, 120) });
  }
  return response;
}


/** OWNER 8 Dec ("goibibo, makemytrip, sb kaha gaya wo compulsory hai"): mandated sellers must be visible on every
 *  flight answer. MakeMyTrip and Goibibo come back as labelled route-level cards; Yatra's own feed is gated, so its
 *  card is appended here, at the response edge, where no later pipeline gate can drop it. It carries no price and no
 *  BEST PRICE badge - only the seller name, the honest note and a deeplink with route and date prefilled. */
async function ensureMandatedFlightSellers(rows: any[], input: any): Promise<any[]> {
  const vertical = String(input?.vertical || rows?.[0]?.vertical || '');
  if (vertical !== 'flights') return rows;
  const has = (name: string) => (rows || []).some((r: any) =>
    String(r?.seller || r?.vendor || '').toLowerCase() === name
    || (r?.sellerQuotes || []).some((q: any) => String(q?.sellerName || '').toLowerCase() === name));
  if (has('yatra')) return rows;
  try {
    const presence = await buildFlightSellerPresence(
      { rawQuery: String(input?.query || ''), vertical: 'flights', travelDates: { depart: input?.travelDates?.depart } } as any,
      [] as any,
      [],
    );
    if (!presence.length) return rows;
    // The mandated-seller rows were mapped with a date and NOTHING else, so their exit was rebuilt without the city
    // and route and fell back to a bare partner page (measured 10 Dec: Ixigo's presence row exited to /hotels with no
    // city and no dates). The same request context the live rows get is passed here.
    return [...rows, ...presence.map((p: any) => offerToComparisonItem(p, {
      date: input?.travelDates?.depart,
      return: input?.travelDates?.return,
      city: String(input?.city || (input as any)?.location?.city || '') || undefined,
      route: /\bto\b/i.test(String(input?.query || '')) ? String(input?.query || '') : undefined,
    }))];
  } catch { return rows; }
}

async function finaliseLiveAnswer(response: any, vertical: string, dates: any, query?: string): Promise<any> {
  if (!response) return response;
  // OWNER 12 Dec ("cab ka result buyhatke.com jaisa"). A ride inside ONE city has no outstation tariff, but Bharat
  // Taxi / Savaari / QuickRide rows are REPLAYED from the catalogue (mined with an intercity route), so they came back
  // for "Vijay Nagar -> Rajwada" at Rs 1,900-5,240. This sits in the one place BOTH live handlers pass through, so the
  // rule cannot be missed by whichever endpoint the client uses. Ola/Rapido/Uber price the trip itself, which is what
  // buyhatke's Ride Compare shows.
  if (String(vertical) === 'cab' && Array.isArray((response as any).results)) {
    try {
      const legs = String(query || '').split(/\s+to\s+/i);
      if (legs.length >= 2 && sameCityTrip(legs[0], legs[1])) {
        const before = (response as any).results as any[];
        const kept = before.filter((r: any) => !/bharat\s*taxi|savaari|quickride/i.test(String(r?.seller || r?.vendor || r?.provider || '')));
        if (kept.length !== before.length) {
          response = { ...(response as any), results: kept };
          log.info('Search', 'dropped outstation-only cab rows on a same-city trip', { dropped: before.length - kept.length, kept: kept.length });
        }
      }
    } catch { /* the rule must never break an answer */ }
  }
  // IMAGE FAST LANE (owner 4 Dec, "app mai images v jldi ni aa raha"): point every row photo at our own proxy so
  // the card fetches one warm origin with an immutable cache instead of a cold handshake to a dozen publisher CDNs.
  {
    const { proxiedImage } = await import('../common/imageProxy');
    const width = vertical === 'movies' || vertical === 'movie' ? 480 : 520;
    const fields = ['image', 'imageUrl', 'image_url', 'photo', 'photoUrl', 'thumbnail', 'poster', 'posterUrl'];
    for (const row of (response.results || []) as any[]) {
      if (!row || typeof row !== 'object') continue;
      for (const f of fields) {
        const v = (row as any)[f];
        if (typeof v === 'string' && v.startsWith('http')) (row as any)[f] = proxiedImage(v, width);
      }
      // The real photo usually lives in attributes (image / image_url / image_urls), not on the row itself:
      // proxying only the top-level fields left every card pointing at the publisher CDN.
      const attrs = (row as any).attributes;
      if (attrs && typeof attrs === 'object') {
        for (const f of ['image', 'image_url', 'imageUrl', 'thumbnail', 'photo']) {
          const v = attrs[f];
          if (typeof v === 'string' && v.startsWith('http')) attrs[f] = proxiedImage(v, width);
        }
        const urls = attrs.image_urls;
        if (Array.isArray(urls)) attrs.image_urls = urls.map((u: any) => (typeof u === 'string' ? proxiedImage(u, width) : u));
        else if (typeof urls === 'string' && urls.startsWith('http')) attrs.image_urls = proxiedImage(urls, width);
      }
      for (const f of ['images', 'photos']) {
        const arr = (row as any)[f];
        if (Array.isArray(arr)) (row as any)[f] = arr.map((u: any) => (typeof u === 'string' ? proxiedImage(u, width) : u));
      }
    }
  }
  // OWNER 9 Nov: account TYPE must scope the feed (demat must not answer savings), and a film the site
  // prices from its observed seat band must not vanish on the app just because that seller carries no fare.
  if ((vertical === 'account' || vertical === 'banking') && query) {
    const kind = requestedAccountKind(String(query));
    if (kind) {
      const typed = enforceAccountKind((response.results || []) as any[], kind);
      if (typed.dropped) {
        log.info('Search', 'live answer: rows dropped for another account type', { vertical, kind, dropped: typed.dropped, droppedKinds: typed.droppedKinds });
        response.results = typed.kept;
        if (!response.results.length) response.pendingRefresh = true;
      }
    }
  }
  if (vertical === 'movies' || vertical === 'movie') {
    const band = fillMoviePricesFromBand((response.results || []) as any[]);
    if (band.filled) {
      log.info('Search', 'movie rows priced from the observed seat band', { vertical, filled: band.filled });
      response.results = band.rows;
    }
    // OWNER 21 Nov ("price kabhi app mai movie mai aata hai kabhi ni aata hai"): a film's fare can
    // only come from District/TicketNew's session gateway - BookMyShow publishes none. When neither
    // of those two has answered yet and NOT ONE row is priced, this is a snapshot of the film list,
    // not a finished answer, and every client (the app on its current build included) must keep the
    // chain alive instead of settling into a price-less feed.
    if (movieAnswerIsUnpricedSnapshot((response.results || []) as any[], response.sourcesSucceeded as any)) {
      response.pendingRefresh = true;
      log.info('Search', 'movie answer is an unpriced snapshot: band source has not answered yet', { vertical, rows: (response.results || []).length });
    }
  }
  // OWNER 24 Nov: a seller that answered after the answer snapshot is invisible on EVERY exit (cached or
  // live), so the rescue runs here, at the one place both surfaces pass through, before the gates.
  try {
    const { rescueLateSellers } = await import('../search/searchOrchestrator');
    const rescued = await rescueLateSellers({
      vertical: String(vertical),
      combined: (response.results || []) as any[],
      liveOffers: [],
      succeeded: ((response as any).state?.sourcesSucceeded || []) as string[],
      query: String(query || ''),
      depart: String((dates as any)?.depart || ''),
    });
    if (rescued.length !== (response.results || []).length) {
      (response as any).results = rescued;
    }
  } catch { /* rescue is best-effort */ }
  const gated = gateRowsForDate((response.results || []) as any[], vertical, dates || {});
  // OWNER 9 Nov ("indore to hyderabad search par indore to delhi ka results"): a cached or last-verified
  // row for ANOTHER city pair must never be painted for this search. Same vertical scope as the date gate.
  // MOVIES CITY GATE (owner 2 Dec): a movies answer must be the picked city's cinemas. BookMyShow's listing returns
  // every city it knows, so an Indore search was painting MUMBAI / NCR / UDAIPUR cards.
  if (query && ['movies', 'movie'].includes(String(vertical))) {
    try {
      const answerCity = String((response as any)?.location?.city || (dates as any)?.city || '');
      const movieCityGate = enforceRequestedMovieCity(gated.rows as any[], answerCity);
      if (movieCityGate.dropped) {
        log.info('Search', 'movies city gate dropped rows for another city', {
          vertical, city: answerCity, dropped: movieCityGate.dropped,
          droppedCities: movieCityGate.droppedCities, kept: movieCityGate.kept.length, examples: movieCityGate.examples,
        });
        gated.rows = movieCityGate.kept;
      }
    } catch { /* never break an answer for a gate */ }
  }
  if (query && ['flights', 'bus', 'cab'].includes(String(vertical))) {
    try {
      const requested = parseRouteQuery(String(query));
      if (requested) {
        // OWNER 12 Dec ("cab vertical mai prices hr location same aa raha hai"): a cab ride INSIDE one city is
        // priced by distance between the two points, so a row mined for another pickup in the same city is a
        // different trip and must not be replayed for it (measured: "Nihalpurmundi, Rau Tahsil, Indore ->
        // Airport Indore" showed "Rajwada Indore to Airport Indore" at Rs 39/101/110). City-level comparison is
        // right for flights and bus, which are priced per city pair, so it stays as it is for them.
        const strictLocal = String(vertical) === 'cab'
          && sameCityTrip(String(requested.from.city || ''), String(requested.to.city || ''));
        const routeGate = enforceRequestedRoute(gated.rows as any[], requested, { strictLocal });
        if (routeGate.dropped) {
          log.info('Search', 'route gate dropped rows for another city pair', {
            vertical, query, dropped: routeGate.dropped, droppedOn: routeGate.droppedOn,
            kept: routeGate.rows.length, examples: routeGate.examples,
          });
          gated.rows = routeGate.rows;
          if (!gated.rows.length) response.pendingRefresh = true;
        }
      }
    } catch { /* a gate must never break an answer */ }
  }
  if (gated.dropped) {
    log.info('Search', 'live answer gated before the web sees it', { vertical, dropped: gated.dropped, droppedOn: gated.droppedOn, kept: gated.rows.length });
    response.results = gated.rows;
    if (!gated.rows.length) response.pendingRefresh = true;
  }
  // OWNER 10 Nov, third report ("gromo abhi v ni aa raha ... app and site dono pr loan, credit card,
  // insurance, account section mai"): a slot in /api/ads is a surface each client must opt into, and an
  // installed APK older than v1.8.79 never asks for it. A result ROW is rendered by every client version on
  // both platforms, so the advisor rides the rows for the four finance verticals. Injected AFTER the date and
  // route gates (it carries no date and no route, so no gate should judge it) and always for these verticals,
  // even when the live sweep answered empty.
  // Manual entries + the partner row, through the same funnel every other exit uses.
  response = await withPartnerRow(response, String(vertical));
  return reconcileResponseSources(response);
}

async function lastChanceRows(input: SearchInput, ms = 500): Promise<any | null> {
  try {
    const attempt = runSearchFast({ ...input, coldDeadlineMs: Math.max(250, ms - 120) }, Math.max(250, ms - 120));
    const raced = await Promise.race([
      attempt,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
    ]) as any | null;
    const rows = raced?.results?.length || 0;
    return rows > 0 ? raced : null;
  } catch {
    return null;
  }
}

/**
 * READINESS PROBE (owner 3 Dec, "ni aa raha result"): the chat needs one cheap question — "does the catalogue hold
 * priced rows for this yet?" — while it waits for a cold pass. /api/search cannot answer that cheaply: it runs (or
 * joins) the whole acquisition sweep, so a probe against it can block for tens of seconds. This reads the catalogue
 * ONLY, with a hard 1.2 s budget, and answers a count. No acquisition, no cache writes, no side effects.
 */
apiRouter.get('/ready', async (req, res) => {
  const vertical = normalizeVerticalId(String(req.query.vertical || '')) || 'ecommerce';
  const query = String(req.query.query || '').slice(0, 120);
  const city = String(req.query.city || '').slice(0, 60) || undefined;
  const terms = query.split(/\s+/).filter((t) => t.length >= 3).slice(0, 2);
  try {
    const { findCatalogueOffers } = await import('../catalogue/catalogueService');
    const rows = await Promise.race([
      findCatalogueOffers(String(vertical), { city, limit: 8, queryTerms: terms.length ? terms : undefined }),
      new Promise<any[]>((resolve) => setTimeout(() => resolve([]), 1_200)),
    ]);
    const priced = (rows || []).filter((r: any) => Number(r.effective_price || r.price || 0) > 0);
    res.json({ ok: true, vertical, ready: priced.length > 0, rows: priced.length });
  } catch {
    res.json({ ok: true, vertical, ready: false, rows: 0 });
  }
});

// IMAGE FAST LANE (owner 4 Dec): one warm origin + immutable cache instead of a dozen cold publisher CDNs.
apiRouter.get('/img', async (req, res) => {
  const { handleImageProxy } = await import('../common/imageProxy');
  await handleImageProxy(req, res);
});

apiRouter.post('/search', async (req, res) => {
  const input: SearchInput = {
    query: String(req.body.query || '').slice(0, 300),
    vertical: normalizeVerticalId(req.body.vertical) as SearchInput['vertical'],
    pincode: req.body.pincode,
    city: cityForVertical(req.body.vertical, req.body.query, req.body.city),
    locality: req.body.locality,
    lat: req.body.lat,
    lng: req.body.lng,
    travelDates: req.body.travelDates && typeof req.body.travelDates === 'object' ? {
      depart: String(req.body.travelDates.depart || '').slice(0, 10) || undefined,
      return: String(req.body.travelDates.return || '').slice(0, 10) || undefined,
    } : undefined,
    guests: Number(req.body.guests) || undefined,
    from: String(req.body.from || '').slice(0, 120) || undefined,
    to: String(req.body.to || '').slice(0, 120) || undefined,
  };
  if (String(input.vertical) === 'cab') input.query = resolveCabQuery(input.query, input.city);
  /**
   * OWNER 12 Dec ("cab hr city pr aana chaiye"): this endpoint has many exits (live, settled, last-verified, vertical
   * fallback, empty). Decorating one of them left Patna answering zero rows. The answer is decorated ONCE here, at the
   * single point every exit passes through, so a cab search in any city always carries the major providers.
   */
  if (String(input.vertical) === 'cab') {
    const sendJson = res.json.bind(res);
    (res as any).json = (body: any) => {
      try {
        if (body && Array.isArray(body.results)) return sendJson(withCabCityCoverageForAnswer(body, input));
      } catch { /* never block an answer on decoration */ }
      return sendJson(body);
    };
  }
  // OWNER 4 Dec (boot log: "biryani" answered 0 rows while "biryani + Indore/452001" answered 87): the delivery
  // verticals price per store and per zone, so a search with no area can never be filled honestly. It used to come
  // back as a bare zero; it now carries the reason, and the answer still shows whatever the catalogue has.
  const needsArea = ['grocery', 'food', 'cab', 'nearby'].includes(String(input.vertical))
    && !String(input.city || '').trim() && !String(input.pincode || '').trim();
  const areaNotice = needsArea
    ? 'Delivery prices depend on your area, so nothing can be priced without one. Add a locality or pincode (or turn on location) and the same search fills with real store prices.'
    : '';
  // The handler answers from several places (live, last-chance, unavailable), so the notice is attached at the
  // response edge instead of in each branch: an empty delivery answer must never read as "we found nothing".
  if (areaNotice) {
    const sendJson = res.json.bind(res);
    (res as any).json = (payload: any) => {
      if (payload && !((payload.results || []).length)) {
        payload = {
          ...payload,
          honestNotice: areaNotice,
          state: { ...(payload.state || {}), honestNotice: areaNotice, needsArea: true },
        };
      }
      return sendJson(payload);
    };
  }
  if (!input.query?.trim()) return res.status(400).json({ success: false, error: 'A search query is required.' });
  // OWNER 18 Nov (master prompt section 1): a typo must never break the search. The lens path already
  // repairs misspelled tokens before asking the sources; the FEED did not, so "amul buter" or "aata"
  // reached Blinkit/Zepto verbatim and came back empty. Only the product verticals are repaired, because
  // there the vocabulary is brands/products; a travel query keeps every word ("indor" must stay "indor"
  // for the flight resolver, never become "indigo"). The original text is echoed back, never hidden.
  const feedSpelling = ['grocery', 'food', 'ecommerce'].includes(String(input.vertical))
    ? fixSpelling(String(input.query))
    : null;
  if (feedSpelling?.corrected) input.query = feedSpelling.query;
  // OWNER RULE (27 Oct, "hr vertical ka results within 3 sec"): the pipeline budget
  // bounds acquisition, but a cold vertical can still spend extra time afterwards
  // (context build, ranking, image/lender enrichment). Measured: movies answered at
  // 3.2s even with a 2.6s acquisition deadline, because assembly ran past it. So the
  // HTTP handler ALSO races the whole search against the same ceiling: if assembly is
  // still running at the deadline, answer with the honest still-acquiring marker
  // (pendingRefresh) and let the pipeline finish into the cache the next poll reads.
  const searchStart = Date.now();
  // OWNER 30 Oct (console audit): this handler called allowPending(chainKey, ...) but never
  // declared the key, so the honest "sources still scanning, no rows yet" answer threw a
  // ReferenceError -> 500 exactly when a vertical was slow. Same identity recipe as the
  // /scrape/live path: one key per search chain, so the flag can expire instead of feeding
  // an endless poll loop.
  const chainKey = pollKey([
    req.ip, input.vertical, input.query, input.city, input.pincode,
    input.travelDates?.depart, input.travelDates?.return,
  ]);
  input.coldDeadlineMs = input.coldDeadlineMs || resultDeadlineMs();
  // Owner 28 Oct, 'har vertical hotels jaisa': measured cold verticals answered at 3.3-4.5s
  // because the race timer fired at 2.4s and the fallback then ran on top. Acquisition now
  // gets 2.0s and the last-chance floor 0.6s, so the FINAL byte lands under the 3s promise
  // for every vertical instead of only the fast ones.
  const budgetMs = Math.min(resultDeadlineMs(), 2000);
  // OWNER 30 Oct: the primary search endpoint rides the same load governor as
  // /api/scrape/live (CPU-tied concurrency, FIFO queue, duplicate suppression, repeat
  // cache). A closed socket cancels this waiter only; the scan keeps filling the cache.
  const searchAbort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) searchAbort.abort(); });
  const searched = runLiveSearch(input, { signal: searchAbort.signal });
  searched.catch(() => undefined); // the abandoned race leg must never crash the process
  // ONE SEARCH = THE WHOLE SELLER SET (owner 3 Nov). The 2s race is what made the answer carry
  // 2 sellers one minute and 5 the next, so the SAME promise is now given the vertical's full
  // sweep budget: hotels 20s, flights 18s, bus 15s, others 10s (T1S_FULL_SWEEP_MS overrides).
  // Crucially this is one await on one acquisition. An earlier version POLLED runSearch in a
  // loop, which restarted acquisition every 1.5s and starved the pipeline - measured live on
  // 3 Nov 12:0x: flights and hotels answered 0 rows after 20s while bus (already cached)
  // answered 69. Never poll here again.
  // OWNER 8 Dec ("content ab pakka, timing thoda baaki hai - 4 sec bhi theek par pehla answer fast ho"):
  // the first byte leaves from whichever complete answer we already hold, in this order:
  //   1. last-known-good - the WHOLE finished sweep for this exact question, every seller that answered it;
  //   2. the catalogue floor - real CACHED_VERIFIED rows, date/city/price gated, built right here.
  // Only when neither exists does the request wait (awaitSettledAnswer below). The sweep that runLiveSearch()
  // started just above keeps running in every case, and pendingRefresh tells the client to poll for fresh prices.
  // Measured before this: 3.4s warm, because a pendingRefresh floor answer was discarded in favour of the settle
  // wait.
  // OFF by default (owner 8 Dec, measured): the floor answers in ~0.28 s but carries only 3-7 sellers for
  // 'hotels in delhi' (35 rows) while the settled sweep carries 14, and this branch returns before runSearch()
  // can replay the settled answer, so the client polls forever at pendingRefresh true. Content first
  // ('4 sec bhi bahut acha time hai'), so the path is opt-in via T1S_FAST_FLOOR=1.
  if (process.env.T1S_FAST_FLOOR === '1') {
    const sendFast = async (answer: any, from: string, pending = true): Promise<boolean> => {
      let fast: any = reconcileResponseSources(answer);
      const fastGate = gateRowsForDate((fast.results || []) as any[], String(input.vertical), input.travelDates);
      if (fastGate.dropped) {
        log.info('Search', 'fast answer gated', {
          vertical: String(input.vertical), from, dropped: fastGate.dropped, kept: fastGate.rows.length, on: fastGate.droppedOn,
        });
        fast.results = orderFlightRowsLast(fastGate.rows as any[], String(input.vertical));
      }
      if (!(fast.results || []).length) return false;
      fast = await withPartnerRow(fast, String(input.vertical));
      fast.state = { ...(fast.state || {}), servedFrom: from, pendingRefresh: pending };
      (fast as any).servedFrom = from;
      (fast as any).pendingRefresh = pending;
      log.info('Search', 'answered before the sweep settled', {
        vertical: String(input.vertical), from, rows: (fast.results || []).length, ms: Date.now() - searchStart,
      });
      res.json({ ...fast, latencyMs: Date.now() - searchStart });
      return true;
    };
    // 0. A settled answer already in the response cache is the best possible first byte - instant AND complete.
    //    Step aside here so the normal path serves it; otherwise this fast floor would answer instead of it and the
    //    client would poll forever at the floor's thinner seller set (measured: 3 sellers, pendingRefresh stuck true).
    const warm = await peekCachedAnswer(input).catch(() => null);
    if (warm && (warm.results || []).length) {
      // A fresh cached answer is complete: keep its own pendingRefresh (normally false) so the client stops polling.
      const warmPending = (warm as any)?.state?.pendingRefresh === true || (warm as any)?.pendingRefresh === true;
      if (await sendFast(warm as any, (warm as any).servedFrom || 'cache', warmPending)) return;
    }
    // 1. A complete finished sweep for this exact question: instant and every seller.
    const remembered = recallGood(input);
    if (remembered && (remembered.rows || []).length) {
      if (await sendFast({
        query: input,
        results: remembered.rows,
        state: { servedFrom: 'last_verified', sourcesAttempted: [], sourcesSucceeded: [], sourcesFailed: [], pendingRefresh: true },
      }, 'last_verified')) return;
    }
    // 2. The catalogue floor (cold question, catalogue already holds real rows for it).
    const floorAnswer = await catalogueFloorAnswer(input, searchStart).catch(() => null);
    if (floorAnswer && (floorAnswer.results || []).length) {
      if (await sendFast(floorAnswer as any, 'catalogue')) return;
    }
  }

  const sweepVertical = String(input.vertical || '');
  // Ceilings measured, not guessed: flights land priced rows by ~15-22s from a cold start
  // (local run 3 Nov: 163 priced rows, 8 sellers), hotels' publishers (Yatra/EMT/OYO/Agoda) land
  // later than that, and production measured 40-60s for a fully cold Shimla sweep. The owner's
  // rule is price-or-nothing, so hotels get the longest ceiling.
  // OWNER 3 Nov: "jo slow hai unka wait kr ke results lao, ek search pr miss ni krna kissi ko v".
  // Measured against production the slow tail is real work, not a hang: the heavy flight OTAs
  // (makemytrip, goibibo, yatra, ixigo, budgetair, aix) were still fetching at the old 20s mark, and
  // hotel publishers land 12-30s in. So the single search now waits longer ONCE instead of asking the
  // user to search again: flights 28s, hotels 34s (their publishers are slowest), bus 22s, others
  // 16s, still inside the ~55s front-proxy wall that made larger budgets impossible. Whatever a
  // seller still does not deliver inside its own ceiling is covered by seller memory, so a late
  // seller never disappears from the seller set.
  // OWNER 23 Nov: the sweep is clamped to the response wall. Measured on production, hotels waited 34 s while the
  // wall fired at 30 s, so a cold hotels search ALWAYS got the wall's answer and the slow sellers it was waiting for
  // could never arrive. Now the sweep always settles first (wall - 4 s) and the wall is only the last resort.
  // OWNER 4 Dec ("super fast mtlb 3s ke andar result aana chaiye"): the per-vertical sweep ceilings (hotels 34s,
  // flights 28s, bus 22s, movies 20s) were the whole reason a cold search sat on a loader. The first answer now
  // leaves at ~2.2s; the sweep keeps running for the SAME question and the finished, complete seller set is
  // replayed from the repeat cache on the client's next poll, so nothing is lost by not waiting here.
  // Cab keeps its own ceiling (see runLivePipeline): its partners need geocode + OSRM + a fare call, and the
  // owner requires Uber, Ola and Rapido on every cab answer. Every other vertical answers at ~2.2s.
  // OWNER 12 Dec: 6.5 s cut the cab sweep before Ola/Rapido returned, so every local ride answered with catalogue
  // rows and no price. The cab sweep gets the room its fare chain needs; the press waits on it (pressWantsFinal).
  const fastSweepMs = sweepVertical === 'cab'
    ? (Number(process.env.T1S_CAB_SWEEP_MS) || 20_000)
    : (Number(process.env.T1S_FAST_SWEEP_MS) || 2_200);
  const sweepBudget = Math.max(budgetMs, clampSweepMs(Number(process.env.T1S_FULL_SWEEP_MS || fastSweepMs)));
  let response = (await awaitSettledAnswer(input, sweepBudget)) as Awaited<ReturnType<typeof runSearch>> | null;
  // OWNER 8 Dec ("haan muje first paint pr hi sb answer chaiye super fast"): measured on production, the ~2.2 s first
  // paint returned whatever the sweep had landed by then - 3 sellers / 40 rows on BLR-COK while the settled answer for
  // the same question was 15 sellers / 342 rows. The fast answer is now compared with the last COMPLETE answer for the
  // same question (lastKnownGood, which only ever stores real finished sweeps): when the fast snapshot covers fewer
  // sellers, the complete set is what the first paint shows, flagged pendingRefresh so the client's next poll still
  // replaces it with fresh prices. Nothing is invented - these are rows that sellers really returned minutes ago, and
  // every card carries its own "checked N min ago".
  try {
    const freshRows = (((response as any)?.results) || []) as any[];
    const sellerKey = (r: any) => String(r?.seller || r?.vendor || '').toLowerCase().trim();
    const freshSellers = new Set(freshRows.map(sellerKey).filter(Boolean));
    const remembered = recallGood(input);
    if (remembered && Array.isArray(remembered.rows) && remembered.rows.length) {
      const rememberedSellers = new Set(remembered.rows.map(sellerKey).filter(Boolean));
      if (rememberedSellers.size > freshSellers.size) {
        log.info('Search', 'first paint served the complete seller set from last-known-good', {
          vertical: String(input.vertical || ''), fastSellers: freshSellers.size, fullSellers: rememberedSellers.size,
          fastRows: freshRows.length, fullRows: remembered.rows.length,
        });
        response = {
          ...((response as any) || {}),
          results: remembered.rows,
          state: { ...(((response as any)?.state) || {}), servedFrom: 'last_verified', pendingRefresh: true },
        } as any;
      }
    }
  } catch { /* a fast answer is still a valid answer on its own */ }
  // OWNER 9 Dec ("cab vertical mai kabhi ola aata hai, kabhi rapido aata hai, kabhi bharat taxi aata hai kabhi ni"):
  // measured on production, the partners do not flap - the QUERY SHAPE decides who can answer. Ola/Rapido/Uber price a
  // TRIP (both ends geocoded); Bharat Taxi/InDrive price a CITY. So "Indore" answers Bharat Taxi + InDrive, a route
  // answers Ola + Rapido, and a locality that does not geocode answers nobody - each looking like a partner that
  // randomly vanished. Rather than invent a fare, the answer now says which shape it is and what to add.
  try {
    if (String(input.vertical) === 'cab') {
      // OWNER 12 Dec ("cab ka result buyhatke.com jaisa"). MEASURED on production after the fetch guard shipped:
      // a local Indore ride still showed Bharat Taxi fares of Rs 1,900-5,240 ("Vijay Nagar -> Rajwada",
      // "Palasia -> Vijay Nagar"), because those rows are REPLAYED from the catalogue (mined with an outstation
      // route) - stopping the fetch is not enough, the rule has to hold on the answer too. Bharat Taxi and Savaari
      // publish city-to-city one-way tariffs only, so a ride inside one city gets no row from them rather than a
      // wrong price. Ola, Rapido and Uber price the trip itself, which is what buyhatke's Ride Compare shows.
      const OUTSTATION_ONLY = /bharat\s*taxi|savaari|quickride/i;
      const reqFrom = String((input as any).from || '').trim() || String(input.query || '').split(/\s+to\s+/i)[0] || '';
      const reqTo = String((input as any).to || '').trim() || String(input.query || '').split(/\s+to\s+/i)[1] || '';
      const sameCityRequest = sameCityTrip(reqFrom, reqTo);
      if (sameCityRequest) {
        const before = ((((response as any)?.results) || []) as any[]);
        const kept = before.filter((r: any) => !OUTSTATION_ONLY.test(String(r?.seller || r?.vendor || r?.provider || '')));
        if (kept.length !== before.length) {
          response = { ...((response as any) || {}), results: kept } as any;
          log.info('Search', 'dropped outstation-only cab rows on a same-city trip', { dropped: before.length - kept.length, kept: kept.length });
        }
      }
      const cabRows = ((((response as any)?.results) || []) as any[]);
      const sellers = new Set(cabRows.map((r: any) => String(r?.seller || r?.vendor || '').toLowerCase()));
      const missing = (['uber', 'ola', 'rapido'] as const).filter((p) => ![...sellers].some((sName) => sName.includes(p)));
      if (missing.length) {
        const label = missing.map((p) => (p === 'ola' ? 'Ola' : p === 'uber' ? 'Uber' : 'Rapido')).join(', ');
        // Wording follows what the answer HOLDS, not the typed words: the pipeline normalises a city question into a
        // route internally, which is how "Indore" kept getting the trip sentence. No trip row at all => the useful
        // action is to add a drop location.
        const hasTripRows = cabRows.some((r: any) => /uber|ola|rapido/i.test(String(r?.seller || r?.vendor || '')));
        const verb = missing.length > 1 ? 'return' : 'returns';
        const notice = sameCityRequest
          ? `${label} price this ride and ${verb} on the next scan. Bharat Taxi and Savaari publish outstation fares only, so they are not shown for a ride inside one city.`
          : hasTripRows
          ? `${label} could not price this exact trip just now (both pickup and drop must resolve). The city partners below are live; ${label} ${verb} on the next scan.`
          : `Add a drop location to compare ${label} for this trip - they price a full trip, not a city. City partners (Bharat Taxi, InDrive) are live below.`;
        const prevState = ((response as any)?.state) || {};
        response = {
          ...((response as any) || {}),
          honestNotice: notice,
          state: { ...prevState, honestNotice: notice },
        } as any;
      }
    }
  } catch { /* a notice must never break the answer */ }
  if (response && (response as any).results?.length) {
    // Everything the feed learns is remembered too, so "Ask Try1Second" starts from real history
    // rather than only from questions asked inside the assistant.
    const r = response as any;
    if (!r.state?.pendingRefresh) {
      void ensureSearchMemoryTable()
        .then(() => rememberAnswer(
          { vertical: String(input.vertical || ''), query: String(input.query || ''), city: String(input.city || ''), depart: String(input.travelDates?.depart || '') },
          { rows: r.results, sellers: (r.state?.sourcesSucceeded || []).map((id: string) => id.replace(/^w_[a-z]+_/, '')) },
        ))
        .catch(() => undefined);
    }
  }
  // SINGLE SEARCH MUST LAND ROWS (owner 3 Nov requirement 3). A cold answer whose floor was wiped
  // by the date gate is not an answer while the pipeline is still scanning this exact date, so wait
  // on the SAME in-flight search (no new acquisition, no second press) and answer with its gated
  // rows. Measured before this: flights/hotels/bus 2026-11-27 answered 0 rows in 1.5-3.2s.
  // ONE SEARCH = THE WHOLE SELLER SET (owner 3 Nov: "jitne v sellers hai unn sb ka data aaye,
  // kabhi 2 seller ka live aata hai kabhi 5 seller ka, aur ye hr vertical mai ho raha hai").
  // The answer used to race the pipeline for ~2s and return whatever had landed. Now, while the
  // answer still says pendingRefresh, it waits for the sweep to SETTLE (every worker answered,
  // failed or hit its own ceiling) and returns that - bounded per vertical, then the newest
  // snapshot is used unchanged.
  // No second look needed: awaitSettledAnswer already awaited the real live pipeline for this
  // exact question (not the fast floor answer). `searched` stays referenced so the load governor
  // still sees this waiter and the scan keeps filling the cache if the client hangs up.
  if (!response) response = (await Promise.race([
    searched,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
  ])) as Awaited<ReturnType<typeof runSearch>> | null;
  // Nothing leaves the server without passing the same date + city + PRICE rules. A date whose
  // every priced row was dropped answers with the honest scan state, never a price-less card.
  if (response) {
    response = reconcileResponseSources(response);
    const finalGate = gateRowsForDate((response as any).results || [], String(input.vertical), input.travelDates);
    if (finalGate.dropped) {
      log.info('Search', 'final answer gated', {
        vertical: String(input.vertical), dropped: finalGate.dropped, kept: finalGate.rows.length, on: finalGate.droppedOn,
      });
      (response as any).results = orderFlightRowsLast(finalGate.rows as any[], String(input.vertical));
      if (!finalGate.rows.length) (response as any).state = { ...((response as any).state || {}), pendingRefresh: true };
      response = reconcileResponseSources(response);
    }
    // The shared finaliser is not on this path, so the advisor row is added here for the four finance verticals.
    response = await withPartnerRow(response, String(input.vertical));
  }
  if (!response) {
    const fallback = await lastChanceRows(input, 600);
    const fallbackGate = fallback
      ? gateRowsForDate((fallback as any).results || [], String(input.vertical), input.travelDates)
      : { rows: [], dropped: 0, droppedOn: {} };
    if (fallback && fallbackGate.dropped) {
      log.info('Search', 'last-chance rows dropped for answering a different travel date', {
        vertical: String(input.vertical), dropped: fallbackGate.dropped, kept: fallbackGate.rows.length, droppedOn: fallbackGate.droppedOn,
      });
    }
    if (fallback && fallbackGate.rows.length) {
      return res.json({
        ...fallback,
        // Owner 28 Oct (server-level, no app rebuild): bare flight rows trail.
        results: withGromoRow(orderFlightRowsLast(fallbackGate.rows, String(input.vertical)), String(input.vertical)),
        pendingRefresh: true,
        honestNotice: 'Showing our last verified prices while live sources keep scanning. They update here automatically.',
        latencyMs: Date.now() - searchStart,
      });
    }
    const lkgTimeout = recallGood(input);
    const lkgGateB = lkgTimeout ? gateRowsForDate(lkgTimeout.rows as any[], String(input.vertical), input.travelDates) : null;
    if (lkgTimeout && lkgGateB && lkgGateB.rows.length) {
      return res.json({
        results: withGromoRow(lkgGateB.rows, String(input.vertical)),
        ...lkgTimeout,
        pendingRefresh: true,
        honestNotice: 'Showing our last verified prices for this search while live sources keep scanning. They update here automatically.',
        latencyMs: Date.now() - searchStart,
      });
    }
    // OWNER 30 Oct (priority): "first attempt mai hi results lao — ye nahi ki pehle khaali
    // aaya aur 15s baad bhar gaya". An empty first answer is only honest when the live
    // acquisition genuinely has nothing yet, so before giving up we keep waiting on the SAME
    // in-flight search up to a cold ceiling. Nothing is cached or faked here: the extra wait
    // either returns the real rows the pipeline produced or the same honest pending marker.
    // OWNER 4 Dec: this ceiling added up to 7s on top of an empty first answer. The client polls on
    // pendingRefresh anyway, so the honest marker leaves at ~3s and the rows arrive on the next poll.
    const ceilingMs = Math.max(budgetMs, Number(process.env.T1S_COLD_SEARCH_CEILING_MS || 2_800));
    const late = (await Promise.race([
      searched,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), ceilingMs - budgetMs)),
    ])) as Awaited<ReturnType<typeof runSearch>> | null;
    if (late && (late.results || []).length) {
      return res.json({
        ...(await finaliseLiveAnswer(late, String(input.vertical), input.travelDates, input.query)),
        pendingRefresh: allowPending(chainKey, true),
        honestNotice: 'Live prices, straight from the sources that answered. Any remaining sites keep scanning and fill in here automatically.',
        latencyMs: Date.now() - searchStart,
      });
    }
    return res.json({
      results: [],
      honestNotice: 'Live sources are still scanning for exactly what you typed. Prices appear here automatically within a few seconds.',
      sourcesAttempted: (late as any)?.sourcesAttempted || [],
      sourcesSucceeded: (late as any)?.sourcesSucceeded || [],
      sourcesFailed: (late as any)?.sourcesFailed || [],
      servedFrom: 'unavailable',
      pendingRefresh: allowPending(chainKey, true), resultsCount: 0, latencyMs: Date.now() - searchStart,
    });
  }
  // SELF-HEAL SAFETY NET (owner 23 Oct — "loader ke 3-2-1 hone pr bhi results
  // bahut late"): a search that did NOT come from the warm cache means the
  // background keep-warm rotation is dead (every vertical default should be
  // cache-warm within its 12-min cadence). Re-trigger the default warm pass
  // fire-and-forget, bounded to at most once per 10 minutes process-wide so a
  // burst of cold searches can never stampede the sources. Real searches only,
  // same honesty rules as the cron warmer.
  if (String(response.state?.servedFrom || '') !== 'cache') {
    const now = Date.now();
    if (now - _lastEmergencyWarmAt > 10 * 60_000) {
      _lastEmergencyWarmAt = now;
      void import('../cron/warm').then(({ keepWarmDefaults }) => keepWarmDefaults()).catch(() => undefined);
    }
  }
  if (process.env.LOG_LEVEL === 'debug') {
    const vc: Record<string, number> = {};
    for (const o of response.results as any[]) vc[String((o as any).vendor || (o as any).seller || '?')] = (vc[String((o as any).vendor || (o as any).seller || '?')] || 0) + 1;
    console.error(JSON.stringify({ dbg: 'runSearch raw', n: response.results.length, vendors: vc, vertical: String(input.vertical || '') }));
  }
  // OWNER 7 Nov ("flights mai sahi results ke liye app mai 2-3 baar new search karna padta hai"):
  // the app's first press asked for a snapshot and then had to POLL until the pipeline finished -
  // every poll is another round trip through the relay, and a throttled/slow poll looked to the
  // owner like "the search did not work". A press may now ask for the SETTLED answer in the same
  // request (`settle: true`, the app sends it on user presses). The wait joins the SAME in-flight
  // pipeline (awaitSettledAnswer never starts a second scrape), is capped well under the proxy wall,
  // and any failure falls straight through to the normal snapshot so this can never hang a search.
  // OWNER 9 Nov ("future date ka results ni aata"): measured on production, the FIRST cold search for a
  // fresh (vertical, city, date) answered 0 rows in 79-169ms with sourcesAttempted 0 - an empty floor that
  // a second attempt would have filled. An EMPTY answer now always waits on the same in-flight pipeline
  // (never a second scrape), whether or not the client asked to settle and whatever pendingRefresh says.
  const emptyFirstAnswer = Boolean(response) && ((response as any).results || []).length === 0;
  if ((req.body?.settle === true && response && (response as any).pendingRefresh) || emptyFirstAnswer) {
    const settleMs = Math.max(3000, Math.min(Number(req.body.settleMs) || 22000, 24000));
    try {
      const settled = await Promise.race([
        awaitSettledAnswer(input, settleMs),
        new Promise((resolve) => setTimeout(() => resolve(null), settleMs + 1500)),
      ]);
      if (settled && Array.isArray((settled as any).results)) {
        const before = ((response as any).results || []).length;
        const after = (settled as any).results.length;
        // Only adopt a strictly better answer: a settled one that is at least as complete.
        if (after >= before) response = settled as any;
        if (process.env.LOG_LEVEL === 'debug') {
          console.error(JSON.stringify({ dbg: 'settle adopted', vertical: input.vertical, before, after }));
        }
      }
    } catch { /* best effort: the snapshot below is still a valid answer */ }
  }
  // Owner 28 Oct, standing rule enforced at the API boundary: a flight row missing
  // flight number / dep-arr / duration goes to the BOTTOM of the feed. The installed
  // Play Store app cannot be patched remotely, so this ordering ships server-side.
  let gatedResponse = await finaliseLiveAnswer(response, String(input.vertical), input.travelDates, input.query);
  // OWNER 10 Nov (deep-link-first hybrid, added ON TOP of the existing pipeline): partners we cannot read
  // server-side (Booking.com, IndiGo, Akasa...) are still offered as intent hubs that exit through the
  // affiliate chain, plus any real catalogue price we already hold for that exact merchant + date.
  gatedResponse = await attachIntentHubs(gatedResponse, {
    vertical: String(input.vertical),
    query: String(input.query || ''),
    city: input.city,
    depart: input.travelDates?.depart,
    returnDate: input.travelDates?.return,
  });
  // OWNER 8 Dec (screenshot: the app's first paint showed flight cards with a title and 'BEST PRICE' but NO price,
  // while the same search's later paint was priced - first paint vs second paint): /api/search answered with raw
  // offer rows (prices.effectivePrice, attributes.departure...), and the app's card model reads primaryPrice /
  // priceAvailable / subtitle, which only /api/scrape/live used to carry. The price is now mirrored onto the card
  // fields additively - the raw prices/attributes stay untouched, so nothing that already read them changes.
  const withCardFields = (rows: any[]): any[] => (rows || []).map((o: any) => {
    if (!o || typeof o !== 'object') return o;
    const attrs = o.attributes || {};
    const routeLevel = !attrs.flight_number && !attrs.departure;
    const eff = Number(o.prices?.effectivePrice ?? o.prices?.mandatoryTotal ?? o.prices?.fees?.basePrice ?? 0) || 0;
    const list = Number(o.prices?.listPrice ?? 0) || 0;
    return {
      ...o,
      primaryPrice: Number(o.primaryPrice ?? 0) || eff,
      originalPrice: Number(o.originalPrice ?? 0) || (list > eff ? list : 0),
      priceAvailable: typeof o.priceAvailable === 'boolean' ? o.priceAvailable : eff > 0,
      currency: o.currency || o.prices?.currency || 'INR',
      // OWNER 9 Dec ("redirection v ni ho raha tha usko v fix kro iss vertical pr"): cab rows reached the client with
      // ONLY sellerUrl - no url, no appBookUrl - so the Book button had nothing to open and the tap did nothing. Every
      // row now carries the masked /api/out pointer, and a cab row with both ends also carries the in-app booking
      // link that resolves server-side with the pickup/drop coordinates prefilled.
      ...(() => {
        try {
          const dest = String(o.url || o.sellerUrl || '').trim();
          const out: Record<string, unknown> = {};
          if (!o.url && /^https?:\/\//i.test(dest)) {
            out.url = createMaskingPointer(dest, { offerId: String(o.id || '') });
          }
          if (!o.appBookUrl && String(o.vertical) === 'cab' && attrs['pickup'] && attrs['drop']) {
            const prov = /uber/i.test(String(o.vendor || o.seller || '')) ? 'uber'
              : /(^|\b)ola(\b|$)/i.test(String(o.vendor || o.seller || '')) ? 'ola'
              : /rapido/i.test(String(o.vendor || o.seller || '')) ? 'rapido' : '';
            if (prov) {
              out.appBookUrl = `/api/cab/book?provider=${prov}&pickup=${encodeURIComponent(String(attrs['pickup']))}&drop=${encodeURIComponent(String(attrs['drop']))}&offerId=${encodeURIComponent(String(o.id || ''))}`;
            }
          }
          return out;
        } catch { return {}; }
      })(),
      subtitle: o.subtitle || o.seller || o.vendor || '',
      // OWNER 8 Dec ("goibibo, makemytrip, sb kaha gaya wo compulsory hai"): these sellers must stay in the feed,
      // but a route-level fare must not read like a specific flight. Flagged so the card can say what it is.
      ...(routeLevel ? {
        isRouteLevel: true,
        fareBasis: 'route_calendar',
        subtitle: `${o.seller || o.vendor || 'Seller'} · lowest fare on this route`,
      } : {}),
    };
  });
  gatedResponse = { ...gatedResponse, results: withCardFields(gatedResponse.results as any[]) } as any;
  // Mandated sellers (Yatra today) are guaranteed present at the edge - see ensureMandatedFlightSellers.
  gatedResponse = {
    ...gatedResponse,
    results: await ensureMandatedFlightSellers((gatedResponse.results || []) as any[], input),
  } as any;
  // OWNER 8 Dec (screenshot 1: MakeMyTrip / Goibibo / Yatra cards reading 'Bengaluru -> Mumbai from Rs 5132',
  // no departure time, badged BEST PRICE, quoting a real Cleartrip fare): those rows arrive from the catalogue
  // and the intent-hub attach AFTER the orchestrator's own no-time rule, so they were never filtered. Dropped here,
  // at the response edge, only when the same answer carries real scheduled flights - a cold route with no
  // per-flight data still keeps them (owner 23 Nov: Goibibo visible on every date).
  if (String(input.vertical) === 'flights' && process.env.T1S_DROP_ROUTE_LEVEL === '1') {
    const rows = (gatedResponse.results || []) as any[];
    const sched = (r: any) => {
      const a = r?.attributes || {};
      return Boolean(a.flight_number) && Boolean(a.departure || r?.departureTime);
    };
    // Narrow: only the three route-level sellers (or a 'from Rs X' route title). A broad 'no schedule' rule also
    // removed sellers that do have real rows - measured: Ixigo and Air India disappeared from the answer with it.
    const routeLevelSeller = /^(makemytrip|goibibo|yatra)$/i;
    const routeLineTitle = /\bfrom\s*(?:\u20b9|rs\.?\s*)\s*\d/i;
    if (rows.some(sched)) {
      const kept = rows.filter((r) => sched(r) || !(
        routeLevelSeller.test(String(r?.seller || r?.vendor || ''))
        || routeLineTitle.test(String(r?.title || ''))
      ));
      if (kept.length !== rows.length) {
        log.info('Search', 'dropped route-level flight cards (owner 8 Dec)', {
          dropped: rows.length - kept.length, kept: kept.length,
          sample: rows.filter((r) => !sched(r)).slice(0, 3).map((r) => String(r?.title || '').slice(0, 60)),
        });
        gatedResponse = { ...gatedResponse, results: kept } as any;
      }
    }
  }
  const orderedResults = orderFlightRowsLast(gatedResponse.results as any[], String(input.vertical));
  // Funnel step 1 (owner 19 Nov): every submitted search, and every search that ended with nothing to
  // show. `zero_result` is the drop-off the product work targets, so it is recorded only when the pass is
  // FINISHED and empty - a still-scanning answer is not a zero result and must never be counted as one.
  // /api/search sits before the auth middleware (searching works signed out), so the caller's identity
  // comes from the Bearer token itself. Without it a signed-in user's searches carried no user id and the
  // "compared honestly, booked elsewhere" referral path could never qualify.
  const searchUserId = await optionalUserId(req);
  void recordEvents([
    {
      event: 'search',
      sessionId: sessionKeyOf(req),
      userId: searchUserId,
      vertical: String(input.vertical || ''),
      query: input.query,
      city: String(input.city || ''),
      platform: 'web',
    },
    ...((gatedResponse.results.length === 0 && !gatedResponse.state.pendingRefresh)
      ? [{
          event: 'zero_result',
          sessionId: sessionKeyOf(req),
          vertical: String(input.vertical || ''),
          query: input.query,
          city: String(input.city || ''),
          platform: 'web',
        }]
      : []),
  ]).catch(() => 0);
  res.json({
    success: gatedResponse.results.length > 0 || gatedResponse.state.servedFrom !== 'unavailable',
    ...gatedResponse,
    results: orderedResults,
    // Honest echo: what was typed, and what was searched when a typo was repaired. The UI can say
    // "showing results for …" and never implies the user typed the corrected words.
    ...(feedSpelling?.corrected
      ? { originalQuery: feedSpelling.original, searchedAs: feedSpelling.query, spellingFixes: feedSpelling.fixes }
      : {}),
  });
});


/**
 * Map a verified backend offer to the full ComparisonItem the frontend renders.
 * Every item carries a real seller quote built from the SAME offer. When the source
 * exposes no price (e.g. airline-route data), price is 0 and priceAvailable=false:
 * the UI shows "Price on seller site" instead of an invented fare.
 */

/** Platform label for a hotel acquisition source — used when a stale/persisted offer
 *  carried the hotel's NAME in the seller slot (pre-rule rows or discovery rows). */
const HOTEL_SOURCE_LABEL: Record<string, string> = {
  w_hotels_ixigo: 'Ixigo', w_hotels_agoda: 'Agoda', w_hotels_booking: 'Booking.com', w_hotels_cleartrip: 'Cleartrip',
  w_hotels_airbnb: 'Airbnb', w_hotels_oyo: 'OYO Rooms', w_hotels_yatra: 'Yatra', w_hotels_emt: 'EaseMyTrip',
  w_hotels_saffronstays: 'SaffronStays', w_hotels_goibibo: 'Goibibo', w_hotels_mmt: 'MakeMyTrip',
  w_hotels_expedia: 'Expedia', w_hotels_hotelscom: 'Hotels.com',
  w_hotels_osm: 'OpenStreetMap (ODbL)', w_hotels_wikidata: 'Wikidata (CC0)',
};

/** Owner 17 Oct: the Platforms & Sellers sidebar must never list a hotel's NAME as a
 *  seller. Persisted offers from before the platform-seller rule still carry the hotel
 *  name there; at serve time those fall back to the acquisition source's platform label. */
function hotelSellerLabel(o: any, rawSeller: string): string {
  if (!o || String(o.vertical) !== 'hotels') return rawSeller;
  const t = String(o.title || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const s = rawSeller.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || !s || s.length < 8) return rawSeller;
  const same = s === t || (t.includes(s) || s.includes(t));
  if (!same) return rawSeller;
  const sid = String(o?.provenance?.sourceId || o?.source_id || o?.sourceId || '');
  return HOTEL_SOURCE_LABEL[sid] || hostOfPublic(String(o?.sellerUrl || '')) || 'Verified source';
}

function hostOfPublic(u: string): string {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; }
}

/**
 * Exit link for an "Ask Try1Second" row (owner 3 Nov: "ask try1second ai ke andar seller ke
 * saamne button v do jiss se yahi se mera user redirect ho jaye partner website pr with
 * affiliate id").
 *
 * Same rules as every other exit in the engine, so money and policy stay consistent:
 *  - the affiliate token is never sent to the client; a masked /api/out pointer is minted here and
 *    /api/out builds the paid URL at click time,
 *  - date-sensitive verticals re-mint the partner search page from the REQUEST's dates, so the
 *    button opens 27 Nov fares for a 27 Nov question, never the day the row was mined with,
 *  - a row with no usable URL still gets the merchant's own search page for that exact item.
 */
function assistantExitUrl(o: any, travel: { date?: string; return?: string; city?: string; route?: string }): string {
  const vertical = String(o?.vertical || '');
  const seller = String(o?.vendor || o?.seller || o?.provider || o?.merchant || '');
  const title = String(o?.title || o?.query || '');
  const ctx = {
    route: o?.travel?.route,
    date: travel.date || o?.travel?.date,
    return: travel.return,
    city: travel.city || o?.travel?.city,
  };
  const dateSensitive = vertical === 'hotels' || vertical === 'flights' || vertical === 'bus';
  const rebuilt = dateSensitive && (travel.date || travel.route)
    ? merchantSearchFallback(seller, title, vertical, ctx)
    : '';
  // OWNER 10 Nov: "yaha v jo link aayega wo deeplink hoga". The assistant had the SAME bug that was fixed
  // for app rows on 7 Nov: it rebuilt hotels/flights/bus exits from the request context and threw away the
  // partner's own deep URL (property / itinerary / ticket page). The row's own deep link now wins, and the
  // rebuilt URL is only the fallback, so a click lands on the priced item and the affiliate wrap still
  // applies because every exit goes through createMaskingPointer -> /api/out.
  const ownUrl = String(o?.sellerUrl || '');
  const ownDeep = ownUrl && isDeepOfferUrl(vertical, ownUrl) ? ownUrl : '';
  const rawDest = ownDeep || rebuilt || ownUrl || merchantSearchFallback(seller, title, vertical, ctx);
  // The vertical rides the pointer so /api/out can route it honestly (GroMo for the four finance
  // verticals the owner named, the merchant's own network everywhere else).
  return rawDest ? createMaskingPointer(rawDest, { offerId: String(o?.id || ''), vertical: String(o?.vertical || '') }) : '';
}

export function offerToComparisonItem(o: any, reqTravel: { date?: string; return?: string; city?: string; route?: string; vertical?: string; lat?: number; lng?: number } = {}) {
  // OWNER 9 Nov ("abhi no matching option found aane lga ... whole system is setup properly"):
  // on a COLD sweep the app answered "No matching options found" with 0 priced cards while
  // /api/search for the same minute answered 181 priced rows. Cause: a worker row is shaped
  // { title, brand, price, currency, seller, travel, attributes } - its money lives on `price` -
  // while this mapper read ONLY prices.effectivePrice/mandatoryTotal. So every row that came
  // straight from a worker in the first answer mapped to primaryPrice 0 and, once mapped, lost the
  // day it was for (the specs bag is built from attributes, and travel.date was not consulted).
  // The client then suppresses price-less cards ("No Price, No Card") and the feed looked empty
  // until the warm cache landed. Money and day are now read from every published shape, so a cold
  // answer is as priced and dated as the warm one.
  const price = Number(
    o.prices?.effectivePrice ?? o.prices?.mandatoryTotal ?? o.prices?.listPrice
    ?? o.primaryPrice ?? o.primary_price ?? o.effectivePrice ?? o.effective_price
    ?? o.mandatoryTotal ?? o.mandatory_total ?? o.price ?? o.fare ?? 0,
  ) || 0;
  const list = Number(o.prices?.listPrice ?? o.originalPrice ?? o.original_price ?? 0) || 0;
  // Module 4: masking pointer — affiliate tokens are built server-side at click
  // time and NEVER appear in API responses or the page source.
  // Owner 24 Oct (payment-page deeplinks): rows without a product URL fall back
  // to the merchant's own SEARCH page for this exact item — the user always
  // lands where they can buy/pay; never a blank tab, never an invented URL.
  // Owner 1 Nov ("deeplink partner ke galat/home page par le jata hai"): a persisted
  // catalogue row carries the URL it was mined with — for hotels that meant a stale
  // check-in date and a hardcoded 1 night, so every later search opened the wrong stay
  // dates (or the OTA's home). Date-sensitive verticals are therefore RE-MINTED from the
  // request's own dates; the stored URL is only kept when the request names no dates.
  const travelCtx = {
    route: o.travel?.route || reqTravel.route,
    date: reqTravel.date || o.travel?.date || String(o.specs?.date || o.specs?.Date || ''),
    return: reqTravel.return,
    city: reqTravel.city || o.travel?.city,
    // The shopper's own point, so a cab exit opens on their pickup instead of the partner's city guide page.
    lat: (reqTravel as any).lat ?? o.location?.lat,
    lng: (reqTravel as any).lng ?? o.location?.lng,
  };
  // MEASURED 10 Dec: catalogue-coverage rows arrive without `vertical`, so `dateSensitive` was false for them and their
  // exit was never rebuilt - Ixigo's row therefore exited to /hotels with no city and no dates. The request's vertical
  // is the fallback.
  const vertical = String(o.vertical || reqTravel.vertical || '');
  const dateSensitive = vertical === 'hotels' || vertical === 'flights' || vertical === 'bus';
  // OWNER 10 Dec ("movie or other vertical pr v kro"): same root cause that hid the hotel exits - the merchant lives
  // in `provider` on these rows, so `vendor || seller` was empty, the builder returned nothing, and the row kept its
  // scraped URL (AbhiBus's bare homepage). `provider` is part of the lookup here too.
  const merchantOf = String(o.vendor || o.seller || o.provider || o.merchant || '');
  const rebuilt = dateSensitive && (reqTravel.date || reqTravel.route)
    ? merchantSearchFallback(merchantOf, String(o.title || ''), vertical, travelCtx)
    : '';
  // OWNER 7 Nov (issue 3): a source that published a DEEP page for this exact row (a property page,
  // an itinerary) must keep it - only a listing-shaped or missing URL is rebuilt from the request
  // dates. Nothing else about the exit changes: the token, tracking and affiliate wrap are identical.
  const ownUrl = String(o.sellerUrl || '');
  const ownDeep = isDeepOfferUrl(vertical, ownUrl) ? ownUrl : '';
  // A rebuilt exit must be BETTER than what the row already carries. MEASURED 10 Dec on production: Agoda and OYO rows
  // hold a real search URL (agoda.com/search?city=3177&checkIn=...), but the rebuild produced a bare partner root and
  // won the slot, so the user exited to the homepage with no city and no dates. When the rebuild is a bare root or a
  // hub page, the row's own URL wins.
  const weakRebuilt = (() => {
    const v = String(rebuilt || '').trim();
    if (!v) return true;
    try {
      const u = new URL(v);
      const path = u.pathname.replace(/\/+$/, '').toLowerCase();
      const HUB = new Set(['', '/hotels', '/hotels.html', '/flights', '/flights.html', '/flight', '/bus', '/buses', '/bus-tickets', '/search', '/']);
      return HUB.has(path) && !u.search;
    } catch { return true; }
  })();
  const rawDest = ownDeep || (weakRebuilt ? (ownUrl || rebuilt) : rebuilt) || ownUrl
    || merchantSearchFallback(merchantOf, String(o.title || ''), vertical, travelCtx);
  const url = rawDest ? createMaskingPointer(rawDest, { offerId: String(o.id || '') }) : '';
  const seller = hotelSellerLabel(o, String(o.seller || o.vendor || 'Verified source'));
  const attrs: Record<string, string> = o.attributes || {};
  const specs: Record<string, string> = {};
  // A row that is ALREADY answer-shaped carries its own display bag; keep it (it holds the day,
  // the times and the seller's notes) instead of throwing it away.
  if (o.specs && typeof o.specs === 'object') {
    for (const [k, v] of Object.entries(o.specs)) specs[String(k).toLowerCase()] = String(v);
  }
  for (const [k, v] of Object.entries(attrs)) specs[k.replace(/_/g, ' ')] = String(v);
  // OWNER 8 Dec ("same date pr same airlines ka price alag bata raha hai makemytrip pr, aisa kyun"): the card said
  // "Available now" for a price we captured hours earlier, so MakeMyTrip looked wrong when its own live quote was
  // cheaper. Every card now carries WHEN its price was checked, so the number is never mistaken for a live quote.
  // OWNER 8 Dec ("MakeMyTrip ka price alag bata raha hai"): a fare-CALENDAR number is a route-level "from" price,
  // not that flight's bookable fare. Marking it lets both clients drop the BEST PRICE badge and say "from".
  try {
    const basis = String(attrs['price_basis'] || attrs['fare_detail'] || '').toLowerCase();
    if (/calendar|lowest .*fare|cheapest upcoming/.test(basis)) specs['from price'] = 'yes';
  } catch { /* never break a card over a label */ }
  try {
    const rawChecked = (o as any).fetchedAt || (o as any).fetched_at || (o as any).prices?.capturedAt
      || (o as any).prices?.checkedAt || attrs['fetched_at'] || attrs['checked_at'] || '';
    const checkedMs = rawChecked ? new Date(String(rawChecked)).getTime() : NaN;
    if (Number.isFinite(checkedMs) && checkedMs > 0) {
      const mins = Math.max(0, Math.round((Date.now() - checkedMs) / 60_000));
      specs['checked'] = mins < 60 ? `checked ${mins} min ago` : `checked ${Math.round(mins / 60)}h ago`;
      specs['checked at'] = new Date(checkedMs).toISOString();
    }
  } catch { /* a missing timestamp must never break a card */ }
  // The journey day must survive the mapping even when the row published it only as travel.date.
  if (!specs['travel date'] && !specs['date'] && travelCtx.date) {
    specs['travel date'] = String(travelCtx.date);
    specs['departure date'] = String(travelCtx.date);
  }
  // Owner 17 Oct: flight cards must show the OPERATING AIRLINE name alongside the
  // selling website (Ixigo/Yatra/EMT...). Airline lives on the offer's brand field.
  const brandName = o.brand ? String(o.brand).toLowerCase().trim() : '';
  const sellerNames = [o.seller, o.vendor].map((v) => (v ? String(v).toLowerCase().trim() : '')).filter(Boolean);
  const brandIsSeller = brandName && sellerNames.includes(brandName);
  if (String(o.vertical) === 'flights' && o.brand && !specs['airline'] && !brandIsSeller) {
    specs['airline'] = String(o.brand);
  }
  if (String(o.vertical) === 'flights') {
    // Owner 22 Oct (flight cards missing times / not grouping / no image):
    // parsers publish 'departure'/'arrival' attributes while cards + group keys read
    // 'departure time'/'arrival time' — normalize once so every surface agrees.
    // OWNER 2 Nov ("abhi v flight time nahi aa raha", Air India / Air India Express cards):
    // those two parsers publish departure_time / arrival_time while this normalizer only
    // looked at departure / arrival, so the cards reached the app AND the web with an empty
    // time slot even though the API payload had 07:45 -> 09:15. Measured IDR-DEL 5 Nov: 7
    // priced rows arrived timeless this way. Every published spelling is now accepted.
    const depSpec = attrs['departure'] ?? attrs['departure_time'] ?? attrs['dep_time'] ?? attrs['depTime'];
    const arrSpec = attrs['arrival'] ?? attrs['arrival_time'] ?? attrs['arr_time'] ?? attrs['arrTime'];
    if (depSpec && !specs['departure time']) specs['departure time'] = String(depSpec);
    if (arrSpec && !specs['arrival time']) specs['arrival time'] = String(arrSpec);
    if (!specs['flight number']) {
      // Flight number published in the title itself (e.g. "IndiGo 6E6627 · ...").
      // Code must contain a letter so years/dates ("2026-10-29") never match.
      const m = String(o.title || '').match(/\b([0-9]?[A-Z][A-Z0-9]?)\s?(\d{3,4})\b/);
      if (m) specs['flight number'] = `${m[1]}${m[2]}`;
    }
    if (!specs['travel date'] && !attrs['travel_date'] && o.travel?.date) specs['travel date'] = String(o.travel.date);
  }
  if (o.travel?.route) specs['Route'] = String(o.travel.route);
  if (o.travel?.date) specs['Date'] = String(o.travel.date);
  const fetchedAt = o.provenance?.fetchedAt;
  // Human-readable description built ONLY from fields the source actually published.
  const parts: string[] = [];
  if (attrs['dish_description']) parts.push(String(attrs['dish_description']));
  if (attrs['brand'] && !String(o.title).toLowerCase().includes(String(attrs['brand']).toLowerCase())) parts.push(String(attrs['brand']));
  if (attrs['rating']) parts.push(`${attrs['rating']}★ rating${attrs['rating_count'] ? ` (${Number(attrs['rating_count']).toLocaleString('en-IN')} ratings)` : ''}`);
  if (attrs['cuisines'] && !attrs['dish_description']) parts.push(attrs['cuisines']);
  if (attrs['eta']) parts.push(`Delivers in ${attrs['eta']}`);
  if (attrs['address']) parts.push(attrs['address']);
  if (o.travel?.route) parts.push(o.travel.route);
  if (attrs['distance']) parts.push(attrs['distance']);
  if (attrs['duration']) parts.push(attrs['duration']);
  if (attrs['operator']) parts.push(String(attrs['operator']));
  if (attrs['departure']) parts.push(`Departs ${attrs['departure']}`);
  if (attrs['prime'] === 'true') parts.push('Prime eligible');
  if (attrs['loan_type']) parts.push(String(attrs['loan_type']));
  // Bank-account rows: the banking block below builds the rate part (avoid a duplicate '2.5–2.5%' here)
  if (!attrs['account_type']) {
    if (attrs['interest_rate_min'] && attrs['interest_rate_max']) parts.push(`${attrs['interest_rate_min']}–${attrs['interest_rate_max']}% p.a.`);
    else if (attrs['interest_rate_min']) parts.push(`from ${attrs['interest_rate_min']}% p.a.`);
  }
  if (attrs['sum_insured']) parts.push(`Cover ${attrs['sum_insured']}`);
  if (attrs['theatre']) parts.push(String(attrs['theatre']));
  if (attrs['showtime']) parts.push(String(attrs['showtime']));
  // Owner 22 Oct: movie cards show TIME + SEAT-CLASS-wise real prices (District/TicketNew
  // live sessions). attrs['showtimes'] = [{time, theatre, areas:[{label, price}]}].
  if (attrs['showtimes']) {
    try {
      const shows = JSON.parse(String(attrs['showtimes']));
      if (Array.isArray(shows) && shows.length) {
        const fmt = (sh: any) => `${sh.time}${Array.isArray(sh.areas) && sh.areas.length ? ` · ${sh.areas.map((a: any) => `${a.label} ₹${a.price}`).join(' / ')}` : ''}`;
        parts.push(`${shows.length} show${shows.length > 1 ? 's' : ''} today — ${shows.slice(0, 3).map(fmt).join(' | ')}`);
      }
    } catch { /* not JSON: skip honestly */ }
  }
  if (o.location?.city) parts.push(`${o.location.city}`);
  if (attrs['in_stock'] === 'false' || o.availability === 'out_of_stock') parts.push('Currently out of stock');
  // Credit cards: the comparable facts the issuer published (fees, rewards, APR).
  // Bank accounts: the published savings rate / demat AMC / minimum balance.
  if (String(o.vertical) === 'banking') {
    const rMin = attrs['interest_rate_min'] || attrs['interest_rate'];
    const rMax = attrs['interest_rate_max'] || rMin;
    if (rMin) parts.push(`${rMin}${rMax !== rMin ? `–${rMax}` : ''}% p.a. savings`);
    if (attrs['amc']) parts.push(`AMC ${attrs['amc']}`);
    if (attrs['min_balance']) parts.push(`Min balance ₹${Number(String(attrs['min_balance']).replace(/[^\d.]/g, '') || 0).toLocaleString('en-IN')}`);
    if (attrs['account_opening_fee']) parts.push(`Opening ${attrs['account_opening_fee']}`);
    if (attrs['balance_requirement']) parts.push(String(attrs['balance_requirement']));
  }
  if (o.vertical === 'creditcards') {
    if (attrs['joining_fee']) parts.push(`Joining ${attrs['joining_fee']}`);
    if (attrs['annual_fee']) parts.push(`Renewal ${attrs['annual_fee']}`);
    if (attrs['reward_rate']) parts.push(`Rewards ${attrs['reward_rate']}`);
    if (attrs['apr']) parts.push(`APR ${attrs['apr']}`);
    if (attrs['best_for']) parts.push(String(attrs['best_for']));
  }
  if (!parts.length && attrs['data_note']) parts.push(String(attrs['data_note']));
  const description = parts.join(' · ').slice(0, 300);
  // Flights (owner 22 Oct): the card's left image is the OPERATING AIRLINE logo
  // (like Google Flights). Rows that only carry a tiny seller favicon (EMT) or no
  // image render as a blank fallback on phones. Derive the official gstatic
  // airline logo (the same CDN Cleartrip rows already use) from the flight
  // number's IATA designator — a real published logo, nothing invented.
  if (String(o.vertical) === 'flights' && !/airline_logos/.test(attrs['image_url'] || '')) {
    const code = (/^([0-9]?[A-Z][A-Z0-9]?)/.exec(specs['flight number'] || '') || [])[1];
    if (code && !attrs['image_url']) attrs['image_url'] = `https://www.gstatic.com/flights/airline_logos/70px/${code}.png`;
  }
  // Owner 24 Oct (flight comparison): the card's badge row leads with the facts a
  // fare comparison actually needs — flight number, dep–arr clock, duration,
  // stops — before the generic route pill. Fare-calendar rows (Via/MMT) publish
  // none of these; they honestly show nothing rather than invented times.
  const flightPills = String(o.vertical) === 'flights' ? [
    ...(specs['flight number'] ? [specs['flight number']] : []),
    ...(specs['departure time'] && specs['arrival time'] ? [`${specs['departure time']} – ${specs['arrival time']}`] : []),
    ...(attrs['duration'] ? [String(attrs['duration'])] : []),
    ...(String(attrs['stops'] || '') !== '' ? [Number(attrs['stops']) === 0 ? 'Non-stop' : `${attrs['stops']} stop${Number(attrs['stops']) > 1 ? 's' : ''}`] : []),
  ] : [];
  const featurePills = [
    ...(flightPills.length ? flightPills : []),
    ...(attrs['rating'] ? [`${attrs['rating']}★`] : []),
    ...(attrs['interest_rate_min'] ? [`${attrs['interest_rate_min']}–${attrs['interest_rate_max'] || attrs['interest_rate_min']}% p.a.`] : []),
    ...(attrs['loan_type'] ? [String(attrs['loan_type'])] : []),
    ...(attrs['sum_insured'] ? [`Cover ${attrs['sum_insured']}`] : []),
    ...(o.location?.city ? [o.location.city] : []),
    ...(attrs['cuisines'] ? [attrs['cuisines'].split(',')[0]] : []),
    ...(attrs['prime'] === 'true' ? ['Prime'] : []),
    ...(o.travel?.route ? [o.travel.route] : []),
    ...(attrs['distance'] ? [attrs['distance']] : []),
    ...(attrs['operator'] ? [attrs['operator']] : []),
  ].slice(0, 3);
  const sellerLabel = seller === 'Verified source' ? String(o.vendor || seller) : seller;
  const images = attrs['image_urls'] ? String(attrs['image_urls']).split('|').filter((u) => /^https:\/\//.test(u)) : undefined;
  return {
    id: o.id,
    canonicalEntityId: o.canonicalEntityId ?? o.canonical_entity_id ?? null,
    vertical: o.vertical,
    title: o.title,
    subtitle: sellerLabel,
    category: o.vertical,
    provider: o.vendor,
    providerLogo: '',
    images,
    // Hero image fallback chain: image_url -> first gallery shot -> raw image attr.
    // Parsers key their hero shot differently (Agoda: image_url, Ixigo/OYO: image,
    // galleries in image_urls) — without the chain a real photo was lost and the card
    // fell back to the "photo not published" placeholder.
    imageUrl: [/^https:\/\//.test(attrs['image_url'] || '') ? attrs['image_url'] : '', (images || [])[0] || '', /^https:\/\//.test(attrs['image'] || '') ? attrs['image'] : '']
      .find((u) => u) || undefined,
    rating: Number(attrs['rating']) || 0,
    reviewCount: Number(attrs['review_count']) || 0,
    description,
    sentimentSummary: attrs['data_note'] || 'Live data from a verified source',
    criteriaRatings: [],
    primaryPrice: price,
    originalPrice: list > price ? list : 0,
    priceAvailable: price > 0,
    unit: o.vertical === 'creditcards' ? 'per year'
      : String(o.vertical) === 'banking' ? String(attrs['price_unit'] || 'per account')
      : 'per unit',
    currency: o.prices?.currency || 'INR',
    features: featurePills,
    specs,
    reviews: [],
    pricePrediction: {
      advice: 'fair_price',
      headline: price > 0 ? 'Newly tracked' : 'Price not exposed by this source',
      details: 'Only real observations are charted; nothing is generated.',
      historicalLow: price,
      historicalHigh: price,
      priceHistory: [],
    },
    sellerQuotes: [
      {
        id: `sq-${o.id}`,
        sellerName: seller.slice(0, 80),
        price,
        originalPrice: list > price ? list : 0,
        currency: o.prices?.currency || 'INR',
        url,
        badge: price > 0 ? 'Live Verified' : 'Live data',
        deliveryOrEta: attrs['eta'] || attrs['delivery'] || 'Standard delivery',
        isLowest: true,
        isLiveScraped: o.freshnessStatus === 'LIVE_VERIFIED',
        sourceDomain: rawDest ? String(rawDest).replace(/^https?:\/\//, '').split('/')[0] : undefined,
      },
    ],
    sellerUrl: url,
    // Owner 22 Oct: Uber/Ola cab rows get an in-app booking link — the click
    // resolves server-side (/api/cab/book) with coordinates + admin affiliate
    // params and opens the provider's own app with pickup + drop prefilled, so
    // the user sees the REAL provider fare and books directly in the app.
    appBookUrl: String(o.vertical) === 'cab' && attrs['pickup'] && attrs['drop']
      ? (/uber/i.test(String(o.vendor || '')) ? `/api/cab/book?provider=uber&pickup=${encodeURIComponent(attrs['pickup'])}&drop=${encodeURIComponent(attrs['drop'])}&offerId=${encodeURIComponent(String(o.id || ''))}`
        : /(^|\b)ola(\b|$)/i.test(String(o.vendor || '')) ? `/api/cab/book?provider=ola&pickup=${encodeURIComponent(attrs['pickup'])}&drop=${encodeURIComponent(attrs['drop'])}&offerId=${encodeURIComponent(String(o.id || ''))}`
        : /rapido/i.test(String(o.vendor || '')) ? `/api/cab/book?provider=rapido&pickup=${encodeURIComponent(attrs['pickup'])}&drop=${encodeURIComponent(attrs['drop'])}&offerId=${encodeURIComponent(String(o.id || ''))}`
        : undefined)
      : undefined,
    availability: o.availability,
    isLiveScraped: o.freshnessStatus === 'LIVE_VERIFIED',
    scrapedTimestamp: fetchedAt,
    freshnessStatus: o.freshnessStatus,
    matchState: o.matchState,
    evidence: {
      sourceId: o.provenance?.sourceId,
      sourceMethod: o.provenance?.sourceMethod,
      fetchedAt,
    },
  };
}

/** Legacy-compatible endpoint used by the existing frontend. */
/** Emergency keep-warm cooldown (self-heal safety net, owner 23 Oct). */
let _lastEmergencyWarmAt = 0;

// Deploy fingerprint (owner 28 Oct): the owner kept reporting 'phir wahi problem' while the
// live site was still serving an OLD frontend bundle, so there was no way to prove a fix was
// actually deployed. This answers in one line which bundle the server is serving and when it
// started - compare `bundle` with the script tag in the page source after a restart.
// APP-INSTALL CAMPAIGNS (owner standing rule: the admin surface must list every automated affiliate link).
// EaseMyTrip's only Cuelinks campaign is a CPI-Android install (172.5/acquisition), so its website exit earns
// nothing while the install link does - this endpoint makes both facts visible instead of hiding them.
// GROMMO ADVISOR LINKS (owner 10 Nov: "gromo humera partner hai wo pura banking products deta hai pr waha
// aise link milta hai"). GroMo hands out one landing link PER banking product
// (https://sales.gromo.in/ac/<CODE>), so unlike a network template it can never be generated from a seller
// URL. This endpoint is the admin's honest view of which finance merchants already have an advisor link and
// which are still falling through to another network, so the gap is visible without reading the code.
apiRouter.get('/affiliate/gromo-links', authMiddleware, requireAdmin, async (_req, res) => {
  try {
    const { gromoCoverage, gromoLinkMap } = await import('../affiliate/gromo');
    const { affiliateNetworkFor } = await import('../affiliate/deeplink');
    const links = gromoLinkMap();
    const sample = ['axisbank.com', 'hdfcbank.com', 'icicibank.com', 'kotak.com', 'sbicard.com', 'bajajfinserv.in'];
    res.json({
      ok: true,
      ...gromoCoverage(),
      links,
      routing: sample.map((d) => ({ domain: d, network: affiliateNetworkFor(d) || 'direct' })),
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || 'Could not read GroMo links' });
  }
});

apiRouter.get('/affiliate/app-campaigns', (_req, res) => {
  res.json({
    ok: true,
    exits_enabled: (process.env.T1S_APP_INSTALL_EXITS || '').trim() || null,
    campaigns: APP_CAMPAIGNS.map((c) => ({
      key: c.key,
      name: c.name,
      campaign_id: c.campaignId,
      campaign_type: c.campaignType,
      payout: c.payout,
      payout_currency: c.payoutCurrency,
      payout_type: c.payoutType,
      domains: c.domains,
      store_url: c.storeUrl,
      install_link: appInstallTrackingUrl(c, 'admin-preview'),
      exit_live: appInstallExitEnabled(c.key),
      exit_blocked_by_owner: c.installExitAllowed === false,
    })),
  });
});

/**
 * OWNER 12 Nov: the owner kept landing on cuelinks.com/broken-links and had to guess whether the fix was
 * live. This runs ONE real hop per process with our own cid and reports what linksredirect answered, so
 * /api/version alone says whether Cuelinks exits work - no click needed.
 */
let cuelinksProbe: { at: number; cid: string; ok: boolean; finalHost: string | null } | null = null;
async function probeCuelinksHop(): Promise<{ cid: string; ok: boolean; finalHost: string | null } | null> {
  if (cuelinksProbe && Date.now() - cuelinksProbe.at < 10 * 60_000) return cuelinksProbe;
  try {
    const { buildCuelinksDeepLink, resolveCuelinksCid } = await import('../affiliate/cuelinksCid');
    const cid = resolveCuelinksCid();
    const url = buildCuelinksDeepLink('https://www.makemytrip.com/hotels/');
    if (!url) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    let finalHost: string | null = null;
    let ok = false;
    try {
      const r = await fetch(url, { redirect: 'follow', signal: ctrl.signal, headers: { 'user-agent': 'Mozilla/5.0 Try1SecondProbe' } });
      finalHost = new URL(r.url).hostname.replace(/^www\./, '');
      // A wrapped-but-unjoined merchant still passes straight through; only the Cuelinks error page is a failure.
      ok = !/cuelinks\.com$/i.test(finalHost) || !/broken/i.test(r.url);
    } finally { clearTimeout(timer); }
    cuelinksProbe = { at: Date.now(), cid, ok, finalHost };
  } catch {
    cuelinksProbe = { at: Date.now(), cid: '', ok: false, finalHost: null };
  }
  return cuelinksProbe;
}

/**
 * NEARBY & LOCAL DISCOVERY (owner 13 Nov): /api/nearby?lat=&lng=&category=restaurants|hotels|stays|cafes|cabs|stores|all
 * Falls back to ?city= and then to a default city when no coordinates are sent. v1 alias kept for the app.
 */
/** Is this request coming from our own Android app (Dart client) rather than a browser? */
export function isAppApiCall(req: any): boolean {
  const ua = String(req.headers['user-agent'] || '');
  return /Try1Second|try1second-app|Dart\/|dart:io/i.test(ua) && !/Mozilla\//i.test(ua);
}

/**
 * OWNER 16 Nov: an exit handed to the app carries `app=1`, so /api/out skips the 4-second AdSense interstitial and
 * goes straight to the partner (see the fromApp branch there). It is stamped here, server-side, so every install -
 * including the ones already on phones - stops landing on our own page.
 */
export function markAppExits<T extends { exitUrl?: string }>(rows: T[]): T[] {
  return rows.map((r) => (r.exitUrl
    ? { ...r, exitUrl: r.exitUrl.includes('app=1') ? r.exitUrl : `${r.exitUrl}${r.exitUrl.includes('?') ? '&' : '?'}app=1` }
    : r));
}

async function nearbyHandler(req: any, res: Response): Promise<void> {
  try {
    const { nearbyAnswer } = await import('../nearby/aggregator');
    const answer = await nearbyAnswer({
      lat: req.query.lat === undefined ? null : Number(req.query.lat),
      lng: req.query.lng === undefined ? null : Number(req.query.lng),
      city: req.query.city ? String(req.query.city) : null,
      category: req.query.category,
      limit: Number(req.query.limit) || undefined,
      // "Load more" pages through the same honest list; the answer carries total/hasMore so the app never
      // shows a button that would return nothing.
      offset: Number(req.query.offset) || 0,
    });
    res.setHeader('Cache-Control', 'public, max-age=300');
    // OWNER 19 Nov: the app answer carries `app=1` exits, so a shared cache entry would hand a browser those
    // exits (or the app the interstitial ones). Keep the two variants apart.
    res.setHeader('Vary', 'User-Agent');
    // OWNER 25 Nov ("directin google map pr le jaayega, abhi kahi kahi ni le jata"): a few producers build rows
    // with an empty directionsUrl (aggregator.ts:810/1429), so "Get directions" had nothing to open and fell back
    // to the merchant page. Fill it once, here, for every client — the map is built from the row's own name and
    // address, so the button always lands on Google Maps.
    const withMaps = answer.results.map((r: any) => {
      if (r.directionsUrl && /^https?:\/\//i.test(String(r.directionsUrl))) return r;
      const q = [r.name, r.address].filter((x: any) => x && String(x).trim()).join(', ');
      return { ...r, directionsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` };
    });
    res.json(isAppApiCall(req) ? { ...answer, results: markAppExits(withMaps) } : { ...answer, results: withMaps });
  } catch (e: any) {
    // OWNER 17 Nov: this used to answer the whole tab with an apology. A city that has real hotels must never be
    // answered with an error wall, so the failure now falls back to a small honest map-only answer while keeping the
    // exception on record (see /api/nearby/diag) so the root cause is fixed instead of hidden.
    const message = String(e?.message || e).slice(0, 300);
    const stack = String(e?.stack || '').split('\n').slice(1, 4).join(' | ').slice(0, 400);
    (globalThis as any).__t1sNearbyLastError = { at: new Date().toISOString(), category: String(req.query.category || ''), message, stack };
    log.warn('Api', 'nearby failed', { error: message.slice(0, 120) });
    try {
      const { nearbyEmergencyAnswer } = await import('../nearby/aggregator');
      const answer = await nearbyEmergencyAnswer({
        lat: req.query.lat === undefined ? null : Number(req.query.lat),
        lng: req.query.lng === undefined ? null : Number(req.query.lng),
        city: req.query.city ? String(req.query.city) : null,
        category: req.query.category,
        limit: Number(req.query.limit) || undefined,
      });
      if (answer.results.length) {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ ...answer, recovered: true, notice: 'Answered from the map feed while the partner feeds recover.' });
        return;
      }
    } catch (again: any) {
      log.warn('Api', 'nearby emergency answer failed', { error: String(again?.message || again).slice(0, 120) });
    }
    res.status(503).json({ ok: false, results: [], error: 'Nearby discovery is unavailable right now' });
  }
}
/**
 * Last Nearby exception, for support. Deliberately tiny: the message and the top stack frames only, no request data
 * and no environment values. This exists so "ye error kyun aa raha hai" can be answered from the live server instead
 * of guessing at it.
 */
apiRouter.get('/nearby/diag', (_req: any, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ lastError: (globalThis as any).__t1sNearbyLastError || null });
});

apiRouter.get('/nearby', nearbyHandler);
apiRouter.get('/v1/nearby', nearbyHandler);

/** Google photo proxy: the browser never sees GOOGLE_PLACES_API_KEY. */
apiRouter.get('/nearby/photo', async (req: any, res: Response) => {
  const key = String(process.env.GOOGLE_PLACES_API_KEY || '').trim();
  const ref = String(req.query.ref || '');
  if (!key || !/^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/.test(ref)) {
    res.status(404).type('text/plain').send('photo not available');
    return;
  }
  try {
    const upstream = await fetch(`https://places.googleapis.com/v1/${ref}/media?maxHeightPx=480&key=${encodeURIComponent(key)}`, { redirect: 'follow' });
    if (!upstream.ok || !upstream.body) { res.status(502).type('text/plain').send('photo unavailable'); return; }
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.send(buf);
  } catch { res.status(502).type('text/plain').send('photo unavailable'); }
});

/**
 * PLACE TILE (owner 17 Nov: "site pr image same kyun aa raha hai"). A card with no real photo still needs an image,
 * and two cards must never show the same picture. This draws a tile from the place's own name, so every card is
 * distinct, honest (a backdrop, never a claim to be the place) and identical on web and app. Immutable, so a place's
 * tile is fetched once and cached forever at the edge.
 */
apiRouter.get('/nearby/tile', (req: any, res: Response) => {
  try {
    const { placeTile } = require('../nearby/tilePng');
    const png = placeTile(String(req.query.c || 'all'), String(req.query.n || 'place').slice(0, 80));
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('ETag', `"t-${png.length}-${String(req.query.n || '').length}"`);
    res.send(png);
  } catch (e: any) {
    log.warn('Api', 'tile failed', { error: String(e?.message || e).slice(0, 100) });
    res.status(503).type('text/plain').send('tile unavailable');
  }
});

/** Web-photo proxy for Nearby cards: signed token in, image bytes out (see server/nearby/webImages.ts). */
apiRouter.get('/nearby/img', async (req: any, res: Response) => {
  const token = String(req.query.t || '');
  const target = resolveProxiedImage(token);
  if (!target) { res.status(404).type('text/plain').send('image not available'); return; }
  try {
    const upstream = await cffiFetch(target, {
      impersonate: 'chrome',
      timeoutMs: 8000,
      // Binary passthrough: an image sent back as decoded text arrives corrupted, so the bridge returns base64.
      binary: true,
      returnHeaders: true,
      headers: { accept: 'image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8', referer: target },
    });
    if (upstream.status !== 200 || !upstream.body) { res.status(502).type('text/plain').send('photo unavailable'); return; }
    const buf = Buffer.from(upstream.body, upstream.encoding === 'base64' ? 'base64' : 'binary');
    // A publisher that answers our proxy with a rate-limit or captcha PAGE must not be served as an image: the
    // card's onError would never fire and the user would see a broken box. Magic bytes are the real test.
    const isImage = (buf[0] === 0xff && buf[1] === 0xd8)
      || (buf[0] === 0x89 && buf[1] === 0x50)
      || buf.subarray(0, 4).toString('ascii') === 'RIFF'
      || buf.subarray(4, 8).toString('ascii') === 'ftyp';
    const type = String(upstream.headers?.['content-type'] || '');
    if (!isImage) { res.status(502).type('text/plain').send('photo unavailable'); return; }
    res.setHeader('Content-Type', /^image\//i.test(type) ? type : 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    res.send(buf);
  } catch { res.status(502).type('text/plain').send('photo unavailable'); }
});

apiRouter.get('/version', async (_req, res) => {
  let bundle: string | null = null;
  let html: string | null = null;
  try {
    html = await readFile(join(process.cwd(), 'dist/index.html'), 'utf8');
    bundle = (html.match(/assets\/index-[A-Za-z0-9_-]+\.js/) || [null])[0];
  } catch {
    bundle = null;
  }
  // OWNER 9 Nov: production reported bundle:null while still serving HTML, which told nobody anything.
  // The probe now says exactly what is wrong with dist/ (empty assets dir, stale references, missing
  // icons) so "assets stuck, page frozen" is one curl away from a diagnosis instead of a guess.
  let assetsOnDisk = 0;
  let missing: string[] = [];
  try {
    assetsOnDisk = (await readdir(join(process.cwd(), 'dist/assets'))).length;
  } catch { assetsOnDisk = 0; }
  if (html) {
    const refs = [...html.matchAll(/\/assets\/([A-Za-z0-9_.-]+\.(?:js|css))/g)].map((m) => m[1]);
    const onDisk = new Set<string>();
    try {
      for (const f of await readdir(join(process.cwd(), 'dist/assets'))) onDisk.add(f);
    } catch { /* handled by assetsOnDisk === 0 */ }
    missing = [...new Set(refs)].filter((f) => !onDisk.has(f));
  }
  // OWNER 11 Nov (second "upload failed" report, real reason): the host serves an OLD browser bundle while
  // the server code is current, because `git pull` does not replace locally-modified build output in dist/.
  // The server cannot rebuild that away, but it can say it out loud: compare dist/index.html on disk with the
  // one git has at HEAD.
  let trackedBundle: string | null = null;
  try {
    const { execFileSync } = require('child_process');
    const tracked = String(execFileSync('git', ['show', 'HEAD:dist/index.html'], { cwd: process.cwd(), timeout: 4000, encoding: 'utf8' }) || '');
    trackedBundle = (tracked.match(/\/assets\/(index-[A-Za-z0-9_.-]+\.js)/) || [])[1] || null;
  } catch { trackedBundle = null; }
  const bundleStale = Boolean(trackedBundle && bundle && trackedBundle !== String(bundle).replace('/assets/', ''));
  const cuelinks = await probeCuelinksHop().catch(() => null);
  res.json({
    ok: true,
    bundle,
    trackedBundle,
    cuelinks: cuelinks ? { cid: cuelinks.cid, hopWorks: cuelinks.ok, landedOn: cuelinks.finalHost } : null,
    // true = the checkout is current but the browser half on disk is not the tracked build: run
    // `git reset --hard origin/main` (never npm run build on the host), then restart Node.
    bundleStale,
    // OWNER 9 Nov, third report of the same stale-feed complaint: "is the fix live?" must be answerable
    // in ONE request. The commit the running code was built from sits next to the bundle it serves, so a
    // stale checkout (code pulled but dist not, or vice versa) is visible immediately instead of guessed.
    commit: deployedCommit(),
    startedAt: startedAtIso,
    uptimeSec: Math.round(process.uptime()),
    node: process.version,
    dist: {
      assetsOnDisk,
      referencedAssetsMissing: missing.slice(0, 8),
      healthy: assetsOnDisk > 0 && missing.length === 0,
      remedy: assetsOnDisk === 0 || missing.length
        ? 'run `npm run build` on the host, then restart Node'
        : (trackedBundle && bundleStale ? 'the browser bundle on disk is not the tracked build: run `git reset --hard origin/main`, then restart Node' : undefined),
    },
  });
});

// OWNER 30 Oct (admin-only diagnostics, never linked from the public frontend):
// what the load governor is doing right now - CPU, live concurrency ceiling, queue depth
// and how many requests have been coalesced, queued out or abandoned.
apiRouter.get('/admin/load/health', authMiddleware, requireAdmin, async (_req, res) => {
  res.json({ ok: true, ...liveGateStats() });
});

// OWNER 31 Oct ("rotational proxy ... jiss se ye finish v naa ho kabhi"): the egress pool the
// scrape pipeline rotates through, with per-leg success/failure counts and remaining cool-down.
// Admin-only like every other internal view, so no competitor learns our exits.
apiRouter.get('/admin/proxy-pool', authMiddleware, requireAdmin, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, ...proxyPoolStatus() });
});

// OWNER 1 Nov ("proxy dhoondo jo 500ms se kam de, phir rotation banao"): runs the
// discovery + sub-500ms validation sweep and stores the passing exits where the
// rotator reads them. Admin-only: it opens outbound connections to public proxies.
// OWNER 1 Nov ("admin mai proxy dikhao"): every exit the backend holds, with the
// latency it was validated at. Admin-only; no proxy credential is ever public.
apiRouter.get('/admin/proxy-list', authMiddleware, requireAdmin, async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const list = await listStoredProxies();
    res.json({ ok: true, ...list, rotation: proxyPoolStatus() });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: String(e?.message || e).slice(0, 200) });
  }
});

apiRouter.post('/admin/gate-heal', authMiddleware, requireAdmin, async (req, res) => {
  // Owner 2 Nov: one-click proof that a gated partner (IndiGo/Akamai) can be healed on the
  // host, without waiting for a search to trip the automatic sweep.
  try {
    const { healGatedSource, gatedPoolSize, GATE_TARGETS } = await import('../common/gateHeal');
    const source = String((req.body || {}).source || 'indigo');
    if (!GATE_TARGETS[source]) {
      res.status(400).json({ error: `no heal target for '${source}'`, available: Object.keys(GATE_TARGETS) });
      return;
    }
    const result = await healGatedSource(source, { force: true });
    res.json({ ...result, gatedPool: gatedPoolSize() });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message || e).slice(0, 160) });
  }
});

apiRouter.get('/admin/gate-heal', authMiddleware, requireAdmin, async (_req, res) => {
  try {
    const { gatedPoolSize, GATE_TARGETS } = await import('../common/gateHeal');
    res.json({ targets: Object.keys(GATE_TARGETS), gatedPool: gatedPoolSize() });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message || e).slice(0, 160) });
  }
});

apiRouter.post('/admin/proxy-discover', authMiddleware, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const report = await runProxyDiscovery({
      limit: Number(req.body?.limit) || 60,
      concurrency: Number(req.body?.concurrency) || 6,
    });
    res.json({ ok: true, ...report, pool: proxyPoolStatus() });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: String(e?.message || e).slice(0, 200) });
  }
});

// OWNER 22 Nov (access log: `GET /api/search/live` and `POST /api/search/live` from installed builds, answered
// 404/5xx): `/api/search/live` was the path older app versions shipped with, and some of them used GET. Both
// methods and both paths now reach this one handler, so an old install searches instead of erroring - and the log
// stops collecting errors no release can fix retroactively.
/**
 * OWNER 12 Dec ("cab vertical mai prices hr location same aa raha hai"): Bharat Taxi's city-to-city tariff
 * (Rs 1,900-5,240) was painted on a ride INSIDE Indore at every pickup. /scrape/live answers from a replay and from
 * a resolved cached response BEFORE runLiveSearch() runs, so the drop inside the search never saw them. It is
 * applied here, where the payload leaves the handler.
 */
function withCabCityCoverageForAnswer<T>(payload: T, input: any): T {
  try {
    const p = payload as any;
    if (String(input?.vertical || '').toLowerCase() !== 'cab') return payload;
    if (!p || !Array.isArray(p.results)) return payload;
    let city = String(input?.city || input?.location?.city || '').trim();
    if (!city) {
      // "cab in Patna" / "Patna cab" carry the city in the words even when no city field was sent (measured: Patna
      // reached this point with an empty city and answered zero rows). Only a capitalised word after in/at, or before
      // the word cab, is taken - never a guess from an arbitrary token.
      const q = String(input?.query || '');
      const m = /\b(?:in|at|near)\s+([A-Z][A-Za-z]{2,}(?:\s+[A-Z][A-Za-z]{2,})?)/.exec(q)
        || /^\s*([A-Z][A-Za-z]{2,}(?:\s+[A-Z][A-Za-z]{2,})?)\s+cab\b/.exec(q)
        // resolveCabQuery rewrites a city question into a route ("cab in Patna" -> "Patna to <default dest>"), so the
        // pickup side of a route IS the city this search is about.
        || /^\s*([A-Z][A-Za-z]{2,}(?:\s+[A-Z][A-Za-z]{2,})?)\s+to\s+/i.exec(q);
      city = m ? m[1].trim() : '';
    }
    if (!city) return payload;
    const rows = withCabCityCoverage({
      rows: p.results,
      city,
      lat: input?.lat,
      lng: input?.lng,
      route: input?.route || String(input?.query || ''),
    });
    if (rows.length === p.results.length) return payload;
    return { ...(payload as any), results: rows } as T;
  } catch { return payload; }
}

function dropOutstationForLocalRide(payload: any, input: any): any {
  try {
    if (String(input?.vertical || '').toLowerCase() !== 'cab') return payload;
    if (!payload || !Array.isArray(payload.results)) return payload;
    const q = String(input?.query || '');
    const from = String(input?.from || '').trim() || q.split(/\s+to\s+/i)[0] || '';
    const to = String(input?.to || '').trim() || q.split(/\s+to\s+/i)[1] || '';
    if (!sameCityTrip(from, to)) return payload;
    const OUTSTATION_ONLY = /bharat\s*taxi|savaari|quickride/i;
    const kept = payload.results.filter((r: any) => !OUTSTATION_ONLY.test(String(r?.seller || r?.vendor || r?.provider || '')));
    if (kept.length === payload.results.length) return payload;
    return { ...payload, results: kept, resultsCount: kept.length };
  } catch { return payload; }
}

apiRouter.all(['/scrape/live', '/search/live'], async (req, res) => {
  // GET carries the same fields as query parameters; POST carries them in the body.
  const src: any = (req.method === 'GET' || req.method === 'HEAD') ? req.query : (req.body || {});
  const coords = src.coordinates || (src.lat !== undefined || src.lng !== undefined
    ? { lat: Number(src.lat), lng: Number(src.lng) }
    : undefined);
  // OWNER 10 Dec ("indore location mai search krta hoon, partner site pr redirect ho kr mumbai mai khulta hai"):
  // THE root cause. The app and the web client send the shopper's place as `location: { city, pincode, lat, lng }`,
  // and this route read ONLY the top-level `city` / `pincode`. The search itself still answered Indore because the
  // city was derived from the query text, but every downstream exit builder was handed an EMPTY city, so a rebuilt
  // deeplink fell back to the partner's root and the partner opened its own default city (Mumbai). The place now
  // comes from either shape.
  const place: any = (src.location && typeof src.location === 'object') ? src.location : {};
  const input: SearchInput = {
    query: String(src.query || ''),
    vertical: normalizeVerticalId(src.vertical) as SearchInput['vertical'],
    pincode: src.pincode ?? place.pincode,
    // OWNER 11 Dec (video: searched "New Delhi", OYO opened Indore): the app sends the DESTINATION in `query` and the
    // user's own profile city (Indore) in `city`. /search/live already let the typed place win through
    // cityForVertical(), but this handler passed the client's city straight through, so every hotel exit was
    // re-minted for Indore - the city the shopper is standing in - whatever they searched. For a hotel query the typed
    // destination is the truth; every other vertical keeps the client's own city (see typedDestinationCity).
    city: typedDestinationCity(normalizeVerticalId(src.vertical), src.query, src.city ?? place.city),
    locality: src.locality ?? place.locality,
    travelDates: src.travelDates && typeof src.travelDates === 'object' ? {
      depart: String(src.travelDates.depart || '').slice(0, 10) || undefined,
      return: String(src.travelDates.return || '').slice(0, 10) || undefined,
    } : undefined,
    guests: Number(src.guests) || undefined,
    // Exact map pin (MapPinPicker, 17 Oct): the engine gets the precise point, not just the city.
    lat: typeof coords?.lat === 'number' && Number.isFinite(coords.lat) ? coords.lat
      : (Number.isFinite(Number(place.lat)) && place.lat !== undefined ? Number(place.lat) : undefined),
    lng: typeof coords?.lng === 'number' && Number.isFinite(coords.lng) ? coords.lng
      : (Number.isFinite(Number(place.lng)) && place.lng !== undefined ? Number(place.lng) : undefined),
    from: String(src.from || '').slice(0, 120) || undefined,
    to: String(src.to || '').slice(0, 120) || undefined,
  };
  if (!input.query?.trim()) {
    return res.json({ results: [], honestNotice: 'No query provided', latencyMs: 0 });
  }
  // OWNER 25 Nov ("app performance improve kro"): when the event loop is already blocked, opening another scrape
  // only lengthens the queue that produced the 503s. Answer at once with the same honest pendingRefresh payload the
  // deadline wall sends — the app is built to poll it — and start the scrape on a later tick when the box has room.
  {
    const { shouldShedExpensive, currentLagMs } = await import('../common/loadShed');
    if (shouldShedExpensive()) {
      res.setHeader('Retry-After', '3');
      return res.json({
        ok: true, results: [], pendingRefresh: true, degraded: true, shed: true,
        honestNotice: 'The engine is busy. Results appear here automatically in a few seconds.',
        sourcesAttempted: [], sourcesSucceeded: [], sourcesFailed: [],
        servedFrom: 'load-shed', resultsCount: 0, latencyMs: currentLagMs(),
      });
    }
  }
  // OWNER 31 Oct (mobile "SocketConnection reset by peer" report): ONE scrape per session.
  // A second search from the same device while its own search is still running is refused
  // with 429 + Retry-After instead of starting another scrape; when the global queue is at
  // its ceiling the same 429 comes back immediately rather than queueing a mobile client
  // behind a stampede. The slot is always released when the response finishes or the client
  // disconnects, and stale slots self-expire (45s) so a restart can never wedge a device.
  const slot = beginScrape(req, String(input.vertical), `${input.query}|${input.city || ''}|${input.pincode || ''}|${input.travelDates?.depart || ''}`);
  if (!slot.ok) return send429(res, slot, String(input.vertical));
  res.on('close', slot.release);
  res.on('finish', slot.release);

  // OWNER RULE (27 Oct, "muje hr vertical ka results within 3 sec chaiye"): every
  // vertical gets the same budget, not just products. Claiming the deadline here means
  // the pipeline must answer with real rows (or the honest still-acquiring marker)
  // inside 3s regardless of vertical, and the client's 3-2-1 countdown is truthful.
  input.coldDeadlineMs = resultDeadlineMs();
  const searchStart = Date.now();
  // OWNER 29 Oct ("Connection reset by peer ... for all verticals"): one identity per
  // search chain, so the "still working" flag can expire instead of feeding an endless
  // poll loop that the hosting edge reads as abuse and answers with TCP resets.
  const chainKey = pollKey([
    req.ip, input.vertical, input.query, input.city, input.pincode,
    input.travelDates?.depart, input.travelDates?.return,
  ]);
  // OWNER 4 Nov (CPU): the same screen fire can send this search 2-3 times inside a few hundred ms.
  // A complete answer from this exact poll chain (ip + vertical + query + city + pin + dates) is
  // replayed instead of re-assembling it. Empty and still-scanning answers are never stored, so a
  // replay can never show an empty page or hold back rows that are about to land.
  const replayKey = `${chainKey}|${String(input.vertical)}|${req.body?.vertical || ''}`;
  const replayed = readLiveReplay(replayKey);
  if (replayed) {
    res.setHeader('x-t1s-replay', '1');
    return res.json(dropOutstationForLocalRide({ ...replayed.payload, latencyMs: Date.now() - searchStart }, input));
  }
  // Every answer this request produces (main, fallback, late, merged) is eligible for the replay
  // window - but only when it is complete, which writeLiveReplay decides.
  const originalJson = res.json.bind(res);
  res.json = (payload: any) => {
    try { writeLiveReplay(replayKey, payload); } catch { /* never break an answer for a cache write */ }
    return originalJson(payload);
  };

  // Cab: a bare location ("vijay nagar indore") is resolved to the city's standard outstation route.
  if (String(input.vertical) === 'cab') input.query = resolveCabQuery(input.query, input.city);
  /**
   * OWNER 12 Dec ("cab hr city pr aana chaiye"): this endpoint has many exits (live, settled, last-verified, vertical
   * fallback, empty). Measured on production, Patna answered ZERO cab rows and other cities showed only Bharat Taxi,
   * because Uber/Ola/Rapido price a trip and a city gives them no pickup/drop to quote. Decorating one exit left the
   * others bare, so the answer is decorated ONCE here - the single point every exit passes through.
   */
  if (String(input.vertical) === 'cab') {
    const sendJson = res.json.bind(res);
    res.json = (payload: any) => {
      try {
        if (payload && Array.isArray(payload.results)) return sendJson(withCabCityCoverageForAnswer(payload, input));
      } catch { /* never block an answer on decoration */ }
      return sendJson(payload);
    };
  }
  // Same origin and destination is not a trip: refuse instead of showing some other route's fares.
  if (['flights', 'bus', 'cab'].includes(String(input.vertical))) {
    const rt = parseRouteQuery(input.query);
    if (rt) {
      const same = (rt.from.code && rt.from.code === rt.to.code) || rt.from.city === rt.to.city;
      if (same) {
        return res.json({
          results: [],
          honestNotice: 'Origin and destination are the same. Please choose two different places.',
          sourcesAttempted: [], sourcesSucceeded: [], sourcesFailed: [], servedFrom: 'validation',
          resultsCount: 0, latencyMs: 0,
        });
      }
    }
  }
  // Same 3s ceiling on this endpoint (owner rule 27 Oct): acquisition budget plus a
  // hard race, so a slow assembly step answers with the honest pendingRefresh marker
  // instead of making the app wait past the countdown.
  // OWNER 30 Oct: every live search runs through the load governor (concurrency ceiling
  // tied to measured CPU, FIFO queue, duplicate suppression, repeat cache). The client
  // socket closing cancels this waiter so an abandoned search does not keep a slot.
  const liveAbort = new AbortController();
  // A closed socket abandons this waiter; work that other waiters still want keeps going.
  res.on('close', () => { if (!res.writableEnded) liveAbort.abort(); });
  // OWNER 31 Oct ("Add a strict request timeout"): a hard ceiling above the 3s countdown and
  // the cold ceiling. If a search somehow still has not answered by then, the waiter is
  // abandoned and the client gets a 504 JSON answer (never a hung socket, never another job).
  // Above the longest per-vertical cold ceiling (movies/hotels 20s) and still far below the ~55s
  // front-proxy wall, so the enriched answer can actually be returned instead of being cut at 15s.
  // OWNER 17 Nov (5xx analytics: POST /api/scrape/live answered 503 after 12.5s, Try1Second/1.8.48+55):
  // the front proxy gives up at ~12.5s, so a 26s internal deadline could never be reached - the edge
  // answered 503 and the client lost the answer it was still waiting for. The deadline now sits under
  // that wall and answers honestly instead of erroring.
  // OWNER 12 Dec ("flights ek poll mai result ni de raha, 3 poll lagta hai ... final wala sahi aana chahiye"): MEASURED on
  // production, a cold flights press answered 0 rows at ~9s (this timer's empty marker) and the real, complete answer
  // (10 sellers, 205 rows) landed at ~14s, so the app painted nothing, then a partial, then the final over 3 polls.
  // A user PRESS (`settle: true`) is a request for the complete answer, so its ceiling is the settle budget the client
  // asked for (capped at 22s, inside the 42s the edge was measured to hold). Background polls keep the short 10s cap.
  // OWNER 12 Dec ("muje hr city, within city pura price chaiye"): cab is here for the same reason as flights.
  // Ola's rate-card chain (geocode both ends -> OSRM distance -> rate card -> pricing) and Rapido's signed call
  // measured ~7 s cold, while the cab sweep was cut at 6.5 s and the cold ceiling at 8 s - so a press answered
  // from the catalogue with NO prices and the real fares only landed on a later poll. A cab press now waits for
  // the finished sweep, which is what puts a per-pickup/per-drop fare on the first answer.
  const pressWantsFinal = req.body?.settle === true
    && ['flights', 'flight', 'cab'].includes(String(input.vertical || '').toLowerCase());
  const hardDeadlineMs = pressWantsFinal
    ? Math.max(10_000, Math.min(Number(req.body?.settleMs) || 22_000, 22_000) + 1_500)
    : Math.max(4_000, Number(process.env.T1S_HARD_REQUEST_MS || 10_000));
  const hardTimer = setTimeout(() => {
    if (res.writableEnded || res.headersSent) return;
    liveAbort.abort();
    // OWNER 9 Nov rule, applied here too: a momentarily missing answer is not an outage. The client gets
    // a 200 it will quietly retry (its pipeline keeps running and the replay window fills in), never a 5xx.
    try {
      res.status(200).json({
        ok: true,
        results: [],
        pendingRefresh: true,
        degraded: true,
        honestNotice: 'Live sources are still scanning. Results appear here automatically in a few seconds.',
        sourcesAttempted: [], sourcesSucceeded: [], sourcesFailed: [],
        servedFrom: 'deadline', resultsCount: 0,
        latencyMs: Date.now() - searchStart,
      });
    } catch { /* socket already gone */ }
  }, hardDeadlineMs);
  if (typeof (hardTimer as any).unref === 'function') (hardTimer as any).unref();
  res.on('close', () => clearTimeout(hardTimer));
  res.on('finish', () => clearTimeout(hardTimer));
  const searchedLive = runLiveSearch(input, { signal: liveAbort.signal });
  searchedLive.catch(() => undefined);
  // OWNER 9 Nov ("future date ka results ni aata jaise 27 nov ka flights dekhna hai wo ni aata"):
  // MEASURED on production: for flights Indore->Hyderabad 2026-11-27 the catalogue floor is EMPTY, and
  // the 2s race handed that empty answer straight to the client (rows 0, sourcesAttempted 0) while the
  // SAME pipeline answered 140 correct rows a moment later via /api/search. Live rows now have their
  // chance: if the fast answer carries nothing, wait for the in-flight pipeline (never a second scrape)
  // and adopt it when it is better. Ceilings sit under the 26s hard request cap.
  const firstAnswerBudget = (v: string) =>
    (['flights', 'hotels', 'movies', 'movie'].includes(v) ? 7_000
      : v === 'bus' ? 7_000 : 6_000);
  let response = (await Promise.race([
    searchedLive,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.min(resultDeadlineMs(), 2000))),
  ])) as Awaited<ReturnType<typeof runSearch>> | null;
  if (!response) {
    // Never answer a live search with nothing while we hold verified rows for it.
    const fallback = await lastChanceRows(input, 600);
    const fallbackGateC = fallback
      ? gateRowsForDate((fallback as any).results || [], String(input.vertical), input.travelDates)
      : { rows: [], dropped: 0, droppedOn: {} };
    if (fallback && fallbackGateC.rows.length) {
      return res.json({
        ...fallback,
        results: fallbackGateC.rows,
        pendingRefresh: allowPending(chainKey, true),
        honestNotice: 'Showing our last verified prices while live sources keep scanning. They update here automatically.',
        latencyMs: Date.now() - searchStart,
      });
    }
    // OWNER 30 Oct (same rule as /api/search): never hand the app an empty first answer
    // while the live search is still in flight — wait on it up to the cold ceiling and
    // return whatever real rows it produced.
    // OWNER 3 Nov: "abhi v movies ke liye ticketnew, district ka data ni aa raha aur bookmyshow mai
    // price ni aa raha". MEASURED: /api/scrape/live movies Bhopal answered 22 rows in 3.2s with
    // provider=null and 0 priced, while the SAME query's settled pipeline (POST /api/search, 17s)
    // answered 11 rows ALL priced and labelled District by Zomato 5 / BookMyShow 3 / TicketNew 3.
    // So the app was being answered mid-enrichment: the movie cards exist at ~2s but their seller
    // label and the seat-price band (the only honest price source for movies) land at ~12-17s.
    // The cold ceiling is therefore per vertical now - movies/hotels wait for their enriched set,
    // the fast verticals keep the 9s ceiling they already meet.
    // OWNER 3 Nov (cab): Ola's rate-card chain and Rapido's signed fare call measured 2.1s warm / ~7s
    // cold in this sandbox, so a cab answer cut at 9s dropped their real fares even though both
    // produce priced rows. Cab gets a middle ceiling; the instant verticals keep 9s.
    // OWNER 17 Nov: same edge wall as the hard deadline above - a ceiling past ~12.5s never returns a
    // body at all. Every vertical now settles inside the wall, and the pipeline keeps filling the cache
    // behind the answer, so the client's next poll/replay picks up the rest.
    const coldCeilingMs = Number(process.env.T1S_COLD_SEARCH_CEILING_MS || 0)
      || (pressWantsFinal ? Math.min(Number(req.body?.settleMs) || 22_000, 22_000)
        : ['movies', 'movie', 'hotels', 'flights'].includes(String(input.vertical)) ? 8_500
        : String(input.vertical) === 'cab' ? 12_000 : 7_000);
    const coldCeiling = Math.max(2000, coldCeilingMs);
    const late = (await Promise.race([
      searchedLive,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.max(0, coldCeiling - (Date.now() - searchStart)))),
    ])) as Awaited<ReturnType<typeof runSearch>> | null;
    if (late && (late.results || []).length) {
      return res.json({
        ...late,
        pendingRefresh: allowPending(chainKey, true),
        honestNotice: 'Live prices, straight from the sources that answered. Any remaining sites keep scanning and fill in here automatically.',
        latencyMs: Date.now() - searchStart,
      });
    }
    return res.json({
      results: [],
      honestNotice: 'Live sources are still scanning for exactly what you typed. Prices appear here automatically within a few seconds.',
      sourcesAttempted: (late as any)?.sourcesAttempted || [],
      sourcesSucceeded: (late as any)?.sourcesSucceeded || [],
      sourcesFailed: (late as any)?.sourcesFailed || [],
      servedFrom: 'unavailable',
      pendingRefresh: true, resultsCount: 0, latencyMs: Date.now() - searchStart,
    });
  }
  // OWNER 9 Nov - the wait that makes a far-future date answerable on the FIRST search. The catalogue
  // floor cannot hold rows for a date 18 days out, so the fast answer is legitimately empty while the
  // live pipeline is still working; measured on production, the same query answered 140 correct rows a
  // few seconds later. An empty (or still-scanning) answer now waits on the SAME in-flight pipeline via
  // awaitSettledAnswer - never a second scrape - and is adopted only when it is better.
  try {
  // OWNER 12 Dec: the answer leaves here on every cached path, so the local-ride drop runs first.
  response = dropOutstationForLocalRide(response, input);
    const beforeRows = ((response as any)?.results || []).length;
    const pending = Boolean((response as any)?.state?.pendingRefresh);
    const wantsWait = beforeRows === 0 || (req.body?.settle === true && pending);
    if (wantsWait) {
      const budget = Math.max(3000, Math.min(
        Number(req.body?.settleMs) || (pressWantsFinal ? 20_000 : firstAnswerBudget(String(input.vertical))),
        20_000,
      ));
      // A flights PRESS waits for the finished set (one visible answer); every other caller keeps the fast settle.
      const settledRaw: any = await Promise.race([
        pressWantsFinal ? awaitFinalAnswer(input, budget) : awaitSettledAnswer(input, budget),
        new Promise((resolve) => setTimeout(() => resolve(null), budget + 1200)),
      ]).catch(() => null);
      // OWNER 12 Dec ("hr city, within city pura price"): measured on production, the local-ride drop above made the
      // answer empty and then THIS adoption put the unfiltered rows straight back (Bharat Taxi's outstation tariff on a
      // 5 km ride), because `afterRows > beforeRows` compared the raw settled answer against the filtered one. The
      // settled answer goes through the same drop before it can be adopted.
      const settled: any = settledRaw ? dropOutstationForLocalRide(settledRaw, input) : null;
      const afterRows = (settled?.results || []).length;
      if (settled && afterRows > beforeRows) {
        response = { ...(settled as any), latencyMs: Date.now() - searchStart };
        log.info('Search', 'first answer waited for the live pipeline', {
          vertical: input.vertical, query: input.query, depart: input.travelDates?.depart || null,
          before: beforeRows, after: afterRows,
        });
      }
    }
  } catch { /* the wait is an improvement, never a blocker */ }
  // OWNER 9 Nov (503 in the 5xx analytics): a momentarily missing answer is not an outage. Answer 200
  // with an honest empty envelope (pendingRefresh true) so the client retries quietly instead of logging
  // a server error the owner sees in analytics.
  if (!response) {
    // OWNER 12 Dec ("cab hr city pr aana chaiye"): Patna answered nothing at all because every source failed, so there
    // was no answer object to decorate. A cab search with a city still has the major providers to show (city link, fare
    // on the app), so it answers those instead of an empty page.
    if (String(input.vertical || '') === 'cab') {
      const covered = withCabCityCoverageForAnswer({ results: [] as any[] } as any, input);
      const rows = Array.isArray((covered as any)?.results) ? (covered as any).results : [];
      if (rows.length) {
        res.json({ ok: true, results: rows, resultsCount: rows.length, pendingRefresh: true, degraded: true });
        return;
      }
    }
    res.json({ ok: true, results: [], pendingRefresh: true, degraded: true });
    return;
  }

  // SELF-HEAL SAFETY NET (owner 23 Oct — "loader ke 3-2-1 hone pr bhi results
  // bahut late"): a search that did NOT come from the warm cache means the
  // background keep-warm rotation is dead (every vertical default should be
  // cache-warm within its 12-min cadence). Re-trigger the default warm pass
  // fire-and-forget, bounded to at most once per 10 minutes process-wide so a
  // burst of cold searches can never stampede the sources. Real searches only,
  // same honesty rules as the cron warmer.
  if (String(response.state?.servedFrom || '') !== 'cache') {
    const now = Date.now();
    if (now - _lastEmergencyWarmAt > 10 * 60_000) {
      _lastEmergencyWarmAt = now;
      void import('../cron/warm').then(({ keepWarmDefaults }) => keepWarmDefaults()).catch(() => undefined);
    }
  }
  if (process.env.LOG_LEVEL === 'debug') {
    console.error(JSON.stringify({ dbg: 'scrape/live runSearch', q: input.query, v: String(input.vertical), n: response.results.length, servedFrom: response.state.servedFrom }));
  }
  // OWNER 12 Dec ("image upload kr ke v product ko dhoonde", and image search must be OURS): every product photo this
  // answer shows gets fingerprinted in the background, so a later screenshot of the same product matches its own
  // picture (images/imageIndex.ts). Fire-and-forget, capped, and it never touches this response.
  try {
    const rowsForIndex = ((response as any)?.results || []) as any[];
    if (rowsForIndex.length) indexFromRows(rowsForIndex, String(input.vertical || ''), 6);
  } catch { /* indexing is an improvement, never a blocker */ }
  // OWNER 12 Dec ("cab hr city pr aana chaiye"): measured on production, city-shaped cab searches answered only with
  // Bharat Taxi/Quick Ride and Patna answered NOTHING, because Uber/Ola/Rapido price a trip and a city gives them no
  // endpoints to quote. Any major provider missing from a cab answer appears once with its own city link and an honest
  // "fare on the app" - never a price we did not receive, and never a duplicate of a provider that did quote. Applied
  // HERE, after the settled answer could have replaced the fast one, so the coverage cannot be dropped on the way out.
  response = withCabCityCoverageForAnswer(response, input);
  // Relevance: a metasearch engine returns what the user searched for. Score each offer
  // by how many query words appear in its title (+ small boosts), drop non-matches when
  // matches exist, and rank priced + relevant first. Nothing is invented or reordered
  // by anything other than the visible title/price evidence.
  const STOP = new Set(['in','near','the','a','an','of','for','to','from','with','and','best','cheap','cheapest','online','buy','price','under','below']);
  const words = input.query.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
  const stem = (w: string) => w.replace(/(ies|es|s)$/,'');
  // Synonym families (owner 22 Oct "chips always return the same one" bug): sources
  // title products with everyday retail words — a TV is never called a "television"
  // on Flipkart. A query word is satisfied by ANY member of its family.
  const SYNONYM: Record<string, string[]> = {
    television: ['tv', 'telly'], tv: ['television', 'telly'],
    shirt: ['tshirt', 'tee'], tshirt: ['shirt', 'tee'], tee: ['shirt', 'tshirt'],
    headphone: ['earphone', 'earbud', 'headset'], earphone: ['headphone', 'earbud', 'headset'],
    smartwatch: ['watch'], watch: ['smartwatch'],
    shoe: ['sneaker', 'footwear'], sneaker: ['shoe', 'footwear'], footwear: ['shoe', 'sneaker'],
    tablet: ['tab', 'ipad'], tab: ['tablet'],
    mobile: ['phone', 'smartphone'], phone: ['mobile', 'smartphone'], smartphone: ['mobile', 'phone'],
    powerbank: ['power'],
  };
  const stems = words.map(stem);
  const stemMatches = (t: string, w: string) => {
    if (new RegExp(`\\b${w}`).test(t)) return true;
    for (const syn of (SYNONYM[w] || [])) {
      if (new RegExp(`\\b${syn}`).test(t)) return true;
      const synStem = stem(syn);
      if (synStem !== syn && new RegExp(`\\b${synStem}`).test(t)) return true;
    }
    return false;
  };
  // OWNER 4 Nov (CPU on /api/scrape/live): the same answer is polled every ~2s, and this scoring ran
  // a RegExp per query word per row on every poll. The hit for a (query, title) pair cannot change, so
  // it is computed once (server/api/liveAnswerMemo.ts). Rows, order and prices are untouched.
  const relevanceQueryKey = `${String(input.vertical || '')}|${String(input.query || '').toLowerCase()}`;
  const scored = (response.results as any[]).map((o) => {
    const t = String(o.title || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ');
    // Regex token boundary: 'milk' must appear as a WHOLE word, so 'buttermilk'
    // does not match 'milk'. Simple plural stemming keeps 'shoes' matching 'shoe'.
    const rawHit = memoRelevanceHit(relevanceQueryKey, t, () => (stems.length ? stems.filter((w) => stemMatches(t, w)).length / stems.length : 1));
    let hit = rawHit;
    // Owner 22 Oct ('smart tv / tablet pe results nahi aate'): an accessory or
    // supplement of the product must not pose AS the product — 'Tablet Stand' and
    // 'Multivitamin Tablets' for a 'tablets' query, 'USB Charger & Mobile Holder'
    // for 'mobile power banks'. Demoted below the majority tier (shared guard with
    // the catalogue-replay gate in server/search/queryRelevance.ts).
    if (isAccessoryOfQuery(String(o.title || ''), String(input.query || ''))) hit = Math.min(hit, 0.4);
    // OWNER 9 Dec ("onion dhoondo tho onion chips v aa jata hai"): a produce query names the fresh item; a row
    // flavoured or processed from it is a different product, so it drops to the bottom exactly like an accessory.
    if (isFlavouredFormOfProduce(String(o.title || ''), String(input.query || ''))) hit = 0;
    // Finance rows carry their comparable value in attributes when the page publishes
    // a rate/premium schedule rather than one purchasable price — those are valued.
    const financeAttrValued = ['loans', 'insurance', 'creditcards', 'banking'].includes(String((o as any).vertical))
      && (o.attributes?.interest_rate != null || o.attributes?.starting_premium != null || o.attributes?.amc != null || o.attributes?.min_balance != null
        || o.attributes?.annual_fee != null || o.attributes?.sum_insured != null);
    return { o, hit, priced: Number(o.prices?.effectivePrice ?? o.prices?.mandatoryTotal ?? 0) > 0 || financeAttrValued };
  });
  const verticalsNeedingTitleMatch = new Set(['food', 'grocery', 'ecommerce']);
  let kept = scored;
  // OWNER 29 Oct ("tab pr click kr ke smart watch ya kuch v karo, pehle to results nahi
  // aata, phir sirf reliance ka bina image wala aa jata hai"): a tapped DEPARTMENT is a
  // browse, not a product name. The strict whole-word rule below ("every query word must
  // appear in the title") is right for "amul milk", but for the label "Smartphones" it
  // demands the literal word — a "Motorola g37 5G" card does not contain it, so a
  // pipeline that had already found 93 category-correct rows was cut back to 9 here, and
  // "Laptops" (titles are model codes: "HP 15s-fq5329TU") was cut to nothing. The
  // department gate in the pipeline has already judged category membership (and withheld
  // accessories), so this endpoint must not re-apply a product-name filter on top of it.
  const browseDept = String(input.vertical) === 'ecommerce' ? resolveEcomDepartment(String(input.query || '')) : null;
  if (browseDept) {
    kept = scored;
  } else if (verticalsNeedingTitleMatch.has(String(input.vertical)) && stems.length) {
    // STRICT QUERY-TO-ITEM TOKEN SANITISATION (owner rule): every query word must
    // appear as a whole word in the title. 'amul milk' must contain BOTH 'amul'
    // and 'milk'. Items missing any word are DISCARDED — no random substitutes,
    // no majority fallback. When nothing matches, the user sees an honest
    // 'no exact matches' notice instead of unrelated products.
    const full = scored.filter((x) => x.hit === 1);
    // Owner 22 Oct bug: category-style queries ("men's Wrist Watches", "Smart
    // Televisions") matched almost nothing — titles rarely repeat every query
    // word ("Fossil Men's Analog Watch" has no "wrist"), so every pill returned
    // the same one item or none. Tier 2: when no FULL match exists, keep the
    // majority matches (>= half the query words present in the title) so the
    // user still sees the real, relevant category grid — never the generic
    // catalogue, never fabricated rows. Tier 3 stays honest: nothing matches
    // -> explicit notice.
    const majority = scored.filter((x) => x.hit >= 0.5 && x.hit < 1);
    kept = full.length ? full : majority;
    // TIER 3, RELAXED (owner 29 Oct: "ek sbse bda bug jo humesa ke liye fix kro — results
    // kabhi aata hai kabhi ni aata, consistent kro"). Tier 3 used to be an empty page with
    // 'no exact matches', even when the sources HAD returned rows that named part of the
    // query ('Smartwatches' vs a title that says 'Smart Watch 1.83in'). A search that
    // produced real rows must never answer nothing: the partially-matching rows are shown,
    // ranked by how much of the query they match. Only a truly empty source response falls
    // through to the last verified answer below.
    if (!kept.length) kept = scored.filter((x) => x.hit > 0);
    if (!kept.length) {
      const lkg = recallGood(input);
      const lkgGateD = lkg ? gateRowsForDate(lkg.rows as any[], String(input.vertical), input.travelDates) : null;
      if (lkg && lkgGateD && lkgGateD.rows.length) {
        res.json({
          results: lkgGateD.rows,
          honestNotice: 'Live sources are not answering for this search right now, so we are showing the last prices we verified for it. They refresh automatically.',
          sourcesAttempted: response.state.sourcesAttempted,
          sourcesSucceeded: response.state.sourcesSucceeded,
          sourcesFailed: response.state.sourcesFailed,
          servedFrom: 'last_verified',
          pendingRefresh: allowPending(chainKey, true),
          resultsCount: lkg.rows.length,
          latencyMs: response.latencyMs,
        });
        return;
      }
      // OWNER 31 Oct ("no matching option found error in every vertical"): before answering an
      // empty set, use the newest verified answer for this VERTICAL. A gated source must never turn
      // a whole vertical into an empty page - these are real rows we already verified, not invented.
      const verticalGood = recallGoodForVertical(String(input.vertical || ''));
      const verticalGateE = verticalGood
        ? gateRowsForDate(verticalGood.rows as any[], String(input.vertical || ''), input.travelDates)
        : null;
      if (verticalGood && verticalGateE && verticalGateE.rows.length) {
        res.json({
          results: verticalGateE.rows,
          honestNotice: `Live sources returned only loosely related items for '${input.query}', so we are showing the last prices we verified in this vertical. They refresh automatically.`,
          sourcesAttempted: response.state.sourcesAttempted,
          sourcesSucceeded: response.state.sourcesSucceeded,
          sourcesFailed: response.state.sourcesFailed,
          servedFrom: 'last_verified',
          pendingRefresh: allowPending(chainKey, true),
          resultsCount: verticalGood.rows.length,
          latencyMs: response.latencyMs,
        });
        return;
      }
      res.json({
        results: [],
        honestNotice: `No exact matches for '${input.query}' from live sources right now. Sources returned only loosely related items, which we do not show.`,
        sourcesAttempted: response.state.sourcesAttempted,
        sourcesSucceeded: response.state.sourcesSucceeded,
        sourcesFailed: response.state.sourcesFailed,
        servedFrom: response.state.servedFrom,
        pendingRefresh: !!response.state.pendingRefresh,
        resultsCount: 0,
        latencyMs: response.latencyMs,
      });
      return;
    }
  }
  // Drop price-less rows when priced alternatives exist in the same vertical —
  // EXCEPT movies: a film's card merges every ticket site, and only some sites
  // expose seat-selection prices. And EXCEPT cabs: Uber/Rapido publish app-only
  // fares, so their real presence rows ("Fare on app") must survive alongside
  // Ola's priced rows (owner bug report 17 Oct: only Ola was showing).
  const keepUnpriced = ['movie', 'movies', 'cab', 'banking'].includes(String(input.vertical));
  // Owner 22 Oct: gated-seller PRESENCE rows (Yatra/IndiGo/Akasa/Expedia) carry
  // no price by design — they are honest seller-presence cards with a
  // route-prefilled booking link, like the Rapido "Fare on app" precedent. They
  // survive alongside priced rows; the moment a seller's live rows return, the
  // presence row is skipped at the source and never reaches here.
  const isPresenceRow = (x: any) => String(x.o?.id || '').startsWith('presence_');
  if (kept.some((x) => x.priced) && !keepUnpriced) kept = kept.filter((x) => x.priced || isPresenceRow(x));
  // Bus: once LIVE operator fares exist, the transparent OSRM indicative estimate
  // row is redundant — show only real operator quotes.
  if (String(input.vertical) === 'bus') {
    const live = kept.filter((x) => (x.o.attributes as any)?.fare_type !== 'indicative_estimate');
    if (live.length) kept = live;
  }
  kept.sort((a, b) => b.hit - a.hit || Number(b.priced) - Number(a.priced) || (a.o.prices?.effectivePrice ?? 0) - (b.o.prices?.effectivePrice ?? 0));
  // Owner 22 Oct (cache-mutation bug): runSearch can hand back the SHARED L1 cache
  // object (servedFrom='cache'). Writing into response.results poisoned the cached
  // entry for every other caller of the same key (e.g. /api/search served the
  // gated-down list). Build a local list instead — the cached object is never touched.
  const rawKept = kept.map((x) => x.o) as any[];
  // OWNER 8 Dec (screenshot 1: MakeMyTrip / Goibibo / Yatra cards reading 'Bengaluru -> Mumbai from Rs 5132',
  // no departure time, badged BEST PRICE, quoting a real Cleartrip fare): route-level catalogue fares were served
  // as if they were flights by those sellers. Dropped at this edge too, only when the answer already carries a
  // real scheduled flight; a cold route keeps them (owner 23 Nov: Goibibo visible on every date).
  const flightsAnswer = String((req.body?.vertical || input.vertical) || '') === 'flights';
  const hasSchedule = (r: any) => Boolean((r?.attributes || {}).flight_number) && Boolean((r?.attributes || {}).departure);
  // Narrow on purpose: the complaint was MakeMyTrip / Goibibo / Yatra cards, and a broad 'no schedule' rule also
  // removed sellers that DO have real rows (measured: Ixigo and Air India vanished with it). A row is dropped only
  // when it has no schedule AND it is one of those route-level sellers, or its title is a 'from Rs X' route line.
  const routeLevelSeller = /^(makemytrip|goibibo|yatra)$/i;
  const routeLineTitle = /\bfrom\s*(?:\u20b9|rs\.?\s*)\s*\d/i;
  const routeLevelRow = (r: any) => !hasSchedule(r) && (
    routeLevelSeller.test(String(r?.seller || r?.vendor || ''))
    || routeLineTitle.test(String(r?.title || ''))
  );
  const keptResults = flightsAnswer && process.env.T1S_DROP_ROUTE_LEVEL === '1' && rawKept.some(hasSchedule)
    ? rawKept.filter((r) => !routeLevelRow(r))
    : rawKept;
  if (keptResults.length !== rawKept.length) {
    log.info('Search', 'dropped route-level flight cards at the live edge (owner 8 Dec)', {
      dropped: rawKept.length - keptResults.length, kept: keptResults.length,
    });
  }
  // Map to the legacy shape; honestNotice is surfaced instead of fabricated deals
  const reqTravelDates = {
    date: input.travelDates?.depart,
    return: input.travelDates?.return,
    // Same gap as the re-mint path: the city rides in `location.city` on the app/API payload, and this mapper read only
    // `input.city`. Without it the hotel/flight exit builder produced a bare partner homepage (verified on production:
    // Agoda and OYO rows exited to their root, Ixigo to /hotels, with no city and no dates).
    city: String(input.city || (input as any).location?.city || '') || undefined,
    vertical: String(input.vertical || ''),
    lat: typeof input.lat === 'number' ? input.lat : undefined,
    lng: typeof input.lng === 'number' ? input.lng : undefined,
    route: (() => {
      const q = String(input.query || '');
      return /\bto\b/i.test(q) ? q : undefined;
    })(),
  };
  // Mandated sellers are guaranteed present on the live feed too (see ensureMandatedFlightSellers).
  const mandatedResults = await ensureMandatedFlightSellers(keptResults as any[], {
    vertical: req.body?.vertical || input.vertical, query: input.query, travelDates: input.travelDates,
  });
  // Same rows, same mapping: build each item once per (offer, travel context) instead of on every poll.
  const travelSig = `${reqTravelDates.date || ''}|${reqTravelDates.return || ''}|${reqTravelDates.city || ''}|${reqTravelDates.route || ''}`;
  const seenCards = new Set<string>();
  const mappedItems = keptResults.filter((o: any) => {
    const price = Number(o?.prices?.effectivePrice ?? o?.prices?.mandatoryTotal ?? 0) || 0;
    const key = `${String(o?.attributes?.flight_number || o?.title || '')}|${String(o?.attributes?.departure || '')}|${String(o?.seller || o?.vendor || '')}|${price}`;
    if (seenCards.has(key)) return false;
    seenCards.add(key);
    return true;
  }).map((o: any) => {
    const item = memoComparisonItem(o, travelSig, () => offerToComparisonItem(o, reqTravelDates));
    // Route-level catalogue fare (no flight number, no clock time): the seller stays in the feed (owner 8 Dec:
    // "goibibo, makemytrip, sb kaha gaya wo compulsory hai") but the card says what it is and never takes the
    // BEST PRICE badge from a real scheduled flight.
    const attrs = ((o as any)?.attributes || {}) as any;
    const routeLevel = String((o as any)?.vertical) === 'flights' && !attrs.flight_number && !attrs.departure;
    const labelled = routeLevel
      ? {
        ...item,
        isRouteLevel: true,
        fareBasis: 'route_calendar',
        subtitle: `${(o as any)?.seller || (o as any)?.vendor || 'Seller'} · lowest fare on this route`,
        sellerQuotes: (item.sellerQuotes || []).map((q: any) => ({ ...q, isLowest: false })),
      }
      : item;
    return req.body.vertical === 'movie' ? { ...labelled, vertical: 'movie', category: 'movie' }
      : req.body.vertical === 'account' ? { ...labelled, vertical: 'account', category: 'account' }
      : labelled;
  });
  // Same product sold by several sellers -> ONE card with every seller's price (conservative matching).
  const brandById = new Map<string, { brand?: string; gtin?: string }>();
  for (const o of keptResults as any[]) {
    const ids = o.identifiers || {};
    brandById.set(o.id, { brand: o.brand, gtin: ids.gtin || ids.ean || ids.upc || undefined });
  }
  let grouped = groupSameProduct(mappedItems as any[], (it: any) => brandById.get(it.id) || {});
  // OWNER 9 Dec (screenshot: header read '9 sources verified' while the SELLERS facet listed 6-7): a source can
  // answer, be counted as verified, and still lose its card to a gate (unpriced row, city/date mismatch, or the
  // same-property collapse). Every source that actually answered keeps one honest card - its own cheapest priced
  // row - so the facet and the header can never disagree. Nothing is invented: the row is the source's own.
  {
    const succeeded = ((response?.state?.sourcesSucceeded || []) as string[]).filter(Boolean);
    if (succeeded.length) {
      const present = new Set(grouped.map((it: any) => String(it.subtitle || it.provider || '').toLowerCase()));
      const tokenOf = (id: string) => id.replace(/^w_[a-z]+_/i, '').toLowerCase().replace(/[^a-z0-9]/g, '');
      for (const sid of succeeded) {
        const token = tokenOf(sid);
        if (!token) continue;
        if ([...present].some((p) => p.replace(/[^a-z0-9]/g, '').includes(token))) continue;
        const own = (keptResults as any[]).filter((o) => {
          const rowId = String(o?.id || '');
          const rowSource = String(o?.attributes?.source_id || o?.sourceId || '');
          return (rowSource === sid || rowId.startsWith(`off_${sid}_`))
            && (Number(o?.prices?.effectivePrice ?? o?.prices?.mandatoryTotal ?? 0) || 0) > 0;
        }).sort((a, b) => (Number(a.prices?.effectivePrice ?? 0) || 0) - (Number(b.prices?.effectivePrice ?? 0) || 0));
        if (own[0]) {
          grouped = [...grouped, offerToComparisonItem(own[0], reqTravelDates)];
          present.add(String(offerToComparisonItem(own[0], reqTravelDates).subtitle || '').toLowerCase());
        }
      }
    }
  }
  // OLD-BUILD RESILIENCE (owner 29 Oct: "ye issue purane app pr aa raha hai isko v fix kro",
  // screenshot = HTTP 403 toast). Installed builds treat a snapshot with fewer than three rows
  // as 'not fresh' and keep polling (up to ~30 polls per search). That request storm is what
  // trips the hosting WAF into 403ing the phone - and a phone running an already-published APK
  // cannot be fixed client-side. The server CAN stop feeding the storm: when an answer is thin
  // while sources are still landing, wait briefly for the pipeline's next snapshot and merge it,
  // so one call returns a settled answer instead of ten. Only thin answers pay the wait, and it
  // stays inside the 3-second first-paint ceiling.
  if (grouped.length > 0 && grouped.length < 3 && response.state.pendingRefresh) {
    const softDeadline = searchStart + 2_400;
    let best = grouped as any[];
    while (best.length < 3 && Date.now() < softDeadline) {
      await new Promise((r) => setTimeout(r, 450));
      let next: Awaited<ReturnType<typeof runSearch>>;
      try { next = await runSearch(input); } catch { break; }
      const merged = [...best];
      for (const row of (next.results || []) as any[]) {
        if (!merged.some((m: any) => String(m?.id) === String(row?.id))) merged.push(row);
      }
      if (merged.length > best.length) best = merged;
      if (!next.state?.pendingRefresh) break;
    }
    grouped = best as typeof grouped;
  }
  // Consistency layer: keep the answer that carried verified rows, and never answer a
  // search with nothing while we hold its last verified rows (403 / rate-limit / slow poll).
  if (grouped.length) rememberGood(input, grouped, response.state.servedFrom);
  if (!grouped.length) {
    const lkg = recallGood(input);
    const lkgGateF = lkg ? gateRowsForDate(lkg.rows as any[], String(input.vertical), input.travelDates) : null;
    if (lkg && lkgGateF && lkgGateF.rows.length) {
      return res.json({
        results: lkgGateF.rows,
        honestNotice: 'Live sources are not answering for this search right now, so we are showing the last prices we verified for it. They refresh automatically.',
        sourcesAttempted: response.state.sourcesAttempted,
        sourcesSucceeded: response.state.sourcesSucceeded,
        sourcesFailed: response.state.sourcesFailed,
        servedFrom: 'last_verified',
        pendingRefresh: allowPending(chainKey, true),
        resultsCount: lkg.rows.length,
        latencyMs: response.latencyMs,
      });
    }
  }
  // A finished chain releases its budget immediately: the next search for the same
  // words gets a full fresh window instead of inheriting an expired one.
  const stillPending = allowPending(chainKey, !!response.state.pendingRefresh);
  if (!stillPending) forgetPending(chainKey);
  // OWNER 9 Dec ("cab vertical mai kabhi ola aata hai, kabhi rapido ... kabhi ni aata hai"): the shape notice added a
  // moment ago only fired on the fresh-sweep path, so a cached cab answer still looked like partners had vanished.
  // It is applied here, at the single place the payload is built, so EVERY exit path (live, cached, last-verified)
  // carries the same honest sentence about who can price this shape and what to add.
  const cabNotice = cabShapeNotice(String(input.vertical || ''), grouped as any[], String(input.query || ''));
  const finalNotice = cabNotice || response.state.honestNotice;
  res.json({
    results: grouped,
    honestNotice: finalNotice,
    sourcesAttempted: response.state.sourcesAttempted,
    sourcesSucceeded: response.state.sourcesSucceeded,
    sourcesFailed: response.state.sourcesFailed,
    servedFrom: response.state.servedFrom,
    pendingRefresh: stillPending,
    resultsCount: grouped.length,
    latencyMs: response.latencyMs,
  });
});

/**
 * Universal scanner: paste ANY product link -> honest page read + real competitor quotes.
 *
 * The page itself is read via the hardened lens resolver (curl_cffi chrome
 * impersonation, Amazon Imperva bounce, honest bot-wall/error-page detection).
 * When the site refuses automated reads, the product words in the URL slug are
 * still the user's own input and identify the product — exactly like /api/lens.
 * (The old legacy scraper used a plain 6s fetch, so every real Flipkart/Amazon
 * link came back "not found"; fixed 22 Oct after the owner's AI Insights audit.)
 */
/**
 * OWNER 9 Dec ("hang ho jata hai"): a link scan must always answer. Every source inside runSearchPolled has its own
 * timeout, but one wedged promise used to hold the whole request open; this caps the wait and lets the honest
 * 'still scanning' answer through.
 */
function withHardCap<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((resolve) => { const t = setTimeout(() => resolve(fallback), ms); (t as any).unref?.(); }),
  ]);
}

function verticalForScanUrl(url: string, domain: string): string {
  const u = url.toLowerCase();
  if (/(blinkit|zepto|instamart|bigbasket|jiomart)/.test(u)) return 'grocery';
  if (/(swiggy|zomato|magicpin|eatclub|dominos|ovenscience|eatsure)/.test(u)) return 'food';
  if (/(makemytrip|goibibo|easemytrip|yatra|cleartrip|ixigo|akasaair|indigo)/.test(u) && /(flight|air)/.test(u)) return 'flights';
  if (/(booking|agoda|oyo|saffronstays|hotel)/.test(u)) return 'hotels';
  if (/(redbus|abhibus|zingbus)/.test(u)) return 'bus';
  if (/(uber|ola\.com|rapido|indrive|meru)/.test(u)) return 'cab';
  if (/(bookmyshow|paytm\.com\/movies|cinepolis|ticketnew|district)/.test(u)) return 'movie';
  if (/(policybazaar|acko|digit|insurancedekho|ditto)/.test(u)) return 'insurance';
  if (/(bankbazaar|paisabazaar|kreditbee|moneyview|navi)/.test(u)) return 'loans';
  return 'ecommerce';
}

/**
 * IMAGE SEARCH (owner 12 Dec 2026: "home page pr ... image upload kr ke v product ko dhoonde. aur ask try1second ai ke
 * andar v image upload kr ke dhoonde").
 *
 * The photo is read into the words a shopper would type (see images/identifyProduct.ts), and those words are then
 * searched by the SAME live pipeline as a typed query - the response carries the identified query so the client can
 * show exactly what we searched, plus the live rows so the user lands on prices immediately.
 *
 * Honest failure is part of the contract: no vision key -> reason 'vision_unconfigured' (the client falls back to the
 * link/name inputs), an unreadable photo -> 'no_match'. No product is ever guessed.
 */
/**
 * IMAGE SEARCH, ON OUR OWN ENGINES (owner 12 Dec 2026: "hum kissi gemini pr depend ni hai, humera sb khud ka hai").
 *
 * Two self-hosted steps, no hosted model and no API key:
 *   1. FINGERPRINT - the photo's dHash/aHash is matched against the photos of products we have already shown
 *      (images/imageIndex.ts). A screenshot of a product we list returns that exact product, same picture, live prices.
 *   2. OCR - the open-source tesseract engine runs on this server and reads the words printed in the photo (a
 *      screenshot's title, a pack's brand and weight, a laptop's model line); those words become the search.
 * Whatever the engines produce is then searched by the SAME live pipeline as a typed query, so every price is real.
 *
 * Honest failure is part of the contract: nothing readable -> reason 'no_text'/'no_match'; OCR not installed on the host
 * -> 'ocr_unavailable' (the fingerprint engine still answers). No product is ever guessed.
 */
apiRouter.post('/scan/image', async (req, res) => {
  const started = Date.now();
  const raw = String(req.body?.image || '');
  if (!raw) return res.status(400).json({ success: false, ok: false, reason: 'bad_image', message: 'An image is required.' });
  const b64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
  let buf: Buffer;
  try { buf = Buffer.from(b64, 'base64'); } catch { buf = Buffer.alloc(0); }
  if (!buf.length || buf.length < 512 || buf.length > 8_000_000) {
    return res.json({ success: true, ok: false, reason: 'bad_image', message: 'That image is empty or too large. Try a JPEG or PNG photo of the product.' });
  }
  const fp = fingerprintOf(buf);
  if (!fp) {
    return res.json({ success: true, ok: false, reason: 'bad_image', message: 'That file is not a readable JPEG or PNG. Try a photo of the product.' });
  }

  const runSearchFor = async (query: string, vertical: string) => {
    const input: SearchInput = {
      query,
      vertical: normalizeVerticalId(vertical) as SearchInput['vertical'],
      city: String((req.body?.city || (req.body?.location && req.body.location.city) || '') || '') || undefined,
      pincode: req.body?.pincode ? String(req.body.pincode) : undefined,
    };
    try {
      // OWNER 12 Dec: a photo search must answer as fast as a typed one. The sweep is capped at 10 s here; the client
      // polls the same question afterwards if the answer was still filling, exactly like the typed feed.
      const answer: any = await withHardCap(runSearchPolled(input, 10_000), 12_000, null as any);
      return { items: (answer?.results || []) as any[], vertical: String(answer?.query?.vertical || input.vertical || vertical) };
    } catch {
      return { items: [] as any[], vertical };
    }
  };

  // 1. Same picture we have already shown? That is the strongest, cheapest answer.
  const match = matchFingerprint(fp);
  if (match) {
    const { items, vertical } = await runSearchFor(match.title, match.vertical || 'ecommerce');
    return res.json({
      success: true, ok: true, via: 'fingerprint',
      query: match.title, matched: { title: match.title, image: match.image, similarity: Number(match.similarity.toFixed(3)) },
      vertical, results: items, resultsCount: items.length, latencyMs: Date.now() - started,
    });
  }

  // 2. Read the words printed in the photo with our own OCR.
  // 8 s ceiling: a person waiting on a photo will not wait longer than a typed search takes to answer.
  const ocr = await readText(buf, 8_000);
  if (!ocr) {
    return res.json({
      success: true, ok: false, reason: 'ocr_unavailable',
      message: 'This photo is not one we have seen before, and the text reader is not installed on this server yet. Paste the product link or type its name.',
      latencyMs: Date.now() - started,
    });
  }
  const fromText = queryFromText(ocr.lines);
  if (!fromText) {
    return res.json({
      success: true, ok: false, reason: 'no_text',
      message: 'We could not read a product name in that photo. Try a screenshot that shows the product title, or type the name.',
      text: ocr.lines.slice(0, 6),
      latencyMs: Date.now() - started,
    });
  }
  const vertical = verticalFromText(fromText.query) || 'ecommerce';
  let { items } = await runSearchFor(fromText.query, vertical);
  // OCR reads a long title line and can misread one word; a long noisy query then matches nothing. Retry once with the
  // first three words (brand + product type), which is what a shopper would actually type. Same live pipeline, no new
  // information invented - just fewer words.
  if (!items.length && Date.now() - started < 12_000) {
    const short = fromText.query.split(/\s+/).slice(0, 3).join(' ');
    if (short && short !== fromText.query) {
      const retry = await runSearchFor(short, vertical);
      if (retry.items.length) items = retry.items;
    }
  }
  return res.json({
    success: true, ok: true, via: 'ocr',
    query: fromText.query, brand: fromText.brand, vertical,
    confidence: ocr.confidence, text: ocr.lines.slice(0, 6),
    results: items, resultsCount: items.length, latencyMs: Date.now() - started,
  });
});

apiRouter.post('/scan/url', async (req, res) => {
  const url = String(req.body.url || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) return res.status(400).json({ success: false, error: 'A valid http(s) URL is required.' });

  // HONEST DATA POLICY: never fabricate a title or price. The resolver reads the
  // real page with browser-grade impersonation and falls back to the URL slug
  // (the user's own words) only when the merchant blocks the read.
  const started = Date.now();
  const product = await resolveProductFromLink(url);
  // OWNER 9 Dec ("link paste karne par unavailable"): a merchant that blocks our read still names the product in
  // its own URL, so the comparison continues from that name instead of stopping here. No name in the path means no
  // search - the honest message below stays (see slugSearchQuery).
  const slugQuery = product.title ? null : slugSearchQuery(url);
  if (!product.title && !slugQuery) {
    return res.json({
      success: true,
      found: false,
      message:
        product.fetchStatus === 'blocked'
          ? `${product.merchant || 'That site'} blocks automated reads and the link carries no readable product name. Type the product name instead and we will compare it live.`
          : 'The page did not expose a readable product title (bot wall, error or storefront page).',
    });
  }

  const vertical = verticalForScanUrl(url, product.domain);
  const scanQuery = searchableTitle(String(product.title || slugQuery));
  const search: any = await withHardCap(runSearchPolled({
    query: scanQuery,
    vertical: vertical === 'movie' ? 'movies' : vertical,
    city: req.body?.city,
    pincode: req.body?.pincode,
  } as SearchInput), 20_000, { results: [] } as any);
  const priced = (search.results as any[])
    .map((o) => ({ o, price: Number(o.prices?.effectivePrice ?? o.prices?.mandatoryTotal ?? 0) || 0 }))
    .filter((x) => x.price > 0);
  const relevant = vertical === 'ecommerce' || !vertical
    ? priced.filter((x) => isSameProduct(scanQuery, String(x.o.title || '')))
    : priced;
  const cheapestFirst = relevant.sort((a, b) => a.price - b.price).slice(0, 8);
  const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const sellerQuotes: any[] = cheapestFirst.map((x, i) => ({
    id: `sq-${x.o.id || i}`,
    sellerName: hotelSellerLabel(x.o, String(x.o.seller || x.o.vendor || hostOf(String(x.o.sellerUrl || '')) || 'Verified source')),
    price: x.price,
    currency: '₹',
    // OWNER 10 Dec (verified live): this quote builder used the row's stored URL unconditionally, so a seller whose
    // stored URL is a HUB (Ixigo's /hotels) exited to a page with no city and no dates even though the request named
    // both. A hub or a bare root is now rebuilt for the searched city and dates; a real deep page is still kept.
    url: (() => {
      const stored = String(x.o.sellerUrl || '');
      const weak = (() => {
        if (!stored) return true;
        try {
          const u = new URL(stored);
          const path = u.pathname.replace(/\/+$/, '').toLowerCase();
          return ['', '/hotels', '/hotels.html', '/search', '/'].includes(path) && !u.search;
        } catch { return true; }
      })();
      const rebuilt = weak
        ? merchantSearchFallback(
          String(x.o.vendor || x.o.seller || x.o.provider || ''),
          String(x.o.title || ''),
          vertical,
          { city: String(req.body?.city || req.query?.city || req.body?.location?.city || '') || undefined, route: x.o.travel?.route, date: x.o.travel?.date || String(req.body?.date || req.body?.travelDates?.depart || '') || undefined },
        )
        : '';
      const fb = (weak ? (rebuilt || stored) : stored);
      return fb ? createMaskingPointer(fb, { offerId: String(x.o.id || '') }) : '';
    })(),
    // OWNER 8 Dec: a fare-calendar quote is a route-level "from" price, so it never wears the lowest badge.
    isLowest: i === 0 && !/calendar|lowest .*fare|cheapest upcoming/.test(String(x.o.attributes?.price_basis || x.o.attributes?.fare_detail || '').toLowerCase()),
    badge: /calendar|lowest .*fare|cheapest upcoming/.test(String(x.o.attributes?.price_basis || x.o.attributes?.fare_detail || '').toLowerCase()) ? 'FROM' : undefined,
    isLiveScraped: true,
    sourceDomain: hostOf(String(x.o.sellerUrl || '')),
    deliveryOrEta: x.o.attributes?.eta ? `Delivers in ${x.o.attributes.eta}` : undefined,
  }));
  // The scanned page itself is a quote only when it published a real price.
  if (product.pagePrice && Number(product.pagePrice) > 0) {
    sellerQuotes.unshift({
      id: `sq-page-${Date.now()}`,
      sellerName: product.merchant || product.domain,
      price: Number(product.pagePrice),
      currency: '₹',
      url,
      isLowest: false,
      isLiveScraped: true,
      sourceDomain: product.domain,
    });
  }
  const primaryPrice = (product.pagePrice && Number(product.pagePrice) > 0)
    ? Number(product.pagePrice)
    : (cheapestFirst[0]?.price ?? 0);
  if (!sellerQuotes.length) {
    return res.json({ success: true, found: false, message: 'The page was read, but no live competitor prices were found for that product right now. Nothing is simulated here.' });
  }
  const catalogueItem = {
    id: `scan-${Date.now()}`,
    vertical,
    title: product.title,
    category: vertical,
    provider: product.merchant || product.domain,
    primaryPrice,
    sellerQuotes,
    isLiveScraped: true,
    scrapedTimestamp: new Date().toISOString(),
    scrapedLatencyMs: Date.now() - started,
  };
  saveItemToCatalogue(catalogueItem as any);
  res.json({
    success: true,
    found: true,
    item: catalogueItem,
    rawScan: { vertical, title: product.title, titleSource: product.titleSource, fetchStatus: product.fetchStatus, latencyMs: Date.now() - started },
  });
});

// ============ Price Lens: paste any product link -> cheapest across sites ============
// ---------------------------------------------------------------------------------------------------------
// PLAN MY TRIP (owner 2 Dec): the AI replaces "Audit Deal Truth". Two answers (where, how many days) in, a
// Try1Second-branded itinerary PDF out. The model call costs money, so it is rate-limited per client and the
// finished plan is cached for 20 minutes (same destination + days + date never re-asks the model).
// ---------------------------------------------------------------------------------------------------------
const tripPlanHits = new Map<string, number[]>();
function tripPlanAllowed(key: string): boolean {
  const now = Date.now();
  const hits = (tripPlanHits.get(key) || []).filter((t) => now - t < 10 * 60_000);
  if (hits.length >= 5) { tripPlanHits.set(key, hits); return false; }
  hits.push(now); tripPlanHits.set(key, hits);
  if (tripPlanHits.size > 5000) tripPlanHits.clear();
  return true;
}

apiRouter.post('/trip/plan', async (req, res) => {
  try {
    const { normalizeTripInput } = await import('../trip/tripPlanner');
    const { startTripJob } = await import('../trip/tripJobs');
    const input = normalizeTripInput(req.body || {});
    if (!input) return res.status(400).json({ success: false, error: 'Tell me where you want to go and for how many days (2 to 14).' });
    const key = String(req.ip || sessionKeyOf(req) || 'anon');
    if (!tripPlanAllowed(key)) return res.status(429).json({ success: false, error: 'You have planned a few trips just now. Please try again in a few minutes.' });
    // OWNER 2 Dec: answer at once and build in the background. The customer is told it can take a few minutes
    // and gets a download button plus a notification when the document is ready.
    const job = await startTripJob(input);
    return res.json({
      success: true,
      ...job,
      message: `Your ${input.days}-day ${input.destination} plan is being built. This can take up to 5 minutes; the download button appears here as soon as it is ready.`,
    });
  } catch (e: any) {
    log.warn('Trip', 'plan start failed', { error: String(e?.message || e).slice(0, 160) });
    return res.status(500).json({ success: false, error: 'Could not start your trip plan right now. Please try again.' });
  }
});

apiRouter.get('/trip/plan/:jobId', async (req, res) => {
  try {
    const { readTripJob } = await import('../trip/tripJobs');
    const job = await readTripJob(String(req.params.jobId || ''));
    if (!job) return res.status(404).json({ success: false, error: 'That plan is no longer available. Please plan again.' });
    return res.json({ success: true, ...job });
  } catch (e: any) {
    log.warn('Trip', 'plan poll failed', { error: String(e?.message || e).slice(0, 160) });
    return res.status(500).json({ success: false, error: 'Could not check your plan right now.' });
  }
});

apiRouter.post('/lens', async (req, res) => {
  const input = String(req.body?.input || req.body?.url || '').trim().slice(0, 2000);
  const url = extractUrl(input);
  if (!url) return res.status(400).json({ success: false, error: 'Paste a product link (https://...) to compare.' });
  const safe = isSafePublicUrl(url);
  if (!safe.ok) return res.status(400).json({ success: false, error: safe.reason || 'That link cannot be used.' });

  const product = await resolveProductFromLink(url);
  // Same slug fallback as /scan/url: the blocked page's own URL still names the product (owner 9 Dec).
  const lensSlug = product.title ? null : slugSearchQuery(url);
  if (!product.title && !lensSlug) {
    return res.json({
      success: true, found: false, product,
      message: product.fetchStatus === 'blocked'
        ? `${product.merchant || 'That site'} blocks automated reads and the link has no readable product name. Try typing the product name instead.`
        : 'Could not read a product name from that link. Try typing the product name instead.',
      results: [],
    });
  }
  const lensQuery = searchableTitle(String(product.title || lensSlug));
  const response: any = await withHardCap(runSearchPolled({ query: lensQuery, vertical: 'ecommerce', city: req.body?.city, pincode: req.body?.pincode } as SearchInput), 20_000, { results: [] } as any);
  const priced = ((response.results || []) as any[])
    .map((o: any) => ({ o, price: Number(o.prices?.effectivePrice ?? o.prices?.mandatoryTotal ?? 0) || 0 }))
    .filter((x: any) => x.price > 0 && isSameProduct(lensQuery, String(x.o.title || '')));
  const results = priced
    .sort((a: any, b: any) => a.price - b.price)
    .slice(0, 30)
    .map(({ o, price }: any) => ({
      id: o.id,
      title: o.title,
      seller: String(o.seller || o.vendor || ''),
      price,
      listPrice: Number(o.prices?.listPrice ?? 0) || 0,
      image: o.image || o.images?.[0] || null,
      availability: o.availability || 'unknown',
      goUrl: o.sellerUrl ? createMaskingPointer(o.sellerUrl, { offerId: String(o.id || '') }) : '',
    }));
  res.json({
    success: true,
    found: true,
    product,
    searchedAs: lensQuery,
    cheapest: results[0] || null,
    pageVsCheapest: product.pagePrice && results[0] ? { pagePrice: product.pagePrice, cheapest: results[0].price, saving: Math.max(0, product.pagePrice - results[0].price) } : null,
    servedFrom: response.state?.servedFrom,
    message: results.length ? undefined : 'No verified listing of this exact product was found on our sources right now.',
    results,
  });
});

// ============ In-site product page (BuyHatke-style): one call returns everything ============
// Same-product offers across sites + REAL recorded price history + honest deal score + related products.
/**
 * Cache pre-warm (owner 27 Oct, "1s" speed). The web search box calls this on a
 * typing pause; it starts the acquisition in the background and answers at once,
 * so by the time the user taps Find the comparison is already cached (~50ms).
 * Admin-free by design: it only warms a public search cache, exposes nothing.
 */
apiRouter.post('/product-page/prefetch', async (req, res) => {
  const q = String(req.body?.query || '').trim().slice(0, 120);
  res.json({ success: true, warming: q.length >= 2 });
  if (q.length < 2) return;
  const lensQuery = searchableTitle(normalizeTypedProductQuery(q));
  // fire and forget — never await the pipeline on the user's typing
  void Promise.resolve()
    .then(() => runSearchFast({ query: lensQuery, vertical: 'ecommerce', city: req.body?.city, pincode: req.body?.pincode } as SearchInput, 4_000))
    .catch(() => { /* warm-up failures are silent; the real request retries */ });
});

// Last non-empty offer set per product query (30-minute memory, see the stale fallback below).
const lastGoodOffers = new Map<string, { at: number; offers: any[]; product: any; images: string[] }>();

// Guards the one-per-minute deep refresh (below) so polls can never fan out searches.
const deepRefreshInFlight = new Set<string>();
const deepRefreshLast = new Map<string, number>();

apiRouter.post('/product-page', async (req, res) => {
  const input = String(req.body?.input || req.body?.url || '').trim().slice(0, 2000);
  const textQuery = String(req.body?.query || '').trim().slice(0, 200);
  let spellingFix: { query: string; original: string; corrected: boolean; fixes: Array<{ from: string; to: string }> } | null = null;
  // Seed offers come from the exact card the user clicked "Compare" on. The engine's
  // fresh search can flake per-attempt (a source circuit may be in backoff right now),
  // so the sellers that were ALREADY found for this product stay visible on the
  // comparison page. Each seed url must be one of our own masking pointers.
  const seedRaw = Array.isArray(req.body?.seed) ? req.body.seed.slice(0, 12) : [];
  const seed = seedRaw
    .map((x: any) => ({
      seller: String(x?.seller || '').trim().slice(0, 60),
      title: String(x?.title || '').trim().slice(0, 120),
      price: Number(x?.price) || 0,
      listPrice: Number(x?.listPrice) || 0,
      image: String(x?.image || '').startsWith('https://') ? String(x.image).slice(0, 500) : null,
      url: String(x?.url || '').startsWith('/api/out') ? String(x.url).slice(0, 2000) : '',
    }))
    .filter((x: any) => x.seller && x.price > 0 && x.url);
  const url = extractUrl(input);
  let product: any = null;
  let lensQuery = '';
  if (url) {
    const safe = isSafePublicUrl(url);
    if (!safe.ok) return res.status(400).json({ success: false, error: safe.reason || 'That link cannot be used.' });
    product = await resolveProductFromLink(url);
    if (!product.title) {
      return res.json({ success: true, found: false, product, message: product.fetchStatus === 'blocked'
        ? `${product.merchant || 'That site'} blocks automated reads and the link has no readable product name. Try typing the product name.`
        : 'Could not read a product name from that link. Try typing the product name.' });
    }
    lensQuery = searchableTitle(product.title);
  } else if (textQuery.length >= 2) {
    // OWNER 27 Oct ("product naam daalo to kuch nahi aata"): the typed query went to the
    // sources VERBATIM ("i phone 18"), so Amazon/Flipkart searched a string no listing
    // matches while the matcher internally normalised to "iphone". Normalise the query we
    // actually send: spoken brand joins + shopping filler words removed.
    // OWNER 27 Oct ("spelling agar galat bhi hai tho uske closest search kar de"): repair
    // obvious typos BEFORE the sources are asked ("amul buter" -> "amul butter"), so a miss
    // costs nothing. The original text is still echoed back for the "showing results for"
    // line — we never pretend the user typed something they did not.
    const fixed = fixSpelling(normalizeTypedProductQuery(textQuery));
    spellingFix = fixed;
    lensQuery = searchableTitle(fixed.query);
    product = { title: fixed.corrected ? fixed.query : textQuery, titleSource: 'typed', merchant: '', domain: '', pagePrice: null, image: null, fetchStatus: 'skipped' };
  } else {
    return res.status(400).json({ success: false, error: 'Paste a product link or type a product name.' });
  }

  // Resilience (extension deep-link fix): one exact-title search can flake per attempt
  // (a source circuit in backoff, or a stale cache entry from a transient failure), so a
  // second, broader query (brand + model, capacities dropped) runs in parallel. Each hits
  // its own cache/acquisition path; the union maximises the sellers found. isSameProduct
  // still decides what counts as this product, so a broader query never adds false rows.
  const broadQuery = (() => {
    const caps = new Set((lensQuery.match(/\b\d+\s?(gb|tb)\b/gi) || []).map((m: string) => m.toLowerCase().replace(/\s/g, '')));
    const toks = lensQuery.split(/\s+/).filter(Boolean);
    const keep = toks.filter((t: string) => !caps.has(t.toLowerCase().replace(/\s/g, ''))).slice(0, 4).join(' ');
    return keep && keep !== lensQuery ? keep : '';
  })();
  // Owner 27 Oct ("speed 8s se 1s mai lao"): the page now answers from the first
  // usable snapshot instead of waiting out a budget. Warm cache -> ~50ms; a cold
  // query gets a bounded 1.5s beat. Background refresh keeps the cache warm for
  // the next user, so in practice results are instant.
  // OWNER 27 Oct: "kisi bhi halat mai mujhe results 1 second ke andar chahiye iss page pr".
  // Every path is now bounded so the response lands in under a second: an instant catalogue
  // answer (~50ms) when we already have rows, otherwise the first live source snapshot
  // (Ajio ~0.2s, Myntra ~0.9s), otherwise an honest pendingRefresh marker at ~0.9s that the
  // page keeps polling with its loader up.
  // Owner 27 Oct ("result fast aane hi chaiye"): 550ms search budget, 600ms hard cap.
  // Warm catalogue answers land in 20-250ms; a cold product gets a truthful partial plus
  // pendingRefresh, and the page's poll (600ms later) brings the rest while the loader
  // is still on screen — never an empty shell. Measured event-loop contention was pushing
  // a 750ms cap out to ~865ms, so the ceiling is set with that headroom.
  // MODEL SERIES (owner 16 Nov: typing "reno 16" must show the whole Oppo Reno 16 range, not one row).
  // Started here so it runs WHILE the sellers are being searched: the page pays no extra latency for it, and a
  // series that misses the cap is simply absent rather than blocking the answer.
  const seriesPromise: Promise<any> = (async () => {
    if (!lensQuery) return null;
    try {
      const { buildSeries } = await import('./productSeries');
      return await Promise.race([
        buildSeries(lensQuery, { limit: 800 }),
        new Promise((res) => setTimeout(() => res(null), 900)),
      ]);
    } catch { return null; }
  })();
  seriesPromise.catch(() => {});
  const series = await seriesPromise.catch(() => null);
  const FIRST_PAINT_MS = 550;
  const pollPass = req.body?.paint2 === true;
  const cold = { coldDeadlineMs: pollPass ? 2_400 : FIRST_PAINT_MS } as Partial<SearchInput>;
  // OWNER 27 Oct: "10min grocery vertical ke v product ka result aana chaiye compare ho kr
  // jaise ecommerce ka aa raha hai". A product page now compares BOTH retail and quick
  // commerce: ecommerce (Amazon/Flipkart/Myntra/Ajio/Tata CLiQ) plus grocery (Blinkit,
  // Zepto, Instamart, BigBasket/BB Now, Flipkart Minutes). Same seller collapse + same-product
  // matching, so a milk/bread/maggi query lists 10-minute prices next to retail ones.
  // Grocery sources need a delivery location; the product page body carries none, so it
  // falls back to the same default the warm/cron jobs use (Indore 452001) instead of
  // returning an empty quick-commerce column.
  const pid = req.body?.pincode || '452001';
  const cid = req.body?.city || 'Indore';
  // TWO-PHASE PAINT (owner 27 Oct, both requirements at once: grocery comparison AND <1s):
  // phase 1 awaits only retail, so the first paint is the fast catalogue/live snapshot; the
  // quick-commerce pipeline is started in the background (not awaited) so its rows are ready
  // by the page's next poll. Poll passes (paint2) then await BOTH and show them side by side.
  // Running both awaited initially starved the event loop and pushed retail searches to 1.8s.
  const paint2 = req.body?.paint2 === true;
  const groceryInput = { query: lensQuery, vertical: 'grocery', city: cid, pincode: pid, ...cold } as SearchInput;
  // Staggered so the two pipelines never fight for the event loop during the first paint
  // (that contention was what pushed 750ms budgets out to ~980ms).
  const groceryWarm = new Promise<any>((resolve) => {
    setTimeout(() => { resolve(runSearchFast(groceryInput, FIRST_PAINT_MS)); }, 120);
  });
  groceryWarm.catch(() => {});
  const searches: Array<Promise<any>> = [
    // Retail search stays location-free (its catalogue rows are keyed without a pincode —
    // passing one silently emptied it), while quick-commerce NEEDS the delivery location.
    runSearchFast({ query: lensQuery, vertical: 'ecommerce', city: req.body?.city, pincode: req.body?.pincode, ...cold } as SearchInput, FIRST_PAINT_MS),
  ];
  if (paint2) searches.push(groceryWarm);
  // The broad fallback query is deliberately NOT fired on the first paint: four parallel
  // pipelines starved the event loop and pushed answers past the 1s promise (measured
  // 1.7s). It runs on the polling pass instead, when rows are still missing.
  if (broadQuery && req.body?.deepFallback === true) {
    searches.push(runSearchFast({ query: broadQuery, vertical: 'ecommerce', city: cid, pincode: pid, ...cold } as SearchInput, FIRST_PAINT_MS));
  }
  // HARD 1-SECOND CAP (owner 27 Oct): whatever the sources do, this handler answers inside
  // a second. Slow sellers keep filling in through the page's pendingRefresh polls.
  // Poll passes get a much longer leash: the loader is already on screen, so waiting for a
  // slow seller is invisible to the user, while a 600ms poll cap meant Amazon/Croma/JioMart
  // (1.5-4s) never made it into the offer list at all.
  const HARD_CAP_MS = paint2 ? 2_600 : 600;
  let cappedOut = false;
  // FIRST USABLE SNAPSHOT wins: each vertical races on its own, so a warm retail answer
  // returns in ~80ms instead of waiting for the slower quick-commerce pipeline. Waiting on
  // Promise.all was why a second request for the same product could sit until the cap and
  // then paint an empty shell while rows were already available.
  // FIRST NON-EMPTY SNAPSHOT wins. Racing every promise individually was wrong: an empty
  // quick-commerce answer could win the race and hide retail rows that were one tick away
  // (that is why a poll could paint 0 offers after the first paint had shown 4). Now the
  // first response that actually CARRIES ROWS is used; all-empty falls through to the cap.
  // SELLER COVERAGE (owner 27 Oct, "ye product bahut saare sites pr hai, sirf Zepto+Flipkart
  // kyun?"): the old race resolved the moment ANY vertical answered, so a fast Zepto/Blinkit
  // reply ended the request while Amazon, Croma, Reliance and JioMart were still in flight —
  // their rows never reached the comparison. Now every search is collected into one basket and
  // the answer is assembled when they all settle OR after a short coalescing window, whichever
  // comes first; a poll (paint2) gets the wider window and therefore the full seller list.
  const COALESCE_MS = paint2 ? 2_200 : 1_000;
  const gathered: any[] = [];
  let allSettled = false;
  const allDone = Promise.all(
    searches.map((p: Promise<any>) => p.then((r: any) => { if (r) gathered.push(r); }).catch(() => {})),
  ).then(() => { allSettled = true; });
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    allDone.then(finish);
    setTimeout(() => { if (!allSettled) cappedOut = true; finish(); }, COALESCE_MS);
    setTimeout(() => { cappedOut = true; finish(); }, HARD_CAP_MS);
  });
  const responses = gathered;
  const seenIds = new Set<string>();
  const priceOf = (o: any) => Number(o.prices?.effectivePrice ?? o.prices?.mandatoryTotal ?? 0) || 0;
  let all = responses.flatMap((r: any) => r.results || [])
    .filter((o: any) => !seenIds.has(String(o.id)) && seenIds.add(String(o.id)))
    .map((o: any) => ({ o, price: priceOf(o) }))
    .filter((x) => x.price > 0);
  // SELLER COVERAGE from our own catalogue (owner 27 Oct, "sirf Zepto+Flipkart kyun?"):
  // heavy retail sources (Amazon's cookie handshake, Tata CLiQ, JioMart) need 5-20s, far past
  // a 2-3s page. Their earlier acquisitions are already persisted in MySQL with real prices,
  // so a recent catalogue row for THIS exact product joins the comparison instead of the page
  // pretending that seller does not exist. Every row still has to pass the same identity rules
  // (no accessory can sneak in this way either). OWNER 28 Oct ("itne saare website hai ...
  // pr results ek website ka dikhta hai, kabhi 4-5 ka v dikhta hai"): the freshness cap was
  // 6h, so a product whose Amazon/Croma/Reliance rows were last verified 7h ago showed ONE
  // shop - the only one the fast live source managed to answer - until the deep refresh
  // landed ~18s later, long after the page had stopped polling. The same 72h window the
  // search floor already uses for non-travel verticals keeps every shop visible on the first
  // paint; each row keeps its own fetched_at, so the page's "last verified" honesty is intact.
  {
    // OWNER 29 OCT ("iphone 16 daala to sirf Flipkart ka results"): the join below used to read
    // the VERTICAL's newest 80 rows with no query dimension, so only whichever seller had been
    // saved most recently reached the comparison and every other shop looked absent. The lookup
    // is now about THIS product (see catalogue/productCatalogue.ts); isSameProduct still decides
    // what may enter the list.
    const { findProductCatalogueRows } = await import('../catalogue/productCatalogue');
    const haveKey = new Set(all.map((x: any) => `${String(x.o.seller || '').toLowerCase()}|${String(x.o.title || '').toLowerCase()}`));
    const now = Date.now();
    for (const v of ['ecommerce', 'grocery']) {
      const rows = await findProductCatalogueRows(v, { query: lensQuery, pincode: req.body?.pincode, city: req.body?.city, limit: 80 }).catch(() => []);
      for (const r of rows) {
        const price = Number(r.effective_price ?? r.mandatory_total ?? 0) || 0;
        const title = String(r.title || '');
        const seller = String(r.seller || r.vendor || '');
        if (price <= 0 || !title) continue;
        const rowAgeSec = (now - new Date(r.fetched_at).getTime()) / 1000;
        if (rowAgeSec > 72 * 3600) continue;
        const k = `${seller.toLowerCase()}|${title.toLowerCase()}`;
        if (haveKey.has(k)) continue;
        haveKey.add(k);
        all.push({
          o: {
            id: `catalogue-${r.id}`, title, seller,
            sellerUrl: r.seller_url || '',
            prices: { effectivePrice: price, mandatoryTotal: price, listPrice: 0 },
            // Age travels with the row so the card can say how old a catalogue quote is.
            attributes: { price_age_hours: String(Math.round(rowAgeSec / 360) / 10) },
            availability: r.availability || 'unknown',
            canonicalEntityId: r.canonical_entity_id ?? null,
          },
          price,
        });
      }
    }
  }
  const matchMode: 'strict' | 'typed' = textQuery ? 'typed' : 'strict';
  const sameMatched = all.filter((x) => isSameProduct(lensQuery, String(x.o.title || ''), matchMode)).sort((a, b) => a.price - b.price);
  // Owner 27 Oct ("Rs.831 me iPhone 18 Pro, phir 99% costlier"): one seller's impossible price
  // (mis-parsed tile, or a phone-titled accessory) must not become the "cheapest" of a
  // Rs.50,000+ product. Rows far below the band every other shop agrees on are withheld.
  const plausible = dropImplausiblePrices(sameMatched);
  const same = plausible.kept;
  if (plausible.dropped.length) {
    log.info('ProductPage', 'Withheld implausible prices', {
      query: lensQuery, dropped: plausible.dropped.slice(0, 3).map((x: any) => `${x.o?.seller}:${x.price}`), kept: same.length,
    });
  }
  // Product-level photos for this exact product. An offer row (especially a catalogue
  // replay row) often carries no photo of its own, which left the compared-sellers
  // circles BLANK on the Product Page (owner 29 Oct). Same product, so the product photo
  // is the honest thumbnail; the seller's own logo is sent alongside it.
  const productImageUrls = [product?.image, ...(Array.isArray(product?.images) ? product.images : [])]
    .filter((u: any) => typeof u === 'string' && u.startsWith('https://'));
  // The merchant page of each row, kept OUT of the response (the client gets the masked `goUrl` only). The photo
  // fallback below needs the real page to read its `og:image`.
  const sellerUrlById = new Map<string, string>();
  const toRow = ({ o, price }: any) => {
    const attrs = o.attributes || {};
    if (o?.id && o?.sellerUrl) sellerUrlById.set(String(o.id), String(o.sellerUrl));
    // OWNER 7 Nov ("product page pr logo and image ni aa raha related products section mai"):
    // MEASURED on production - every related row came back with image: null while the same rows in
    // `offers` had photos, because this only read attrs.image_url. Each parser spells the product
    // photo differently (Shopsy: attributes.image, others: attributes.image_urls / thumbnail /
    // o.imageUrl), so every honest spelling is read here. A row with no real photo still sends null -
    // the app then paints the seller's logo instead of an empty grey box.
    // OWNER 23 Nov ("related products mai jiska link copy kiya hoon ussi ka image sb mai aa raha hai"): this list
    // used to append the SEARCHED product's gallery (`productImageUrls`) to every related row, so any row without a
    // photo of its own showed the parent's picture — twelve titles, one repeated image. Only the row's own photos
    // are read now; a photo-less row falls back to the SELLER's real logo in both clients, never to the parent.
    const imgs = rowPhotos(o);
    const sellerName = String(o.seller || o.vendor || '');
    const logoKey = merchantKeyOf(sellerName);
    return {
      id: o.id, title: o.title, seller: sellerName, price,
      // Seller brand logo: /api/logos/<key> always answers a real image now (admin upload
      // or the brand's own favicon), so the app can paint the seller mark instead of a
      // grey placeholder. Web resolves the same key via FAV().
      sellerLogoKey: logoKey,
      sellerLogo: absoluteLogo(logoKey),
      sellerLogoUrl: absoluteLogo(logoKey),
      listPrice: Number(o.prices?.listPrice ?? 0) || 0,
      image: imgs[0] || null, images: imgs.slice(0, 8),
      availability: o.availability || 'unknown',
      rating: Number(attrs.rating) || null, reviews: Number(attrs.rating_count ?? attrs.review_count) || null,
      canonicalEntityId: o.canonicalEntityId ?? null,
      goUrl: o.sellerUrl ? createMaskingPointer(o.sellerUrl, { offerId: String(o.id || '') }) : '',
    };
  };
  // One row per SELLER (their cheapest listing of this product). Colour/variant duplicates from the
  // same seller collapse into `variantCount` so the list shows Amazon / Reliance / Flipkart / Myntra side by side.
  const sellerKey = (o: any) => String(o.seller || o.vendor || '').toLowerCase().trim();
  const bySeller = new Map<string, { row: any; count: number }>();
  for (const x of same) {
    const k = sellerKey(x.o) || String(x.o.id);
    const hit = bySeller.get(k);
    if (!hit) bySeller.set(k, { row: x, count: 1 });
    else hit.count += 1; // `same` is price-ascending, so the first row per seller is its cheapest
  }
  let offers: any[] = [...bySeller.values()]
    .sort((a, b) => a.row.price - b.row.price)
    .slice(0, 30)
    .map(({ row, count }) => ({ ...toRow(row), variantCount: count }));
  // Seed rows from the clicked card: sellers the fresh search did not return this
  // attempt. Their urls are already masking pointers (built when the card's quotes
  // were acquired), so they redirect through /api/out exactly like search rows.
  const offerSellers = new Set(offers.map((o: any) => String(o.seller).toLowerCase().trim()));
  for (const sd of seed) {
    const k = sd.seller.toLowerCase().trim();
    if (offerSellers.has(k)) continue;
    offers.push({
      id: `seed-${k}`, title: sd.title, seller: sd.seller, price: sd.price,
      listPrice: sd.listPrice || 0, image: sd.image, images: sd.image ? [sd.image] : [],
      sellerLogoKey: merchantKeyOf(sd.seller), sellerLogo: absoluteLogo(merchantKeyOf(sd.seller)), sellerLogoUrl: absoluteLogo(merchantKeyOf(sd.seller)),
      availability: 'unknown', rating: null, reviews: null, canonicalEntityId: null,
      goUrl: sd.url, variantCount: 0,
    });
  }
  offers.sort((a: any, b: any) => a.price - b.price);
  // Same plausibility net after seed rows join: a clicked card's stale price can be as wrong
  // as a live one, and it must not resurrect the impossible "cheapest" either.
  const plausibleOffers = dropImplausiblePrices(offers);
  if (plausibleOffers.dropped.length) offers = plausibleOffers.kept as typeof offers;
  // LAST-GOOD MEMORY (owner 27 Oct, "results fast aane hi chaiye"): upstream sources answer
  // intermittently, and one empty attempt must not blank a page that had real prices a second
  // ago — that flicker is what made a poll paint 0 offers after the first paint showed 4.
  // Keep the last non-empty payload per query and serve it for up to 30 minutes, flagged as
  // cached so the UI can be honest about freshness.
  const staleKey = `${lensQuery}|${pid}`;
  let staleSeconds = 0;
  if (offers.length > 0) {
    lastGoodOffers.set(staleKey, { at: Date.now(), offers, product, images: [] as string[] });
  } else {
    const remembered = lastGoodOffers.get(staleKey);
    if (remembered && Date.now() - remembered.at < 30 * 60_000) {
      staleSeconds = Math.round((Date.now() - remembered.at) / 1000);
      if (!product?.pagePrice && remembered.product?.pagePrice) product = { ...product, ...remembered.product };
      offers.push(...remembered.offers);
    }
  }
  // CATALOGUE FLOOR (owner 27 Oct, "iphone search: bahut der baad unavailable"): when the
  // live sources have not answered yet, this product's OWN catalogue rows are still real,
  // previously-verified prices. Serving those (clearly marked as last verified) beats an
  // empty "Price unavailable" page, and the poll keeps running so they upgrade in place.
  let floorOnly = false;
  if (!offers.length) {
    // OWNER 29 OCT ("iphone 16 daala to sirf Flipkart ka results"): the join below used to read
    // the VERTICAL's newest 80 rows with no query dimension, so only whichever seller had been
    // saved most recently reached the comparison and every other shop looked absent. The lookup
    // is now about THIS product (see catalogue/productCatalogue.ts); isSameProduct still decides
    // what may enter the list.
    const { findProductCatalogueRows } = await import('../catalogue/productCatalogue');
    const floor: any[] = [];
    const floorSellers = new Set<string>();
    for (const v of ['ecommerce', 'grocery']) {
      const rows = await findProductCatalogueRows(v, { query: lensQuery, pincode: req.body?.pincode, city: req.body?.city, limit: 80 }).catch(() => []);
      for (const r of rows) {
        const title = String(r.title || '');
        const price = Number(r.effective_price ?? r.mandatory_total ?? 0) || 0;
        if (!title || price <= 0) continue;
        // SAME identity rules as live rows: a catalogue accessory can never stand in for the phone.
        if (!isSameProduct(lensQuery, title, matchMode)) continue;
        const seller = String(r.seller || r.vendor || '').trim();
        const k = seller.toLowerCase();
        if (k && floorSellers.has(k)) continue;
        if (k) floorSellers.add(k);
        floor.push(toRow({
          o: {
            id: `catalogue-${r.id}`, title, seller,
            sellerUrl: r.seller_url ? createMaskingPointer(String(r.seller_url), { offerId: String(r.id) }) : '',
            prices: { effectivePrice: price, mandatoryTotal: price, listPrice: 0 },
            attributes: {}, availability: r.availability || 'unknown',
            canonicalEntityId: r.canonical_entity_id ?? null,
          },
          price,
        }));
      }
      if (floor.length >= 6) break;
    }
    if (floor.length) {
      floor.sort((a: any, b: any) => a.price - b.price);
      offers.push(...floor.slice(0, 12));
      floorOnly = true;
    }
  }
  // Owner 27 Oct: never leave the page empty when the sources DO carry this
  // product family. If no listing is the exact product, promote the closest
  // real variants (same brand + model number) so the user sees live prices.
  // OWNER 7 Nov ("comparison website atleast 4 tho aane hi chaiye"): when the answer carried only
  // 1-3 sellers for this product, the comparison section dead-ended. Same-identity rows from the
  // same live answer (same brand + model, a different seller) top it up to 4 - never a different
  // product, never an unpriced row, never a repeat seller.
  if (offers.length > 0 && offers.length < 4) {
    const haveSellers = new Set(offers.map((r: any) => String(r.seller || '').toLowerCase()));
    const haveTitles = new Set(offers.map((r: any) => String(r.title || '').toLowerCase()));
    for (const x of all) {
      if (offers.length >= 4) break;
      const row: any = toRow(x);
      const sel = String(row.seller || '').toLowerCase();
      const t = String(row.title || '').toLowerCase();
      if (!row.title || !(row.price > 0) || haveSellers.has(sel) || haveTitles.has(t)) continue;
      if (!sharesIdentity(lensQuery, String(x.o.title || ''))) continue;
      offers.push({ ...row, variantCount: 0 });
      haveSellers.add(sel);
      haveTitles.add(t);
    }
  }
  let closestOnly = false;
  if (!offers.length) {
    const alt = all
      .filter((x) => sharesIdentity(lensQuery, String(x.o.title || '')))
      .map((x) => ({ ...toRow(x), variantCount: 0 }))
      .slice(0, 6);
    if (alt.length) {
      offers.push(...alt);
      closestOnly = true;
    }
  }
  const cheapest = offers[0] || null;

  // Related: other priced ecommerce results that are NOT this product (de-duplicated by title).
  const seen = new Set<string>(offers.map((r) => r.title.toLowerCase()));
  // OWNER 7 Nov ("related products sirf kuch hi dikhta hai, neeche tak scroll krne pr products
  // aata rahe"), then "INCREASE UPTO 12 ROW": the strip was capped at 10 items, which the app
  // rendered as ONE horizontal row. Every priced, de-duplicated ecommerce row that is not this
  // product is returned now (up to 36 = 12 rows of 3 in the app's grid), so scrolling keeps
  // revealing real products. Real prices only - nothing is invented.
  // OWNER 8 Nov ("only 12 images are coming, rest of the images are not coming in related products,
  // it is compulsory to have images there"). MEASURED: the borrow pass below was capped at
  // `.slice(0, 12)`, so on a 36-row grid every row after the 12th was left without a photo. Two
  // changes fix that for good:
  //   1. EVERY priced, de-duplicated candidate is a candidate for a photo (pool widened to 60 so a
  //      row that still has no photo can be dropped without shrinking the visible grid).
  //   2. The final grid carries ONLY rows that ended up with a real photo - an image-less card never
  //      ships (owner: images are compulsory), and the grid still fills its 12 rows of 3 because the
  //      pool is wider than 36.
  const relatedPool = all
    .filter((x) => !isSameProduct(lensQuery, String(x.o.title || ''), matchMode))
    .map(toRow)
    .filter((r) => r.title && !seen.has(r.title.toLowerCase()) && seen.add(r.title.toLowerCase()))
    // Wider than the 36 cards we show, because a row whose photo cannot be found anywhere is dropped rather than
    // painted with a logo (owner 23 Nov). The grid still fills its 12 rows of 3 from what is left.
    .slice(0, 90);

  // A related row whose own parser carried no photo borrows the photo of the SAME product title
  // already stored in the catalogue (identical name, real https URL - nothing is invented). Resolved
  // URLs are memoised for 10 minutes so repeat page views cost no queries. Concurrency 8 + a 3s
  // deadline keeps the product page fast while covering every row.
  const photoMemo: Map<string, { url: string | null; at: number }> =
    ((globalThis as any).__t1sPhotoMemo ??= new Map());
  const memoGet = (key: string): string | null | undefined => {
    const hit = photoMemo.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at > 10 * 60_000) { photoMemo.delete(key); return undefined; }
    return hit.url;
  };
  const missingPhoto = relatedPool.filter((r) => !r.image);
  for (const row of missingPhoto) {
    const cached = memoGet(String(row.title || '').toLowerCase());
    if (cached) {
      row.image = cached;
      row.images = [cached, ...(Array.isArray(row.images) ? row.images : [])].slice(0, 8);
    }
  }
  const needPhoto = missingPhoto.filter((r) => !r.image);
  if (needPhoto.length) {
    const photoDeadline = Date.now() + 3000;
    const queue = [...needPhoto];
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (queue.length && Date.now() < photoDeadline) {
        const row: any = queue.shift();
        if (!row) break;
        try {
          const url = await resolveCatalogueImage(String(row.title || ''), 'ecommerce');
          const clean = url && url.startsWith('https://') ? url : null;
          photoMemo.set(String(row.title || '').toLowerCase(), { url: clean, at: Date.now() });
          if (photoMemo.size > 800) photoMemo.delete(photoMemo.keys().next().value as string);
          if (clean) {
            row.image = clean;
            row.images = [clean, ...(Array.isArray(row.images) ? row.images : [])].slice(0, 8);
          }
        } catch { /* no photo available: the row is dropped below */ }
      }
    }));
    log.info('ProductPage', 'Borrowed catalogue photos for related rows', {
      pool: relatedPool.length, needed: needPhoto.length,
      filled: relatedPool.filter((r) => r.image).length,
    });
  }
  // OWNER 23 Nov ("ab logo dikh raha hai muje bhai real photo chaiye ... kitni baar bolu"): a logo is not a product
  // photo, so a row still without a real photo now goes to the product's OWN page and reads the merchant's `og:image`
  // — the picture that merchant publishes for that exact product. Only a row that has no real photo anywhere is
  // dropped; the grid then fills from the wider pool instead of showing logo cards.
  const stillBare = relatedPool.filter((r) => !r.image && sellerUrlById.get(String(r.id)));
  if (stillBare.length) {
    const ogDeadline = Date.now() + 3500;
    const q2: any[] = [...stillBare];
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (q2.length && Date.now() < ogDeadline) {
        const row: any = q2.shift();
        if (!row) break;
        try {
          const url = await ogImageFromUrl(String(sellerUrlById.get(String(row.id)) || ''));
          if (url && url.startsWith('https://')) {
            row.image = url;
            row.images = [url, ...(Array.isArray(row.images) ? row.images : [])].slice(0, 8);
          }
        } catch { /* no photo on the merchant page: the row is dropped below */ }
      }
    }));
    log.info('ProductPage', 'Read product photos from the merchant pages', {
      attempted: stillBare.length, filled: relatedPool.filter((r) => r.image).length,
    });
  }
  // Every card carries a REAL photo of its own product. No logos, no parent picture: a row with no photo anywhere is
  // dropped and the next priced row from the pool takes its place, so the grid still fills its rows.
  const related = relatedPool.filter((r) => Boolean(r.image)).slice(0, 36);

  // Real history: first same-product offer that carries a canonical entity id with recorded points.
  let history: Array<{ price: number; capturedAt: string }> = [];
  let historyEntity: number | null = null;
  // The chart is optional, the 1-second answer is not: the history lookup is capped at 220ms
  // so a cold catalogue read can never push the response past the owner's deadline.
  const historyLookup = (async () => {
    const { priceHistoryForEntity } = await import('../catalogue/catalogueService');
    for (const r of offers) {
      const eid = Number(r.canonicalEntityId);
      if (!eid) continue;
      const rows = await priceHistoryForEntity(eid, 120);
      const pts = rows.map((x: any) => ({ price: Number(x.effective_price), capturedAt: x.captured_at })).filter((p: any) => p.price > 0);
      if (pts.length) return { history: pts.reverse(), historyEntity: eid };
    }
    return { history, historyEntity };
  })();
  try {
    const got = await Promise.race([
      historyLookup,
      new Promise<{ history: typeof history; historyEntity: number | null }>((resolve) => setTimeout(() => resolve({ history: [], historyEntity: null }), 220)),
    ]);
    history = got.history; historyEntity = got.historyEntity;
  } catch { /* history is optional; absence is reported honestly */ }

  // COLD PRODUCT (owner 27 Oct, "result fast aane hi chaiye"): when the budget expired
  // before sources answered, keep working in the background so the page's next poll reads
  // warm rows instead of another empty shell. One deep run per query per minute.
  // Concurrency is bounded to TWO background runs and never on a poll: unbounded 9s
  // refreshes starved the event loop and made the very next request miss its 600ms cap.
  // OWNER 28 Oct ("itne saare website hai ... pr results ek website ka dikhta hai,
  // kabhi 4-5 ka bhi dikhta hai"): a COLD product used to stop at one seller. The
  // fast marketplace (Flipkart) answered inside the 600ms first paint, Amazon/Croma/
  // Reliance/JioMart (1.5-4s) did not, cappedOut stayed false because the fast source
  // had "settled" - so no background refresh was started and no pendingRefresh was
  // reported. The page then polled nothing and the compare list stayed at one shop
  // forever, while a warm product showed five. Thin coverage now counts as pending:
  // the deep refresh runs and the client keeps polling until the other sellers land.
  const sellerCoverage = new Set(offers.map((o: any) => String(o.seller || '').toLowerCase()).filter(Boolean)).size;
  const thinCoverage = offers.length > 0 && sellerCoverage < 3;
  if (!paint2 && (offers.length === 0 || cappedOut || thinCoverage) && deepRefreshInFlight.size < 2) {
    const key = `${lensQuery}|${pid || ''}`;
    if (!deepRefreshInFlight.has(key) && Date.now() - (deepRefreshLast.get(key) || 0) > 60_000) {
      deepRefreshInFlight.add(key);
      deepRefreshLast.set(key, Date.now());
      void runSearch({ query: lensQuery, vertical: 'ecommerce', city: req.body?.city, pincode: req.body?.pincode, coldDeadlineMs: 25_000 } as SearchInput)
        .catch(() => {})
        .then(() => runSearch({ ...groceryInput, coldDeadlineMs: 12_000 }).catch(() => {}))
        .finally(() => deepRefreshInFlight.delete(key));
    }
  }

  const currentPrice = cheapest?.price ?? product.pagePrice ?? 0;
  const deal = analyseDeal(currentPrice, history, cheapest?.price ?? null);
  const pageVsCheapest = product.pagePrice && cheapest
    ? { pagePrice: product.pagePrice, cheapest: cheapest.price, saving: Math.max(0, product.pagePrice - cheapest.price) } : null;
  const images = Array.from(new Set([product.image, cheapest?.image, ...(cheapest?.images || []), ...offers.map((o) => o.image)].filter((u: any) => typeof u === 'string' && u.startsWith('https://')))).slice(0, 8);
  // OWNER 27 Oct: "image ni aa raha". A live price with no photo looked broken. When none of
  // THIS product's rows carried a picture, borrow the photo of the same product family from
  // our own catalogue (same brand + distinctive tokens, any seller) before giving up.
  if (images.length === 0 && offers.length > 0) {
    // The product page mixes grocery and retail rows, so try the requested vertical first
    // and then the other side of that pair — the photo may sit in either catalogue.
    const askVertical = String(req.body?.vertical || '').toLowerCase();
    const verticalOrder = Array.from(new Set([
      askVertical, 'grocery', 'ecommerce',
    ].filter((v) => v === 'grocery' || v === 'ecommerce')));
    let borrowed: string | null = null;
    for (const v of verticalOrder) {
      borrowed = await resolveCatalogueImage(String(lensQuery || textQuery), v).catch(() => null);
      if (borrowed) break;
    }
    if (borrowed) images.push(borrowed);
  }
  // Last resort so the tile is never an empty grey box: the seller's own logo.
  const imageFallbackSeller = offers.length ? String((offers[0] as any).seller || '') : '';

  res.json({
    success: true, found: true, product, searchedAs: lensQuery, images, imageFallbackSeller,
    // Honest spelling report: the user sees what was searched, and why it worked.
    originalQuery: spellingFix?.corrected ? spellingFix.original : textQuery,
    spellingCorrected: Boolean(spellingFix?.corrected),
    spellingFixes: spellingFix?.fixes || [],
    staleSeconds,
    cheapest, offers, related, series, history, historyEntity, deal, pageVsCheapest,
    servedFrom: responses[0]?.state?.servedFrom,
    // Honest signal for clients: a refresh is still running, so a re-poll can return rows.
    // A capped-out answer IS pending by definition: the page must keep polling, otherwise it
    // would stop on an empty shell and never pick up the rows that land a moment later.
    pendingRefresh: cappedOut || floorOnly || thinCoverage || responses.some((r: any) => r.state?.pendingRefresh === true),
    closestOnly,
    message: offers.length
      ? (floorOnly
        ? 'Live shops are still answering. Showing our last verified prices for this product.'
        : (closestOnly ? 'No exact match right now. Showing the closest live variants of this product.' : undefined))
      : 'No verified listing of this product was found on our sources right now.',
  });
});

// ============ Price alerts (signed-in users; e-mail when a verified price hits the target) ============
apiRouter.get('/alerts', authMiddleware, requireAuth, async (req, res) => {
  const user = (req as any).user;
  res.json({ success: true, alerts: await listAlerts(Number(user.id)) });
});
apiRouter.post('/alerts', authMiddleware, requireAuth, async (req, res) => {
  const user = (req as any).user;
  const b = req.body || {};
  const r = await createAlert({
    userId: Number(user.id), email: String(user.email || b.email || ''),
    productTitle: String(b.productTitle || ''), searchQuery: String(b.searchQuery || ''),
    sourceUrl: b.sourceUrl ? String(b.sourceUrl) : null, image: b.image ? String(b.image) : null,
    targetPrice: Number(b.targetPrice), priceAtSet: b.priceAtSet ? Number(b.priceAtSet) : null,
  });
  if (!r.ok) return res.status(400).json({ success: false, error: r.error });
  res.json({ success: true, id: r.id });
});
apiRouter.delete('/alerts/:id', authMiddleware, requireAuth, async (req, res) => {
  const user = (req as any).user;
  const ok = await deleteAlert(Number(user.id), Number(req.params.id));
  res.status(ok ? 200 : 404).json({ success: ok });
});

// ============ Spend Lens: which website did you spend how much on ============
// Only user-confirmed purchases (typed in or confirmed from a redirect prefill).
// Clicks are NEVER counted as spend — that would be fabricated data.
apiRouter.get('/spend', authMiddleware, requireAuth, async (req, res) => {
  const user = (req as any).user;
  res.json({ success: true, ...(await spendSummary(Number(user.id))) });
});

apiRouter.post('/spend', authMiddleware, requireAuth, async (req, res) => {
  const user = (req as any).user;
  const b = req.body || {};
  const r = await addSpendEntry({
    userId: Number(user.id),
    merchant: String(b.merchant || ''),
    amount: Number(b.amount),
    itemTitle: b.itemTitle ? String(b.itemTitle) : null,
    vertical: b.vertical ? String(b.vertical) : null,
    entryDate: String(b.entryDate || ''),
    source: b.source === 'redirect' ? 'redirect' : 'manual',
  });
  if (!r.ok) return res.status(400).json({ success: false, error: r.error });
  res.json({ success: true, id: r.id, ...(await spendSummary(Number(user.id))) });
});

apiRouter.delete('/spend/:id', authMiddleware, requireAuth, async (req, res) => {
  const user = (req as any).user;
  const ok = await deleteSpendEntry(Number(user.id), Number(req.params.id));
  if (!ok) return res.status(404).json({ success: false });
  res.json({ success: true, ...(await spendSummary(Number(user.id))) });
});

// ============ Notifications hub (auto price drops + admin broadcasts) ============
// Anonymous visitors see admin broadcasts; signed-in users additionally get their
// own auto price-drop notifications with per-user read state.
apiRouter.get('/notifications', authMiddleware, async (req, res) => {
  // OWNER 9 Nov (429 storm on this rail): a badge poll must never cost a burst and must never answer a
  // red error. 15s micro-cache per user, single-flight, and the last good copy instead of a 500.
  const user = (req as any).user;
  const key = user ? `notifications:user:${Number(user.id)}` : 'notifications:anon';
  try {
    // OWNER 23 Nov ("bell notification ... usme kuch v notification ni aata"): fill the bell before reading it, so a
    // new feature note or the day's real deal is actually there. Best-effort and cached: a feed that cannot be
    // written leaves the drawer showing what already exists.
    try {
      const { ensureFeed } = await import('../notifications/feed');
      await ensureFeed();
    } catch { /* the bell still answers with whatever is stored */ }
    const body = await cachedRead(key, 15_000, async () => {
      if (user) {
        const { items, unread } = await userNotifications(Number(user.id));
        return { success: true, signedIn: true, items, unread };
      }
      const items = await broadcastNotifications();
      // Anonymous visitors cannot persist read state, so the badge counts what is in the drawer — otherwise the bell
      // looks dead even when it has news.
      return { success: true, signedIn: false, items, unread: items.length };
    }, { maxStaleMs: 24 * 60 * 60_000 });
    res.setHeader('Cache-Control', 'private, max-age=15');
    res.json(body);
  } catch (e: any) {
    // Cold failure: an empty rail, 200. The badge shows nothing rather than the client logging a 5xx.
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, signedIn: !!user, items: [], unread: 0, degraded: true });
  }
});

// ---- Device push (29 Oct, owner request: real push with image) ----------------
// The VAPID public key the browser needs for pushManager.subscribe(). Public by
// design (it is a public key), stable across restarts because it is generated once.
apiRouter.get('/push/key', async (_req, res) => {
  try {
    const publicKey = await pushPublicKey();
    res.json({ success: true, publicKey });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Push is not available' });
  }
});

// Store a browser/PWA subscription. Signed-in users also get their own price-drop
// pushes; anonymous visitors still receive admin broadcasts on that device.
apiRouter.post('/push/subscribe', authMiddleware, async (req, res) => {
  try {
    const user = (req as any).user;
    const r = await saveWebSubscription({
      userId: user?.id ?? null,
      subscription: req.body?.subscription || req.body || {},
      ua: req.headers['user-agent'] || null,
    });
    if (!r.ok) return res.status(400).json({ success: false, error: r.error });
    res.json({ success: true, id: r.id ?? null });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not save the subscription' });
  }
});

// Android app: register the Firebase device token (used once FCM credentials exist).
/**
 * Alexa custom-skill webhook (owner 29 Oct: reach/search growth via voice, WITHOUT touching the
 * site or app design). Amazon POSTs here; the reply is speech + a card that links to the site.
 * Public by necessity (Amazon signs, it does not log in); the skill id pins it to our skill as
 * soon as ALEXA_SKILL_ID is set in the environment.
 */
apiRouter.post('/alexa', async (req, res) => {
  try {
    const envelope = (req.body || {}) as AlexaRequestEnvelope;
    const reply = await handleAlexaRequest(envelope, {
      // Voice reads the same answer the web feed reads (last-chance pass, last-verified rows,
      // relevance ranking included) so a listener never hears "no price" while the site shows one.
      search: (input) => liveSearchForVoice(input, 6_200),
      // Second pass on the leftover budget: a cold source often answers on the retry.
      searchMore: (input, deadlineMs) => liveSearchForVoice(input, deadlineMs),
      skillId: process.env.ALEXA_SKILL_ID || undefined,
      log: (level, message) => (level === 'warn' ? log.warn('Alexa', message) : log.info('Alexa', message)),
    });
    res.status(200).json(reply);
  } catch (e: any) {
    // Alexa must always get a well-formed reply, or the user hears the device error chime.
    log.warn('Alexa', `handler error (${String(e?.message || e).slice(0, 160)})`);
    res.status(200).json({
      version: '1.0',
      response: {
        outputSpeech: { type: 'SSML', ssml: '<speak>Sorry, something went wrong on our side. Please try again in a moment.</speak>' },
        shouldEndSession: true,
      },
    });
  }
});

/** Tiny liveness probe for the skill's endpoint field (no internals, no data). */
apiRouter.get('/alexa', (_req, res) => {
  res.json({ ok: true, skill: 'try1second', voice: true });
});

apiRouter.post('/push/device', authMiddleware, async (req, res) => {
  try {
    const user = (req as any).user;
    const r = await saveFcmToken({
      userId: user?.id ?? null,
      token: String(req.body?.token || ''),
      ua: req.headers['user-agent'] || null,
    });
    if (!r.ok) return res.status(400).json({ success: false, error: r.error });
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not save the device token' });
  }
});

apiRouter.post('/push/unsubscribe', authMiddleware, async (req, res) => {
  try {
    const removed = await removeSubscription(String(req.body?.endpoint || req.body?.token || ''));
    res.json({ success: true, removed });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not unsubscribe' });
  }
});

apiRouter.post('/notifications/read', authMiddleware, requireAuth, async (req, res) => {
  try {
    const user = (req as any).user;
    const id = Number(req.body?.id);
    if (Number.isFinite(id) && id > 0) {
      await markRead(Number(user.id), id);
    } else {
      await markAllRead(Number(user.id));
    }
    const { items, unread } = await userNotifications(Number(user.id));
    res.json({ success: true, items, unread });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not mark read' });
  }
});

// ============ Home AI assistant: question (typed or spoken) -> vertical + query ============
/**
 * Who is this, if anyone? /api/track and /api/out are registered BEFORE the auth middleware (telemetry and
 * exit links must work signed out), so they cannot read req.user. A Bearer token is verified here instead:
 * a claimed body.userId is never trusted, because the referral award now depends on it.
 */
async function optionalUserId(req: any): Promise<number | null> {
  const auth = String(req?.headers?.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  try {
    const u = await userForToken(token);
    return u?.id ? Number(u.id) : null;
  } catch {
    return null;
  }
}

// ============ SHARE LINKS: a card becomes a link that renders a preview ============
// OWNER 19 Nov: "Implement clean share URLs, dynamic Open Graph metadata for social previews ... so shared
// links open directly to the relevant screen/result with minimal drop-off."
//
// The client sends what it is showing (vertical, query, city, title, the price it displayed and the seller).
// The server signs it into /s/<token>: the preview then says "₹X on <seller> · seen <date>" and the CTA opens
// the live search. Nothing about the price is re-used as a quote - the shared number is always labelled with
// the moment it was seen, and the live page is the only place a price is final.
apiRouter.post('/share', async (req, res) => {
  const b: any = req.body || {};
  const token = mintShareToken({
    v: b.vertical, q: b.query, c: b.city, t: b.title, p: b.price, s: b.seller, ts: Date.now(),
  });
  res.json({
    ok: true,
    url: `https://www.try1second.com/s/${token}`,
    path: resultsPath(readShareToken(token) || { ts: Date.now() }),
  });
});

// ============ FUNNEL TELEMETRY: the client's half of the growth chain ============
// OWNER 19 Nov: "Instrument clear funnel events across search, results, card clicks, outbound
// redirects, shares, and repeat sessions." Server-side steps (search, zero_result, outbound_click) are
// recorded where they happen; the browser and the app post the rest here (results_view, card_click,
// share, app_open, alert_create, push_open).
//
// Rules: an allowlisted event name only, no personal data (server/growth/funnel.ts scrubs and refuses),
// a per-session budget so a looping client cannot flood the table, and a 200 with the accepted count
// even when nothing was stored - telemetry must never become a visible failure in the product.
apiRouter.post('/track', async (req, res) => {
  const body: any = req.body || {};
  const list = Array.isArray(body.events) ? body.events : [body];
  const sessionId = String(
    body.sessionId || req.headers['x-t1s-session'] || sessionKeyOf(req) || '',
  ).slice(0, 64);
  if (!withinBudget(`track:${sessionId}`)) return res.status(429).json({ ok: false, error: 'Too many events, slow down' });
  // OWNER 25 Nov (production 503s on /api/track with 83 s and 8,356 s response times): telemetry answered only
  // after a token lookup and a database write, so a slow MySQL held the shopper's socket. The events are accepted
  // here and written afterwards — the client never waits on telemetry, and a failed write is logged, not surfaced.
  res.json({ ok: true, accepted: list.length });
  void (async () => {
    try {
      const userId = await optionalUserId(req);
      await recordEvents(
        list.map((e: any) => ({ ...e, sessionId: e?.sessionId || sessionId })),
        { userId },
      );
      // OWNER 19 Nov: a share is a real user action, so it can be the moment a referral earns its point.
      // Fire-and-forget: the reward must never slow or break telemetry.
      if (userId && list.some((e: any) => String(e?.event) === 'share')) {
        void qualifyReferral(userId, 'share', getStore()).catch(() => null);
      }
    } catch { /* telemetry is best-effort: the response has already been sent */ }
  })();
});

// OWNER 18 Nov: the master system prompt is wired in here. The rule-based interpreter answers first and
// stays authoritative; only a question it could NOT place is handed to the AI assist, whose parameters are
// validated before use (server/lens/assistantAi.ts). No key or no network simply means the rule-based
// answer stands, so this endpoint can never fail because of the model.
apiRouter.post('/assist/intent', async (req, res) => {
  const text = String(req.body?.text || '').slice(0, 300);
  const base = interpretAssistantQuestion(text);
  if (base.understood && base.vertical) return res.json({ success: true, ...base, aiAssisted: false });
  const ai = await aiRouteQuestion(text).catch(() => null);
  if (!ai) return res.json({ success: true, ...base, aiAssisted: false });
  res.json({ success: true, ...mergeAiIntent(base, ai), aiAssisted: true });
});

// ============ Home AI assistant: question -> REAL results in every vertical ============
// OWNER 28 Oct: "ask try1second ai se muje har vertical ka har product ka result
// chahiye". The assistant used to only route the user to a vertical; now it runs
// the SAME acquisition pipeline as the feed for whichever of the 12 verticals the
// question belongs to and answers with the cheapest real row plus comparable rows.
// Not a second pricing path: it calls runSearch/lastChanceRows exactly like
// /api/search, so a price can never disagree between the assistant and the feed.
/**
 * OWNER 3 Nov: the second question in a thread ("aur v website batao sirf blinkit hi kyun bata rahe ho")
 * is answered about the SAME product. This re-reads that product's live rows (no new subject is
 * parsed), waits a little longer than the first answer so more sellers can land, and for a grocery or
 * food product ALSO asks the shopping sites for the same item, because "aur website" means exactly
 * that. Prices come from the same pipeline; nothing is invented, and a site that did not answer is
 * named as still scanning rather than as having no price.
 */
async function answerFollowUp(
  res: any,
  args: {
    subject: import('../lens/assistantThread').AssistantSubject;
    verdict: import('../lens/assistantThread').FollowUpVerdict;
    sessionId: string;
    text: string;
    started: number;
  },
): Promise<void> {
  const { subject, verdict, sessionId, started } = args;
  const vertical = normalizeVerticalId(subject.vertical) as SearchInput['vertical'];
  const base: SearchInput = {
    query: subject.query,
    vertical,
    ...(subject.city ? { city: subject.city } : {}),
    ...(subject.date ? { travelDates: { depart: subject.date, ...(subject.return ? { return: subject.return } : {}) } } : {}),
  };
  const rows: any[] = [];
  const sources = new Set<string>();
  let pending = false;

  const collect = async (inp: SearchInput, budgetMs: number) => {
    try {
      const run = runSearch(inp);
      run.catch(() => undefined);
      const raced = (await Promise.race([
        run,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), budgetMs)),
      ])) as Awaited<ReturnType<typeof runSearch>> | null;
      if (raced) {
        rows.push(...((raced.results || []) as any[]));
        for (const id of raced.state?.sourcesSucceeded || []) sources.add(id);
        pending = pending || Boolean(raced.state?.pendingRefresh);
        return;
      }
      const fallback = await lastChanceRows(inp, 600);
      if (fallback) {
        rows.push(...(((fallback as any).results || []) as any[]));
        for (const id of (fallback as any).sourcesSucceeded || []) sources.add(id);
      }
      pending = pending || rows.length === 0;
    } catch { /* an honest partial answer beats an error */ }
  };

  // A follow-up asks for the sellers that were MISSING from the first answer, so this one waits for
  // the sweep to SETTLE (every worker answered/failed/hit its ceiling) instead of racing 2s again -
  // that is the difference between "sirf blinkit" and the full seller set for the same product.
  // awaitSettledAnswer joins the SAME in-flight pipeline promise (it does not poll the orchestrator,
  // which is what starved /api/search on 3 Nov), so the follow-up waits for the full seller set safely.
  const settled = await awaitSettledAnswer(base, Number(process.env.T1S_FOLLOWUP_SETTLE_MS || 7000)).catch(() => null);
  if (settled) {
    rows.push(...((settled.results || []) as any[]));
    for (const id of settled.state?.sourcesSucceeded || []) sources.add(id);
    pending = Boolean(settled.state?.pendingRefresh);
  } else {
    await collect(base, 3500);
  }

  // MEASURED: the first answer of a product is often the catalogue/partial snapshot with ONE seller
  // while the other apps are still fetching, and the cached snapshot is rewritten when that same
  // background sweep finishes. So when the thread still has fewer than three sellers, give the
  // in-flight refresh a short bounded moment and re-read the SAME search ONCE (two acquisition calls
  // in total, never a poll loop - a tight loop is what starved /api/search on 3 Nov).
  const sellersSoFar = () => new Set(rows.map((r) => String(r.vendor || r.seller || r.provider || '').toLowerCase()).filter(Boolean)).size;
  if (sellersSoFar() < 3) {
    await new Promise((resolve) => setTimeout(resolve, Number(process.env.T1S_FOLLOWUP_WAIT_MS || 2500)));
    try {
      const warmer = await runSearch(base);
      rows.push(...((warmer.results || []) as any[]));
      for (const id of warmer.state?.sourcesSucceeded || []) sources.add(id);
      pending = Boolean(warmer.state?.pendingRefresh);
    } catch { /* the earlier answer stands */ }
  }

  // The core of the owner's complaint: "sirf blinkit hi kyun". A grocery product is also sold on the
  // shopping sites, so when fewer than three grocery apps answered, price the SAME item there too.
  let alsoShopping = false;
  if (verdict.kind === 'more_sellers' && ['grocery', 'food'].includes(String(vertical))) {
    const sellersNow = new Set(rows.map((r) => String(r.vendor || r.seller || '').toLowerCase()).filter(Boolean));
    if (sellersNow.size < 3) {
      alsoShopping = true;
      await collect({ ...base, vertical: 'ecommerce' as SearchInput['vertical'] }, 2500);
    }
  }

  const seen = new Set<string>();
  const unique = rows.filter((o) => {
    const key = `${String(o?.vendor || o?.seller || '').toLowerCase()}|${String(o?.title || '').toLowerCase().replace(/[^a-z0-9]/g, '')}|${Number(o?.prices?.effectivePrice ?? o?.primaryPrice ?? 0)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const exitTravel = {
    date: String(subject.date || ''),
    return: String(subject.return || ''),
    city: String(subject.city || ''),
    route: '',
  };
  const linked = unique.map((o: any) => ({
    ...o,
    sellerUrl: o?.sellerUrl && String(o.sellerUrl).trim() ? o.sellerUrl : assistantExitUrl(o, exitTravel),
  }));
  const shaped = toAssistantRows(linked, 12, { diversify: true });
  const reply = shapeFollowUpAnswer(verdict.kind, subject.query, shaped, {
    pending,
    alsoShopping,
    sellersLastTime: subject.sellers,
  });
  writeSubject(sessionId, subjectFromAnswer(subject.vertical, subject.query, shaped, {
    city: subject.city, date: subject.date, return: subject.return,
  }));
  res.json({
    success: true,
    understood: true,
    assumedVertical: false,
    vertical: subject.vertical,
    engineVertical: String(vertical),
    query: subject.query,
    reply,
    results: shaped,
    count: shaped.length,
    pendingRefresh: pending,
    sourcesSucceeded: [...sources],
    followUp: { kind: verdict.kind, about: subject.query },
    latencyMs: Date.now() - started,
  });
}

apiRouter.post('/assist/answer', async (req, res) => {
  const started = Date.now();
  const text = String(req.body?.text || '').slice(0, 300);
  // OWNER 3 Nov: the assistant must stay on the SAME product across turns. "aur v website batao
  // sirf blinkit hi kyun bata rahe ho" after a Tata Tea answer used to be searched as a new product.
  // The session subject (product + vertical + city + the sellers we just showed) comes from the
  // x-t1s-session header the app already sends on every call, or a body.sessionId from the web.
  const sessionId = String(
    req.headers['x-t1s-session'] || (req.body as any)?.sessionId || '',
  ).slice(0, 80);
  const subject = readSubject(sessionId);

  // OWNER 3 Dec ("iss ai ko gemini jaisa bna do ... hi how are you ... with iska khud ka ek aisa system jiss se ye
  // learn kr ke khud ko devlop krta rahe"): a conversation turn is answered by our own dialogue layer before any
  // search runs - greeting, "kaise ho", identity, capabilities, language, time, arithmetic, and every Try1Second
  // fact. `readConversation` returns 'search' the moment the sentence carries a product, route, price, quantity or
  // date, so small talk can never shadow a real metasearch.
  if (text.trim()) {
    const learned = await learnedAnswers().catch(() => []);
    const turn = readConversation(text, { learned });
    if (turn.kind !== 'search' && turn.kind !== 'unknown') {
      if (turn.kind === 'learned') void countLearnedUse(text).catch(() => undefined);
      return res.json({
        success: true,
        understood: true,
        assumedVertical: false,
        vertical: null,
        query: text,
        reply: turn.reply || '',
        results: [],
        count: 0,
        pendingRefresh: false,
        sourcesSucceeded: [],
        conversation: turn.kind,
        latencyMs: Date.now() - started,
      });
    }
    if (turn.kind === 'unknown') {
      // Logged as a gap for the learning loop; the honest fallback never invents an answer.
      void recordUnknown(text).catch(() => undefined);
      return res.json({
        success: true,
        understood: false,
        assumedVertical: false,
        vertical: null,
        query: text,
        reply: unknownReply(text),
        results: [],
        count: 0,
        pendingRefresh: false,
        sourcesSucceeded: [],
        conversation: 'unknown',
        latencyMs: Date.now() - started,
      });
    }
  }

  const verdict = classifyFollowUp(text, subject);

  if (verdict.follow && subject) {
    return answerFollowUp(res, { subject, verdict, sessionId, text, started });
  }

  // OWNER 20 Nov ("ai ko peechle msg ka idea hi ni hota"): a message that only NARROWS the previous
  // question - "5 kg", "500 ml", "indore me", "sasta wala" - keeps that question. It used to be
  // searched as a brand-new product ("5 kg" -> every shopping site), which read as if the assistant
  // had forgotten what was just being discussed.
  if (subject) {
    const refinement = refineSubjectQuery(text, subject, (t) => findPlaces(t)[0] || null);
    if (refinement.refine) {
      const refined = {
        ...subject,
        query: refinement.query,
        ...(refinement.city ? { city: refinement.city } : {}),
      };
      return answerFollowUp(res, {
        subject: refined,
        verdict: { follow: true, kind: 'repeat', query: refinement.query, vertical: subject.vertical, reason: 'refinement' },
        sessionId,
        text,
        started,
      });
    }
  }

  let { meta, input } = buildAssistantSearch(text, {
    // The thread's city carries into the next question unless the user names a new one, so
    // "aur sasta dikhao" after "dosa in Indore" does not silently lose Indore.
    city: req.body?.city ? String(req.body.city).slice(0, 60) : (subject?.city || undefined),
    pincode: req.body?.pincode ? String(req.body.pincode).slice(0, 10) : undefined,
    locality: req.body?.locality ? String(req.body.locality).slice(0, 120) : undefined,
    lat: Number.isFinite(Number(req.body?.lat)) ? Number(req.body.lat) : undefined,
    lng: Number.isFinite(Number(req.body?.lng)) ? Number(req.body.lng) : undefined,
    travelDates: req.body?.travelDates && typeof req.body.travelDates === 'object' ? {
      depart: String(req.body.travelDates.depart || '').slice(0, 10) || undefined,
      return: String(req.body.travelDates.return || '').slice(0, 10) || undefined,
    } : undefined,
  });

  // OWNER 10 Nov: remember how each question was understood. If this phrasing (or one that normalises to
  // the same signature) was answered before, reuse that route instead of refusing - so the second time is
  // instant and a phrasing the parser cannot read today still resolves tomorrow.
  const qSig = questionSignature(text);
  if (!input) {
    const learned = await recallQuestionRoute(qSig).catch(() => null);
    if (learned && learned.fresh) {
      meta = {
        ...meta,
        understood: true,
        vertical: learned.vertical as NonNullable<typeof meta.vertical>,
        query: learned.query,
        reply: `From memory: "${learned.query}" is compared as ${learned.vertical}. Live prices below.`,
      } as typeof meta;
      input = {
        query: learned.query,
        vertical: learned.vertical,
        ...(learned.city ? { city: learned.city } : {}),
        ...(learned.depart ? { travelDates: { depart: learned.depart } } : {}),
      } as NonNullable<typeof input>;
    }
  }

  if (!input) return res.json({ success: true, ...meta, results: [], count: 0, latencyMs: Date.now() - started });

  // OWNER 13 Nov: nearby questions ("restaurants near me", "theatre paas me") are answered by the local
  // discovery engine, so Ask AI and the Nearby tab never disagree.
  if (String((input as any).vertical) === 'nearby') {
    const { nearbyAnswer } = await import('../nearby/aggregator');
    const { nearbyIntentFrom } = await import('../lens/assistantAnswer');
    const hint = nearbyIntentFrom(text);
    const answer = await nearbyAnswer({
      lat: Number.isFinite(Number(req.body?.lat)) ? Number(req.body.lat) : null,
      lng: Number.isFinite(Number(req.body?.lng)) ? Number(req.body.lng) : null,
      city: hint?.place || (req.body?.city ? String(req.body.city) : null),
      category: hint?.category || 'all',
      limit: 8,
    }).catch(() => null);
    const nearbyRows = (answer?.results || []).map((r: any) => ({
      vertical: 'nearby',
      title: r.name,
      provider: `Nearby · ${r.category}`,
      price: r.price ?? 0,
      priceAvailable: r.price !== null && r.price > 0,
      imageUrl: r.imageUrl,
      url: r.exitUrl || r.directionsUrl,
      specs: {
        ...(r.distanceKm !== null ? { distance: `${r.distanceKm} km away` } : {}),
        ...(r.rating !== null ? { rating: `${r.rating} (${r.ratingCount ?? 0})` } : {}),
        ...(r.priceLabel ? { price: r.priceLabel } : {}),
        ...(r.address ? { address: r.address } : {}),
        source: r.source,
      },
    }));
    return res.json({
      success: true,
      ...meta,
      vertical: 'nearby',
      reply: nearbyRows.length
        ? `${meta.reply} ${nearbyRows.length} places, closest first.`
        : 'Is area ke liye abhi koi live place nahi mila, isliye kuch invent nahi kiya.',
      results: nearbyRows,
      count: nearbyRows.length,
      sourcesSucceeded: answer ? Object.entries(answer.counts).filter(([, n]) => Number(n) > 0).map(([k]) => k) : [],
      latencyMs: Date.now() - started,
    });
  }

  const searchInput: SearchInput = {
    query: input.query,
    // Engine ids: the UI calls these 'movie' and 'account'.
    vertical: normalizeVerticalId(input.vertical) as SearchInput['vertical'],
    city: input.city,
    pincode: input.pincode,
    locality: input.locality,
    lat: input.lat,
    lng: input.lng,
    travelDates: input.travelDates,
  };
  if (String(searchInput.vertical) === 'cab' && searchInput.query) searchInput.query = resolveCabQuery(searchInput.query, searchInput.city);

  // OWNER 3 Nov: the assistant now REMEMBERS what it found before, so the next identical or
  // similar question starts warm instead of blank and the sellers that actually answer get
  // ranked first. Recall is read-only and never bypasses the date gate or a live re-check.
  const memKey = {
    vertical: String(searchInput.vertical || ''),
    query: String(searchInput.query || ''),
    city: String(searchInput.city || ''),
    depart: String(searchInput.travelDates?.depart || ''),
  };
  const remembered = await recallAnswer(memKey).catch(() => null);

  // OWNER 20 Nov ("dosa sirf grocery se aaya, rice ka sirf raw aata hai"): one word can live on
  // TWO shelves, so an ambiguous question prices both instead of answering half of it. The second
  // leg starts here, in parallel with the first, so the answer is not slower - it is complete.
  const altVertical = String((meta as any).altVertical || '');
  const altQuery = String((meta as any).altQuery || '') || altShelfQuery(String(input.query || ''), String(searchInput.vertical), altVertical);
  const altSearchInput: SearchInput | null = altVertical
    ? {
      ...searchInput,
      vertical: normalizeVerticalId(altVertical) as SearchInput['vertical'],
      query: altQuery || searchInput.query,
    }
    : null;
  const altSearched = altSearchInput ? runSearch(altSearchInput) : null;
  altSearched?.catch(() => undefined);

  try {
    const searched = runSearch(searchInput);
    searched.catch(() => undefined); // the abandoned race leg must never crash the process
    // Grocery and food are the slowest first-hit verticals (the 10-minute apps and
    // Swiggy/Zomato warm their catalogue on demand), so the assistant gives them
    // the unified 2.6s window instead of 2s.
    const categoryVertical = ['grocery', 'food'].includes(String(searchInput.vertical));
    const budgetMs = Math.min(resultDeadlineMs(), categoryVertical ? 2600 : 2000);
    const raced = (await Promise.race([
      searched,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), budgetMs)),
    ])) as Awaited<ReturnType<typeof runSearch>> | null;

    let rows: any[] = [];
    let pending = false;
    let sourcesSucceeded: string[] = [];
    let honestNotice: string | undefined;
    if (raced) {
      rows = (raced.results || []) as any[];
      sourcesSucceeded = raced.state?.sourcesSucceeded || [];
      honestNotice = raced.state?.honestNotice;
      pending = Boolean(raced.state?.pendingRefresh);
    } else {
      const fallback = await lastChanceRows(searchInput, 600);
      if (fallback) {
        rows = ((fallback as any).results || []) as any[];
        sourcesSucceeded = (fallback as any).sourcesSucceeded || [];
        honestNotice = (fallback as any).honestNotice;
      }
      pending = rows.length === 0;
    }

    // OWNER 28 Oct ('aata'/'biryani' questions): a correctly routed grocery/food
    // question must never dead-end. Those two verticals are the narrowest ones
    // (10-minute apps / restaurant apps), so when they honestly return nothing
    // the assistant does ONE secondary shopping pass with the same product words
    // and says plainly where the rows came from — still real prices, no invented
    // answer, and the user is never left with a misrouted "every shopping site"
    // search as the only outcome.
    // OWNER 28 Oct: the assistant is a SINGLE call from the app and the website, so
    // it may not answer "still scanning, the prices drop in here automatically"
    // and then never come back - that is exactly what the owner screenshotted for
    // "aata sbse sasta kaha hai". When the first pass is still warming, wait for
    // the pipeline's own cache a couple more times inside the same request and
    // answer with the real rows.
    if (rows.length === 0 && pending) {
      // OWNER 3 Dec ("ni aa raha result", "20kg aata"): measured on production, a cold grocery city needed ~15 s
      // before its first priced row, so waiting longer INSIDE this request only made the chat feel broken (12 s to
      // still say "scanning"). The honest split is: answer fast with the still-scanning line, and let the client
      // follow up — it probes /api/search (catalogue-served, ~0.4 s) every 1.2 s and re-asks here the moment rows
      // exist. Two short retries stay for the common warm case.
      for (let attempt = 0; attempt < 2 && rows.length === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 900 + attempt * 300));
        try {
          const retry = await runSearch(searchInput);
          const retryRows = (retry.results || []) as any[];
          if (retryRows.length) {
            rows = retryRows;
            sourcesSucceeded = retry.state?.sourcesSucceeded || [];
            honestNotice = retry.state?.honestNotice;
            pending = Boolean(retry.state?.pendingRefresh);
          }
        } catch { /* keep the honest answer we already have */ }
      }
    }

    // OWNER 20 Nov: when a real second shelf is already being priced, it IS the fallback - asking the
    // shopping sites as well would answer a different question and bury the dish the user asked for.
    let fallbackVertical: string | undefined;
    if (!altSearchInput && rows.length === 0 && ['grocery', 'food'].includes(String(searchInput.vertical))) {
      const secondary: SearchInput = { ...searchInput, vertical: 'ecommerce' as SearchInput['vertical'] };
      try {
        const second = runSearch(secondary);
        second.catch(() => undefined);
        const racedSecond = (await Promise.race([
          second,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
        ])) as Awaited<ReturnType<typeof runSearch>> | null;
        let secondRows = ((racedSecond?.results || []) as any[]);
        if (!secondRows.length) {
          const secondFallback = await lastChanceRows(secondary, 500);
          secondRows = ((secondFallback as any)?.results || []) as any[];
        }
        if (secondRows.length) {
          rows = secondRows;
          pending = false;
          fallbackVertical = 'ecommerce';
          sourcesSucceeded = (racedSecond?.state?.sourcesSucceeded || []) as string[];
        }
      } catch { /* the grocery/food answer stands; the secondary pass is best-effort */ }
    }

    // The second shelf's rows, read from the pipeline it started in parallel. Bounded exactly like
    // the first leg: whatever a shelf has not delivered by then is honestly absent, never invented.
    let altRows: any[] = [];
    let altPending = false;
    if (altSearchInput && altSearched) {
      const altBudget = Math.min(resultDeadlineMs(), 2600);
      const altRaced = (await Promise.race([
        altSearched,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), altBudget)),
      ])) as Awaited<ReturnType<typeof runSearch>> | null;
      if (altRaced) {
        altRows = (altRaced.results || []) as any[];
        altPending = Boolean(altRaced.state?.pendingRefresh);
      } else {
        const altFallback = await lastChanceRows(altSearchInput, 500);
        altRows = ((altFallback as any)?.results || []) as any[];
      }
    }

    // Same API-boundary rule as the feed: bare flight rows trail.
    let ordered = orderFlightRowsLast(rows, String(searchInput.vertical));
    // MEMORY RANKING (owner 3 Nov, "self trained type"): sellers that have actually answered this
    // vertical before lead, so a known-good partner is not buried under a first-time source.
    // Prices are untouched and no row is added or removed.
    try {
      const reliability = await sellerReliability(String(searchInput.vertical), 40);
      if (Object.keys(reliability).length) ordered = boostByReliability(ordered, reliability);
    } catch { /* ranking hint only */ }
    // Every card carries its own masked exit pointer so the assistant can show a
    // "Go to <seller>" button next to the seller name (owner 3 Nov).
    const exitTravel = {
      date: String(searchInput.travelDates?.depart || ''),
      return: String(searchInput.travelDates?.return || ''),
      city: String(searchInput.city || ''),
      route: '',
    };
    const linked = ordered.map((o: any) => ({
      ...o,
      sellerUrl: o?.sellerUrl && String(o.sellerUrl).trim() ? o.sellerUrl : assistantExitUrl(o, exitTravel),
    }));
    // 29 Oct: every company that answered gets a card, not whichever seller filled the first 6.
    // OWNER 20 Nov: a two-shelf question shows BOTH shelves, each card carrying the vertical it
    // really came from, so "raw rice" and "rice plate" are never presented as the same thing.
    const primaryShaped = toAssistantRows(linked, 6, { diversify: true })
      .map((r) => ({ ...r, vertical: String(r.vertical || searchInput.vertical) }));
    const altShaped = altSearchInput
      ? toAssistantRows(altRows, 4, { diversify: true }).map((r) => ({ ...r, vertical: String(r.vertical || altVertical) }))
      : [];
    const shaped = altSearchInput
      ? mergeDualRows(primaryShaped, altShaped, { primary: String(searchInput.vertical), secondary: altVertical }, 10)
      : primaryShaped;
    // Write the outcome back so the NEXT question of this kind starts warm. Background, never
    // blocks the answer, and an empty answer never overwrites a good memory.
    void ensureSearchMemoryTable()
      .then(() => rememberAnswer(memKey, { rows, sellers: sourcesSucceeded.map((id) => id.replace(/^w_[a-z]+_/, '')) }))
      .catch(() => undefined);
    // Learn the question -> (vertical, clean query, city, date) route only when the pass actually answered,
    // so an empty result never teaches a wrong route.
    if (rows.length) {
      // The gap closed itself: the pipeline answered a question the dialogue layer could not.
      void resolveUnknown(text).catch(() => undefined);
      void rememberQuestionRoute(qSig, {
        vertical: String(searchInput.vertical || meta.vertical || ''),
        query: String(searchInput.query || meta.query || ''),
        city: String(searchInput.city || ''),
        depart: String(searchInput.travelDates?.depart || ''),
        raw: text,
        okRows: rows.length,
      }).catch(() => undefined);
    }
    // OWNER 18 Nov (master prompt section 2): a stated size travels with the question, so the answer
    // either shows that exact pack or apologises for it in the owner's words. Parsed here, from the raw
    // question, so it cannot be lost while the query is cleaned for the search box.
    const requestedQuantity = parseRequestedQuantity(text);
    const answer = shapeAssistantAnswer(
      fallbackVertical ? fallbackVertical : meta.vertical,
      meta.query,
      altSearchInput ? primaryShaped : shaped,
      {
        pending,
        sourcesSucceeded,
        honestNotice,
        ...(meta.budget ? { budget: meta.budget } : {}),
        ...(requestedQuantity ? { requestedQuantity } : {}),
        ...(fallbackVertical
          ? { honestNotice: `The ${meta.vertical === 'grocery' ? '10-minute grocery apps' : 'restaurant apps'} did not answer this time, so these are live prices from the shopping sites.` }
          : {}),
      },
    );
    // A two-shelf question answers in its own words: which shelf each price came from, and which
    // shelf stayed silent, instead of a single "cheapest result" sentence that hides half the answer.
    const dualText = altSearchInput
      ? dualReply(
        { primary: String(searchInput.vertical), secondary: altVertical },
        String(meta.query || input.query),
        primaryShaped,
        altShaped,
        { pending: pending || altPending },
      )
      : '';
    writeSubject(sessionId, {
      ...subjectFromAnswer(
        fallbackVertical || meta.vertical || '',
        meta.query,
        rows,
        { city: String(searchInput.city || ''), date: String(searchInput.travelDates?.depart || ''), return: String(searchInput.travelDates?.return || '') },
      ),
      // The thread remembers BOTH shelves, so the next refinement prices the same two.
      ...(altSearchInput ? { altVertical } : {}),
    });
    res.json({
      success: true,
      ...meta,
      ...(altSearchInput ? { altVertical, altQuery: altSearchInput.query, dualShelves: true } : {}),
      reply: altSearchInput ? dualText : (shaped.length ? answer.reply : `${meta.reply} ${answer.reply}`.replace(/\s+/g, ' ').trim()),
      vertical: meta.vertical,
      engineVertical: String(searchInput.vertical),
      ...(fallbackVertical ? { answeredBy: fallbackVertical } : {}),
      query: meta.query,
      // A two-shelf answer returns the MERGED grid (both shelves, each card labelled); a single-shelf
      // answer keeps the exact results shapeAssistantAnswer decided.
      results: altSearchInput ? shaped : answer.results,
      count: altSearchInput ? shaped.length : answer.count,
      pendingRefresh: pending || (altSearchInput ? altPending : false),
      sourcesSucceeded,
      // What the assistant remembered (never a live claim, never a price it did not verify).
      ...(remembered ? {
        memory: {
          rows: remembered.rowCount,
          sellers: remembered.sellers.slice(0, 6),
          lastVerifiedAt: remembered.lastVerifiedAt,
          timesSeen: remembered.timesSeen,
          notice: memoryNotice(remembered),
        },
      } : {}),
      latencyMs: Date.now() - started,
    });
  } catch (e: any) {
    log.warn('Assistant', `assist/answer failed: ${e?.message || e}`);
    res.status(200).json({ success: false, ...meta, results: [], count: 0, error: e?.message || 'Could not answer', latencyMs: Date.now() - started });
  }
});

// ============ Catalogue & provenance ============
// OWNER 27 Oct: raw offers (source_id, seller_url, validation/freshness state) answer the
// question "where does this price come from" — that is internal intel, not public API.
apiRouter.get('/catalogue', authMiddleware, requireAdmin, async (_req, res) => {
  try {
    const rows = await getStore().query<any>(
      `SELECT id, vertical, title, vendor, seller, seller_url, source_url, location_city, mandatory_total, effective_price, currency, availability,
              freshness_status, validation_status, fetched_at, source_id, attributes
       FROM offers ORDER BY fetched_at DESC LIMIT 200`,
    );
    res.json({ success: true, total: rows.length, items: rows, lastSavedAt: new Date().toISOString() });
  } catch {
    const legacy = getCatalogueState();
    res.json({ success: true, total: legacy.items.length, items: legacy.items, lastSavedAt: legacy.lastSavedAt });
  }
});

apiRouter.get('/picks', async (req, res) => {
  // Public: active admin-curated top picks for a vertical. Empty array = none configured (honest).
  try {
    const { listTopPicks } = await import('../marketing/placements');
    const picks = await listTopPicks(String(req.query.vertical || '') || undefined, false);
    res.json({ success: true, picks });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not load picks' });
  }
});

// GET /api/rewards/top-picks -> one best pick per vertical for the Rewards Top Picks section.
// Admin-curated picks (marketing placements) take precedence; verticals without one get an
// AUTO pick derived from the live offers catalogue (real rows only, never fabricated).
// Every destination is served as a masking pointer (/api/out) so affiliate tracking is
// injected server-side (owner rule: ALL rewards/ads redirect through /api/out).
apiRouter.get('/rewards/top-picks', async (_req, res) => {
  try {
    // Owner 23 Oct: 24h cache; admin top-pick edits purge instantly.
    const picks = await cachedSection('rewards:top-picks', buildTopPicksList);
    res.json({ success: true, picks });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not load top picks' });
  }
});

/** Admin-curated picks first, live-catalogue auto picks for uncovered verticals. */
async function buildTopPicksList(): Promise<any[]> {
  try {
    const { listTopPicks } = await import('../marketing/placements');
    const { itemFromOffer, imageFromAttributes, fetchVerticalOffers, pickTopOfferRow, ageDays, logoAnswers, realMerchantDomain, nameDomainOf } = await import('../home/showcase');

    const VERTICALS = ['ecommerce', 'grocery', 'food', 'flights', 'hotels', 'bus', 'cab', 'movie',
      'loans', 'insurance', 'creditcards', 'account'];

    const adminPicks = await listTopPicks(undefined, false);
    const picks: any[] = [];
    const covered = new Set<string>();

    for (const p of adminPicks || []) {
      const v = String(p.vertical || '').toLowerCase();
      covered.add(v);
      const dest = String(p.destination_url || '').trim();
      if (!dest) continue; // honest: a pick with no destination cannot redirect, so it is skipped
      picks.push({
        vertical: v,
        source: 'admin',
        partnerName: p.partner_name || '',
        headline: p.headline || '',
        offerText: p.offer_text || null,
        priceBadge: p.price_badge || null,
        badgeText: p.badge_text || null,
        rating: p.rating ?? null,
        image: p.image_url || null,
        ctaText: p.cta_text || 'Grab Deal',
        url: dest.startsWith('/api/out') ? dest : createMaskingPointer(dest, { offerId: `pick-${p.id}`, trusted: true }), // admin-curated pick
      });
    }

    // Auto picks from the live catalogue for verticals the admin has not curated.
    // Store-agnostic (owner 22 Oct): the pool fetch keeps SQL to shapes both the
    // MySQL and the file store parse; all selection math runs in JS.
    for (const v of VERTICALS) {
      if (covered.has(v)) continue;
      const rows = await fetchVerticalOffers(v, 300);
      const row = pickTopOfferRow(rows);
      if (!row) continue;
      const item = itemFromOffer(row);
      if (!item) continue;
      // Owner 22 Oct ("image ki jagah text aa raha hai"): never ship card art
      // that cannot load — the browser would render initials text in the slot.
      // A dead source image falls back to the merchant's own logo tile.
      if (item.image && !(await logoAnswers(item.image))) {
        const dom = realMerchantDomain([row.seller_url]) || nameDomainOf(item.merchant);
        item.image = dom ? `https://icons.duckduckgo.com/ip3/${dom}.ico` : item.image;
      }
      picks.push({
        vertical: v,
        source: 'live',
        partnerName: item.merchant,
        headline: String(row.title || '').slice(0, 90),
        offerText: item.badge,
        priceBadge: item.price != null ? `Rs ${Math.round(item.price)}` : null,
        badgeText: item.discountPct ? `${item.discountPct}% OFF` : null,
        rating: item.rating,
        image: item.image,
        ctaText: 'View Deal',
        url: item.url,
      });
    }

    return picks;
  } catch (e: any) {
    throw new Error(e?.message || 'top_picks_build_failed'); // never cached on failure
  }
}

/**
 * Vertical-relevant house sponsor strip (owner 3 Nov). Deals registry rows already carry a masked
 * /api/out goUrl, a merchant logo and a discount line, so the feed can show a Flights ad that is
 * actually about flights instead of whatever a network wanted to place.
 */
async function houseSponsorFor(vertical: string): Promise<any | null> {
  try {
    const { listPublicDeals, dealsVerticalFor } = await import('../marketing/deals');
    const rows = await listPublicDeals({ vertical: dealsVerticalFor(vertical), limit: 12 });
    const usable = (rows || [])
      .filter((d: any) => d?.goUrl && (d?.title || d?.merchantName))
      .slice(0, 3)
      .map((d: any) => ({
        merchant: String(d.merchantName || d.merchantKey || 'Partner'),
        title: String(d.title || '').slice(0, 90),
        discount: d.discountText ? String(d.discountText).slice(0, 40) : '',
        image: d.imageUrl || null,
        url: String(d.goUrl),
      }));
    if (!usable.length) return null;
    return { provider: 't1s_house', vertical, deals: usable };
  } catch {
    return null;
  }
}

apiRouter.get('/ads', async (req, res) => {
  // Public: active ad slot config (AdSense ids or custom HTML). Nothing configured -> active: false.
  //
  // OWNER 3 Nov ("flight vertical open hua hai tho neeche flight se related ad aaye, abhi poker ka
  // ad dikhta hai"): the feed now asks for a PER-VERTICAL slot (vertical_flights, vertical_hotels,
  // ...). An operator-authored vertical creative wins; when none is configured we fall back to the
  // shared vertical_feed slot, and only if that is empty does the slot answer inactive (the network
  // banner then shows, because the network chooses its own inventory - it cannot be vertical-targeted
  // by us).
  try {
    const { getAdSlot } = await import('../marketing/placements');
    const requested = String(req.query.slot || '');
    let slot = await getAdSlot(requested);
    if (!slot && requested.startsWith('vertical_') && requested !== 'vertical_feed') {
      // OWNER 3 Nov: "ad humesa vertical ke hisab se hoga ... naa ki aisa real vs fake girl type".
      // The network's native unit chooses its own inventory (we cannot vertical-target it), which is
      // exactly how dating/poker creatives landed under the Flights feed. So before falling back to a
      // shared slot we mint a HOUSE sponsor strip from the deals registry for THIS vertical: real
      // travel/e-commerce offers whose clicks already go through the masked /api/out pointer, so the
      // ad is both relevant and monetised. Nothing is invented - zero matching deals means no slot.
      const verticalName = requested.slice('vertical_'.length);
      // OWNER 10 Nov ("gromo sites pr ni dikh raha loan, account, credit card, insurance vertical mai aur
      // naa hi app pr"): the advisor link only ever rode a ROW exit, and finance rows are aggregator pages
      // that are deliberately excluded from the wrap, so it never appeared anywhere. The finance verticals
      // now get a featured-partner card FIRST (real image, masked /api/out tap target); the deals strip and
      // the shared slot stay as the fallback for everything else.
      const { gromoFinanceSponsor } = await import('../marketing/financeSponsor');
      const finance = gromoFinanceSponsor(verticalName);
      const house = finance || (await houseSponsorFor(verticalName));
      if (house) {
        slot = house;
      } else {
        slot = await getAdSlot('vertical_feed');
      }
    }
    res.json({ success: true, active: Boolean(slot), slot });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not load ad slot' });
  }
});

// ============ App ad tag (public) ============
// GET /api/app-ads  -> the operator's Smartlink for the Flutter app.
//
// OWNER 3 Nov: "website mai native banner, popunder and app mai smartlink". The web tags are
// injected by the web bundle (src/components/NetworkAdTags.tsx). A Flutter app cannot execute a JS
// tag, so the APP gets the Smartlink URL from here and opens it in the in-app browser - the same
// URL the network issued, never rewritten. Nothing is returned when the operator turns it off.
apiRouter.get('/app-ads', async (_req, res) => {
  const enabled = String(process.env.T1S_APP_SMARTLINK_ENABLED || '1') !== '0';
  const raw = String(process.env.T1S_APP_SMARTLINK_URL || 'https://araplhn.org/4/d507e5d07b8864a761b95b057aaea9a8').trim();
  // PLAY-SAFE GATE (owner 3 Nov: "smartlink flow disturb tho ni kr raha ... play store pr block tho ni
  // krwa dega, hume sb safety measures chaiye"). The server refuses to publish anything that is not an
  // https URL on the ad-network's own domains, so a mistyped env var can never turn the app's ad tap
  // into an arbitrary http hop or an intent:// hand-off.
  const { smartlinkSafe } = await import('../marketing/adSafety');
  const safe = smartlinkSafe(raw);
  res.json({
    success: true,
    smartlink: enabled && safe.ok ? raw : null,
    // Published so the app can re-check the same rule on its side (belt and braces).
    allowedHosts: safe.allowedHosts,
    // Documented policy flags the app/tests assert on.
    policy: { requiresUserTap: true, externalBrowserOnly: true, httpsOnly: true, inAppInjection: false, autoPopup: false },
  });
});

// ============ Deals (public) ============
// GET /api/deals?merchant=flipkart&kind=coupon&vertical=ecommerce&hasImage=1  -> live, unexpired deals (affiliate-free pointers) + counts
apiRouter.get('/deals', async (req, res) => {
  try {
    // OWNER 31 Oct ("prevent duplicate requests from the mobile app", "caching so repeated
    // requests do not start new work"): the app asks for /api/deals?limit=200 on every open
    // and the DB assembly is ~1.6s, so the assembled payload is cached for 60s per filter set.
    const cacheKey = `deals:${req.query.merchant || ''}|${req.query.kind || ''}|${req.query.vertical || ''}|${req.query.hasImage || ''}|${Number(req.query.limit) || 100}`;
    const payload = await cachedSection(cacheKey, async () => {
      const { getDealsWithCounts } = await import('../marketing/deals');
      return getDealsWithCounts({
        merchant: req.query.merchant as string | undefined,
        kind: req.query.kind as string | undefined,
        vertical: req.query.vertical as string | undefined,
        hasImage: req.query.hasImage as string | undefined,
        limit: Number(req.query.limit) || 100,
      });
    }, 60_000);
    res.json({ success: true, deals: payload.deals, counts: payload.counts });
  } catch { res.json({ success: true, deals: [], counts: {} }); }
});

// POST /api/smart-cart/compare — Smart Cart (owner rule): total the basket at
// every store and rank by FULL-basket cost; 'Shop at <store>' exits route
// through /api/out like every other deal link.
apiRouter.post('/smart-cart/compare', async (req, res) => {
  try {
    const rawItems = Array.isArray((req.body || {}).items) ? (req.body as any).items : [];
    const items: BasketItemIn[] = rawItems
      .slice(0, 12) // shared-hosting budget: 12 parallel grocery searches
      .map((x: any) => ({ name: String(x?.name || '').slice(0, 120).trim(), qty: Math.min(Math.max(Number(x?.qty) || 1, 1), 20) }))
      .filter((x: BasketItemIn) => x.name);
    if (!items.length) return res.status(400).json({ success: false, error: 'Add at least one product to the Smart Cart.' });

    const searches = await Promise.all(items.map(async (it) => {
      try {
        const response = await runSearchPolled({ query: it.name, vertical: 'grocery', pincode: (req.body as any).pincode, city: (req.body as any).city, locality: (req.body as any).locality } as SearchInput);
        // Normalized offers carry prices.effectivePrice/mandatoryTotal (no `price`
        // field) — see unitPriceOf in smartcart/basket.ts (owner bug 22 Oct).
        const offers: StoreOfferIn[] = (response.results as any[])
          .filter((o: any) => unitPriceOf(o) > 0 && o?.seller)
          .map((o: any) => ({
            seller: String(o.seller).slice(0, 80),
            price: unitPriceOf(o),
            title: String(o.title || it.name),
            url: o.sellerUrl ? createMaskingPointer(String(o.sellerUrl), { offerId: String(o.id || '') }) : null,
          }));
        const { unitPrices } = bestUnitPricesPerStore(it.name, offers);
        return { name: it.name, qty: it.qty, unitPrices, found: unitPrices.length > 0 } as ItemCompare;
      } catch { return { name: it.name, qty: it.qty, unitPrices: [], found: false } as ItemCompare; }
    }));

    const comparison = computeStoreTotals(searches);
    // One sentence the cart prints as-is, so the website and the app answer "Blinkit or Zepto?" identically.
    const verdict = basketVerdict(comparison);
    // Exits always route through /api/out for server-side affiliate injection.
    res.json({ success: true, comparison: { ...comparison, verdict }, verdict });
  } catch (e: any) {
    res.status(500).json({ success: false, error: String(e?.message || e).slice(0, 160) });
  }
});

// GET /api/partners -> approved partner directory (admin-approved inquiries)
apiRouter.get('/partners', async (_req, res) => {
  try {
    const { listPartners } = await import('../marketing/partners');
    res.json({ success: true, partners: await listPartners(true) });
  } catch { res.json({ success: true, partners: [] }); }
});

// GET /api/deals/for-seller?seller=Flipkart -> the seller's best offers + coupons for the redirect page
apiRouter.get('/deals/for-seller', async (req, res) => {
  const seller = String(req.query.seller || '');
  const limit = Number(req.query.limit) || 6;
  try {
    const { forSellerWithBest } = await import('../marketing/deals');
    const result = await forSellerWithBest(seller, limit);
    // OWNER 4 Dec ("sites pr offer aur coupon hai, real time coupon and offer v dikhao"): the stored registry and the
    // affiliate table are not the whole truth - the seller's OWN offers page is read live, and those rows join the
    // answer. Only real published rows are added, so a seller with a running bank offer is no longer described as
    // running nothing. When even that yields nothing, the caller gets the seller's offers URL instead of a denial.
    let deals = result.deals;
    let best = result.best;
    try {
      const { liveOffersFor } = await import('../marketing/liveSellerOffers');
      const live = await liveOffersFor(seller);
      if (live.length) {
        const rank: Record<string, number> = { coupon: 0, bank_offer: 1, cashback: 2, gift_card: 3, sale: 4 };
        const merged = [...live, ...deals].sort((a: any, b: any) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9)).slice(0, limit);
        deals = merged;
        // OWNER 9 Dec ("redirection ke samay wo best coupon dikhta hai"): the exit sheet must show the coupon the
        // shopper can actually paste, so a code-bearing coupon wins the slot; a code-less headline only fills it when
        // nothing with a code exists.
        const codeCoupon = merged.find((d: any) => d.kind === 'coupon' && d.code) || null;
        if (!best.coupon || (!best.coupon.code && codeCoupon)) best = { ...best, coupon: codeCoupon || merged.find((d: any) => d.kind === 'coupon') || null };
        if (!best.offer) best = { ...best, offer: merged[0] || null };
      }
    } catch { /* live read is optional: the stored deals still answer */ }
    res.json({ success: true, deals, best });
  } catch { res.json({ success: true, deals: [], best: { offer: null, coupon: null } }); }
});

/**
 * Admin: prove the vault end-to-end for one seller — banked recipe or not, which endpoint it picks, and what a replay
 * returns. This is the measurable check for "worker aisa bna dete ki DataDome/Akamai rok hi naa ske": once a phone has
 * harvested, this route replays the seller's own endpoint with curl_cffi and reports the bytes that came back.
 */
apiRouter.get('/admin/vault-probe', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const { vaultReplay, vaultReady } = await import('../acquisition/vaultReplay');
    const page = String(req.query.page || '');
    if (!/^https:\/\//i.test(page)) return res.status(400).json({ success: false, error: 'page must be an https url' });
    const want = String(req.query.want || '').split(',').map((x) => x.trim()).filter(Boolean);
    const must = String(req.query.must || '').split(',').map((x) => x.trim()).filter(Boolean);
    const ready = vaultReady(page, String(req.query.id || ''));
    const out = await vaultReplay({
      id: String(req.query.id || 'probe'),
      pageUrl: page,
      want: want.length ? want : ['graphql', 'search', 'hotel', 'listing'],
      must: must.length ? must : [],
      timeoutMs: 15_000,
    });
    res.json({
      success: true,
      ready,
      replayed: Boolean(out),
      ...(out ? { via: out.via, endpoint: out.endpoint, ageMs: out.ageMs, bytes: out.body.length, sample: out.body.slice(0, 300) } : {}),
    });
  } catch (e: any) { res.status(500).json({ success: false, error: String(e?.message || e).slice(0, 200) }); }
});

/** Admin: coupon coverage per vertical — how many of our sellers have a live coupon page right now. */
apiRouter.get('/admin/coupon-coverage', authMiddleware, requireAdmin, async (_req, res) => {
  try {
    const { couponCoverage } = await import('../marketing/sellerCoupons');
    res.json({ success: true, ...(await couponCoverage()) });
  } catch (e: any) { res.status(500).json({ success: false, error: String(e?.message || e) }); }
});

/** Admin: prove which sellers' live offers pages are readable right now. */
apiRouter.get('/admin/seller-offers', authMiddleware, requireAdmin, async (_req, res) => {
  try {
    const { liveOffersAll } = await import('../marketing/liveSellerOffers');
    res.json({ success: true, sellers: await liveOffersAll() });
  } catch (e: any) { res.status(500).json({ success: false, error: String(e?.message || e) }); }
});

// ============ Leads (public write, owner 21 Oct: real server-side persistence) ============
// Simple in-memory rate cap per IP: 20 submissions/minute (shared-hosting friendly).
const leadHits = new Map<string, { n: number; reset: number }>();
function leadRateOk(ip: string): boolean {
  const now = Date.now();
  const h = leadHits.get(ip);
  if (!h || now > h.reset) { leadHits.set(ip, { n: 1, reset: now + 60_000 }); return true; }
  if (h.n >= 20) return false;
  h.n += 1;
  return true;
}

// POST /api/leads -> save a finance-vertical enquiry (Loans/Insurance/Credit Cards/Accounts),
// then hand back a /api/out masking pointer so the affiliate injection stays server-side.
apiRouter.post('/leads', async (req, res) => {
  try {
    if (!leadRateOk(String(req.ip || req.socket?.remoteAddress || 'anon'))) {
      return res.status(429).json({ success: false, error: 'Too many submissions. Please try again in a minute.' });
    }
    const { saveLead, validateLead } = await import('../marketing/leads');
    const v = validateLead(req.body || {});
    if (!v.ok) return res.status(400).json({ success: false, error: v.error });
    const id = await saveLead(req.body || {});
    const destUrl = String((req.body || {}).destUrl || '').trim();
    let redirectUrl: string | null = null;
    if (destUrl && /^https:\/\//.test(destUrl)) redirectUrl = createMaskingPointer(destUrl, { offerId: `lead-${id}` });
    res.json({ success: true, id, redirectUrl });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not save your enquiry' });
  }
});

// POST /api/partner-inquiry -> footer "become a partner" form (E2E: now persists server-side).
apiRouter.post('/partner-inquiry', async (req, res) => {
  try {
    if (!leadRateOk(String(req.ip || req.socket?.remoteAddress || 'anon'))) {
      return res.status(429).json({ success: false, error: 'Too many submissions. Please try again in a minute.' });
    }
    const { saveLead } = await import('../marketing/leads');
    const id = await saveLead({ ...(req.body || {}), source: 'partner_inquiry' });
    res.json({ success: true, id });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not save your inquiry' });
  }
});

// GET /api/merchant/leads?vendorId=&category= -> finance leads for the merchant portal.
apiRouter.get('/merchant/leads', authMiddleware, requireAuth, async (req, res) => {
  try {
    const vendorId = String(req.query.vendorId || '').trim();
    if (!vendorId) return res.status(400).json({ success: false, error: 'vendorId required' });
    const { listLeads } = await import('../marketing/leads');
    // Finance verticals only — merchant dashboards never see travel/ecom leads.
    const all = await listLeads({ limit: 300 });
    const finance = all.filter((l) => ['loans', 'insurance', 'creditcards', 'account'].includes(String(l.vertical || '')));
    res.json({ success: true, leads: finance });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not load leads' });
  }
});

/** Public site origin for absolute asset URLs handed to clients.
 *
 * OWNER 10 Nov: "logo add kro bina new build kiye server se" - the app's seller-mark circles showed
 * initials (RD, SH, MY, FL) instead of logos. MEASURED cause: /api/logos/<key> answers a real image on
 * the origin, but the payload sent sellers a RELATIVE path, and the app resolves a relative path against
 * its API base, which for installed builds is the Cloudflare relay. Flutter's Image.network sends the
 * Dart user-agent and no relay key, so the relay answers 401 and the widget falls back to initials.
 * Sending an absolute origin URL fixes every installed build at once, with no app release.
 */
const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN || process.env.SITE_ORIGIN || 'https://www.try1second.com').replace(/\/+$/, '');
const absoluteLogo = (key: string) => (key ? `${PUBLIC_ORIGIN}/api/logos/${key}` : '');

// ============ Merchant logos (owner 21 Oct: admin-uploaded brand logos) ============
// GET /api/merchant-logos -> { logos: { key: dataUrl } } for the whole site (cached client-side).
// GET /api/logos/:key — admin-uploaded merchant logo served as a real HTTP image
// (stable absolute URL usable by web <img>, Flutter Image.network and email clients).
apiRouter.get('/logos/:key', async (req, res) => {
  try {
    const { getMerchantLogo, decodeLogoDataUrl, resolveBrandFavicon } = await import('../marketing/merchantLogos');
    // Storage trouble must never mean "no logo": fall through to the brand favicon.
    const row = await getMerchantLogo(String(req.params.key || '')).catch(() => null);
    const dec = row ? decodeLogoDataUrl(row.logo) : null;
    if (dec) {
      res.set('Cache-Control', 'public, max-age=300');
      res.type(dec.mime).send(dec.bytes);
      return;
    }
    // No admin upload for this brand: self-heal with the brand's own favicon instead of
    // answering "no logo" (owner 29 Oct — the Product Page compared-sellers circles were
    // all empty because every one of them was a 404). Cached 12h in-process; unknown
    // brands still 404 so the UI keeps its initials badge instead of inventing a logo.
    const fav = await resolveBrandFavicon(String(req.params.key || ''));
    if (fav) {
      res.set('Cache-Control', 'public, max-age=86400');
      res.type(fav.mime).send(fav.bytes);
      return;
    }
    return res.status(404).type('image/png').end();
  } catch {
    res.status(404).end();
  }
});

apiRouter.get('/merchant-logos', async (_req, res) => {
  try {
    const { merchantLogoMap } = await import('../marketing/merchantLogos');
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ success: true, logos: await merchantLogoMap() });
  } catch { res.json({ success: true, logos: {} }); }
});

apiRouter.get('/app-links', async (_req, res) => {
  // Public: admin-configured download links (Chrome extension / Android / iOS). Unset -> null.
  try {
    const { getPublicAppLinks } = await import('../marketing/appLinks');
    res.json({ success: true, links: await getPublicAppLinks() });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not load app links' });
  }
});

apiRouter.get('/quick-apps', async (_req, res) => {
  // Public: curated partner-app catalogue shown in "Quick Apps". Customer-safe fields only:
  // payout rates / amounts are internal commercial data and are never exposed.
  try {
    const { INITIAL_QUICK_APP_PARTNERS } = await import('../../src/data/quickAppsData');
    const apps = INITIAL_QUICK_APP_PARTNERS.filter((p) => p.status === 'active').map((p) => ({
      id: p.id, name: p.name, iconUrl: p.iconUrl, category: p.category, description: p.description,
      webUrl: p.webUrl, rating: p.rating, downloadsOrUsers: p.downloadsOrUsers || null, badge: p.badge || null,
    }));
    res.json({ success: true, apps });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not load quick apps' });
  }
});

// Owner 25 Oct: source evidence (worker names, methods, URLs) is admin-only.
apiRouter.get('/provenance', authMiddleware, requireAdmin, async (_req, res) => {
  try {
    const rows = await getStore().query<any>(
      `SELECT offer_id, source_id, source_method, source_url, fetched_at, extracted_fields, evidence_hash
       FROM source_evidence ORDER BY id DESC LIMIT 200`,
    );
    res.json({ success: true, totalLogs: rows.length, logs: rows });
  } catch {
    const legacy = getCatalogueState();
    res.json({ success: true, totalLogs: legacy.provenanceLogs.length, logs: legacy.provenanceLogs });
  }
});

// ============ Affiliate redirect endpoint (Section 15) ============
apiRouter.get('/go', async (req, res) => {
  const dest = String(req.query.url || '');
  if (!dest) return res.status(400).json({ success: false, error: 'Missing destination' });
  const decision = await resolveRedirect(dest, { offerId: req.query.offerId as string | undefined });
  if (!decision.allowed) return res.status(400).json({ success: false, error: `Refused: ${decision.reason}` });
  res.json({ success: true, clickId: decision.clickId, redirectUrl: decision.destination, viaNetwork: decision.viaNetwork });
});

// ============ Masking-pointer redirect (Module 4) ============
// GET /api/out?t=<signed pointer> -> validate -> build affiliate deeplink
// server-side -> record click -> 302. Tokens never live in the browser.
// ============ Merchant portal LIVE traffic (owner 24 Oct) ============
// Real numbers only (MySQL searches / leads / affiliate_clicks /
// affiliate_conversions). No PII is returned (user ids excluded); vendors see
// platform-level, and vertical-level where the schema allows it. This is the
// honest replacement for the old mock orders/metrics datasets.
apiRouter.get('/vendor/traffic', authMiddleware, requireAuth, async (req: any, res) => {
  try {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    const sinceDay = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const vert = String(req.query.vertical || '').trim();
    const store = getStore();

    // Vertical-scoped real demand: searches + submitted finance leads.
    const searches = vert
      ? await store.query<any>(`SELECT COUNT(*) AS n FROM searches WHERE created_at >= ? AND (vertical = ? OR detected_vertical = ?)`, [since, vert, vert])
      : await store.query<any>(`SELECT COUNT(*) AS n FROM searches WHERE created_at >= ?`, [since]);
    const leads = vert
      ? await store.query<any>(`SELECT COUNT(*) AS n FROM leads WHERE created_at >= ? AND vertical = ?`, [since, vert])
      : await store.query<any>(`SELECT COUNT(*) AS n FROM leads WHERE created_at >= ?`, [since]);
    const leadsApproved = vert
      ? await store.query<any>(`SELECT COUNT(*) AS n FROM leads WHERE created_at >= ? AND vertical = ? AND status IN ('contacted','approved')`, [since, vert])
      : await store.query<any>(`SELECT COUNT(*) AS n FROM leads WHERE created_at >= ? AND status IN ('contacted','approved')`, [since]);

    // Outbound clicks: real /api/out click log (platform-wide — clicks have no
    // vertical column, so this is honestly labelled platform-wide, not vertical).
    const clicks = await store.query<any>(`SELECT COUNT(*) AS n FROM affiliate_clicks WHERE created_at >= ?`, [since]);
    const clicksToday = await store.query<any>(`SELECT COUNT(*) AS n FROM affiliate_clicks WHERE DATE(created_at) >= ?`, [sinceDay]);
    const clicksByDay = await store.query<any>(
      `SELECT DATE(created_at) AS day, COUNT(*) AS n FROM affiliate_clicks WHERE created_at >= ? GROUP BY DATE(created_at) ORDER BY day`, [since]);
    const topDomains = await store.query<any>(
      `SELECT vendor_domain AS domain, COUNT(*) AS n FROM affiliate_clicks WHERE created_at >= ? GROUP BY vendor_domain ORDER BY n DESC LIMIT 15`, [since]);
    const recentClicks = await store.query<any>(
      `SELECT c.vendor_domain AS domain, c.network_id AS network, c.created_at AS at,
              o.merchant_name AS merchant, o.title AS offer
       FROM affiliate_clicks c LEFT JOIN affiliate_offers o ON o.id = c.offer_id
       WHERE c.created_at >= ? ORDER BY c.id DESC LIMIT 200`, [since]);

    // Verified conversions (S2S postback records) — may legitimately be empty.
    const conversions = await store.query<any>(
      `SELECT v.network_id AS network, v.order_value AS value, v.commission AS commission, v.created_at AS at,
              c.vendor_domain AS domain
       FROM affiliate_conversions v LEFT JOIN affiliate_clicks c ON c.click_id = v.click_id
       WHERE v.created_at >= ? ORDER BY v.id DESC LIMIT 100`, [since]);

    res.json({
      success: true, days,
      searches: Number(searches[0]?.n || 0),
      leads: Number(leads[0]?.n || 0),
      leadsApproved: Number(leadsApproved[0]?.n || 0),
      clicks: Number(clicks[0]?.n || 0),
      clicksToday: Number(clicksToday[0]?.n || 0),
      clicksByDay: clicksByDay.map((r: any) => ({ day: r.day, n: Number(r.n) })),
      topDomains: topDomains.map((r: any) => ({ domain: r.domain, n: Number(r.n) })),
      recentClicks: recentClicks.map((r: any) => ({ ...r, at: r.at })),
      conversions: conversions.map((r: any) => ({ ...r })),
    });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'Could not load live traffic' });
  }
});

// ============ Cab in-app booking (owner 22 Oct) ============
// Uber/Ola rows link here; we resolve coordinates (caller-supplied first, else
// the cached Nominatim geo proxy), apply the ADMIN-configured affiliate params,
// then route through /api/out so server-side click tracking still applies.
apiRouter.get('/cab/book', async (req, res) => {
  /**
   * OWNER 10 Dec ("book button pr click krne se aage jata ni").
   *
   * The app's Book button opens this endpoint. Only a request that literally asks for HTML was treated as a browser;
   * the app's HTTP client sends a wildcard Accept header, so it was answered with a 302 into /api/out -> /redirect, and the app
   * dropped the user on our own "Connecting to the cheapest store..." page, which then never navigates inside a
   * WebView. Anything that does not accept HTML now gets the JSON contract (appUrl + tracked webUrl) instead, so the
   * tap always continues to the provider.
   */
  const acceptHeader = String(req.headers.accept || '');
  const wantsJson = String(req.query.json || '') === '1'
    || isInAppWebView(req.headers['user-agent'])
    // A wildcard Accept header matches html too, so it cannot be used as the test: what matters is whether the client
    // actually named text/html. A browser always does; an app HTTP client does not.
    || (acceptHeader !== '' && !acceptHeader.includes('text/html'));
  const pq = String(req.query.provider || '').toLowerCase();
  const provider: 'uber' | 'ola' | 'rapido' = pq === 'ola' ? 'ola' : pq === 'rapido' ? 'rapido' : 'uber';
  const providerLabel = provider === 'uber' ? 'Uber' : provider === 'ola' ? 'Ola' : 'Rapido';
  const pickupName = String(req.query.pickup || '').trim();
  const dropName = String(req.query.drop || '').trim();
  const cfg = await getCabDeeplinkConfig();
  // Rapido needs no coordinates (no prefill format exists): straight to the admin-set link.
  if (provider === 'rapido') {
    const rurl = buildRapidoBookUrl({ cfg });
    if (!rurl) return res.status(422).send('Rapido booking link is disabled by the admin.');
    // Direct pointer: an app tap must land on the provider, never on our own interstitial.
    const rp = createMaskingPointer(rurl, { offerId: String(req.query.offerId || ''), direct: true });
    // Owner 23 Oct app-first flow: Rapido has no documented app scheme, so the
    // app launches this tracked https link externally (Android App Links can
    // still resolve it to the installed Rapido app).
    if (wantsJson) {
      const rawTok = rp.startsWith('/api/out?t=') ? decodeURIComponent(rp.slice('/api/out?t='.length)) : rp;
      try {
        const resolved = resolveMaskingPointer(rawTok);
        if (resolved) {
          const fresh = refreshMovieDestination(resolved.destination);
          const dl = await buildSecureDeeplink(fresh);
          await recordPointerClick(fresh, resolved.offerId, dl.network);
        }
      } catch { /* best-effort tracking */ }
      return res.json({ success: true, provider, appUrl: null, webUrl: `${req.protocol}://${req.get('host')}${rp}` });
    }
    return res.redirect(302, rp.startsWith('/api/out') ? rp : `/api/out?t=${encodeURIComponent(rp)}`);
  }
  if (!dropName) return res.status(400).send('Missing drop location.');
  const pLat = numParam(req.query.pLat); const pLng = numParam(req.query.pLng);
  const dLat = numParam(req.query.dLat); const dLng = numParam(req.query.dLng);
  const pickup = (pLat != null && pLng != null)
    ? { lat: pLat, lng: pLng, name: pickupName || 'Current location' }
    : (pickupName ? await geocodeCabPlace(pickupName) : null);
  const drop = (dLat != null && dLng != null)
    ? { lat: dLat, lng: dLng, name: dropName }
    : await geocodeCabPlace(dropName);
  const honestRefuse = (msg: string) => res.status(422).send(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Booking link unavailable</title></head>` +
    `<body style="font-family:system-ui,sans-serif;text-align:center;padding-top:12vh;color:#0f172a">` +
    `<h2 style="font-weight:700">${providerLabel} app booking isn't available for this trip</h2>` +
    `<p style="color:#475569">${msg}</p><p><a href="/" style="color:#e11d48;font-weight:700">Back to Try1Second</a></p></body></html>`);
  if (!drop) return honestRefuse('We could not resolve the drop location to coordinates, and nothing is simulated here. Please open the provider app directly.');
  const url = provider === 'uber'
    ? buildUberBookUrl({ cfg, pickup, drop })
    : (pickup ? buildOlaBookUrl({ cfg, pickup, drop }) : null);
  if (!url) return honestRefuse(
    provider === 'uber' && !pickup
      ? 'We could not resolve your pickup location. Please open the app directly.'
      : 'In-app booking for this provider is currently disabled by the admin. Please try again later.');
  // createMaskingPointer already returns the full masked path (/api/out?t=...).
  const pointer = createMaskingPointer(url, { offerId: String(req.query.offerId || ''), direct: true });

  // Owner 23 Oct ("deeplink site pr le jaa raha hai, app pr jana tha"): our
  // Flutter app must land in the NATIVE Uber/Ola app, not a browser tab that
  // ends on the mobile site. With ?json=1 the app gets the provider's app
  // scheme URL (opens the installed app with the trip prefilled) plus the
  // tracked pointer as the honest fallback when the app is not installed.
  // The click is still recorded server-side here (same as the 302 flow) so
  // affiliate/analytics parity holds.
  if (wantsJson) {
    const appUrl = provider === 'uber'
      ? buildUberAppSchemeUrl({ cfg, pickup, drop })
      : provider === 'ola' && pickup ? buildOlaAppSchemeUrl({ cfg, pickup, drop }) : null;
    try {
      const rawTok = pointer.startsWith('/api/out?t=') ? decodeURIComponent(pointer.slice('/api/out?t='.length)) : pointer;
      const resolved = resolveMaskingPointer(rawTok);
      if (resolved) {
        const dl = await buildSecureDeeplink(resolved.destination);
        await recordPointerClick(resolved.destination, resolved.offerId, dl.network);
      }
    } catch { /* tracking best-effort: the app launch still proceeds honestly */ }
    return res.json({
      success: true,
      provider,
      appUrl,
      webUrl: pointer.startsWith('http') ? pointer : `${req.protocol}://${req.get('host')}${pointer}`,
    });
  }
  res.redirect(302, pointer.startsWith('/api/out') ? pointer : `/api/out?t=${encodeURIComponent(pointer)}`);
});

/**
 * App-open bridge (owner 27 Oct: "jo app pr available hai jaise uber, ola, rapido
 * unko app level mai deeplink kro"). Tries the NATIVE scheme first, then offers the
 * merchant's web page. Only cab-app schemes are accepted, the click is recorded
 * server-side like /api/out, and the destination is never echoed as raw HTML.
 */
apiRouter.get('/app-open', async (req, res) => {
  const scheme = String(req.query.s || '');
  const web = String(req.query.w || '');
  const offerId = req.query.o ? String(req.query.o) : undefined;
  if (!isCabAppScheme(scheme)) return res.status(400).send('Unsupported app link');
  const webCheck = validateDestination(web);
  const safeWeb = webCheck.valid ? web : 'https://www.try1second.com/';
  // Keep tracking identical to /api/out (network/affiliate attaches on the web leg).
  let tracked = safeWeb;
  try { tracked = (await recordPointerClick(safeWeb, offerId, 'cab_app')) || safeWeb; } catch { /* tracking is best-effort */ }
  // Owner 27 Oct: the cab exit page earns too — same ad unit as /redirect, so one
  // link carries the affiliate leg AND AdSense.
  let adHtml = '';
  try { adHtml = await adBlockHtml('app_open_interstitial'); } catch { /* no ad configured: page still works */ }
  const appName = (scheme.split('://')[0] || 'app').replace(/^olacabs$/, 'ola');
  const esc = (x: string) => x.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Opening ${esc(appName)}…</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#fff;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;text-align:center;padding:24px}
.card{max-width:380px}.btn{display:block;margin-top:18px;background:#E11D48;color:#fff;text-decoration:none;font-weight:800;padding:14px 18px;border-radius:12px}
.muted{color:#94a3b8;font-size:13px;margin-top:10px}.ad{margin-top:18px;background:#fff;border-radius:12px;padding:8px;color:#0f172a}</style></head><body><div class="card">
<h2 style="margin:0 0 6px">Opening ${esc(appName)}</h2>
<p class="muted">Handing your pickup and drop to the ${esc(appName)} app…</p>
<a class="btn" href="${esc(tracked)}">Continue on the website</a>
${adHtml ? `<div class="ad">${adHtml}</div>` : ''}
<p class="muted">Fare and availability are shown by ${esc(appName)} itself.</p>
</div>
<script>
  var scheme = ${JSON.stringify(scheme)};
  var web = ${JSON.stringify(tracked)};
  var fell = false;
  function goWeb(){ if(!fell){ fell = true; location.href = web; } }
  setTimeout(goWeb, 1600);
  try { location.href = scheme; } catch (e) { /* fallback timer handles it */ }
</script></body></html>`);
});

apiRouter.get('/out', async (req, res) => {
  // Owner 8 Dec: a saved grocery basket outlives the 24 h pointer TTL, so every Order tap from a
  // cart older than a day opened "This link has expired" instead of the partner. Fall back to the
  // bounded grace resolver, which only accepts a token whose signature is still ours; the
  // destination is re-validated below exactly like a fresh one.
  const token = String(req.query.t || '');
  const resolved = resolveMaskingPointer(token) || resolveMaskingPointerGrace(token);
  if (!resolved) return res.status(410).send('This link has expired. Please search again for a fresh link.');
  // Registry-fed / admin-partner destinations carry trusted provenance (pointer
  // stamped at creation) — their merchant bridge pages may embed a url= param.
  // Movie exits (owner 29 Oct): a movie row stores the seat/showtime URL captured at scrape
  // time - date and per-show session included - so clicking it later opened BookMyShow's
  // "Sorry! Booking is now closed". Rewrite the buy-date to the date the user can still buy
  // for (today IST, or tomorrow once today's counters close) and drop a session bound to an
  // older day, so the platform's own live showtime list - and from there its seat screen - is
  // what opens.
  // OWNER 17 Nov (Air India "SEARCH_DETAILS_NOT_FOUND"): a pointer minted before the repair still opens a dead
  // airline search shell. Repair runs again at click time, so an already-cached card or an installed app that still
  // holds the old token lands on the airline's live booking widget instead of an error page.
  const freshDestination = await refreshSeatDestination(repairAirlineDeepLink(resolved.destination)).catch(() => repairAirlineDeepLink(resolved.destination));
  const check = validateDestination(freshDestination, { allowEmbeddedRedirect: resolved.trusted === true });
  if (!check.valid) {
    log.warn('Api', 'Out pointer refused', { reason: check.reason });
    return res.status(400).send(
      `<!doctype html><html><head><meta charset="utf-8"><title>Link not verified</title></head>` +
      `<body style="font-family:system-ui,sans-serif;text-align:center;padding-top:15vh;color:#0f172a">` +
      `<h2 style="font-weight:700">This link couldn't be verified</h2>` +
      `<p style="color:#475569">For your safety we didn't open it (${check.reason}).</p>` +
      `<p><a href="/" style="color:#e11d48;font-weight:700">Search again on Try1Second</a></p></body></html>`);
  }
  const dl = await buildSecureDeeplink(freshDestination, { vertical: resolved.vertical });
  await recordPointerClick(freshDestination, resolved.offerId, dl.network);
  // Funnel step 3 (owner 19 Nov): the user actually left for the merchant. Recorded server-side because
  // this is the only place that knows an exit really happened - a card click that never lands here is
  // exactly the drop-off the growth work needs to see.
  const exitUserId = await optionalUserId(req);
  void recordEvents([{
    event: 'outbound_click',
    sessionId: sessionKeyOf(req),
    vertical: String(resolved.vertical || ''),
    itemId: String(resolved.offerId || ''),
    seller: String(dl.network || ''),
    // OWNER 22 Nov: the app now hands its exits to the phone's own browser, so the UA is a plain Chrome one and the
    // exit was filed as 'web'. An app exit carries `app=1` on the pointer, which is the only reliable marker, so it
    // counts as android here. Without this the funnel cannot tell app revenue from web revenue at all.
    platform: String(req.query.app || '') === '1' || isInAppWebView(req.headers['user-agent']) ? 'android' : 'web',
  }], { userId: exitUserId }).catch(() => 0);
  // OWNER 19 Nov: leaving for a merchant is the qualified action a referral award waits for, so the
  // referee's pending referral is settled here (idempotent, and never on the redirect's critical path).
  if (exitUserId) void qualifyReferral(exitUserId, 'outbound_click', getStore()).catch(() => null);
  // Monetizable exit (owner 23 Oct): real browsers land on the /redirect
  // interstitial (4s countdown + AdSense above the fold), then hop to the
  // merchant. In-app webviews (our Flutter app) skip it — AdSense for Content
  // must not render inside an application webview, and app exits stay instant.
  // Owner 30 Oct (app-to-app): when the destination is still on the partner's OWN host we
  // know their Play app. Builds that can hand `intent://` to the OS (marker >= 1.9) get the
  // package-targeted intent with our tracked URL as browser_fallback_url, so the partner app
  // opens when installed and the same paid link opens otherwise. Older installs and iOS keep
  // the instant plain redirect: their webview blocks non-http navigations.
  // OWNER 16 Nov: "visit/book dabane pr partner site ni khul raha, apni hi site (ecommerce) mai chala jata hai".
  // Root cause measured on production: the app launches exits in a Chrome Custom Tab, whose user agent is an
  // ordinary Chrome mobile one, so this handler did not recognise the app and sent it to the /redirect
  // interstitial - four seconds parked on our own page before the partner loaded. The API now marks the exits it
  // hands to the app (`app=1`, stamped server-side, so every install benefits without a rebuild) and this flag
  // counts exactly like a webview: straight to the partner, tracking intact, no interstitial.
  // OWNER 19 Nov ("Nearby me Visit/book dabane se partner site ni khulti, Try1Second ke andar hi reh jata hai"):
  // a Nearby card exit is a DISCOVERY hop, not a checkout, so it must never park the user on our own interstitial.
  // The interstitial branch is what kept them on a Try1Second page (4s countdown) whenever the request was not
  // recognised as the app - an older cached list, a Custom Tab whose UA reads as plain Chrome, or a relayed
  // request. The pointer already carries the vertical, so Nearby is sent straight to the partner (tracking and
  // the affiliate wrap intact) whatever the user agent says.
  // OWNER 22 Nov ("nearby vertical mai visit/book ka try1second ke andar hi redirect hota hai, usko site ke bahar
  // redirect kro jaise baki vertical mai hota hai"). MEASURED root cause: the app's AndroidManifest declares
  // autoVerify App Links for try1second.com, so handing `/api/out?t=...` to the OS (ACTION_VIEW) does not open a
  // browser at all - Android routes it back into OUR OWN app. Nearby was the only card that launched the raw
  // masking pointer, so it was the only vertical that never left. `json=1` lets a client ask for the resolved
  // destination (tracking, affiliate wrap, repair and validation already applied below) so it can hand the
  // PARTNER url to the OS, which no App Link of ours can claim.
  if (String(req.query.json || '') === '1') {
    return res.json({ success: true, url: dl.trackingUrl, destination: freshDestination });
  }
  const isNearbyExit = String((resolved as any).vertical || '') === 'nearby' || (resolved as any).direct === true;
  const fromApp = String(req.query.app || '') === '1' || isNearbyExit || isInAppWebView(req.headers['user-agent']);
  if (fromApp) {
    // Owner 2 Nov (FINAL RULE): "muje sb verticals pr hr website redirection pr aisa hi
    // chaiye results app mai" — EVERY merchant exit, in EVERY vertical, must load inside the
    // app's own browser (dark header, hidden URL). The old app-to-app intent hop is gone from
    // the webview path for good: it handed `intent://…package=<partner>…` to the OS, which
    // opened the partner app or (when that app is missing) CHROME with the fallback URL — a
    // plain browser tab that lost our header and the tracked flow (owner's screenshots).
    // The tracked https URL is loaded directly, so /api/out tracking, the affiliate wrap and
    // the in-app chrome all stay intact for flights, hotels, bus, cab, movies, food, grocery,
    // ecommerce, loans, insurance, credit cards and accounts alike.
    res.redirect(302, dl.trackingUrl);
    return;
  }
  // Owner 23 Oct: the interstitial shows ONLY the ORIGINAL merchant the user
  // picked (e.g. "agoda.com") — never the affiliate converter domain that
  // buildSecureDeeplink may have hopped to (linkinr.com, fktr.in, ...).
  let partnerHost = '';
  try { partnerHost = new URL(freshDestination).hostname.replace(/^www\./, ''); } catch { /* pointer already validated */ }
  // Owner 23 Oct ("app pr jana tha"): cab exits get the provider's native app
  // scheme (uber:// / olacabs://) into the interstitial so a browser user can
  // hop straight into the installed app; non-cab destinations unchanged.
  let cabScheme: string | null = null;
  try { cabScheme = cabWebUrlToAppScheme(freshDestination, await getCabDeeplinkConfig()); } catch { /* web-only nicety */ }
  // Owner 30 Oct: the same app hop is offered on the AdSense interstitial as ONE TAP
  // ("Open in the app"), never as an automatic jump — an automatic hop would skip the ad
  // page the earnings depend on. Money-safe: only direct merchant hosts qualify (an
  // affiliate converter hop must stay in the browser or the commission is lost).
  let appIntent: string | null = null;
  try {
    const direct = directAppTarget(freshDestination);
    // Ticketing partners keep the plain web flow even on the interstitial: a booking is a
    // multi-step seat-selection journey, so no "Open in the app" hop is offered for them.
    if (direct && isAndroid(String(req.headers['user-agent'] || '')) && !keepsWebviewExit(freshDestination)) {
      appIntent = androidIntentUrl(direct, dl.trackingUrl);
    }
  } catch { /* web-only nicety */ }
  res.redirect(302, `/redirect?k=${createInterstitialPointer(dl.trackingUrl, partnerHost, cabScheme, appIntent)}`);
});

// ---- Manual coupons / offers / cashback for the exit page (owner 27 Oct) ----
// Public read: the /redirect interstitial asks for the promos of the merchant the user is
// leaving for, so the coupon sits right next to the AdSense unit. Codes are public
// marketing material, no user data involved.
apiRouter.get('/promo-offers', async (req, res) => {
  try {
    const { promosForMerchant } = await import('../marketing/promoOffers');
    const merchant = String((req.query as any).merchant || '').slice(0, 160);
    const limit = Math.min(5, Math.max(1, Number((req.query as any).limit) || 3));
    const offers = merchant ? await promosForMerchant(merchant, limit) : [];
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json({ success: true, offers });
  } catch { res.json({ success: true, offers: [] }); }
});

/** Copy tracking: how many users copied a code (owner wants honest numbers). */
apiRouter.post('/promo-offers/:id/copy', async (req, res) => {
  try {
    const { bumpPromoCounter } = await import('../marketing/promoOffers');
    await bumpPromoCounter(Number(req.params.id), 'copies');
    res.json({ success: true });
  } catch { res.json({ success: false }); }
});

// ============ Auth ============
apiRouter.post('/auth/register', async (req, res) => {
  const r = await registerUser(String(req.body.email || ''), String(req.body.password || ''), req.body.displayName);
  if (!r.ok) return res.status(400).json({ success: false, error: r.error });
  // Owner 23 Oct: signup with a referral code (?ref=T1S-XXXXXX) credits the
  // referrer +1 point immediately. applyReferralCode is once-per-account.
  const refCode = String(req.body.refCode || '').trim();
  if (refCode && r.userId) {
    try {
      const { applyReferralCode } = await import('../rewards/rewardsEngine');
      const ar = await applyReferralCode(Number(r.userId), refCode);
      if (!ar.ok) log.warn('auth', 'referral_code_apply_failed', { refCode, error: ar.error });
    } catch (e: any) {
      log.warn('auth', 'referral_code_apply_error', { refCode, error: e?.message });
    }
  }
  res.json({ success: true, userId: r.userId });
});

apiRouter.post('/auth/login', async (req, res) => {
  const r = await loginUser(String(req.body.email || ''), String(req.body.password || ''));
  if (!r.ok) return res.status(401).json({ success: false, error: r.error });
  // Owner 23 Oct: sign-in with a referral code credits the referrer +1 point
  // exactly once (accounts that already have a referrer are untouched).
  const refCode = String(req.body.refCode || '').trim();
  if (refCode && r.user) {
    try {
      const { applyReferralCode } = await import('../rewards/rewardsEngine');
      const ar = await applyReferralCode(Number(r.user.id), refCode);
      if (!ar.ok && ar.error && !/already/i.test(String(ar.error))) {
        log.warn('auth', 'referral_code_apply_failed', { refCode, error: ar.error });
      }
    } catch (e: any) {
      log.warn('auth', 'referral_code_apply_error', { refCode, error: e?.message });
    }
  }
  res.json({ success: true, token: r.token, user: r.user });
});

// Find-or-create a passwordless (Google) user and open a session. Shared by web + mobile Google sign-in.
async function signInGoogleUser(claims: { email: string; uid: string; displayName?: string }) {
  const store = getStore();
  let rows = await store.query<any>('SELECT id, email, display_name, role FROM users WHERE email = ?', [claims.email]);
  if (rows.length === 0) {
    await store.execute('INSERT INTO users (email, password_hash, display_name, role, firebase_uid) VALUES (?, NULL, ?, ?, ?)', [
      claims.email, claims.displayName || null, 'user', claims.uid,
    ]);
    rows = await store.query<any>('SELECT id, email, display_name, role FROM users WHERE email = ?', [claims.email]);
  }
  const row = rows[0];
  const token = await issueSessionToken(Number(row.id));
  return { token, row };
}

// ============ Firebase Google sign-in (main-site users) ============
apiRouter.post('/auth/firebase', async (req, res) => {
  if (!settings.firebaseProjectId) {
    return res.status(503).json({ success: false, error: 'Google sign-in is not configured (set FIREBASE_PROJECT_ID)' });
  }
  const idToken = String(req.body?.idToken || '');
  if (!idToken) return res.status(400).json({ success: false, error: 'Missing Google ID token' });

  const result = await verifyFirebaseIdTokenDetailed(idToken);
  if (!result.claims) {
    const { reason, detail } = result;
    log.warn('FirebaseAuth', `Google sign-in rejected (${reason}${detail ? `: ${detail}` : ''})`);
    const messages: Record<string, [number, string]> = {
      server_not_configured: [503, 'Google sign-in is not configured on the server (FIREBASE_PROJECT_ID)'],
      audience_mismatch: [401, 'Google sign-in rejected: the token belongs to a different Firebase project than the server expects. Check FIREBASE_PROJECT_ID.'],
      issuer_mismatch: [401, 'Google sign-in rejected: token issuer is not Firebase for this project.'],
      expired: [401, 'Google session expired. Please sign in again.'],
      clock_skew: [500, 'Server clock is out of sync with Google. Please retry in a minute.'],
      certs_unreachable: [502, 'Could not download Google verification certificates from the server. Please retry.'],
      unknown_signing_key: [401, 'Google signing key not recognized (certificates may have rotated). Please retry.'],
      bad_signature: [401, 'Google token signature failed verification.'],
      malformed: [400, 'Google sign-in token was malformed.'],
      bad_claims: [401, 'Google sign-in token is missing required claims.'],
    };
    const [status, error] = messages[reason] ?? [401, 'Google sign-in could not be verified'];
    return res.status(status).json({ success: false, error, reason });
  }
  const claims = result.claims;

  try {
    const { token, row } = await signInGoogleUser(claims);
    // Owner 23 Oct: sign-in with a referral code (web ?ref=T1S-XXXXXX) credits
    // the referrer +1 point exactly once per account.
    const refCode = String(req.body?.refCode || '').trim();
    if (refCode) {
      try {
        const { applyReferralCode } = await import('../rewards/rewardsEngine');
        const ar = await applyReferralCode(Number(row.id), refCode);
        if (!ar.ok) log.warn('FirebaseAuth', 'referral_code_apply_failed', { refCode, error: ar.error });
      } catch (e: any) {
        log.warn('FirebaseAuth', 'referral_code_apply_error', { refCode, error: e?.message });
      }
    }
    res.json({ success: true, token, user: { id: Number(row.id), email: row.email, role: row.role, displayName: row.display_name || claims.displayName || undefined } });
  } catch (err) {
    log.error('FirebaseAuth', `Account provisioning failed: ${(err as Error).message}`);
    res.status(500).json({ success: false, error: 'Google sign-in verified, but creating your account failed on the server. Please try again shortly.', reason: 'account_provisioning_failed' });
  }
});

// Who am I? — restores a session after page reload
// ============ Google sign-in for the mobile app (Google ID token, no Firebase SDK) ============
apiRouter.post('/auth/google-mobile', async (req, res) => {
  if (!settings.googleOauthClientIds.length) {
    return res.status(503).json({ success: false, error: 'Mobile Google sign-in is not configured (set GOOGLE_OAUTH_CLIENT_IDS)' });
  }
  const idToken = String(req.body?.idToken || '');
  if (!idToken) return res.status(400).json({ success: false, error: 'Missing Google ID token' });
  const claims = await verifyGoogleIdToken(idToken);
  if (!claims) return res.status(401).json({ success: false, error: 'Google sign-in could not be verified' });

  try {
    const { token, row } = await signInGoogleUser(claims);
    // Owner 23 Oct: mobile Google sign-in with a referral code credits the
    // referrer +1 point exactly once per account.
    const refCode = String(req.body?.refCode || '').trim();
    if (refCode) {
      try {
        const { applyReferralCode } = await import('../rewards/rewardsEngine');
        const ar = await applyReferralCode(Number(row.id), refCode);
        if (!ar.ok) log.warn('GoogleAuth', 'referral_code_apply_failed', { refCode, error: ar.error });
      } catch (e: any) {
        log.warn('GoogleAuth', 'referral_code_apply_error', { refCode, error: e?.message });
      }
    }
    res.json({ success: true, token, user: { id: Number(row.id), email: row.email, role: row.role, displayName: row.display_name || claims.displayName || undefined, picture: claims.picture } });
  } catch (err) {
    log.error('GoogleAuth', `Account provisioning failed: ${(err as Error).message}`);
    res.status(500).json({ success: false, error: 'Google sign-in verified, but creating your account failed on the server. Please try again shortly.', reason: 'account_provisioning_failed' });
  }
});

apiRouter.get('/auth/me', authMiddleware, requireAuth, async (req, res) => {
  const user = (req as any).user;
  res.json({ success: true, user: { id: user.id, email: user.email, role: user.role, displayName: user.displayName || undefined } });
});

// ============ Admin email-OTP login (Resend) ============
apiRouter.post('/auth/otp/request', async (req, res) => {
  const r = await requestAdminOtp(String(req.body.email || ''));
  if (!r.ok) return res.status(429).json({ success: false, error: r.error });
  // Generic success (enumeration-safe); delivery problems are surfaced only as a generic retry message.
  res.json({ success: true, message: 'If the address is an admin account, a login code has been sent.' });
});

apiRouter.post('/auth/otp/verify', async (req, res) => {
  const r = await verifyAdminOtp(String(req.body.email || ''), String(req.body.code || ''));
  if (!r.ok) return res.status(401).json({ success: false, error: r.error });
  const email = r.email!;
  const store = getStore();
  let rows = await store.query<any>('SELECT id, email, display_name, role FROM users WHERE email = ?', [email]);
  // Bootstrap: the configured ADMIN_EMAIL becomes the admin account on first OTP login.
  if (rows.length === 0 && settings.adminEmails.includes(email)) {
    await store.execute('INSERT INTO users (email, password_hash, display_name, role) VALUES (?, ?, ?, ?)', [
      email, `otp-only$${crypto.randomBytes(16).toString('hex')}`, 'Owner Admin', 'admin',
    ]);
    rows = await store.query<any>('SELECT id, email, display_name, role FROM users WHERE email = ?', [email]);
  }
  if (rows.length === 0 || rows[0].role !== 'admin') return res.status(403).json({ success: false, error: 'Not an admin account' });
  const u = rows[0];
  const token = await issueSessionToken(Number(u.id));
  res.json({ success: true, token, user: { id: Number(u.id), email: u.email, role: u.role, displayName: u.display_name || undefined } });
});

// Break-glass admin sign-in (owner 11 Nov): ADMIN_RECOVERY_CODE instead of an emailed OTP, so a dead or
// unconfigured mail provider can never lock the owner out of /admininsta.
apiRouter.post('/auth/otp/recovery', async (req, res) => {
  const r = await verifyAdminRecovery(String(req.body.email || ''), String(req.body.code || ''));
  if (!r.ok) return res.status(401).json({ success: false, error: r.error });
  const email = r.email!;
  const store = getStore();
  let rows = await store.query<any>('SELECT id, email, display_name, role FROM users WHERE email = ?', [email]);
  if (rows.length === 0 && settings.adminEmails.includes(email)) {
    await store.execute('INSERT INTO users (email, password_hash, display_name, role) VALUES (?, ?, ?, ?)', [
      email, `otp-only$${crypto.randomBytes(16).toString('hex')}`, 'Owner Admin', 'admin',
    ]);
    rows = await store.query<any>('SELECT id, email, display_name, role FROM users WHERE email = ?', [email]);
  }
  if (rows.length === 0 || rows[0].role !== 'admin') return res.status(403).json({ success: false, error: 'Not an admin account' });
  const u = rows[0];
  const token = await issueSessionToken(Number(u.id));
  res.json({ success: true, token, user: { id: Number(u.id), email: u.email, role: u.role, displayName: u.display_name || undefined } });
});

// ============ Device egress pool (our users' phones as residential egress) ============
/**
 * OWNER 8 Dec 2026: "residential proxy hai ni apne paas ... humere paas 500 user hai android mai real user".
 *
 * These three endpoints are the whole client contract, and they sit BEFORE the auth wall on purpose: a phone must be
 * able to help without signing in, and nothing here is tied to an account. Identity is an HMAC of the device key, so
 * the pool can rotate and score without knowing who anyone is. A device only ever receives a URL from OUR partner
 * allowlist, with headers WE wrote, and reports back the bytes it got.
 *
 * Public by design, safe by construction:
 *   - `/egress/register` needs nothing but a device key; it returns the device's own bearer.
 *   - `/egress/job` long-polls only while the app is open, on Wi-Fi, above the battery floor, under the hourly cap.
 *   - `/egress/result` can only answer a job that same device was given.
 */
apiRouter.post('/egress/register', async (req, res) => {
  try {
    const out = registerDevice(req.body || {});
    res.json({ success: true, ...out, pollMs: 8000, maxJobsPerHour: 60, note: 'Opt-in only. Wi-Fi only. Foreground only. No user data ever leaves the phone.' });
  } catch (e: any) {
    res.status(400).json({ success: false, error: String(e?.message || e) });
  }
});

apiRouter.get('/egress/job', async (req, res) => {
  const id = String(req.headers['x-device-id'] || req.query.deviceId || '');
  const token = String(req.headers['x-device-token'] || req.query.token || '');
  if (!id || !verifyDeviceToken(id, token)) return res.status(401).json({ success: false, error: 'device token invalid' });
  try {
    const job = await pollJob(id, Number(req.query.waitMs) || 10_000);
    if (!job) return res.json({ success: true, job: null });
    res.json({
      success: true,
      job: {
        id: job.id,
        kind: job.kind,
        ...(job.waitMs ? { waitMs: job.waitMs } : {}),
        // harvest jobs: which page requests the phone should capture (a render returns DOM, a harvest returns endpoints)
        ...(job.want && job.want.length ? { want: job.want } : {}),
        url: job.url,
        method: job.method,
        headers: job.headers,
        body: job.body,
        expiresAt: job.expiresAt,
      },
    });
  } catch (e: any) {
    res.status(500).json({ success: false, error: String(e?.message || e) });
  }
});

apiRouter.post('/egress/result', async (req, res) => {
  const id = String(req.headers['x-device-id'] || req.body?.deviceId || '');
  const token = String(req.headers['x-device-token'] || req.body?.token || '');
  if (!id || !verifyDeviceToken(id, token)) return res.status(401).json({ success: false, error: 'device token invalid' });
  const accepted = completeJob(id, String(req.body?.jobId || ''), {
    status: Number(req.body?.status) || 0,
    body: typeof req.body?.body === 'string' ? req.body.body : '',
    contentType: String(req.body?.contentType || ''),
    error: req.body?.error ? String(req.body.error).slice(0, 200) : undefined,
    tookMs: Number(req.body?.tookMs) || 0,
    // The phone's own response headers (set-cookie above all): the session it earned is reused instead of re-won.
    headers: req.body?.headers && typeof req.body.headers === 'object' ? req.body.headers : undefined,
    // harvest jobs: the data endpoints the page called plus the cookies the edge accepted. Banked as a recipe so
    // curl_cffi can replay the seller's own endpoint for every later search without a browser.
    harvest: req.body?.harvest && typeof req.body.harvest === 'object' ? req.body.harvest : undefined,
  });
  res.json({ success: accepted });
});

// Owner-only view of the pool (no identities: devices are HMACs, never keys or numbers).
apiRouter.get('/egress/stats', async (req, res) => {
  res.json({ success: true, ...harvestStatus(), ...devicePoolStatus() });
});

// ============ Rewards: referrals & spins (Section 18) ============
apiRouter.use(authMiddleware);

apiRouter.get('/rewards/me', requireAuth, async (req, res) => {
  const user = (req as any).user;
  res.json({
    success: true,
    validPoints: await validPointBalance(user.id),
    availableEligibilities: await eligibleSpinCount(user.id),
    pointsPerSpinEligibility: 100,
    rules: {
      oneValidReferral: 'exactly one point',
      eligibility: '100 valid points grant one spin eligibility',
      resultVisibility: 'spin results are visible only to you',
      noCashbackWallet: true,
      noCashbackWithdrawal: true,
      noPointsToCash: true,
    },
  });
});

apiRouter.post('/rewards/referral', requireAuth, async (req, res) => {
  const user = (req as any).user;
  const refereeId = Number(req.body.refereeId || 0);
  // OWNER 18 Nov (installed app: "Preparing your link..." then "Could not reach the referral engine"):
  // the app's referralLink() helper POSTs this path with an EMPTY body, which used to answer 400
  // 'refereeId is required' - so every installed build got no link at all. With no refereeId this now
  // answers the caller's OWN code and share link (the same payload as GET /me), and the referee path
  // still needs a real id.
  if (!refereeId) {
    try {
      const { ensureReferralCode, referralStats, validPointBalance } = await import('../rewards/rewardsEngine');
      const code = await ensureReferralCode(user.id);
      const stats = await referralStats(user.id);
      const points = await validPointBalance(user.id);
      return res.json({
        success: true,
        code,
        link: `https://www.try1second.com/?ref=${encodeURIComponent(code)}`,
        shareLink: `https://www.try1second.com/r/${encodeURIComponent(code)}`,
        appLink: `https://play.google.com/store/apps/details?id=com.try1second.try1second&referrer=${encodeURIComponent(`ref=${code}`)}`,
        referredCount: stats.referredCount,
        points,
      });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: e?.message || 'referral_unavailable' });
    }
  }
  const r = await registerReferral(user.id, refereeId);
  if (!r.ok) return res.status(400).json({ success: false, error: r.error });
  res.json({ success: true, awarded: r.awarded });
});

// Owner 23 Oct: real referral CODES. GET /me mints the signed-in user's
// T1S-XXXXXX code (idempotent) and returns the share link, referred count and
// point balance; POST /apply credits a friend's code exactly once (+1 valid
// point to the referrer, engine-idempotent).
apiRouter.get('/rewards/referral/me', requireAuth, async (req, res) => {
  try {
    const user = (req as any).user;
    const { ensureReferralCode, referralStats, validPointBalance } = await import('../rewards/rewardsEngine');
    const code = await ensureReferralCode(user.id);
    const stats = await referralStats(user.id);
    const points = await validPointBalance(user.id);
    // OWNER 17 Nov: "refer and earn mai id unique hona chaiye hr user ka, aur user app pr redirect kare".
    // Three links, one code:
    //   shareLink - /r/<code>, the one people actually send. On Android it opens the APP (verified App Links)
    //               and, when the app is not installed, redirects to the Play listing with the code attached as
    //               the install referrer. On desktop/iOS it lands on the site with ?ref=<code>.
    //   appLink   - the Play listing with the referrer, for an explicit "get the app" button.
    //   link      - the plain web link, kept so older builds keep working.
    // The code itself is per-user and minted once (ensureReferralCode, unique index on users.referral_code).
    const shareLink = `https://www.try1second.com/r/${encodeURIComponent(code)}`;
    const appLink = `https://play.google.com/store/apps/details?id=com.try1second.try1second&referrer=${encodeURIComponent(`ref=${code}`)}`;
    res.json({ success: true, code, link: `https://www.try1second.com/?ref=${code}`, shareLink, appLink, referredCount: stats.referredCount, referredByCode: stats.referredByCode, points });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'referral_unavailable' });
  }
});

apiRouter.post('/rewards/referral/apply', requireAuth, async (req, res) => {
  try {
    const user = (req as any).user;
    const { applyReferralCode } = await import('../rewards/rewardsEngine');
    const r = await applyReferralCode(user.id, String(req.body?.code || ''));
    if (!r.ok) return res.status(400).json({ success: false, error: r.error });
    res.json({ success: true, awarded: !!r.awarded, referrerCode: r.referrerCode });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'referral_unavailable' });
  }
});

/**
 * GET /api/rewards/wallet — one call for every client (web + app) to draw the real wallet.
 *
 * OWNER 18 Nov ("100 refer ni hua hai phir v unlock 100-pt spin ho jata hai"): the clients kept their own
 * local point counters, so the wheel unlocked from simulated taps. This is the server truth: points come
 * from referral_point_events, a spin needs 100 of them (spin_eligibilities), and nothing here can be raised
 * by a client.
 */
apiRouter.get('/rewards/wallet', requireAuth, async (req, res) => {
  try {
    const user = (req as any).user;
    const { validPointBalance, eligibleSpinCount, referralStats, ensureReferralCode } = await import('../rewards/rewardsEngine');
    const [points, spinsAvailable, stats, code] = await Promise.all([
      validPointBalance(user.id),
      eligibleSpinCount(user.id),
      referralStats(user.id),
      ensureReferralCode(user.id),
    ]);
    const cost = 100;
    const consumed = spinsAvailable * cost;
    const available = Math.max(0, points - consumed);
    res.json({
      success: true,
      points,
      pointsAvailable: available,
      pointsPerSpin: cost,
      pointsToNextSpin: Math.max(0, cost - (available % cost)),
      spinsAvailable,
      referredCount: stats.referredCount,
      referredByCode: stats.referredByCode,
      code,
      shareLink: `https://www.try1second.com/r/${encodeURIComponent(code)}`,
    });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message || 'wallet_unavailable' });
  }
});

// GET /api/home-banners — dynamic admin-managed banner strips between home
// sections (owner 23 Oct). Wide landscape images; link is a vertical id
// ('movies') or an https URL. Served to web + Flutter app alike.
apiRouter.get('/home-banners', async (req, res) => {
  try {
    // Owner 23 Oct: 24h cache; admin banner edits purge instantly.
    // Owner 24 Oct ("banner ka option reward section aur quick apps mai v
    // do"): ?section=rewards|quickapps serves that section's admin banners;
    // the default remains the mixed home strip (admin + live banners).
    const section = String((req.query as any)?.section || 'home');
    // OWNER 29 OCT (rewards + quick apps cadence): the strip's placement is server config, so
    // every client repeats the banner after the SAME number of results and the owner can
    // retune it from Admin -> Home Banners without a release. Additive field only.
    const { bannerSlotFor } = await import('../home/bannerSlots');
    const slot = await bannerSlotFor(section).catch(() => null);
    const meta = { everyN: slot?.everyN ?? 0, enabled: slot?.enabled !== false, fallbackToHome: slot?.fallbackToHome !== false };
    if (section !== 'home') {
      const banners = await cachedSection(`section-banners:${section}`, () => buildSectionBannersOnly(section));
      res.json({ success: true, banners, slot: meta });
      return;
    }
    const banners = await cachedSection('home:section-banners', buildHomeBannersList);
    res.json({ success: true, banners, slot: meta });
  } catch {
    res.json({ success: true, banners: [] }); // honest: no banners configured
  }
});

const validHex = (x: unknown): x is string => typeof x === 'string' && /^#[0-9a-fA-F]{6}$/.test(x);
/** Owner 24 Oct colourful banners: admin-set gradient pair, else undefined (client falls back per link). */
const bannerGradient = (r: any): [string, string] | undefined =>
  validHex(r.gradient_start) && validHex(r.gradient_end) ? [r.gradient_start as string, r.gradient_end as string] : undefined;

/** Admin-authored banners for ONE section (rewards / quickapps), no live padding. */
async function buildSectionBannersOnly(section: string): Promise<any[]> {
  const rows = await getStore().query<any>('SELECT * FROM home_banners');
  return rows
    .filter((r) => Number(r.is_active ?? 1) === 1)
    .filter((r) => String(r.section || 'home') === section)
    .sort((a, z) => (Number(a.position ?? 0) - Number(z.position ?? 0)) || (Number(a.id) - Number(z.id)))
    .map((r) => ({
      id: Number(r.id),
      imageUrl: String(r.image_url || ''),
      link: String(r.link_url || 'movies'),
      title: r.title ? String(r.title) : null,
      subtitle: r.subtitle ? String(r.subtitle) : null,
      gradient: bannerGradient(r),
    }));
}

/** Admin-authored home_banners rows + live mixed-content section banners. */
async function buildHomeBannersList(): Promise<any[]> {
  try {
    const rows = await getStore().query<any>('SELECT * FROM home_banners');
    // Owner 24 Oct: rows target sections; the home strip keeps only 'home'
    // rows (rewards/quickapps banners must never leak into the home strips).
    const admin = rows
      .filter((r) => Number(r.is_active ?? 1) === 1)
      .filter((r) => String(r.section || 'home') === 'home')
      .sort((a, z) => (Number(a.position ?? 0) - Number(z.position ?? 0)) || (Number(a.id) - Number(z.id)))
      .map((r) => ({
        id: Number(r.id),
        imageUrl: String(r.image_url || ''),
        link: String(r.link_url || 'movies'),
        title: r.title ? String(r.title) : null,
        subtitle: r.subtitle ? String(r.subtitle) : null,
        gradient: bannerGradient(r),
      }));
    // Owner 23 Oct follow-up: the section strips are NOT a movie-only strip —
    // append LIVE mixed-content banners (movies + food + ecom deals) behind the
    // admin-authored ones so every section gap cycles different real content.
    let live: { imageUrl: string; link: string; title: string | null; subtitle: string | null; gradient?: [string, string] }[] = [];
    try {
      const { buildSectionBanners } = await import('../home/heroBanners');
      live = (await buildSectionBanners())
        .filter((b) => b.imageUrl && b.link)
        .map((b) => ({ imageUrl: b.imageUrl, link: b.link, title: b.title, subtitle: b.subtitle, gradient: b.gradient }));
    } catch { /* honest: live pool unavailable, admin banners still serve */ }
    const seen = new Set(admin.map((b) => b.imageUrl));
    return [
      ...admin,
      ...live
        .filter((b) => !seen.has(b.imageUrl))
        .map((b, i) => ({ id: 1_000_000 + i, ...b })),
    ];
  } catch {
    return []; // honest: no banners configured (cached only if the build itself worked)
  }
}

apiRouter.post('/rewards/eligibility/claim', requireAuth, async (req, res) => {
  const user = (req as any).user;
  const r = await claimSpinEligibility(user.id);
  if (!r.ok) return res.status(400).json({ success: false, error: r.error });
  res.json({ success: true, eligibilityId: r.eligibilityId });
});

apiRouter.post('/rewards/spin', requireAuth, async (req, res) => {
  const user = (req as any).user;
  const outcome = await executeSpin(user.id, req.body.idempotencyKey || undefined);
  if (outcome.status === 'NO_ELIGIBILITY') {
    return res.status(400).json({ success: false, error: 'No spin eligibility available (100 valid points required per spin)' });
  }
  if (outcome.status === 'NO_PRIZES') {
    return res.status(503).json({ success: false, error: 'No prizes currently configured with inventory. Your eligibility is preserved.' });
  }
  if (outcome.status === 'ERROR') {
    return res.status(500).json({ success: false, error: 'Spin failed — eligibility preserved, safe to retry' });
  }
  res.json({ success: true, status: outcome.status, spinId: outcome.spinId, prize: outcome.prize });
});

apiRouter.get('/rewards/spin/:spinId', requireAuth, async (req, res) => {
  const user = (req as any).user;
  const r = await getSpinResult(user.id, Number(req.params.spinId));
  if (r.status === 'FORBIDDEN') return res.status(403).json({ success: false, error: 'This spin belongs to another user' });
  if (r.status === 'NOT_FOUND') return res.status(404).json({ success: false, error: 'Spin not found' });
  res.json({ success: true, prize: r.prize });
});

apiRouter.post('/rewards/fulfilment', requireAuth, async (req, res) => {
  const user = (req as any).user;
  const r = await submitFulfilmentDetails(user.id, Number(req.body.spinId || 0), {
    name: String(req.body.name || ''),
    phone: String(req.body.phone || ''),
    location: String(req.body.location || ''),
  });
  if (!r.ok) return res.status(400).json({ success: false, error: r.error });
  res.json({ success: true, message: 'Fulfilment details submitted (visible only to prize fulfilment admins)' });
});

// ============ Bootstrap for the server entrypoint ============
export async function bootstrapBackend(): Promise<void> {
  try {
    const migrations = await runMigrations();
    if (migrations.applied.length > 0) log.info('Bootstrap', `Applied migrations: ${migrations.applied.join(', ')}`);
    // FILE → MYSQL AUTO-IMPORT (self-healing, 21 Oct): production history that
    // accumulated in the file-fallback store (leads, logos, admin users) is
    // imported into MySQL on the first durable boot. Background — never blocks
    // HTTP serving; resumes after a crash (INSERT IGNORE is idempotent).
    import('../common/fileImport').then(({ importFileStoreIntoMysql }) => importFileStoreIntoMysql()).catch((e: any) =>
      log.error('Bootstrap', `file-store import failed: ${e && e.message}`));
  } catch (err: any) {
    // Bad credentials / DB down must not 503 the whole site: degrade to the file store.
    log.error('Bootstrap', `MySQL migrations failed: ${err.code || ''} ${err.message}`);
    // SELF-HEAL (owner 21 Oct, ER_ACCESS_DENIED_ERROR): a co-located Hostinger app
    // is usually granted localhost access only; hPanel's shown hostname/IP in DB_HOST
    // gets denied. Retry with localhost / 127.0.0.1 before giving up on durability.
    if (String(err.code || '').includes('ER_ACCESS_DENIED') || /access denied/i.test(String(err.message || ''))) {
      const recovered = await recoverMysqlWithLocalHost().catch(() => false);
      if (recovered) {
        try {
          const retry = await runMigrations();
          if (retry.applied.length > 0) log.info('Bootstrap', `Applied migrations after localhost self-heal: ${retry.applied.join(', ')}`);
          log.info('Bootstrap', 'MySQL recovered — durable source of truth restored');
          const loaded = await loadSourcesFromDb();
          log.info('Bootstrap', `Sources loaded (db: ${loaded.dbKind}, overlay rows: ${loaded.loaded})`);
          return;
        } catch (e2: any) {
          log.error('Bootstrap', `MySQL still failing after localhost self-heal: ${e2.code || ''} ${e2.message}`);
        }
      }
      // Honest checklist for the owner — exact hPanel steps, no guessing.
      log.warn('Bootstrap', 'MySQL ACCESS DENIED checklist: 1) hPanel > Databases > your DB > check the user is ASSIGNED to this database with ALL PRIVILEGES; 2) re-enter the DB_PASSWORD in the Node.js app env (DB_USER/DB_PASSWORD must match the DB user, not the hPanel login); 3) set DB_HOST=localhost — the app runs on the same server as MySQL; 4) after fixing, restart the Node.js app.');
    }
    log.error('Bootstrap', 'Falling back to file store until DB env vars are fixed and the app is restarted.');
    resetToFileStore();
  }
  const loaded = await loadSourcesFromDb();
  log.info('Bootstrap', `Sources loaded (db: ${loaded.dbKind}, overlay rows: ${loaded.loaded})`);
  await initCache();
}/**
 * Cab partners answer different questions (owner 9 Dec): Uber/Ola/Rapido price a TRIP, Bharat Taxi/InDrive price a
 * CITY. When the trip partners are absent the answer says which shape it is and what to add, so a missing partner is
 * never a mystery - and no fare is ever invented to fill the gap.
 */
function cabShapeNotice(vertical: string, rows: any[], query: string): string {
  if (vertical !== 'cab') return '';
  try {
    const sellers = new Set(rows.map((r) => String(r?.seller || r?.provider || r?.site || '').toLowerCase()));
    const missing = (['uber', 'ola', 'rapido'] as const).filter((p) => ![...sellers].some((n) => n.includes(p)));
    if (!missing.length) return '';
    const label = missing.map((p) => (p === 'ola' ? 'Ola' : p === 'uber' ? 'Uber' : 'Rapido')).join(', ');
    const verb = missing.length > 1 ? 'return' : 'returns';
    // Decide the wording from what the ANSWER actually contains, not from the typed words: a city-only question can be
    // normalised into a route internally, which is how "Indore" ended up with the trip wording. If no trip partner is
    // present at all, the useful next action is to add a drop location.
    const hasTripRows = rows.some((r) => /uber|ola|rapido/i.test(String(r?.seller || r?.provider || r?.site || '')));
    void query;
    return hasTripRows
      ? `${label} could not price this exact trip just now (both pickup and drop must resolve). The city partners below are live; ${label} ${verb} on the next scan.`
      : `Add a drop location to compare ${label} for this trip - they price a full trip, not a city. City partners (Bharat Taxi, InDrive) are live below.`;
  } catch {
    return '';
  }
}


