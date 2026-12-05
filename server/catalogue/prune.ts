/**
 * Catalogue retention (owner fix, 21 Oct — "database size limit reached").
 *
 * Root cause: every accepted offer wrote rows into offers + source_evidence +
 * price_history, plus source_health on every probe, and NOTHING ever deleted
 * them. The catalogue is only eligible for ~1h, so days of dead rows piled up
 * until Hostinger's database size cap (3GB) was hit: 3131/3072 MB.
 *
 * Fix: bounded retention over EVERY high-churn table, enforced by the singleton
 * background owner — dead rows deleted in small batches so locks stay short,
 * tables compacted at boot and retried daily so the disk space actually
 * returns to the host quota (DELETE alone never shrinks InnoDB files).
 *
 * MySQL-only by design: the dev file store is already row-capped in db.ts.
 */
import { getStore } from '../common/db';
import { log } from '../common/logger';
import { backgroundAllowed } from '../common/resourceGuard';

const BATCH = 2000;
const MAX_BATCHES = 500; // up to 1M rows/table/hour — enough to catch up from an over-cap state
const DAY = 86_400_000;

/** Retention windows — generous vs the 1h catalogue eligibility, tight vs the cap. */
const RETENTION = {
  offersDays: 1,          // catalogue rows older than this can never be served
  evidenceDays: 1,        // mirrors offers
  priceHistoryDays: 1,    // historical snapshots; 1 day is ample for trend display
  sourceHealthDays: 2,    // health probes fire constantly, tiny rows but millions of them
  searchesDays: 8,        // warm seeds read a 7-day window
  affiliateSeenDays: 7,   // affiliate offer not seen by any sync in 7d is dead
  autoDealsSeenDays: 7,   // auto deals churn every sync; curated deals are kept forever
  acceptanceDays: 7,      // source acceptance test rows
  aiOutputsDays: 7,       // generated text outputs
  sellerMemoryDays: 3,    // last-known seller rows; a stale row only costs one re-scrape
  auditDays: 30,          // admin audit trail
  orphanEntityDays: 15,   // canonical entities with no live offer and no recent use
} as const;

async function batchedDelete(sql: string, params: unknown[]): Promise<number> {
  const store = getStore();
  let total = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const res = await store.execute(`${sql} LIMIT ${BATCH}`, params);
    const n = res.affectedRows || 0;
    total += n;
    if (n < BATCH) break;
    // Short pause between batches: keeps InnoDB row locks brief and leaves the
    // shared-hosting CPU free for HTTP in between.
    await new Promise((r) => setTimeout(r, 40));
  }
  return total;
}

const daysAgo = (d: number, scale = 1): Date => new Date(Date.now() - d * DAY * Math.max(scale, 0.25));

/**
 * Delete dead rows across every high-churn table. Returns the number of rows
 * removed so the caller can decide whether a compaction (OPTIMIZE) is due.
 */
/**
 * @param scale retention multiplier — 1 = normal windows; <1 = EMERGENCY (e.g. 0.5
 * halves every TTL). Called with 0.5 by the size watchdog when the on-disk size is
 * dangerously close to the host cap, so the DB shrinks hard BEFORE the banner can re-arm.
 */
