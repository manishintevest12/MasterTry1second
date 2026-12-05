/**
 * /plan-my-trip — the AI Trip Planner gets a real, indexable page (owner 5 Dec: "ab seo kro usme include kro
 * trip my plan v").
 *
 * Until now the planner was only a tab inside the app: no URL of its own, so it could not rank for the queries it
 * actually answers ("ai trip planner india", "goa itinerary with prices", "trip plan pdf"). This is a standalone,
 * server-rendered page in the same pattern as /about and /privacy: full HTML, no React mount, instant and
 * crawlable, with WebApplication + FAQPage + Breadcrumb structured data so Google can show it as an app page and
 * answer the questions directly. The CTA opens the planner inside the app (?tab=insights), which AppContext now
 * understands, so a visitor never lands on a dead end.
 */
import { SEO_HOST } from './data';

const BRAND_RED = '#cc2341';

const STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; line-height: 1.7; }
  header { background: ${BRAND_RED}; padding: 18px 20px; }
  header a { color: #fff; font-weight: 800; font-size: 20px; text-decoration: none; letter-spacing: -.02em; }
  header span { color: #ffd7d9; font-size: 12px; display: block; font-weight: 500; }
  main { max-width: 820px; margin: 0 auto; padding: 28px 20px 60px; }
  h1 { font-size: 30px; margin: 0 0 8px; letter-spacing: -.02em; }
  .lede { color: #475569; font-size: 16px; margin-bottom: 22px; }
  h2 { font-size: 18px; margin: 30px 0 8px; }
  p, li { font-size: 15px; color: #334155; }
  ul, ol { padding-left: 22px; }
  a { color: ${BRAND_RED}; }
  .cta { display: inline-block; background: ${BRAND_RED}; color: #fff; font-weight: 700; padding: 13px 22px; border-radius: 10px; text-decoration: none; margin: 10px 0 4px; }
  .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 18px 22px; margin: 14px 0; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin: 14px 0; }
  .tile { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 14px 16px; }
  .tile strong { display: block; font-size: 14px; }
  .tile span { font-size: 13px; color: #64748b; }
  details { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 16px; margin: 8px 0; }
  summary { font-weight: 600; cursor: pointer; font-size: 15px; }
  footer { border-top: 1px solid #e2e8f0; margin-top: 32px; padding-top: 16px; color: #64748b; font-size: 13px; }
`;

const FAQS: Array<{ q: string; a: string }> = [
  {
    q: 'What does the Try1Second AI trip planner do?',
    a: 'You type a destination, dates, how many people are travelling and the city you fly from. The planner builds a day-by-day itinerary and, at the same time, searches live flight, hotel, bus and cab prices for those exact dates so the plan carries real costs instead of guesses.',
  },
  {
    q: 'Is the trip planner free?',
    a: 'Yes. Planning and comparing are free. Try1Second earns from clearly labelled advertising and affiliate commissions from sellers, never from selling your data.',
  },
  {
    q: 'Does the planner book my tickets and hotels?',
    a: 'No. Try1Second is a metasearch engine: every row links straight to the seller, who completes the booking on their own site. The seller always has the final word on price at checkout.',
  },
  {
    q: 'Can I download the itinerary as a PDF?',
    a: 'Yes. Every plan can be exported as a branded, print-ready PDF with the day-by-day schedule, the live prices found for your dates, and credited photographs of the places in the plan.',
  },
  {
    q: 'Which cities and countries are covered?',
    a: 'Indian destinations are covered in depth — Goa, Jaipur, Udaipur, Manali, Kerala, Ladakh, Andaman and more — along with popular international trips from India such as Dubai, Thailand, Singapore, Bali and Vietnam. Prices come from the sellers that actually serve those routes.',
  },
  {
    q: 'Why do I need to enter the number of people and the departure city?',
    a: 'Because prices depend on both. A plan for four adults flying from Indore costs very differently from one person flying from Delhi, and hotel rates change with occupancy. Both fields are optional, but filling them makes every number in the plan exact.',
  },
];

const shell = (body: string) => `<!doctype html>
<html lang="en-IN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>AI Trip Planner — Day-by-Day Itinerary with Live Prices | Try1Second</title>
<meta name="description" content="Free AI trip planner for India and abroad: get a day-by-day itinerary with live flight, hotel, bus and cab prices for your exact dates, travellers and departure city. Export the plan as a branded PDF." />
<link rel="canonical" href="${SEO_HOST}/plan-my-trip" />
<meta name="robots" content="index, follow, max-image-preview:large" />
<meta property="og:title" content="AI Trip Planner — itinerary with live prices" />
<meta property="og:description" content="Type a destination and dates: the planner writes the day-by-day plan and prices it with live fares from real sellers." />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="Try1Second" />
<meta property="og:url" content="${SEO_HOST}/plan-my-trip" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="AI Trip Planner — itinerary with live prices | Try1Second" />
<meta name="twitter:description" content="A day-by-day trip plan with live flight, hotel, bus and cab prices for your dates." />
<link rel="icon" type="image/x-icon" href="/favicon.ico" />
<style>${STYLE}</style>
<script type="application/ld+json">
${JSON.stringify({
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebApplication',
      name: 'Try1Second AI Trip Planner',
      url: `${SEO_HOST}/plan-my-trip`,
      applicationCategory: 'TravelApplication',
      operatingSystem: 'Web, Android, iOS',
      description: 'AI trip planner that builds a day-by-day itinerary and prices it with live flight, hotel, bus and cab fares for the exact dates and travellers.',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'INR' },
      publisher: { '@type': 'Organization', name: 'Try1Second', url: SEO_HOST },
    },
    {
      '@type': 'FAQPage',
      mainEntity: FAQS.map((f) => ({
        '@type': 'Question',
        name: f.q,
        acceptedAnswer: { '@type': 'Answer', text: f.a },
      })),
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: SEO_HOST },
        { '@type': 'ListItem', position: 2, name: 'AI Trip Planner', item: `${SEO_HOST}/plan-my-trip` },
      ],
    },
  ],
})}
</script>
</head>
<body>
<header><a href="/">Try1Second</a><span>One second is all it takes to find the lowest price</span></header>
<main>
${body}
<footer>
<p>Try1Second compares live prices across flights, hotels, bus, cabs, shopping, grocery, food, movies and finance. <a href="/">Start a search</a> · <a href="/about">About</a> · <a href="/privacy-policy">Privacy</a> · <a href="/terms">Terms</a></p>
</footer>
</main>
</body>
</html>`;

export function plannerHtml(): string {
  return shell(`
<h1>AI Trip Planner with live prices</h1>
<p class="lede">Tell us where you want to go, your dates, how many people are travelling and the city you fly from. In one step you get a day-by-day itinerary plus the real flight, hotel, bus and cab fares for exactly those dates.</p>
<a class="cta" href="/?tab=insights">Open the trip planner</a>

<h2>What the plan contains</h2>
<div class="grid">
  <div class="tile"><strong>Day-by-day itinerary</strong><span>Morning, afternoon and evening for each day, in a sensible order so you are not crossing the city twice.</span></div>
  <div class="tile"><strong>Live prices, not estimates</strong><span>Flights, hotels, buses and cabs are searched for your dates while the plan is written.</span></div>
  <div class="tile"><strong>Exact for your group</strong><span>Number of travellers and departure city change the fares, so both are asked up front.</span></div>
  <div class="tile"><strong>Branded PDF</strong><span>Download a print-ready itinerary with credited photographs to carry offline.</span></div>
</div>

<h2>How it works</h2>
<ol>
  <li><strong>Describe the trip.</strong> Destination, dates, travellers, departure city — one line is enough ("4 days in Goa from Indore for 4 adults").</li>
  <li><strong>We plan and price together.</strong> The itinerary is drafted while live seller searches run for the same dates, so the budget is built from offers that exist right now.</li>
  <li><strong>Compare and book direct.</strong> Every price links to the seller who quoted it. Try1Second never marks up a fare and never resells a ticket.</li>
</ol>

<h2>Popular plans</h2>
<ul>
  <li><strong>Goa</strong> — 3 to 5 days, beach-hopping north to south, with flight and hotel prices from Indore, Delhi and Mumbai.</li>
  <li><strong>Jaipur and Udaipur</strong> — forts, palaces and old-city walks, priced with hotels inside the walled city.</li>
  <li><strong>Manali and Himachal</strong> — mountain itineraries that account for real travel time between valleys.</li>
  <li><strong>Kerala</strong> — Kochi, Munnar, Alleppey backwaters, with houseboat nights priced live.</li>
  <li><strong>Dubai, Thailand, Singapore, Bali, Vietnam</strong> — international plans from Indian departure cities, with visa-free windows noted where they apply.</li>
</ul>

<h2>Questions people ask</h2>
${FAQS.map((f) => `<details><summary>${f.q}</summary><p>${f.a}</p></details>`).join('\n')}

<a class="cta" href="/?tab=insights">Plan my trip</a>
`);
}
