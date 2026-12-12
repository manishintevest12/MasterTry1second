/**
 * CAB CITY COVERAGE (owner 12 Dec 2026: "cab hr city pr aana chaiye").
 *
 * Measured on production, city-shaped cab searches: Delhi, Mumbai, Bengaluru, Jaipur, Lucknow and Hyderabad answered
 * only with Bharat Taxi / Quick Ride rows - no Uber, no Ola, no Rapido - and Patna answered NOTHING at all. The reason
 * is structural, not a bug in one parser: Uber/Ola/Rapido price a TRIP (both ends geocoded), so a city with no route
 * gives them nothing to quote, and the intercity operators do not serve every city.
 *
 * What this adds: for any cab answer, if a major city provider is missing from the rows, it appears ONCE with its own
 * city link and an honest "fare on the app" state - never a price we did not receive. A provider that DID quote is
 * left exactly as it is, so a priced Uber trip never gets a second, priceless Uber card next to it.
 *
 * Nothing is invented: the fare stays unknown, the link carries the searched city, and the card says why it has no
 * number (ride-hailing prices are quoted per trip inside the app).
 */


export interface CoverageInput {
  rows: any[];
  city: string;
  lat?: number | string;
  lng?: number | string;
  /** The words the shopper used, so the card can show them back. */
  route?: string;
}

function slug(city: string): string {
  return city.toLowerCase().trim().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-');
}

/**
 * City links, LIVE-VERIFIED 12 Dec (HTTP 200, the city named on the page):
 *   https://m.uber.com/looking?pickup[formatted_address]=Jaipur            "Request a Ride with Uber"
 *   https://book.olacabs.com/?pickup_name=Jaipur                          "Book Cabs Nearby at Best Price"
 *   https://indrive.com/en-in/cities/jaipur                                "Taxi alternative in Jaipur"
 * Rapido publishes no per-city page (rapido.bike/cities/jaipur answers 404), so its entry point is the honest limit.
 */
function cityLink(key: string, city: string, lat?: number | string, lng?: number | string): string {
  const plat = Number(lat);
  const plng = Number(lng);
  const point = Number.isFinite(plat) && Number.isFinite(plng) && Math.abs(plat) <= 90 && Math.abs(plng) <= 180;
  if (key === 'uber') {
    const q = new URLSearchParams({ 'pickup[formatted_address]': city });
    if (point) { q.set('pickup[latitude]', String(plat)); q.set('pickup[longitude]', String(plng)); }
    return `https://m.uber.com/looking?${q.toString()}`;
  }
  if (key === 'ola') return `https://book.olacabs.com/?pickup_name=${encodeURIComponent(city)}`;
  if (key === 'indrive') return `https://indrive.com/en-in/cities/${slug(city)}`;
  if (key === 'rapido') return 'https://m.rapido.bike/';
  return '';
}

const PROVIDERS: Array<{ key: string; seller: string; title: (city: string) => string; note: string }> = [
  {
    key: 'uber',
    seller: 'Uber',
    title: (c) => `${c} cab - Uber (city rides, fare on the Uber app)`,
    note: 'Uber quotes every ride inside its own app, so there is no public fare to show for a city search. The link opens Uber on your city.',
  },
  {
    key: 'ola',
    seller: 'Ola',
    title: (c) => `${c} cab - Ola (city rides, fare on the Ola app)`,
    note: 'Ola quotes the fare after it sees your pickup and drop in the app. The link opens Ola with your city as the pickup.',
  },
  {
    key: 'rapido',
    seller: 'Rapido',
    title: (c) => `${c} bike, auto and cab - Rapido (fare on the Rapido app)`,
    note: 'Rapido prices a bike, auto or cab only once a pickup and drop are chosen in the app. The link opens Rapido for your city.',
  },
  {
    key: 'indrive',
    seller: 'InDrive',
    title: (c) => `${c} cab - InDrive (you name the fare in the app)`,
    note: 'InDrive rides are passenger-name-your-price, so no fare exists to quote for a city search.',
  },
];

function sellerOf(row: any): string {
  return String(row?.seller || row?.vendor || row?.provider || '').toLowerCase();
}

/** True when this answer already carries that provider (priced or not): a second, priceless card would be noise. */
function hasProvider(rows: any[], key: string): boolean {
  return rows.some((r) => sellerOf(r).includes(key));
}

export function withCabCityCoverage(input: CoverageInput): any[] {
  const rows = Array.isArray(input.rows) ? input.rows : [];
  const city = String(input.city || '').trim();
  if (!city) return rows;
  const missing = PROVIDERS.filter((p) => !hasProvider(rows, p.key));
  if (!missing.length) return rows;
  const extra = missing.map((p) => {
    const title = p.title(city);
    const url = cityLink(p.key, city, input.lat, input.lng);
    return {
      id: `cab-coverage-${p.key}-${city.toLowerCase().replace(/\s+/g, '-')}`,
      title,
      price: null,
      priceAvailable: false,
      currency: 'INR',
      seller: p.seller,
      vendor: p.seller,
      provider: p.seller,
      brand: p.seller,
      vertical: 'cab',
      sellerUrl: url,
      availability: 'Fare on the app',
      attributes: {
        pickup: city,
        vehicle_type: p.key === 'rapido' ? 'Bike / Auto / Cab' : 'Cab',
        trip_type: 'city rides',
        price_basis: p.note,
        data_note: `City coverage row: ${p.seller} serves ${city}, but a fare needs a pickup and drop, so no price is claimed here. Link carries the searched city (${city}).`,
        coverage: 'true',
        ...(input.route ? { route: input.route } : {}),
      },
      capturedAt: new Date().toISOString(),
    };
  });
  return [...rows, ...extra];
}