export async function pruneCatalogue(scale = 1): Promise<number> {
  const store = getStore();
  if (store.kind !== 'mysql') return 0; // dev file store is row-capped already

  let removed = 0;
  const steps: Array<[string, string, unknown[]]> = [
    ['offers', 'DELETE FROM offers WHERE fetched_at < ?', [daysAgo(RETENTION.offersDays, scale)]],
    ['source_evidence', 'DELETE FROM source_evidence WHERE fetched_at < ?', [daysAgo(RETENTION.evidenceDays, scale)]],
    ['price_history', 'DELETE FROM price_history WHERE captured_at < ?', [daysAgo(RETENTION.priceHistoryDays, scale)]], // 21 Oct prod log: column is captured_at, not created_at
    // source_health: REMOVED 21 Oct — it is a bounded one-row-per-source state table
    // (PK source_id, updated_at ON UPDATE), not an append log. The old
    // created_at prune failed every pass ("Unknown column") and would have
    // deleted live circuit-breaker state had the column existed.
    // searches: emergency scale must NEVER cut below the 7-day warm window
    ['searches', 'DELETE FROM searches WHERE created_at < ?', [daysAgo(Math.max(RETENTION.searchesDays * scale, 8))]],
    ['affiliate_offers', 'DELETE FROM affiliate_offers WHERE last_seen_at < ?', [daysAgo(RETENTION.affiliateSeenDays, scale)]],
    ['deals (auto)', 'DELETE FROM deals WHERE source = ? AND last_seen_at < ?', ['auto', daysAgo(RETENTION.autoDealsSeenDays, scale)]],
    ['source_acceptance_tests', 'DELETE FROM source_acceptance_tests WHERE tested_at < ?', [daysAgo(RETENTION.acceptanceDays, scale)]],
    // OWNER 5 Dec (log: "DB 2223 MB EMERGENCY -> 2226 MB, 23648 rows removed", largest table
    // seller_memory 1744.3 MB / 32823 rows): the table that blows the host cap was never pruned
    // and never compacted, so every retention pass shrank the small tables, the DB stayed over
    // the hard cap, and the emergency branch kept rebuilding offers for nothing. A remembered
    // seller row older than a few days only costs one re-scrape, so it goes.
    ['seller_memory', 'DELETE FROM seller_memory WHERE fetched_at < ?', [daysAgo(RETENTION.sellerMemoryDays, scale)]],
    ['ai_outputs', 'DELETE FROM ai_outputs WHERE created_at < ?', [daysAgo(RETENTION.aiOutputsDays, scale)]],
    ['audit_logs', 'DELETE FROM audit_logs WHERE created_at < ?', [daysAgo(RETENTION.auditDays, scale)]],
    ['sessions', 'DELETE FROM sessions WHERE expires_at < ?', [new Date()]],
    ['otp_codes', 'DELETE FROM otp_codes WHERE expires_at < ?', [new Date()]],
    [
      'canonical_entities',
      `DELETE ce FROM canonical_entities ce
        LEFT JOIN offers o ON o.canonical_entity_id = ce.id
        WHERE o.id IS NULL AND ce.created_at < ?`,
      [daysAgo(RETENTION.orphanEntityDays, scale)],
    ],
  ];

  for (const [name, sql, params] of steps) {
    try {
      const n = await batchedDelete(sql, params);
      removed += n;
      if (n > 0) log.info('Prune', `Deleted ${n} stale rows from ${name}`);
    } catch (e: any) {
      // OWNER 17 Nov (log: searches / price_history / affiliate_offers prune all "skipped" with
      // "Queue limit reached."): a busy pool is a come-back-later answer, not a dead table, so a queue
      // overflow is retried once after a short pause before the row is skipped for this cadence.
      if (/Queue limit reached|ER_CON_COUNT_ERROR|Too many connections/i.test(String(e?.message || e))) {
        try {
          await new Promise((r) => setTimeout(r, 1500));
          const n = await batchedDelete(sql, params);
          removed += n;
          if (n > 0) log.info('Prune', `Deleted ${n} stale rows from ${name}`);
          continue;
        } catch (retryErr: any) {
          log.warn('Prune', `${name} prune skipped`, { error: String(retryErr?.message || retryErr).slice(0, 140) });
          continue;
        }
      }
      // A missing table or a privilege quirk must never break the workers.
      log.warn('Prune', `${name} prune skipped`, { error: String(e?.message || e).slice(0, 140) });
    }
  }
  if (removed > 0) log.info('Prune', `Catalogue pruned: ${removed} dead rows removed`);
  return removed;
}

/**
 * Reclaim disk space for the pruned tables. DELETE marks rows free inside the
 * InnoDB files; only a rebuild returns the bytes to the host's quota — which is
 * what the "database size limit reached" banner measures. Compaction is retried
 * daily (not only at boot) because an OPTIMIZE attempt can fail while the quota
 * is still exceeded, then succeed once enough rows are gone.
 */
export async function compactCatalogue(): Promise<void> {
  const store = getStore();
  if (store.kind !== 'mysql') return;
  for (const table of ['offers', 'source_evidence', 'price_history', 'source_health', 'affiliate_offers', 'deals']) {
    try {
      await store.query(`OPTIMIZE TABLE ${table}`);
      log.info('Prune', `Compacted ${table}`);
    } catch (e: any) {
      log.warn('Prune', `${table} compaction skipped`, { error: String(e?.message || e).slice(0, 140) });
    }
  }
}

