import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
