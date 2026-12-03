/**
 * PLAN MY TRIP - the itinerary engine.
 *
 * OWNER 3 Dec: "hume itinerary ke liye google ai ki kya jaroorat hai humere system ko hi itna smart bnao ki ye
 * sb khud kr le aur multiple place add krne ka option v do, kyunki jaroori thori hai hai ki ek hi city explore
 * kre user."
 *
 * So this is the planner: plain code, no model. It decides
 *   1. how many nights each stop gets (explicit nights win; otherwise days are spread by stop size),
 *   2. what each day does (arrival, full days grouped by area, transfer days, departure),
 *   3. which real attractions fill each day, from the corpus in attractions.ts,
 *   4. a cost estimate that the caller replaces with live prices where it has them.
 *
 * Honesty rules kept from the AI version: real venues only (a place with no corpus entry gets a generic but
 * truthful day, never invented names), no prices presented as quotes, no contact details.
 */
import { attractionsFor, knowBeforeFor, gettingAroundFor, taglineFor, findPlace, type Attraction } from './attractions';

export interface Stop { name: string; nights: number }

export interface EngineInput {
  stops: Stop[];
  startDate: string;
  travellers: string;
  /** Display name for the whole trip (a country, or the first stop). */
  tripLabel: string;
}

export interface EngineActivity { name: string; duration: string; detail: string }
export interface EngineDay {
  day: number;
  date: string;
  place: string;
  theme: string;
  stayName?: string;
  stayNote?: string;
  checkIn?: string;
  checkOut?: string;
  activities: EngineActivity[];
  meals: string;
  /** Rough ticket/spend estimate for this day's activities, in INR for the whole group. */
  dayCost: number;
}
export interface EnginePlan {
  days: EngineDay[];
  summary: string;
  title: string;
  tips: { bestTime: string; visa: string[]; money: string[]; safety: string[] };
  /** Per-place cost of the activities chosen (INR, whole group). */
  activitiesCost: number;
  /** True when at least one stop had no corpus entry, so the caller can say so. */
  hasGenericDays: boolean;
}

const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const hrs = (h: number) => (h >= 8 ? `${Math.round(h)} hrs` : h % 1 === 0 ? `${h} hrs` : `${h.toFixed(1)} hrs`);

/** Cost weight per kind of attraction, for the estimate only (never shown as a ticket price). */
const KIND_COST: Record<string, number> = {
  daytrip: 3200, show: 1400, museum: 900, temple: 300, sight: 700, nature: 900,
  beach: 400, market: 500, walk: 300, food: 1500,
};

const KIND_DETAIL: Record<string, string> = {
  daytrip: 'A full day out: leave early, carry water and keep the evening free.',
  show: 'Timed in the evening, so the rest of the day stays flexible.',
  museum: 'Indoor, so it also works as the rainy-day option.',
  temple: 'Dress modestly: shoulders and knees covered, shoes off at the entrance.',
  sight: 'A guided visit adds context here; tickets are at the gate.',
  nature: 'Weather decides this one; keep a flexible slot.',
  beach: 'No booking needed: go early for space, stay for the sunset.',
  market: 'Cash and bargaining help; the lanes are best on foot.',
  walk: 'A self-guided walk: the fun is in the lanes, not a single sight.',
  food: 'Go hungry and order what the next table is having.',
};

/** Spread the nights across stops when the traveller only gave place names. */
export function allocateNights(stops: Stop[], totalNights: number): Stop[] {
  const withNights = stops.filter((s) => Number.isFinite(s.nights) && s.nights > 0);
  const without = stops.filter((s) => !(Number.isFinite(s.nights) && s.nights > 0));
  if (!without.length) {
    // Normalise so the stops add up to the trip length: trim the last stop, or extend it.
    const sum = withNights.reduce((a, s) => a + s.nights, 0);
    if (sum === totalNights) return withNights;
    const out = withNights.map((s) => ({ ...s }));
    if (sum > totalNights) {
      let excess = sum - totalNights;
      for (let i = out.length - 1; i >= 0 && excess > 0; i--) {
        const cut = Math.min(out[i].nights - 1, excess);
        out[i].nights -= cut;
        excess -= cut;
        if (out[i].nights <= 0) out.splice(i, 1);
      }
    } else {
      out[out.length - 1].nights += totalNights - sum;
    }
    return out.filter((s) => s.nights > 0);
  }
  const fixedNights = withNights.reduce((a, s) => a + s.nights, 0);
  const spare = Math.max(0, totalNights - fixedNights);
  const each = Math.max(1, Math.floor(spare / without.length));
  const out = [...withNights.map((s) => ({ ...s }))];
  without.forEach((s, i) => {
    const n = i === without.length - 1 ? Math.max(1, spare - each * (without.length - 1)) : each;
    out.push({ name: s.name, nights: n });
  });
  return out.filter((s) => s.nights > 0);
}

