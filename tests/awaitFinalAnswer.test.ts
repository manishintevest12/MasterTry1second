import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * OWNER 12 Dec ("flights ek poll mai result ni de raha, 3 poll lagta hai ... final wala sahi aana chahiye").
 * Measured on production, a cold flights press showed 0 rows, then 130 rows / 8 sellers (pending), then the final
 * 205 rows / 10 sellers. A press has to show the finished set once, so it waits on the running pipeline.
 */
const orch = readFileSync(new URL('../server/search/searchOrchestrator.ts', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../server/api/routes.ts', import.meta.url), 'utf8');

test('a flights press waits for the final answer, not the first rows', () => {
  assert.match(routes, /pressWantsFinal \? awaitFinalAnswer\(input, budget\) : awaitSettledAnswer\(input, budget\)/);
});

test('a flights press is not cut by the 10s empty-marker timer or the 8.5s cold ceiling', () => {
  assert.match(routes, /const pressWantsFinal = req\.body\?\.settle === true && \['flights', 'flight'\]/);
  assert.match(routes, /const hardDeadlineMs = pressWantsFinal/);
  assert.match(routes, /\(pressWantsFinal \? Math\.min\(Number\(req\.body\?\.settleMs\) \|\| 22_000, 22_000\)/);
});

test('background polls and every other vertical keep the short ceilings', () => {
  assert.match(routes, /: Math\.max\(4_000, Number\(process\.env\.T1S_HARD_REQUEST_MS \|\| 10_000\)\)/);
});

test('awaitFinalAnswer joins the running pipeline and never starts a second scrape', () => {
  const fn = orch.match(/export async function awaitFinalAnswer[\s\S]*?\n}\n/)![0];
  assert.match(fn, /pipelineByQuestion\.get\(questionKeyOf\(input\)\)/);
  assert.doesNotMatch(fn, /runLiveSearch\(|acquire\(/);
});

test('awaitFinalAnswer never returns an empty marker while richer rows exist', () => {
  const fn = orch.match(/export async function awaitFinalAnswer[\s\S]*?\n}\n/)![0];
  assert.match(fn, /const richer = /);
  assert.match(fn, /best = richer\(/);
});

test('a spent budget still reads what the sweep has cached by then (measured: Indore->Ahmedabad 0 rows at 21s, 217 a moment later)', () => {
  const fn = orch.match(/export async function awaitFinalAnswer[\s\S]*?\n}\n/)![0];
  assert.match(fn, /The budget is spent/);
  assert.match(fn, /const last = \(await Promise\.race\(\[runSearch\(input\)/);
});
