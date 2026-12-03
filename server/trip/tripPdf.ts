/**
 * PLAN MY TRIP - the PDF.
 *
 * OWNER 2 Dec: "Audit Deal Truth" is replaced by an AI trip planner. The user answers two questions
 * (where, how many days) and gets a quotation-style PDF like the reference MakeMyTrip one, branded
 * Try1Second. The reference's "Curated by / phone / email" block and the "Pay Now" / "Plan with MakeMyTrip"
 * calls to action are deliberately NOT reproduced: this document is an AI plan, not an agent's quote.
 *
 * Pure Node (pdfkit + bundled Noto Sans, which carries the rupee glyph), so it needs no browser and runs
 * on the shared host.
 */
import path from 'path';
import fs from 'fs';
import PDFDocument from 'pdfkit';
import type { TripPlan } from './tripPlanner';
import type { SightImage } from './tripImages';
import type { LiveQuote } from './tripQuotes';

// server.cjs is one esbuild bundle at the repo root, so __dirname there is the root itself and '../..' would
// leave the project. Walk up from wherever we are until the bundled font exists, which works from source
// (server/trip), from the bundle (root) and from a test run alike.
function findRoot(): string {
  // __dirname exists in the CJS bundle but not under tsx/ESM, so it is read defensively.
  const here = typeof __dirname === 'string' ? __dirname : process.cwd();
  const cands = [process.cwd(), here, path.resolve(here, '..'), path.resolve(here, '..', '..')];
  for (const c of cands) {
    if (fs.existsSync(path.join(c, 'server', 'assets', 'fonts', 'NotoSans-Regular.ttf'))) return c;
  }
  return process.cwd();
}
const ROOT = findRoot();
const FONT_REG = path.join(ROOT, 'server', 'assets', 'fonts', 'NotoSans-Regular.ttf');
const FONT_BOLD = path.join(ROOT, 'server', 'assets', 'fonts', 'NotoSans-Bold.ttf');
const LOGO = path.join(ROOT, 'public', 'logo-full.png');

// OWNER 3 Dec: "logo red and black mai hai tho hume text v red and black mai chaiye blue mai nahi".
// The palette is read from the logo itself (public/logo-full.png): the red is #cc2341 and the ink #020205, so the
// document now uses the brand's own two colours and nothing blue.
const BLUE = '#cc2341'; // brand red, kept under the old name so every existing call site inherits it
const BRAND = '#cc2341';
const BRAND_DEEP = '#8f1730';
const INK = '#020205';
const GREY = '#5b5f66';
const SOFT = '#fdeef0';
const ROSE = '#e8b4a6';
const LINE = '#f2d7dc';
const RED = '#cc2341';
// OWNER 3 Dec: "background white hai usko aur attractive kro". A flat white page makes photos float and text
// look like a printout. Every page now sits on a very light blue canvas with a thin brand accent at the top and
// a hairline at the bottom, so white cards and photos read as raised surfaces instead of blending into the page.
// A warm off-white canvas instead of blue-white: brand red keeps its contrast on it, and the white cards still
// read as raised surfaces. Never a red-tinted page — text has to stay the most legible thing on the sheet.
const CANVAS = '#fdfaf9';
const CANVAS_TOP = '#fbeaec';
const CARD = '#ffffff';
const HAIRLINE = '#f1dfe2';

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const M = 40;
const W = PAGE_W - M * 2;

