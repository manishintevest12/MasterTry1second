import assert from 'node:assert/strict';
import test from 'node:test';
import { plannerHtml } from '../server/seo/plannerPage';
import { listSeoPaths } from '../server/seo/data';

// OWNER 5 Dec: "ab seo kro usme include kro trip my plan v" - the planner must be a real indexable page, not a
// tab with no URL of its own.
test('planner page: crawlable, canonical, structured data, and no dead end', () => {
  const html = plannerHtml();
  assert.match(html, /<title>AI Trip Planner[^<]*<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/www\.try1second\.com\/plan-my-trip"/);
  assert.match(html, /<meta name="robots" content="index, follow/);
  assert.match(html, /"@type":"WebApplication"/);
  assert.match(html, /"@type":"FAQPage"/);
  assert.match(html, /"@type":"BreadcrumbList"/);
  assert.match(html, /<h1>AI Trip Planner with live prices<\/h1>/);
  assert.match(html, /href="\/\?tab=insights"/, 'the CTA must open the planner, not a 404');
  assert.ok(!/undefined|NaN/.test(html), 'no template leftovers');
});

test('planner page is listed in the sitemap', () => {
  assert.ok(listSeoPaths().includes('/plan-my-trip'));
});
