/**
 * HOT-PATH INDEXES (owner 4 Dec: "increase the speed of flutter app, server and everything now").
 *
 * MEASURED CAUSE, not a guess: the production database is ~2.8 GB and the only indexes it carries are the primary
 * keys. Every catalogue read is therefore a full table scan plus a filesort:
 *
 *   SELECT ... FROM offers WHERE vertical = ? AND validation_status != 'INVALID'
 *          [AND location_city = ?] ORDER BY fetched_at DESC LIMIT 50
 *
 * With no index on (vertical, validation_status, fetched_at) MySQL reads the whole offers table to answer the first
 * paint of every search, and the same happens for the warm sweeps, /api/ready, the SEO snapshots and the coverage
 * report. That is the single biggest server-side latency lever there is, and it costs nothing at request time once
 * the index exists.
 *
 * HOW THIS RUNS: one index per pass, in the background, under the background singleton, never inside a request. Each
 * pass logs the table, the columns, how long it took and the new table size, so a slow build on shared hosting is
 * visible instead of mysterious. Nothing here changes data: CREATE INDEX only. If the host refuses (read-only during
 * a size emergency) the pass is skipped and the hourly retention loop retries later.
 */
import { getStore } from '../common/db';
import { log } from '../common/logger';

interface HotIndex {
  table: string;
  name: string;
  columns: string;
  /** why this index exists, in the log so nobody drops it later */
  why: string;
}

/**
 * Ordered cheapest-and-most-valuable first: the catalogue read that paints every search comes first.
 */
const HOT_INDEXES: HotIndex[] = [
  {
    table: 'offers',
    name: 'idx_offers_vertical_status_fresh',
    columns: 'vertical, validation_status, fetched_at',
    why: 'every catalogue lookup filters vertical+status and orders by fetched_at',
  },
  {
    table: 'offers',
    name: 'idx_offers_city_vertical',
    columns: 'location_city, vertical, fetched_at',
    why: 'city-scoped catalogue floor (hotels, grocery, food, cab)',
  },
  {
    table: 'offers',
    name: 'idx_offers_source_fresh',
    columns: 'source_id, fetched_at',
    why: 'per-source health/coverage counts and the slow-source warmer',
  },
  {
    table: 'offers',
    name: 'idx_offers_fetched',
    columns: 'fetched_at',
    why: 'age-out prune and freshness gates',
  },
  {
    table: 'searches',
    name: 'idx_searches_created',
    columns: 'created_at',
    why: 'boot-warm top queries (7-day group) and the search prune',
  },
  {
    table: 'price_history',
    name: 'idx_price_history_captured',
    columns: 'captured_at',
    why: 'retention prune and price-drop lookups',
  },
  {
    table: 'source_evidence',
    name: 'idx_evidence_fetched',
    columns: 'fetched_at',
    why: 'retention prune and evidence freshness',
  },
];

async function indexExists(table: string, name: string): Promise<boolean> {
  const rows: any[] = await getStore().query(
    `SELECT COUNT(*) AS n FROM information_schema.statistics
      WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?`,
    [table, name],
  );
  const first = Array.isArray(rows) ? rows[0] : (rows as any)?.[0];
  return Number(first?.n || 0) > 0;
}

async function tableExists(table: string): Promise<boolean> {
  const rows: any[] = await getStore().query(
    `SELECT COUNT(*) AS n FROM information_schema.tables
      WHERE table_schema = DATABASE() AND table_name = ?`,
    [table],
  );
  const first = Array.isArray(rows) ? rows[0] : (rows as any)?.[0];
  return Number(first?.n || 0) > 0;
}

export interface IndexReport {
  created: string[];
  skipped: string[];
  failed: Array<{ name: string; error: string }>;
  missing: string[];
}

/**
 * Create at most `max` missing indexes this pass. Returns a report so /api/admin/live-health can show progress.
 */
export async function ensureHotIndexes(max = 1): Promise<IndexReport> {
  const report: IndexReport = { created: [], skipped: [], failed: [], missing: [] };
  const store = getStore();
  if (store.kind !== 'mysql') return report;

  let made = 0;
  for (const idx of HOT_INDEXES) {
    try {
      if (!(await tableExists(idx.table))) continue;
      if (await indexExists(idx.table, idx.name)) {
        report.skipped.push(idx.name);
        continue;
      }
      report.missing.push(idx.name);
      if (made >= max) continue;
      const started = Date.now();
      await store.execute(`CREATE INDEX \`${idx.name}\` ON \`${idx.table}\` (${idx.columns})`);
      made += 1;
      report.created.push(idx.name);
      log.info('Indexes', `Created ${idx.name} on ${idx.table}(${idx.columns}) in ${Date.now() - started} ms`, {
        why: idx.why,
      });
    } catch (e: any) {
      const error = String(e?.message || e).slice(0, 160);
      // "Duplicate key name" means another instance won the race: that is success, not failure.
      if (/duplicate key name/i.test(error)) {
        report.skipped.push(idx.name);
        continue;
      }
      report.failed.push({ name: idx.name, error });
      log.warn('Indexes', `Could not create ${idx.name}`, { error });
    }
  }
  if (report.created.length) {
    log.info('Indexes', `Hot-path index pass done (${report.created.length} created, ${report.missing.length} still missing)`);
  }
  return report;
}

/**
 * Boot entry: walk the missing indexes one at a time, spaced out so a shared-hosting CPU guard never sees a spike.
 * Called from the background singleton only, after the app is already serving.
 */
export async function startHotIndexBuilder(): Promise<void> {
  /**
   * MEASURED ON PRODUCTION, 4 Dec (this is why the cadence is not a constant): building the second index while the
   * site served traffic took hotels "Goa" from 1.26 s to 7.85 s and grocery from 0.31 s to 4.20 s, because a CREATE
   * INDEX on the 2.8 GB offers table is minutes of disk I/O on a shared host. So:
   *   - the ONE index that pays for itself immediately (the search paint) is built right after boot;
   *   - every other index waits for a quiet window, T1S_INDEX_SLOW_MS apart (default 6 h), one per pass;
   *   - /api/admin/live-health always reports what is missing, so an operator can build the rest deliberately.
   */
  const slowEvery = Math.max(60 * 60_000, Number(process.env.T1S_INDEX_SLOW_MS) || 6 * 3600_000);
  const first = async (): Promise<boolean> => {
    try {
      const report = await ensureHotIndexes(1);
      if (!report.missing.length) {
        log.info('Indexes', 'All hot-path indexes present — no further passes');
        return true;
      }
    } catch (e: any) {
      log.debug('Indexes', 'index pass skipped', { error: String(e?.message || e).slice(0, 120) });
    }
    return false;
  };
  const done = await first();
  if (done) return;
  log.info('Indexes', `Priority index pass done; remaining indexes build one per ${Math.round(slowEvery / 3600_000)}h (T1S_INDEX_SLOW_MS)`);
  const timer = setInterval(async () => {
    const finished = await first();
    if (finished && timer) clearInterval(timer);
  }, slowEvery);
  if (timer.unref) timer.unref();
}