/**
 * Pick the day's attractions without repeating any. One area per day first (so a day does not zig-zag), then
 * top up from the next area when the day is still thin. A day that carries a transfer or an arrival only takes
 * light, short stops - an 8-hour island tour cannot sit behind a 5-hour inter-city drive.
 */
function pickDay(remaining: Attraction[], maxHours: number, lightOnly: boolean, preferDaytrip = false): Attraction[] {
  if (!remaining.length) return [];
  // A short stop has one full day, and that day is usually the reason the place is on the route: take the
  // day trip (Phi Phi from Phuket, Dudhsagar from Goa) instead of a museum plus a walk.
  if (preferDaytrip) {
    const trip = remaining.find((a) => a.kind === 'daytrip' && a.hours <= Math.max(maxHours, 10));
    if (trip) return [trip];
  }
  const fits = (a: Attraction) => a.hours <= maxHours && (!lightOnly || (a.hours <= 2.5 && !['daytrip'].includes(a.kind)));
  const candidates = remaining.filter(fits);
  if (!candidates.length) return [];
  const chosen: Attraction[] = [];
  let used = 0;
  const take = (list: Attraction[]) => {
    for (const a of list) {
      if (chosen.includes(a)) continue;
      if (used + a.hours > maxHours && chosen.length) continue;
      chosen.push(a);
      used += a.hours;
      if (used >= maxHours - 0.5) break;
    }
  };
  take(candidates.filter((a) => a.area === candidates[0].area));
  // Top up with ONE short stop from another area only when the day is nearly empty. Anything longer means
  // crossing the city twice, which is exactly what this planner is supposed to avoid.
  if (used < 2.5 && maxHours >= 5) {
    const extra = candidates.find((a) => !chosen.includes(a) && a.hours <= 2 && !a.evening);
    if (extra) { chosen.push(extra); used += extra.hours; }
  }
  return chosen;
}

