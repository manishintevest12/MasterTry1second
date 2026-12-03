/**
 * BRAIN LEARNING (owner 3 Dec: "iska khud ka ek aisa system batao jiss se ye learn kr ke khud ko devlop krta rahe").
 *
 * The assistant has no hosted model, so it cannot "train" the way a neural network does. What it CAN do - and what this
 * file implements - is a closed learning loop that makes it measurably better every week without a deploy:
 *
 *   1. LOG WHAT IT COULD NOT ANSWER. Every unknown question is stored once with a counter and the last few phrasings,
 *      so the gap is a fact, not a guess.
 *   2. LEARN FROM SUCCESS. A question that the pipeline DID answer already teaches a route (searchMemory
 *      rememberQuestionRoute): vertical + cleaned query + city + date. This file links that back to the unknown row so
 *      a gap that later answered itself is closed automatically.
 *   3. BE TAUGHT IN ONE STEP. /api/admin/brain/teach stores a question -> answer pair. Learned answers are read at
 *      request time (5-minute cache), so a taught answer goes live immediately, with no rebuild and no restart.
 *   4. REVIEW ITSELF. brainDigest() ranks the unknowns by how often they are asked and returns them ready to promote,
 *      which is the loop the owner asked for: the assistant shows its own gaps, the team teaches them, it gets better.
 *
 * Guardrails: an unknown is only ever a QUESTION string plus counters - no email, phone, IP or user agent. A learned
 * answer is text the team wrote; it can never carry a price, because prices only come from the pipeline.
 */
import { getStore } from '../common/db';
import { log } from '../common/logger';
import type { LearnedAnswer } from './conversationBrain';

const UNKNOWN_TABLE = 'assistant_brain_unknown';
const LEARNED_TABLE = 'assistant_brain_learned';

const norm = (s: unknown): string =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 190);

let tablesReady = false;
export async function ensureBrainTables(): Promise<void> {
  if (tablesReady) return;
  const store = getStore();
  await store.execute(
    `CREATE TABLE IF NOT EXISTS ${UNKNOWN_TABLE} (
       q_key VARCHAR(191) PRIMARY KEY,
       sample VARCHAR(255) NOT NULL,
       times_seen INT NOT NULL DEFAULT 1,
       first_seen DATETIME NOT NULL,
       last_seen DATETIME NOT NULL,
       resolved TINYINT NOT NULL DEFAULT 0
     )`,
  );
  await store.execute(
    `CREATE TABLE IF NOT EXISTS ${LEARNED_TABLE} (
       q_key VARCHAR(191) PRIMARY KEY,
       question VARCHAR(255) NOT NULL,
       answer TEXT NOT NULL,
       source VARCHAR(32) NOT NULL DEFAULT 'admin',
       times_used INT NOT NULL DEFAULT 0,
       created_at DATETIME NOT NULL
     )`,
  );
  tablesReady = true;
}

/** Record a question the brain could not answer. Cheap, idempotent, and never blocks the reply. */
export async function recordUnknown(raw: string): Promise<void> {
  const qKey = norm(raw);
  if (!qKey || qKey.length < 2) return;
  try {
    await ensureBrainTables();
    const store = getStore();
    await store.execute(
      `INSERT INTO ${UNKNOWN_TABLE} (q_key, sample, times_seen, first_seen, last_seen, resolved)
       VALUES (?, ?, 1, NOW(), NOW(), 0)
       ON DUPLICATE KEY UPDATE times_seen = times_seen + 1, last_seen = NOW(), sample = VALUES(sample)`,
      [qKey, String(raw).slice(0, 250)],
    );
  } catch (e: any) {
    log.debug('Brain', 'could not record an unknown question', { error: String(e).slice(0, 120) });
  }
}

/**
 * The same question was answered by the pipeline later: close the gap automatically. This is the assistant learning
 * from its own success instead of waiting for a human.
 */
export async function resolveUnknown(raw: string): Promise<void> {
  const qKey = norm(raw);
  if (!qKey) return;
  try {
    await ensureBrainTables();
    await getStore().execute(`UPDATE ${UNKNOWN_TABLE} SET resolved = 1 WHERE q_key = ?`, [qKey]);
  } catch { /* best effort */ }
}