/**
 * SIZE-AWARE SELF-HEALING (owner 21 Oct: "alerts baar baar kyun aa raha hai").
 *
 * The old compaction was gated on ROWS DELETED (>=1000), never on the actual
 * on-disk size — so after one big clean-up the InnoDB files stayed bloated and
 * the Hostinger "database size limit reached" banner re-armed forever. DELETE
 * alone never shrinks the files; only a rebuild does.
 *
 * New loop, armed every hour:
 *  1. Measure the REAL size (information_schema data_length + index_length).
 *  2. size > SOFT cap  -> compact exactly ONE table per hour (the biggest),
 *     so OPTIMIZE never spikes shared-hosting CPU across six tables at once.
 *  3. size > HARD cap   -> also prune with halved retention (emergency shrink).
 *  4. size <= SOFT cap  -> prune only; the DB is healthy, nothing expensive runs.
 * This makes the banner structurally impossible: the DB is shrunk BEFORE it can
 * approach the host cap again, automatically, with no owner intervention.
 */
const SOFT_CAP_MB = 1200; // start compacting (24 Oct prod: host flipped read-only at ~2335 MB)
const HARD_CAP_MB = 1800; // emergency: halve retention too
const COMPACTABLE = ['seller_memory', 'offers', 'source_evidence', 'price_history', 'source_health', 'affiliate_offers', 'deals'];

/** Actual on-disk size of the app schema in MB (what the host quota measures). */
/** The tables actually holding the megabytes, largest first — so "DB 2826 MB" is actionable. */
export async function largestTables(limit = 5): Promise<Array<{ table: string; mb: number; rows: number }>> {
  const store = getStore();
  if (store.kind !== 'mysql') return [];
  try {
    const rows: any[] = await store.query(
      `SELECT table_name AS tbl, ROUND((data_length + index_length) / 1048576, 1) AS mb, table_rows AS n
         FROM information_schema.tables WHERE table_schema = DATABASE()
        ORDER BY (data_length + index_length) DESC LIMIT ${Math.max(1, Math.min(10, limit))}` as any,
    );
    return (Array.isArray(rows) ? rows : []).map((r: any) => ({ table: String(r.tbl), mb: Number(r.mb ?? 0), rows: Number(r.n ?? 0) }));
  } catch {
    return [];
  }
}

export async function databaseSizeMb(): Promise<number> {
  const store = getStore();
  if (store.kind !== 'mysql') return 0;
  try {
    const rows: any[] = await store.query(
      `SELECT COALESCE(SUM(data_length + index_length) / 1048576, 0) AS mb
         FROM information_schema.tables WHERE table_schema = DATABASE()` as any
    );
    const first = Array.isArray(rows) ? rows[0] : (rows as any)?.[0];
    return Number(first?.mb ?? 0);
  } catch {
    return 0; // never let a metrics query break retention
  }
}

/**
 * OPTIMIZE the single largest compactable table (cheapest CPU shape on shared hosting).
 *
 * OWNER 4 Dec (production 16:03:33 and 16:04:11): the pass compacted `offers` (739 MB) and
 * then compacted `offers` (742 MB) AGAIN 38 seconds later, because the emergency branch asks
 * for a "second table" and this function had no way to know which one it had just rebuilt.
 * OPTIMIZE TABLE on a 739 MB table locks it and hammers disk on a 1-vCPU shared box, so every
 * query that touches offers (home showcase, search, price pages) waits behind it. That is the
 * shape of a 40 s answer.
 *
 * Two guards now: a table just compacted in this pass is excluded, and no table is rebuilt
 * twice inside T1S_COMPACT_COOLDOWN_MS (default 6 h). Rebuilding a table that is already
 * rebuilt buys nothing but downtime.
 */
const lastCompactedAt = new Map<string, number>();
const COMPACT_COOLDOWN_MS = Math.max(30 * 60_000, Number(process.env.T1S_COMPACT_COOLDOWN_MS || 6 * 60 * 60_000));

