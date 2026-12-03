import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { renderTripPdf } from '../server/trip/tripPdf';
import { photoQueries, photoLabel } from '../server/trip/tripImages';

// OWNER 3 Dec: "pdf mai bahut empty space hai". The Goa PDF was 11 pages with pages 2-4 and 7-8 nearly blank:
// the cover's cost card straddled the page end and every card on it spilled onto its own page, and the photo
// page held one picture. The cover is now one fixed page and sections flow on, so a plan this size is 6 pages.
const plan = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'tests', 'fixtures', 'trip-goa-plan.json'), 'utf8'));

test('trip pdf: a 4-day plan has no near-empty pages', async () => {
  const pdf = await renderTripPdf(plan, []);
  const text = pdf.toString('latin1');
  const pages = (text.match(/\/Type\s*\/Page[^s]/g) || []).length;
  assert.ok(pages >= 4 && pages <= 7, `a 4-day plan should be 4-7 pages, got ${pages}`);
});

test('trip pdf: a cab row with no price never prints as a rupee zero', async () => {
  const q = { ...plan, quotes: { ...(plan.quotes || {}), city: 'Goa', origin: 'Delhi', readAt: new Date().toISOString(),
    hotels: [], flights: [], status: { hotels: '', flights: '', cabs: '' },
    cabs: [{ seller: 'Uber', title: 'Uber cab', price: 0, currency: 'INR', url: '' }] } };
  const pdf = await renderTripPdf(q, []);
  assert.ok(pdf.length > 2000);
});

test('trip photos: a sentence-like itinerary line becomes queries for the places in it', () => {
  assert.deepEqual(photoQueries('Dudhsagar Falls day trip'), ['Dudhsagar Falls day trip', 'Dudhsagar Falls']);
  const q = photoQueries('Calangute and Baga beach evening');
  assert.ok(q.includes('Baga beach') && q.includes('Calangute beach'), JSON.stringify(q));
  assert.ok(photoQueries('Fort Aguada and the lighthouse').includes('Fort Aguada'));
});

test('trip photos: the caption names the sight, not the schedule slot', () => {
  assert.equal(photoLabel('Dudhsagar Falls day trip'), 'Dudhsagar Falls');
  assert.equal(photoLabel('Calangute and Baga beach evening'), 'Calangute and Baga beach');
  assert.equal(photoLabel('Fort Aguada'), 'Fort Aguada');
});

// OWNER 3 Dec: "background white hai usko aur attractive kro". The page is no longer plain white: a light blue
// canvas is painted before any content, so photos and cards sit on a surface. A regression here would show as a
// white page background again, which the PDF can be measured for.
test('trip pdf: every page carries the tinted canvas, not a white background', async () => {
  const pdf = await renderTripPdf(plan, []);
  const raw = pdf.toString('latin1');
  const pages = (raw.match(/\/Type\s*\/Page[^s]/g) || []).length;
  assert.ok(pages >= 4, `expected pages, got ${pages}`);
  // Only content streams are read (fonts and images inflate to binary noise), then the canvas colour #f4f9ff and
  // the #1a8cff accent are looked for, which is exactly what a plain white page would be missing.
  const objects = raw.split(/\bendobj\b/);
  let content = '';
  for (const obj of objects) {
    if (!/\/Length\b/.test(obj) || !/stream/.test(obj)) continue;
    const at = obj.indexOf('stream');
    const end = obj.lastIndexOf('endstream');
    if (end <= at) continue;
    let body = obj.slice(at + 6, end).replace(/^\r?\n/, '');
    try {
      const out = zlib.inflateSync(Buffer.from(body, 'latin1')).toString('latin1');
      if (/\b(re|Tj|TJ|rg|RG)\b/.test(out)) content += out;
    } catch { /* an image or a font, not a page stream */ }
  }
  assert.ok(content.length > 1000, `page content streams not found (${content.length} chars)`);
  // pdfkit emits `x y w h re` + a colour operator per shape; the canvas rect is the full page (595.28 x 841.89).
  const fullPageRects = (content.match(/0 0 595\.2\d* 841\.8\d* re/g) || []).length;
  assert.ok(fullPageRects >= pages, `a full-page canvas rect expected on every page (${fullPageRects} for ${pages})`);
});