let cache: { at: number; rows: LearnedAnswer[] } = { at: 0, rows: [] };
const CACHE_MS = 5 * 60 * 1000;

/** Learned answers, cached briefly so a taught answer is live within minutes without a restart. */
export async function learnedAnswers(force = false): Promise<LearnedAnswer[]> {
  if (!force && Date.now() - cache.at < CACHE_MS) return cache.rows;
  try {
    await ensureBrainTables();
    const rows = await getStore().query<{ question: string; answer: string }>(
      `SELECT question, answer FROM ${LEARNED_TABLE} ORDER BY times_used DESC LIMIT 400`,
    );
    const mapped = (rows || []).map((r) => ({ question: String(r.question), answer: String(r.answer) }));
    cache = { at: Date.now(), rows: mapped };
    return mapped;
  } catch {
    return cache.rows;
  }
}

/** Teach one answer. Same question again replaces the answer (last write wins). */
export async function teach(question: string, answer: string, source = 'admin'): Promise<boolean> {
  const qKey = norm(question);
  const a = String(answer || '').trim();
  if (!qKey || qKey.length < 2 || !a) return false;
  await ensureBrainTables();
  await getStore().execute(
    `INSERT INTO ${LEARNED_TABLE} (q_key, question, answer, source, times_used, created_at)
     VALUES (?, ?, ?, ?, 0, NOW())
     ON DUPLICATE KEY UPDATE answer = VALUES(answer), source = VALUES(source)`,
    [qKey, String(question).slice(0, 250), a.slice(0, 4000), source],
  );
  cache = { at: 0, rows: [] };
  // A taught question is no longer a gap.
  await getStore().execute(`UPDATE ${UNKNOWN_TABLE} SET resolved = 1 WHERE q_key = ?`, [qKey]).catch(() => undefined);
  return true;
}

export async function countLearnedUse(raw: string): Promise<void> {
  const qKey = norm(raw);
  if (!qKey) return;
  await getStore()
    .execute(`UPDATE ${LEARNED_TABLE} SET times_used = times_used + 1 WHERE q_key = ?`, [qKey])
    .catch(() => undefined);
}

export interface BrainDigest {
  learned: Array<{ question: string; answer: string; source: string; timesUsed: number }>;
  gaps: Array<{ question: string; timesSeen: number; lastSeen: string }>;
  totals: { learned: number; openGaps: number; resolvedGaps: number };
}

/** What the brain knows, what it is missing, and what is worth teaching next. */
export async function brainDigest(limit = 40): Promise<BrainDigest> {
  await ensureBrainTables();
  const store = getStore();
  const learnedRows = await store.query<any>(
    `SELECT question, answer, source, times_used FROM ${LEARNED_TABLE} ORDER BY times_used DESC, created_at DESC LIMIT ?`,
    [limit],
  ).catch(() => []);
  const gapRows = await store.query<any>(
    `SELECT sample, times_seen, last_seen FROM ${UNKNOWN_TABLE} WHERE resolved = 0 ORDER BY times_seen DESC, last_seen DESC LIMIT ?`,
    [limit],
  ).catch(() => []);
  const totals = await store.query<any>(
    `SELECT
       (SELECT COUNT(*) FROM ${LEARNED_TABLE}) AS learned,
       (SELECT COUNT(*) FROM ${UNKNOWN_TABLE} WHERE resolved = 0) AS openGaps,
       (SELECT COUNT(*) FROM ${UNKNOWN_TABLE} WHERE resolved = 1) AS resolvedGaps`,
  ).catch(() => []);
  return {
    learned: (learnedRows || []).map((r: any) => ({
      question: String(r.question), answer: String(r.answer), source: String(r.source || 'admin'), timesUsed: Number(r.times_used || 0),
    })),
    gaps: (gapRows || []).map((r: any) => ({
      question: String(r.sample), timesSeen: Number(r.times_seen || 0), lastSeen: String(r.last_seen || ''),
    })),
    totals: {
      learned: Number(totals?.[0]?.learned || 0),
      openGaps: Number(totals?.[0]?.openGaps || 0),
      resolvedGaps: Number(totals?.[0]?.resolvedGaps || 0),
    },
  };
}