async function compactLargestTable(except: string[] = []): Promise<string | null> {
  const store = getStore();
  if (store.kind !== 'mysql') return null;
  try {
    const rows: any[] = await store.query(
      `SELECT table_name AS tbl, (data_length + index_length) / 1048576 AS mb
         FROM information_schema.tables
        WHERE table_schema = DATABASE()
          AND table_name IN (${COMPACTABLE.map(() => '?').join(',')})
        ORDER BY (data_length + index_length) DESC` as any,
      COMPACTABLE
    );
    const list: any[] = Array.isArray(rows) ? rows : [];
    const now = Date.now();
    const first = list.find((r) => {
      const tbl = String(r?.tbl || '');
      if (!tbl || except.includes(tbl)) return false;
      const last = lastCompactedAt.get(tbl) || 0;
      return now - last >= COMPACT_COOLDOWN_MS;
    });
    if (!first?.tbl) {
      if (list.length) log.info('Prune', `compaction skipped: every candidate is cooling down (${list.map((r) => r.tbl).join(', ')})`);
      return null;
    }
    await store.query(`OPTIMIZE TABLE \`${first.tbl}\``);
    lastCompactedAt.set(String(first.tbl), Date.now());
    log.info('Prune', `Compacted ${first.tbl} (${Number(first.mb ?? 0).toFixed(0)} MB)`);
    return String(first.tbl);
  } catch (e: any) {
    log.warn('Prune', 'size-gated compaction skipped', { error: String(e?.message || e).slice(0, 140) });
    return null;
  }
}

/**
 * READ-ONLY SELF-HEAL (owner 24 Oct: runtime log showed 410x "INSERT command
 * denied ... offers / canonical_entities" right after a restart).
 *
 * When Hostinger's database-size monitor flips a database into read-only mode
 * it REVOKEs INSERT/UPDATE but deliberately keeps DELETE + ALTER/OPTIMIZE, so
 * the customer can shrink back under the cap. Our hourly loop walks one table
 * per hour — too slow while every persist is denied. This hook, called from the
 * persist catch paths, detects the denial pattern and immediately:
 *   1. prunes with halved retention,
 *   2. OPTIMIZEs every compactable table back-to-back (the fastest legal way
 *      to hand disk space back to the host quota),
 *   then logs ONE loud diagnostic so the operator sees the root cause once.
 * Privileges are restored automatically by the host once its re-check sees
 * the shrunken database — no manual hPanel action needed, though the owner can
 * accelerate it by running OPTIMIZE TABLE in phpMyAdmin.
 * Throttled to one pass per 10 minutes so a denied write burst stays cheap.
 */
let lastEmergencyShrinkAt = 0;
let emergencyShrinkRunning = false;

export function notifyWriteDenied(err: string): void {
  if (!/command denied|read.only/i.test(err)) return;
  const now = Date.now();
  if (emergencyShrinkRunning || now - lastEmergencyShrinkAt < 10 * 60_000) return;
  lastEmergencyShrinkAt = now;
  emergencyShrinkRunning = true;
  log.error(
    'Prune',
    'Hostinger DB size cap engaged: INSERT/UPDATE denied (read-only). Auto-shrink started — writes resume automatically once the host re-checks size. Optional accelerant: OPTIMIZE TABLE on offers/source_evidence/price_history in phpMyAdmin.'
  );
  void (async () => {
    const store = getStore();
    try {
      if (store.kind === 'mysql') {
        await pruneCatalogue(0.5);
        // An emergency still rebuilds every compactable table (that is the point), but each one
        // now goes through the cooldown: the production log showed the SAME 739 MB table rebuilt
        // twice in 38 s, and that is what held `offers` locked long enough to answer in 40 s.
        // A table rebuilt inside T1S_COMPACT_COOLDOWN_MS is skipped, so nothing is rebuilt twice.
        const done: string[] = [];
        const now = Date.now();
        for (const table of COMPACTABLE) {
          if (now - (lastCompactedAt.get(table) || 0) < COMPACT_COOLDOWN_MS) continue;
          try {
            await store.query(`OPTIMIZE TABLE \`${table}\``);
            lastCompactedAt.set(table, Date.now());
            done.push(table);
          } catch {
            /* host may gate ALTER too — hourly loop retries */
          }
        }
        if (done.length) log.info('Prune', `Emergency compaction done: ${done.join(', ')}`);
      }
      const sizeMb = await databaseSizeMb();
      log.info('Prune', `Emergency shrink pass complete (DB now ${sizeMb.toFixed(0)} MB)`);
    } catch {
      /* never break the caller — the hourly loop keeps retrying */
    } finally {
      emergencyShrinkRunning = false;
    }
  })();
}