const inr = (n: number) => `\u20B9 ${Math.round(n).toLocaleString('en-IN')}`;
/** When the live rows in this document were read, in the reader's own clock (IST for this product). */
function readAtLabel(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function fmtDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
function fmtDateLong(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/**
 * Where the three live-price cards on the cover start. They must finish above the print note: the note used to be
 * clamped onto them, which printed it across the middle and right cards (owner 3 Dec: 'overlap kr raha hai').
 */
export function quoteCardsTop(contentBottom: number, noteY: number, cardH = 62, gap = 10): number {
  return Math.min(contentBottom + 12, noteY - gap - cardH);
}

export function renderTripPdf(plan: TripPlan, photos: SightImage[] = []): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: {
      Title: `${plan.title} - Try1Second Trip Plan`,
      Author: 'Try1Second',
      Subject: `${plan.nights}N/${plan.days}D trip to ${plan.destination}`,
    } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.registerFont('R', FONT_REG);
    doc.registerFont('B', FONT_BOLD);
    const hasLogo = fs.existsSync(LOGO);

    // Painted on every page (including the first) before any content, so nothing has to be re-laid-out.
    const paintPage = () => {
      doc.save();
      doc.rect(0, 0, PAGE_W, PAGE_H).fill(CANVAS);
      // A soft wash that fades into the canvas, so the top of the page carries the brand without a hard edge.
      const wash = doc.linearGradient(0, 0, 0, 210);
      wash.stop(0, CANVAS_TOP).stop(0.55, '#fdf3f4').stop(1, CANVAS);
      doc.rect(0, 0, PAGE_W, 210).fill(wash);
      // Brand accent along the very top, and a hairline where the footer sits.
      const accent = doc.linearGradient(0, 0, PAGE_W, 0);
      accent.stop(0, BRAND_DEEP).stop(0.5, BRAND).stop(1, '#e8798c');
      doc.rect(0, 0, PAGE_W, 6).fill(accent);
      doc.moveTo(M, PAGE_H - 46).lineTo(M + W, PAGE_H - 46).strokeColor(HAIRLINE).lineWidth(0.8).stroke();
      doc.restore();
    };
    /** Running header on pages 2+: logo, plan, and the two facts a reader wants at a glance. */
    const drawRunningHeader = () => {
      const y = 26;
      if (hasLogo) doc.image(LOGO, PAGE_W - M - 84, y - 2, { width: 84 });
      doc.font('B').fontSize(9).fillColor(INK).text(plan.destination, M, y, { lineBreak: false });
      const w1 = doc.widthOfString(plan.destination, { font: 'B', size: 9 } as any);
      doc.font('R').fontSize(8.5).fillColor(GREY).text(`  ·  ${plan.nights}N/${plan.days}D`, M + w1 + 2, y + 0.5, { lineBreak: false });
      const w2 = doc.widthOfString(`  ·  ${plan.nights}N/${plan.days}D`, { font: 'R', size: 8.5 } as any);
      doc.font('R').fontSize(8.5).fillColor(BRAND).text('  ·  live prices', M + w1 + w2 + 2, y + 0.5, { lineBreak: false });
      doc.moveTo(M, 46).lineTo(M + W, 46).strokeColor(HAIRLINE).lineWidth(0.8).stroke();
    };
    paintPage();
    doc.on('pageAdded', () => {
      paintPage();
      drawRunningHeader();
      // Content starts under the running header, so nothing collides with it.
      doc.y = 60;
    });

    const room = (h: number) => { if (doc.y + h > PAGE_H - 60) doc.addPage(); };
    /** Start a section on the current page when `need` points fit, otherwise on a fresh one: no near-empty pages. */
    const section = (need: number) => {
      if (doc.y + need > PAGE_H - 60) doc.addPage();
      else doc.moveDown(1.4);
    };
    const sectionTitle = (t: string) => {
      const y = doc.y;
      doc.roundedRect(M, y - 4, W, 34, 8).fill('#fdeef0');
      doc.rect(M, y - 4, 4, 34).fill(BLUE);
      doc.font('B').fontSize(18).fillColor('#a81a33').text(t, M + 14, y + 3, { width: W - 14 });
      doc.moveDown(0.3);
    };
    const heading = (t: string) => {
      room(60);
      doc.moveDown(0.4);
      doc.font('B').fontSize(20).fillColor(BLUE).text(t, M, doc.y);
      doc.moveDown(0.3);
    };

    // ---------------------------------------------------------------- page 1: cover
    // Header: the logo plus two short brand marks, on the same row so the cover keeps its one-page fit.
    if (hasLogo) doc.image(LOGO, PAGE_W - M - 150, M - 8, { width: 150 });
    const pillW = 96;
    doc.roundedRect(M, M - 2, pillW, 17, 8).fill(BRAND);
    doc.font('B').fontSize(7.5).fillColor('#ffffff').text('AI TRIP PLAN', M, M + 3, { width: pillW, align: 'center', lineBreak: false });
    doc.font('B').fontSize(8.5).fillColor(INK).text('try1second.com', M + pillW + 10, M + 2, { lineBreak: false });
    doc.font('R').fontSize(8.5).fillColor(GREY).text('  ·  live prices compared', M + pillW + 10 + doc.widthOfString('try1second.com', { font: 'B', size: 8.5 } as any) + 2, M + 2, { lineBreak: false });
    // The header row ends at y=55 (pill) and the logo at y=70, so the title starts below both with clear air.
    doc.font('R').fontSize(21).fillColor(INK).text('Your trip to', M, M + 40);
    doc.font('B').fontSize(40).fillColor('#cc2341').text(plan.destination, M, doc.y - 2, { width: W - 160 });
    doc.moveDown(0.1);
    const tagY = doc.y;
    doc.roundedRect(M, tagY, 62, 22, 6).fill('#f0e4e6');
    doc.font('B').fontSize(11).fillColor(INK).text(`${plan.nights}N/${plan.days}D`, M, tagY + 5, { width: 62, align: 'center' });
    doc.font('B').fontSize(15).fillColor(INK).text(plan.title, M + 74, tagY + 3);
    doc.moveDown(0.6);
    doc.font('B').fontSize(10).fillColor(GREY).text(plan.stays.map((s) => `${s.nights}N ${s.place}`).join('   \u2022   '), M, doc.y);
    doc.moveDown(0.4);
    doc.moveTo(M, doc.y).lineTo(M + W, doc.y).strokeColor(LINE).lineWidth(1).stroke();
    doc.moveDown(0.5);
    doc.font('R').fontSize(10).fillColor('#2b2f36').text(plan.summary, M, doc.y, { width: W, lineGap: 1.5 });
    if (plan.genericNote) {
      doc.moveDown(0.3);
      doc.font('R').fontSize(8.5).fillColor(GREY).text(plan.genericNote, M, doc.y, { width: W, lineGap: 2 });
    }

    // A real photo of the place opens the document (owner 3 Dec: 'images v add krna sightseeing ka').
    if (photos[0]) {
      try {
        doc.moveDown(0.4);
        const heroY = doc.y;
        const heroH = 86;
        // A white frame around the picture: on the tinted canvas the photo now sits on the page instead of in it.
        doc.roundedRect(M - 6, heroY - 6, W + 12, heroH + 12, 12).fillAndStroke(CARD, HAIRLINE);
        doc.save();
        doc.roundedRect(M, heroY, W, heroH, 8).clip();
        doc.image(photos[0].bytes, M, heroY, { cover: [W, heroH], align: 'center', valign: 'center' });
        doc.restore();
        doc.font('R').fontSize(7.5).fillColor(GREY)
          .text(`${photos[0].label}  ·  ${photos[0].credit}`, M, heroY + heroH + 4, { width: W, lineBreak: false, ellipsis: true });
        doc.y = heroY + heroH + 18;
      } catch { /* a photo must never break the document */ }
    }
    doc.moveDown(0.5);

    // contents + trip card
    const boxY = doc.y;
    doc.roundedRect(M - 12, boxY - 14, W + 24, 146, 14).fillAndStroke(CARD, HAIRLINE);
    doc.font('B').fontSize(15).fillColor(INK).text('Contents', M, boxY);
    const items = ['Your Itinerary', 'Day Wise Details', 'Estimated Budget', 'Good To Know'];
    items.forEach((t, i) => {
      const y = boxY + 26 + i * 27;
      doc.circle(M + 12, y + 8, 12).fill(SOFT);
      doc.font('B').fontSize(11).fillColor(BLUE).text(String(i + 1), M, y + 3, { width: 24, align: 'center' });
      doc.font('B').fontSize(11).fillColor(BLUE).text(t, M + 34, y + 3);
    });
    doc.roundedRect(M + 280, boxY - 6, W - 280, 128, 12).fill(SOFT);
    doc.roundedRect(M + 280, boxY - 6, W - 280, 128, 12).strokeColor('#f0c9cf').lineWidth(0.8).stroke();
    doc.font('R').fontSize(10).fillColor(GREY).text('Trip plan created on', M + 296, boxY + 8);
    doc.font('B').fontSize(14).fillColor(INK).text(fmtDateLong(plan.createdOn), M + 296, boxY + 24, { width: W - 310 });
    doc.font('R').fontSize(10).fillColor(GREY).text('Planned by', M + 296, boxY + 56);
    doc.font('B').fontSize(14).fillColor(INK).text('Try1Second AI', M + 296, boxY + 72);
    doc.font('R').fontSize(9).fillColor(GREY).text(
      'AI-generated plan. Prices are estimates; confirm on the partner site before you pay.',
      M + 296, boxY + 96, { width: W - 312, lineGap: 1.5 },
    );
    doc.y = boxY + 142;

    // highlights
    doc.font('B').fontSize(13).fillColor('#020205').text('Highlights', M, doc.y);
    doc.moveDown(0.3);
    const hy = doc.y;
    const hl = [
      [`${plan.stays.length}`, plan.stays.length === 1 ? 'Stay area' : 'Stay areas'],
      [`${plan.activityCount}`, 'Activities'],
      [`${plan.days}`, 'Days'],
    ];
    hl.forEach(([n, label], i) => {
      const cw = (W - 24) / 3;
      const x = M + i * (cw + 12);
      doc.roundedRect(x, hy, cw, 48, 8).fillAndStroke(CARD, HAIRLINE);
      doc.font('B').fontSize(20).fillColor(BLUE).text(n, x, hy + 4, { width: cw, align: 'center', lineBreak: false });
      doc.font('B').fontSize(9.5).fillColor(INK).text(label, x, hy + 28, { width: cw, align: 'center', lineBreak: false });
    });
    doc.y = hy + 56;

    // total
    const ty = doc.y;
    doc.roundedRect(M, ty, W, 94, 12).fillAndStroke(CARD, '#f0c9cf');
    doc.rect(M, ty, 4, 94).fill(BLUE);
    doc.font('B').fontSize(14).fillColor(INK).text('Estimated Cost', M + 16, ty + 10);
    doc.font('R').fontSize(8.5).fillColor(GREY).text(
      'An AI estimate for the whole trip, built from typical prices for this destination. Real prices change with dates and availability, so treat this as a planning budget, not a quotation.',
      M + 16, ty + 28, { width: W - 190, lineGap: 1.5 },
    );
    doc.font('B').fontSize(24).fillColor(BLUE).text(inr(plan.budget.total), M + W - 176, ty + 26, { width: 160, align: 'right', lineBreak: false });
    doc.font('B').fontSize(9.5).fillColor(GREY).text(`for ${plan.travellers}`, M + W - 176, ty + 56, { width: 160, align: 'right', lineBreak: false });
    doc.y = ty + 102;
    // The three numbers the owner asked to see on the quotation itself (owner 2 Dec): cheapest live hotel
    // night, cheapest live flight, cheapest live cab - or an honest dash when nothing came back.
    const NOTE_Y = PAGE_H - 58;
    if (plan.quotes) {
      // The three cards must finish above the print note, so their top is clamped to leave a real gap.
      const qy = quoteCardsTop(doc.y, NOTE_Y);
      const cards: Array<[string, string, string]> = [
        ['Hotel', plan.quotes.hotels.length ? `${inr(plan.quotes.hotels[0].price)}` : 'Not live', plan.quotes.hotels.length ? `per night, ${plan.quotes.hotels[0].seller}` : 'no live price now'],
        ['Flight', plan.quotes.flights.length ? `${inr(plan.quotes.flights[0].price)}` : 'Not live', plan.quotes.flights.length ? `per person, ${plan.quotes.flights[0].seller}` : 'no live price now'],
        (() => {
          const c = plan.quotes.cabs.find((x) => x.price > 0);
          if (c) return ['Cab', inr(c.price), `cheapest, ${c.seller}`] as [string, string, string];
          const any = plan.quotes.cabs[0];
          return ['Cab', 'In app', any ? `${any.seller}, fare shown at booking` : 'no live price now'] as [string, string, string];
        })(),
      ];
      cards.forEach(([label, value, sub], i) => {
        const x = M + i * (W / 3);
        doc.roundedRect(x + 2, qy, W / 3 - 8, 62, 8).fillAndStroke(CARD, HAIRLINE);
        doc.font('B').fontSize(9).fillColor(GREY).text(label.toUpperCase(), x + 12, qy + 10);
        doc.font('B').fontSize(17).fillColor(BLUE).text(value, x + 12, qy + 24, { width: W / 3 - 26 });
        doc.font('R').fontSize(7.5).fillColor(GREY).text(sub, x + 12, qy + 48, { width: W / 3 - 26, lineBreak: false, ellipsis: true });
      });
      doc.y = qy + 70;
    }
    doc.font('R').fontSize(8).fillColor(GREY).text('Please think twice before printing. Save paper, it is good for the environment.', M, NOTE_Y, { lineBreak: false });

    // ---------------------------------------------------------------- itinerary table
    doc.addPage();
    doc.roundedRect(M, doc.y - 4, W, 34, 8).fill('#fdeef0');
    doc.rect(M, doc.y - 4, 4, 34).fill(BLUE);
    doc.font('B').fontSize(18).fillColor('#a81a33').text('Your Itinerary', M + 14, doc.y + 3, { width: W - 14 });
    doc.font('B').fontSize(28).fillColor(INK).text(plan.title, M, doc.y + 12, { width: W });
    doc.moveDown(0.6);
    for (const stay of plan.stays) {
      room(60);
      const y0 = doc.y;
      doc.roundedRect(M, y0, W, 24, 4).fill('#fdeee9');
      doc.rect(M, y0, 4, 24).fill(BRAND);
      doc.font('B').fontSize(11).fillColor(INK).text(stay.place, M + 10, y0 + 6, { continued: true });
      doc.font('R').text(`  -  ${stay.nights} Night${stay.nights > 1 ? 's' : ''} Stay`);
      doc.y = y0 + 28;
      const stayDays = plan.itinerary.filter((d) => d.place === stay.place);
      for (const d of stayDays) {
        const lines: string[] = [];
        if (d.checkIn) lines.push(`Check in to ${d.checkIn}`);
        for (const a of d.activities) lines.push(a.name);
        if (d.checkOut) lines.push(`Checkout from ${d.checkOut}`);
        if (!lines.length) lines.push('Day at leisure');
        const rowH = Math.max(34, lines.length * 16 + 12);
        room(rowH + 4);
        const y = doc.y;
        doc.rect(M, y, W, rowH).fillAndStroke(CARD, '#f2e3e5');
        doc.rect(M, y, 140, rowH).fillAndStroke('#fbf7f7', '#f0e4e6');
        doc.font('B').fontSize(10).fillColor(GREY).text(`${fmtDate(d.date)}, Day ${d.day}`, M + 10, y + 11, { width: 124 });
        let ly = y + 9;
        for (const l of lines) {
          doc.font(/^(Check in|Checkout)/.test(l) ? 'B' : 'R').fontSize(10).fillColor(INK).text(l, M + 152, ly, { width: W - 162 });
          ly += 16;
        }
        doc.y = y + rowH + 2;
      }
      doc.moveDown(0.4);
    }

    // ---------------------------------------------------------------- day wise
    section(260);
    sectionTitle('Day Wise Details');
    doc.moveDown(0.2);
    for (const d of plan.itinerary) {
      room(120);
      doc.moveDown(0.4);
      const y0 = doc.y;
      doc.font('B').fontSize(26).fillColor(INK).text(`Day ${d.day}`, M, y0);
      doc.font('B').fontSize(14).fillColor(INK).text(fmtDateLong(d.date), M, y0 + 8, { width: W, align: 'right' });
      doc.moveDown(0.3);
      doc.font('R').fontSize(10).fillColor(GREY).text(d.theme, M, doc.y, { width: W });
      doc.moveDown(0.5);
      if (d.stayName) {
        room(70);
        const y = doc.y;
        doc.roundedRect(M, y, W, 56, 6).fillAndStroke('#fdf8f8', '#f1dfe2');
        doc.font('B').fontSize(9).fillColor('#ffffff');
        doc.roundedRect(M + 12, y + 12, 40, 16, 4).fill(INK);
        doc.font('B').fontSize(8.5).fillColor('#ffffff').text('Stay', M + 12, y + 16, { width: 40, align: 'center' });
        doc.font('B').fontSize(12).fillColor(INK).text(d.stayName, M + 62, y + 10, { width: W - 74 });
        doc.font('R').fontSize(9.5).fillColor(GREY).text(
          `${d.stayNote || d.place}   |   Check in 2 PM, check out 12 PM`, M + 62, y + 30, { width: W - 74 },
        );
        doc.y = y + 64;
      }
      for (const a of d.activities) {
        const detail = a.detail || '';
        const h = 38 + Math.ceil(detail.length / 95) * 13;
        room(h + 10);
        const y = doc.y;
        doc.font('B').fontSize(9.5).fillColor(GREY).text(`Activity  ${a.duration}`, M, y);
        doc.font('B').fontSize(12.5).fillColor(INK).text(a.name, M, y + 15, { width: W - 20 });
        const after = doc.y;
        if (detail) doc.font('R').fontSize(9.5).fillColor('#2b2f36').text(detail, M, after + 3, { width: W - 10, lineGap: 2 });
        doc.moveDown(0.6);
      }
      if (d.meals) {
        room(30);
        doc.font('B').fontSize(10).fillColor(INK).text('Day Meals  ', M, doc.y, { continued: true });
        doc.font('R').fillColor('#2b2f36').text(d.meals);
        doc.moveDown(0.3);
      }
      if (!d.activities.length && !d.stayName) {
        room(50);
        const y = doc.y;
        doc.roundedRect(M, y, W, 44, 6).fill('#fde8df');
        doc.font('B').fontSize(11).fillColor(INK).text('Day At Leisure', M + 12, y + 8);
        doc.font('R').fontSize(9.5).fillColor(GREY).text('Spend the day at leisure and explore at your own pace.', M + 12, y + 25);
        doc.y = y + 52;
      }
      doc.moveTo(M, doc.y).lineTo(M + W, doc.y).strokeColor(LINE).lineWidth(0.8).stroke();
      doc.moveDown(0.3);
    }

    // ---------------------------------------------------------------- sights, with their photos
    // The cover already carries photo 1. The rest go in a grid sized to how many we really have, so a plan with
    // two photos gets two large pictures instead of one small one on an empty page.
    const gallery = photos.slice(1);
    if (gallery.length) {
      // 3 photos in two columns leaves a hole in the grid; a single row of three fills the width cleanly.
      const cols = gallery.length === 1 ? 1 : gallery.length === 3 ? 3 : 2;
      const gap = 14;
      const cellW = (W - gap * (cols - 1)) / cols;
      const imgH = cols === 1 ? 216 : cols === 3 ? 150 : 132;
      const rowsN = Math.ceil(gallery.length / cols);
      section(70 + rowsN * (imgH + 52));
      sectionTitle('Sights You Will See');
      doc.font('R').fontSize(9.5).fillColor(GREY)
        .text('Photos of the places named in your itinerary. Each picture is credited to its photographer.', M, doc.y, { width: W });
      doc.moveDown(0.8);
      let x = M;
      let y = doc.y;
      let col = 0;
      for (const ph of gallery) {
        if (y + imgH + 52 > PAGE_H - 60 && col === 0) { doc.addPage(); y = M; }
        const cardH = imgH + 40;
        doc.roundedRect(x, y, cellW, cardH, 10).fillAndStroke(CARD, HAIRLINE);
        try {
          doc.save();
          doc.roundedRect(x + 6, y + 6, cellW - 12, imgH - 6, 7).clip();
          doc.image(ph.bytes, x + 6, y + 6, { cover: [cellW - 12, imgH - 6], align: 'center', valign: 'center' });
          doc.restore();
        } catch { continue; }
        doc.font('B').fontSize(9.5).fillColor(INK).text(ph.label.slice(0, 60), x + 8, y + imgH + 6, { width: cellW - 16, lineBreak: false, ellipsis: true });
        doc.font('R').fontSize(7).fillColor(GREY).text(ph.credit.slice(0, 90), x + 8, y + imgH + 20, { width: cellW - 16, lineBreak: false, ellipsis: true });
        col += 1;
        if (col === cols) { col = 0; x = M; y += imgH + 52; }
        else x += cellW + gap;
      }
      doc.y = (col === 0 ? y : y + imgH + 52) + 4;
    }

    // ---------------------------------------------------------------- live prices
    // OWNER 2 Dec: "hotel, flight, car price in this quotation needs to be mentioned". These are real rows
    // read from the same metasearch the site runs, for THIS destination, with the seller and the read time.
    const q = plan.quotes;
    if (q) {
      section(300);
      sectionTitle('Live Prices Right Now');
      doc.font('R').fontSize(9.5).fillColor(GREY).text(
        `Real prices for ${q.city}, read ${readAtLabel(q.readAt)} IST from the sellers below. Fares and room rates move through the day, so confirm on the seller's page before you pay.`,
        M, doc.y + 2, { width: W, lineGap: 2 },
      );
      doc.moveDown(0.8);
      const group = (label: string, rows: LiveQuote[], status: string, per: string) => {
        room(rows.length ? 110 : 50);
        doc.moveDown(0.5);
        doc.font('B').fontSize(13).fillColor(INK).text(label, M, doc.y);
        doc.moveDown(0.25);
        if (!rows.length) {
          doc.font('R').fontSize(10).fillColor(GREY).text(status || `No live ${label.toLowerCase()} price right now.`, M, doc.y, { width: W });
          doc.moveDown(0.6);
          return;
        }
        const hy = doc.y;
        doc.rect(M, hy, W, 22).fill('#fdeef0');
        doc.font('B').fontSize(9).fillColor(INK).text('Seller and option', M + 8, hy + 7, { width: W - 150 });
        doc.font('B').fontSize(9).fillColor(INK).text(per, M + W - 142, hy + 7, { width: 134, align: 'right' });
        doc.y = hy + 24;
        for (const r of rows) {
          const detailH = r.detail ? 12 : 0;
          const rowH = 30 + detailH;
          room(rowH + 6);
          const y = doc.y;
          doc.rect(M, y, W, rowH).fillAndStroke(CARD, '#f2e3e5');
          doc.font('B').fontSize(9).fillColor(BLUE).text(r.seller, M + 8, y + 6, { width: 90 });
          doc.font('B').fontSize(9.5).fillColor(INK).text(r.title, M + 100, y + 6, { width: W - 250, lineBreak: false, ellipsis: true });
          if (r.detail) doc.font('R').fontSize(8).fillColor(GREY).text(r.detail, M + 100, y + 19, { width: W - 250, lineBreak: false, ellipsis: true });
          doc.font('B').fontSize(r.price > 0 ? 11 : 9.5).fillColor(r.price > 0 ? INK : GREY).text(r.price > 0 ? inr(r.price) : 'Fare in app', M + W - 142, y + 8, { width: 134, align: 'right' });
          doc.y = y + rowH + 2;
        }
        doc.moveDown(0.5);
      };
      group('Hotels', q.hotels, q.status.hotels, 'per night');
      group(`Flights from ${q.origin}`, q.flights, q.status.flights, 'per person');
      group('Cabs and transfers', q.cabs, q.status.cabs, 'per trip/day');
      room(60);
      doc.moveDown(0.4);
      doc.font('R').fontSize(9).fillColor(GREY).text(
        'Every row above is the cheapest real listing we could read for this destination at the time shown. Compare the full list, including other dates, on try1second.com.',
        M, doc.y, { width: W, lineGap: 2 },
      );
    }

    // ---------------------------------------------------------------- budget
    section(230);
    sectionTitle('Estimated Budget');
    doc.font('R').fontSize(9.5).fillColor(GREY).text(
      `For ${plan.travellers}. Estimates only, in Indian rupees, taxes included where typical.`, M, doc.y + 2, { width: W },
    );
    doc.moveDown(0.8);
    const tag = (live: boolean) => (live ? '  (live price)' : '  (AI estimate)');
    const rows: Array<[string, number]> = [
      [`Stay${tag(plan.budget.basis.stay === 'live')}`, plan.budget.stay],
      ['Activities and tours  (AI estimate)', plan.budget.activities],
      [`Local transfers and transport${tag(plan.budget.basis.transport === 'live')}`, plan.budget.transport],
      ['Food (beyond included breakfast)  (AI estimate)', plan.budget.food],
    ];
    const hy2 = doc.y;
    doc.rect(M, hy2, W, 24).fill('#fdeef0');
    doc.font('B').fontSize(10).fillColor(INK).text('Component', M + 10, hy2 + 7);
    doc.text('Estimate', M, hy2 + 7, { width: W - 10, align: 'right' });
    doc.y = hy2 + 26;
    for (const [label, val] of rows) {
      const y = doc.y;
      doc.rect(M, y, W, 26).fillAndStroke(CARD, '#f2e3e5');
      doc.font('R').fontSize(10.5).fillColor(INK).text(label, M + 10, y + 7);
      doc.font('B').text(inr(val), M, y + 7, { width: W - 10, align: 'right' });
      doc.y = y + 26;
    }
    const y3 = doc.y;
    doc.rect(M, y3, W, 32).fill('#fdeef0');
    doc.font('B').fontSize(12).fillColor(INK).text('Total estimate', M + 10, y3 + 9);
    doc.font('B').fontSize(14).fillColor(BLUE).text(inr(plan.budget.total), M, y3 + 8, { width: W - 10, align: 'right' });
    doc.y = y3 + 44;
    doc.font('R').fontSize(9.5).fillColor(GREY).text(plan.budget.note, M, doc.y, { width: W, lineGap: 2 });

    // ---------------------------------------------------------------- good to know
    // A flat "needs 330pt" pushed this section to a fresh page and left the budget page half empty. Its real
    // height is the tip blocks plus the closing card, so ask for exactly that (plus a short buffer).
    const tipLines = [...plan.tips.bestTime, ...plan.tips.visa, ...plan.tips.money, ...plan.tips.safety];
    const tipsH = 40 + tipLines.length * 26 + 120;
    section(Math.min(tipsH, 300));
    sectionTitle('Good To Know');
    doc.moveDown(0.3);
    const block = (title: string, lines: string[]) => {
      if (!lines.length) return;
      room(40 + lines.length * 16);
      doc.font('B').fontSize(13).fillColor(INK).text(title, M, doc.y);
      doc.moveDown(0.3);
      for (const l of lines) {
        room(24);
        const y = doc.y;
        doc.circle(M + 4, y + 6, 2.4).fill(BLUE);
        doc.font('R').fontSize(10).fillColor('#2b2f36').text(l, M + 16, y, { width: W - 20, lineGap: 2 });
        doc.moveDown(0.25);
      }
      doc.moveDown(0.6);
    };
    block('Best time to visit', [plan.tips.bestTime]);
    block('Visa and documents', plan.tips.visa);
    block('Money and getting around', plan.tips.money);
    block('Packing and safety', plan.tips.safety);
    room(90);
    const ny = doc.y;
    doc.roundedRect(M, ny, W, 82, 8).fillAndStroke(CARD, HAIRLINE);
    doc.font('B').fontSize(11).fillColor(INK).text('About this plan', M + 14, ny + 12);
    doc.font('R').fontSize(9.5).fillColor(GREY).text(
      'This itinerary was generated by Try1Second AI from your destination and trip length. Hotel names and prices are suggestions and are not a booking. Check availability, entry rules and prices with the hotel or operator before you pay. Compare live prices for flights, hotels and cabs on try1second.com.',
      M + 14, ny + 30, { width: W - 28, lineGap: 2 },
    );

    // ---------------------------------------------------------------- closing strip
    // The last page used to stop mid-page and look unfinished. This band is anchored just above the footer and
    // only repeats numbers already stated in the document (days, stays, activities, the same total).
    const stripH = 74;
    const stripY = PAGE_H - 60 - stripH;
    if (doc.y + 20 < stripY) {
      doc.roundedRect(M, stripY, W, stripH, 12).fillAndStroke(CARD, '#f0c9cf');
      doc.rect(M, stripY, 4, stripH).fill(BLUE);
      const stats: Array<[string, string]> = [
        [String(plan.days), 'Days'],
        [String(plan.stays.length), plan.stays.length === 1 ? 'Stay area' : 'Stay areas'],
        [String(plan.activityCount), 'Activities'],
        [inr(plan.budget.total), 'Estimate'],
      ];
      const colW = (W - 24) / stats.length;
      stats.forEach(([value, label], i) => {
        const x = M + 16 + i * colW;
        doc.font('B').fontSize(15).fillColor(i === stats.length - 1 ? BLUE : INK).text(value, x, stripY + 16, { width: colW - 12, lineBreak: false });
        doc.font('R').fontSize(8).fillColor(GREY).text(label.toUpperCase(), x, stripY + 40, { width: colW - 12, lineBreak: false });
      });
      doc.font('R').fontSize(8).fillColor(GREY).text(
        `${plan.title}  ·  planned ${fmtDateLong(plan.createdOn)}  ·  try1second.com`,
        M + 16, stripY + stripH - 14, { width: W - 32, lineBreak: false, ellipsis: true },
      );
    }

    // ---------------------------------------------------------------- footer on every page
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      // The footer sits inside the bottom margin; without this pdfkit answers by adding a blank page per footer.
      doc.page.margins.bottom = 0;
      doc.font('R').fontSize(8).fillColor(GREY).text(`Try1Second  |  try1second.com  |  Page ${i + 1} of ${range.count}`, M, PAGE_H - 34, { width: W, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}
