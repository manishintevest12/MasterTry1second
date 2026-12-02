/**
 * Destination resolution for Plan My Trip.
 *
 * OWNER 2 Dec: "muje pdf hr city hr destination ka real time chaiye, Thailand Maine example ke liye" - the
 * traveller types a country as often as a city, and the price surfaces are city-shaped (flights are quoted
 * city to city, hotels need a city). So a typed country is mapped to the gateway city its trips are actually
 * priced from, and the plan keeps saying the country the traveller asked for.
 *
 * Only places we can price are listed. Anything unknown is passed through as-is, so the behaviour for a city
 * we never heard of is exactly what it was before: the searches run with the typed name and the panels say
 * "no live price right now" instead of inventing one.
 */

export interface DestinationInfo {
  /** What the traveller typed, cleaned. Used as the document title and the AI prompt. */
  label: string;
  /** The city the price surfaces are asked for. Equal to label when the label is already a city. */
  priceCity: string;
  /** True when the label was a country and priceCity is only its main gateway. */
  viaGateway: boolean;
  /** Short honest note for the PDF explaining the gateway, when one was used. */
  note?: string;
}

/** Countries and the city their itineraries are priced from, plus the areas a plan should cover. */
const GATEWAYS: Record<string, { city: string; areas?: string[] }> = {
  thailand: { city: 'Bangkok', areas: ['Bangkok', 'Phuket', 'Krabi', 'Phi Phi Island', 'Pattaya', 'Chiang Mai'] },
  bali: { city: 'Denpasar', areas: ['Seminyak', 'Ubud', 'Nusa Penida', 'Kuta'] },
  indonesia: { city: 'Jakarta', areas: ['Jakarta', 'Bali', 'Yogyakarta'] },
  vietnam: { city: 'Hanoi', areas: ['Hanoi', 'Da Nang', 'Ho Chi Minh City', 'Ha Long'] },
  singapore: { city: 'Singapore' },
  malaysia: { city: 'Kuala Lumpur', areas: ['Kuala Lumpur', 'Langkawi', 'Penang'] },
  dubai: { city: 'Dubai' },
  uae: { city: 'Dubai', areas: ['Dubai', 'Abu Dhabi', 'Sharjah'] },
  'united arab emirates': { city: 'Dubai', areas: ['Dubai', 'Abu Dhabi', 'Sharjah'] },
  srilanka: { city: 'Colombo', areas: ['Colombo', 'Kandy', 'Galle'] },
  'sri lanka': { city: 'Colombo', areas: ['Colombo', 'Kandy', 'Galle'] },
  maldives: { city: 'Male' },
  nepal: { city: 'Kathmandu', areas: ['Kathmandu', 'Pokhara', 'Chitwan'] },
  bhutan: { city: 'Thimphu', areas: ['Thimphu', 'Paro', 'Punakha'] },
  japan: { city: 'Tokyo', areas: ['Tokyo', 'Kyoto', 'Osaka'] },
  korea: { city: 'Seoul', areas: ['Seoul', 'Busan', 'Jeju'] },
  'south korea': { city: 'Seoul', areas: ['Seoul', 'Busan', 'Jeju'] },
  europe: { city: 'Paris', areas: ['Paris', 'Rome', 'Amsterdam', 'Switzerland'] },
  france: { city: 'Paris' },
  italy: { city: 'Rome', areas: ['Rome', 'Venice', 'Florence'] },
  spain: { city: 'Barcelona', areas: ['Barcelona', 'Madrid'] },
  switzerland: { city: 'Zurich', areas: ['Zurich', 'Lucerne', 'Interlaken'] },
  germany: { city: 'Berlin', areas: ['Berlin', 'Munich', 'Frankfurt'] },
  uk: { city: 'London', areas: ['London', 'Edinburgh', 'Manchester'] },
  'united kingdom': { city: 'London', areas: ['London', 'Edinburgh', 'Manchester'] },
  england: { city: 'London' },
  usa: { city: 'New York', areas: ['New York', 'Las Vegas', 'Los Angeles', 'San Francisco'] },
  'united states': { city: 'New York' },
  canada: { city: 'Toronto', areas: ['Toronto', 'Vancouver'] },
  australia: { city: 'Sydney', areas: ['Sydney', 'Melbourne', 'Gold Coast'] },
  turkey: { city: 'Istanbul', areas: ['Istanbul', 'Cappadocia', 'Antalya'] },
  egypt: { city: 'Cairo', areas: ['Cairo', 'Luxor', 'Sharm El Sheikh'] },
  mauritius: { city: 'Port Louis' },
  'hong kong': { city: 'Hong Kong' },
  china: { city: 'Shanghai', areas: ['Shanghai', 'Beijing', 'Guangzhou'] },
  russia: { city: 'Moscow', areas: ['Moscow', 'Saint Petersburg'] },
  georgia: { city: 'Tbilisi' },
  azerbaijan: { city: 'Baku' },
  kazakhstan: { city: 'Almaty' },
  qatar: { city: 'Doha' },
  oman: { city: 'Muscat' },
  bahrain: { city: 'Manama' },
  kenya: { city: 'Nairobi' },
  southafrica: { city: 'Johannesburg' },
  'south africa': { city: 'Johannesburg', areas: ['Johannesburg', 'Cape Town'] },
};

const clean = (x: string) => String(x || '').replace(/\s+/g, ' ').trim();

export function resolveDestination(raw: string): DestinationInfo {
  const label = clean(raw);
  const key = label.toLowerCase().replace(/[^a-z\s]/g, '').trim();
  const hit = GATEWAYS[key];
  if (!hit) return { label, priceCity: label, viaGateway: false };
  const country = label.replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    label: country,
    priceCity: hit.city,
    viaGateway: true,
    note: hit.areas?.length
      ? `${country} is priced from ${hit.city}, its main gateway. A typical ${country} trip covers ${hit.areas.slice(0, 4).join(', ')}.`
      : `${country} is priced from ${hit.city}, its main gateway.`,
  };
}

/** Areas the AI should distribute days across, when the destination is a country. */
export function areasFor(label: string): string[] | null {
  const key = clean(label).toLowerCase().replace(/[^a-z\s]/g, '').trim();
  return GATEWAYS[key]?.areas || null;
}
