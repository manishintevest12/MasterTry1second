/**
 * PLAN MY TRIP - background jobs.
 *
 * OWNER 2 Dec: "ye feature 5 min lega aisa bol kr customer ko message de do, aur background mai ye pdf banta
 * rahe phir jb download ready ho jaye tho download ka option button ke saath v aa jaye. aur customer ko
 * notification v aa jaye."
 *
 * So the request no longer waits for the document. It returns a job immediately, the plan and the PDF are
 * built off the request, and the client polls a small status endpoint until the download is ready.
 *
 * State lives in the shared cache (L1 memory + L2 Redis when configured) rather than a module map, because
 * production runs several Passenger instances: a poll must be able to land on any of them. A job whose state
 * cannot be found is reported as still building for a bounded window, never as a failure.
 */
import { cacheGet, cachePut } from '../common/cache';
import { log } from '../common/logger';
import { planTrip, type TripInput, type TripPlan } from './tripPlanner';
import { renderTripPdf } from './tripPdf';
import { sightImages } from './tripImages';

export type TripJobStatus = 'building' | 'ready' | 'failed';

export interface TripJobView {
  jobId: string;
  status: TripJobStatus;
  /** Honest ceiling the UI quotes to the customer: a cold price read plus the PDF. */
  etaSec: number;
  /** Seconds the job has been running, so the UI can show real progress instead of a fake bar. */
  elapsedSec: number;
  destination: string;
  days: number;
  /** Present only when status is 'ready'. */
  fileName?: string;
  title?: string;
  total?: number;
  source?: string;
  pdfBase64?: string;
  error?: string;
}

interface TripJobRecord {
  jobId: string;
  status: TripJobStatus;
  startedAt: number;
  finishedAt?: number;
  destination: string;
  days: number;
  fileName?: string;
  title?: string;
  total?: number;
  source?: string;
  pdfBase64?: string;
  error?: string;
}

const JOB_TTL_SEC = 45 * 60;
const ETA_SEC = 300;
const keyOf = (id: string) => `trip:job:${id}`;

function idOf(): string {
  return `tj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function view(r: TripJobRecord): TripJobView {
  const elapsedSec = Math.max(0, Math.round(((r.finishedAt || Date.now()) - r.startedAt) / 1000));
  return {
    jobId: r.jobId,
    status: r.status,
    etaSec: ETA_SEC,
    elapsedSec,
    destination: r.destination,
    days: r.days,
    ...(r.status === 'ready'
      ? { fileName: r.fileName, title: r.title, total: r.total, source: r.source, pdfBase64: r.pdfBase64 }
      : {}),
    ...(r.status === 'failed' ? { error: r.error || 'The plan could not be built.' } : {}),
  };
}

async function save(rec: TripJobRecord): Promise<void> {
  cachePut(keyOf(rec.jobId), rec, JOB_TTL_SEC, JOB_TTL_SEC);
}

/** Start a job and return its first view immediately; the work continues after the response is sent. */
export async function startTripJob(input: TripInput): Promise<TripJobView> {
  const rec: TripJobRecord = {
    jobId: idOf(),
    status: 'building',
    startedAt: Date.now(),
    destination: input.destination,
    days: input.days,
  };
  await save(rec);
  // Deliberately not awaited: the response must reach the customer now, the PDF builds in the background.
  void (async () => {
    try {
      const plan: TripPlan = await planTrip(input);
      // Photos of the sights the plan actually names, so the quotation looks like the trip it describes.
      const photoNames = plan.itinerary
        .flatMap((d) => d.activities.map((a) => a.name))
        .filter((n) => !/transfer|check in|check out|free evening|local sightseeing|^arrive|^depart/i.test(n));
      const photos = await sightImages(photoNames, 7);
      const pdf = await renderTripPdf(plan, photos);
      const safeName = `Try1Second-${input.destination.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'Trip'}-${input.days}D.pdf`;
      const done: TripJobRecord = {
        ...rec,
        status: 'ready',
        finishedAt: Date.now(),
        fileName: safeName,
        title: plan.title,
        total: plan.budget.total,
        source: plan.source,
        pdfBase64: pdf.toString('base64'),
      };
      await save(done);
      log.info('Trip', 'job ready', { jobId: rec.jobId, ms: Date.now() - rec.startedAt, bytes: pdf.length });
    } catch (e: any) {
      const failed: TripJobRecord = { ...rec, status: 'failed', finishedAt: Date.now(), error: 'The plan could not be built. Please try again.' };
      await save(failed);
      log.warn('Trip', 'job failed', { jobId: rec.jobId, error: String(e?.message || e).slice(0, 160) });
    }
  })();
  return view(rec);
}

/** Poll one job. Unknown ids are reported as still building so a poll on another instance is not a failure. */
export async function readTripJob(jobId: string): Promise<TripJobView | null> {
  const id = String(jobId || '').trim();
  if (!/^tj_[a-z0-9_]{4,40}$/.test(id)) return null;
  const { value } = await cacheGet<TripJobRecord>(keyOf(id));
  if (!value) return { jobId: id, status: 'building', etaSec: ETA_SEC, elapsedSec: 0, destination: '', days: 0 };
  return view(value);
}