/** The plan itself. Deterministic: same input, same document. */
export function buildItinerary(input: EngineInput): EnginePlan {
  const stops = input.stops.filter((s) => s.name && s.nights > 0);
  const days: EngineDay[] = [];
  let dayNo = 1;
  let activitiesCost = 0;
  let hasGenericDays = false;
  const transferNotes: string[] = [];
  const checkouts: Array<{ day: number; place: string }> = [];

  stops.forEach((stop, stopIndex) => {
    const content = findPlace(stop.name);
    let pool = attractionsFor(stop.name);
    const place = stop.name;
    const isFirst = stopIndex === 0;
    const isLast = stopIndex === stops.length - 1;
    const prev = stopIndex > 0 ? stops[stopIndex - 1].name : '';
    const next = !isLast ? stops[stopIndex + 1].name : '';

    for (let i = 0; i < stop.nights; i++) {
      const isArrival = i === 0;
      const isPlaceLastDay = i === stop.nights - 1;
      const acts: EngineActivity[] = [];
      let dayCost = 0;
      let theme = '';

      if (isArrival && isFirst) {
        theme = `Arrive in ${place} and settle in`;
        acts.push({
          name: `Airport or station transfer to your hotel in ${place}`,
          duration: '1 hr',
          detail: 'Pre-paid taxi or app cab on arrival; keep the hotel address handy.',
        });
      } else if (isArrival && prev) {
        theme = `Travel from ${prev} to ${place}`;
        acts.push({
          name: `Transfer from ${prev} to ${place}`,
          duration: transferNotes[stopIndex - 1] || 'approx. 3-5 hrs',
          detail: `Check out of ${prev} in the morning and travel to ${place}. Keep the afternoon light.`,
        });
      }

      // arrival and transfer days stay light; full days take a proper block
      const budgetHours = isArrival ? 3 : 7;
      // Is this the only full day this stop gets? Then the headline day trip wins.
      const fullDaysLeft = stop.nights - i - (isArrival ? 0 : 0);
      const picked = pickDay(pool, budgetHours, isArrival, !isArrival && fullDaysLeft <= 1);
      pool = pool.filter((a) => !picked.includes(a));
      for (const a of picked) {
        acts.push({ name: a.name, duration: hrs(a.hours), detail: `${a.note} ${KIND_DETAIL[a.kind] || ''}`.trim() });
        dayCost += KIND_COST[a.kind] || 600;
      }
      if (!picked.length) {
        // No corpus entry for this place (or the pool is used up): say so plainly instead of inventing venues.
        hasGenericDays = true;
        if (isArrival && !acts.length) {
          theme = `Arrive in ${place} and settle in`;
          acts.push({ name: `Airport or station transfer to your hotel in ${place}`, duration: '1 hr', detail: 'Pre-paid taxi or app cab on arrival.' });
        }
        // Worldwide coverage without inventing venues: a real structure for the day (one area in the morning,
        // something local after lunch, the evening free), and an honest note that we have no vetted list yet.
        acts.push({
          name: `${place}: main sight or old town, morning`,
          duration: isArrival ? '2 hrs' : '3 hrs',
          detail: `We do not have a vetted list for ${place} yet. Start with the one sight every guide agrees on (ask your hotel desk or the local tourism board), and stay in one area rather than crossing the city.`,
        });
        if (!isArrival) {
          acts.push({
            name: `${place}: local market, museum or viewpoint`,
            duration: '2 hrs',
            detail: 'Pick whatever is closest to the morning sight; a market or a viewpoint is the cheapest way to see how the place actually works.',
          });
          acts.push({
            name: `Evening free in ${place}`,
            duration: '2 hrs',
            detail: 'Keep the evening unplanned: a local restaurant and a walk is the part most travellers remember.',
          });
        }
        dayCost += isArrival ? 600 : 1400;
        theme = isArrival ? `Arrive in ${place} and settle in` : `Explore ${place}`;
      }
      if (!theme) theme = picked.length ? `${place}: ${picked[0].name.split('(')[0].trim()}` : `A day in ${place}`;

      // check-out happens on the last morning in this place, whether we leave the city or fly home
      const checksOut = isPlaceLastDay;
      if (checksOut) checkouts.push({ day: dayNo, place });

      days.push({
        day: dayNo,
        date: addDays(input.startDate, dayNo - 1),
        place,
        theme,
        stayName: isArrival ? `Your hotel in ${place}` : undefined,
        stayNote: isArrival ? `Pick by budget on try1second.com; ${content ? content.gettingAround : 'app cabs work well here'}` : undefined,
        checkIn: isArrival ? `Hotel in ${place}` : undefined,
        checkOut: checksOut && !next ? `Hotel in ${place}` : undefined,
        activities: acts,
        meals: isArrival ? 'Dinner at leisure' : 'Breakfast at the hotel, if included',
        dayCost,
      });
      activitiesCost += dayCost;
      dayNo++;
    }

    // inter-city transfer length, noted for the next stop's arrival day
    if (next) transferNotes[stopIndex] = 'approx. 3-6 hrs (check the route)';
  });

  // departure day, after the last stop's nights
  const lastPlace = stops.length ? stops[stops.length - 1].name : input.tripLabel;
  days.push({
    day: dayNo,
    date: addDays(input.startDate, dayNo - 1),
    place: lastPlace,
    theme: 'Last morning and departure',
    checkOut: `Hotel in ${lastPlace}`,
    activities: [{
      name: `Transfer from your hotel in ${lastPlace} to the airport or station`,
      duration: '1 hr',
      detail: 'Leave with a buffer for traffic and check-in; keep the boarding pass offline.',
    }],
    meals: 'Breakfast at the hotel, if included',
    dayCost: 0,
  });

  // ---------------------------------------------------------------- summary and title
  const nights = stops.reduce((a, s) => a + s.nights, 0);
  const placeNames = stops.map((s) => s.name);
  const title = stops.length === 1
    ? `${stops[0].name} Getaway`
    : `${input.tripLabel || placeNames[0]} - ${placeNames.slice(0, 3).join(', ')}`;
  const routeLine = stops.map((s) => `${s.nights}N ${s.name}`).join(' \u2022 ');
  const taglines = placeNames.map((p) => taglineFor(p)).filter(Boolean);
  const summary = [
    `A ${nights + 1}-day plan across ${stops.length === 1 ? placeNames[0] : `${stops.length} places`}: ${routeLine}.`,
    taglines.length ? `Expect ${taglines.slice(0, 2).join('; ')}.` : '',
    'Days are grouped by area so you are not crossing the city twice, and every stop keeps a free evening.',
  ].filter(Boolean).join(' ');

  // ---------------------------------------------------------------- tips, from the corpus
  const know = placeNames.flatMap((p) => knowBeforeFor(p));
  const around = placeNames.map((p) => gettingAroundFor(p)).filter(Boolean);
  const tips = {
    bestTime: 'Peak season is the most expensive week of the year for this route; shoulder months are cheaper and quieter. Check the weather for your exact dates before booking.',
    visa: [
      'Check entry rules and any permit for every stop on this route before booking, not just the first one.',
      'Carry printed hotel confirmations and a return ticket; some borders ask for both.',
    ],
    money: [
      around.length ? `Getting around: ${around.slice(0, 2).join(' ')}` : 'Use app cabs or the local metro where they exist; agree fares before boarding elsewhere.',
      'Keep a small cash float for markets, temples and small cafes; cards are not universal.',
    ],
    safety: know.length ? know.slice(0, 5) : [
      'Keep copies of your ID and bookings, offline as well as online.',
      'Buy travel insurance for anything longer than a week.',
    ],
  };

  return { days, summary, title, tips, activitiesCost, hasGenericDays };
}