/** Two app instances must never run the deletes/OPTIMIZE at once (production boot logged the whole pass twice,
 *  including "Compacted offers (739 MB)"). A MySQL advisory lock makes the second one skip. */
async function takePruneLock(): Promise<boolean> {
  const store = getStore();
  if (store.kind !== 'mysql') return true;
  try {
    const rows: any[] = await store.query("SELECT COALESCE(GET_LOCK('try1second_prune_pass', 0), 0) AS got" as any);
    const first = Array.isArray(rows) ? rows[0] : (rows as any)?.[0];
    return Number(first?.got) === 1;
  } catch {
    return true;
  }
}

async function releasePruneLock(): Promise<void> {
  const store = getStore();
  if (store.kind !== 'mysql') return;
  try {
    await store.query("SELECT RELEASE_LOCK('try1second_prune_pass')" as any);
  } catch {
    /* released with the connection anyway */
  }
}

/** Boot entry: the hourly size-aware retention loop (see watchdog block above). */
export async function startCatalogueRetention(): Promise<void> {
  const runOnce = async () => {
    if (!(await takePruneLock())) {
      log.info('Prune', 'Retention pass skipped (another instance holds the prune lock)');
      return;
    }
    try {
      await runPass();
    } finally {
      await releasePruneLock();
    }
  };
  const runPass = async () => {
    const sizeMb = await databaseSizeMb();
    const emergency = sizeMb > HARD_CAP_MB;
    // OWNER 4 Dec (boot log: "DB 2826 MB EMERGENCY, 6074 rows removed" while the host flips this database read-only at
    // ~2335 MB): halving the windows was not enough. Emergency now cuts every window to a quarter (never below the
    // 8-day search window) and reclaims up to three DIFFERENT tables in the same pass.
    const removed = await pruneCatalogue(emergency ? 0.25 : 1);
    if (sizeMb > SOFT_CAP_MB || removed >= 100_000) {
      // Over (or near) the cap: rebuild the biggest table this hour. Hourly cadence
      // walks every bloated table within a few hours without a CPU spike.
      const compacted: string[] = [];
      const done = await compactLargestTable(compacted);
      if (done) compacted.push(done);
      if (done && sizeMb > HARD_CAP_MB) {
        // Still critical after the emergency prune: compact DIFFERENT tables now. Passing the ones already rebuilt is
        // what used to turn this into two 739 MB OPTIMIZEs in a row; handing disk back to the host quota is worth the
        // extra CPU because a read-only database stops every price from being stored.
        for (let i = 0; i < 2; i += 1) {
          const next = await compactLargestTable(compacted);
          if (!next) break;
          compacted.push(next);
        }
      }
    }
    if (sizeMb > 0) {
      const after = emergency ? await databaseSizeMb() : sizeMb;
      const top = emergency ? await largestTables(3) : [];
      log.info(
        'Prune',
        `Retention pass done (DB ${sizeMb.toFixed(0)} MB${emergency ? ' EMERGENCY' : ''}${emergency && after ? ` -> ${after.toFixed(0)} MB` : ''}, ${removed} rows removed)`,
        top.length ? { largest: top } : undefined,
      );
    }
  };
  await runOnce().catch((e: any) => log.warn('Prune', 'Initial retention pass failed', { error: String(e?.message || e).slice(0, 140) }));
  const timer = setInterval(() => {
    if (!backgroundAllowed()) return;   // governor: never add load to an already-hot box
    void runOnce().catch(() => undefined);
  }, 60 * 60_000);
  if (timer.unref) timer.unref();
  log.info('Prune', `Size-aware retention armed (SOFT ${SOFT_CAP_MB} MB / HARD ${HARD_CAP_MB} MB, hourly passes, one-table compaction)`);
}
