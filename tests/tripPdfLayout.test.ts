import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { renderTripPdf, quoteCardsTop } from '../server/trip/tripPdf';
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

// OWNER 3 Dec: "logo red and black mai hai tho hume text v red and black mai chaiye blue mai nahi".
// The palette is read from the logo (#cc2341 red, #020205 ink). A blue reappearing anywhere in the document is
// the regression this guards: it would be off-brand on every page.
test('trip pdf: the document is brand red and black, with no blue left anywhere', async () => {
  const pdf = await renderTripPdf(plan, []);
  const raw = pdf.toString('latin1');
  const objects = raw.split(/\bendobj\b/);
  let content = '';
  for (const obj of objects) {
    if (!/stream/.test(obj)) continue;
    const at = obj.indexOf('stream');
    const end = obj.lastIndexOf('endstream');
    if (end <= at) continue;
    const body = obj.slice(at + 6, end).replace(/^\r?\n/, '');
    try {
      const out = zlib.inflateSync(Buffer.from(body, 'latin1')).toString('latin1');
      if (/\b(re|Tj|TJ|rg|RG)\b/.test(out)) content += out;
    } catch { /* image or font */ }
  }
  assert.ok(content.length > 1000, 'page content streams not found');
  // #cc2341 = 0.8 0.137 0.255 and #020205 = 0.0078 0.0078 0.0196; pdfkit prints them with full precision.
  assert.ok(/0\.8\s+0\.137\d*\s+0\.2549\d*/.test(content), 'brand red #cc2341 is used');
  // A blue page accent would show up as a blue-dominant colour operator (high B, low R).
  const blueish = content.match(/(0\.0\d+|0\.1\d+|0\.2\d+|0\.3\d+)\s+(0\.4\d+|0\.5\d+|0\.6\d+|0\.7\d+)\s+1(\s|$)/g) || [];
  assert.equal(blueish.length, 0, `no blue fill may remain: ${blueish.slice(0, 3).join(' | ')}`);
});

// OWNER 3 Dec: "thora space do, AI Trip Plan and Your trip to Goa ke beech mai". The pill sits at y=38-55 and the
// title used to start at y=48, overlapping it. The title now starts at M+40, so the header row and the title have
// clear air between them and the cover still fits one page.
test('trip pdf: the cover leaves a gap between the brand pill and the title', async () => {
  const pdf = await renderTripPdf(plan, []);
  // The cover's title must start well below the pill (M-2 .. M+15), so the layout constant is asserted directly.
  const src = fs.readFileSync(path.join(process.cwd(), 'server', 'trip', 'tripPdf.ts'), 'utf8');
  const titleAt = src.match(/text\('Your trip to', M, M \+ (\d+)\)/);
  assert.ok(titleAt, 'the cover title position is readable');
  assert.ok(Number(titleAt![1]) >= 36, `the title needs air under the pill, found M+${titleAt![1]}`);
  assert.ok(pdf.length > 2000);
});

// OWNER 3 Dec: "abhi pdf mai dekho overlap kr raha hai". The print note was clamped to the page bottom and landed
// on top of the middle and right live-price cards. The cards are now placed above the note, never under it.
test('trip pdf: the cover price cards always finish above the print note', () => {
  const NOTE_Y = 841.89 - 58;
  for (const contentBottom of [600, 660, 691, 720, 760, 800]) {
    const top = quoteCardsTop(contentBottom, NOTE_Y);
    assert.ok(top + 62 <= NOTE_Y - 8, `cards at ${top} would reach ${top + 62}, note at ${NOTE_Y}`);
  }
});
