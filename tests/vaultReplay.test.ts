import test from 'node:test';
import assert from 'node:assert/strict';
import { vaultReplay, endpointFor, bankRecipe, vaultReady } from '../server/acquisition/vaultReplay';
import type { EndpointRecipe } from '../server/acquisition/endpointRecipe';

/**
 * OWNER 9 Dec: "rung kl tho chalaya tha usko curl cffi se endpoint le kr kyun ni worker aisa bna dete ki
 * DataDome/Akamai rok hi naa ske next time se".
 *
 * These tests pin the rules that make the vault trustworthy: it replays only an endpoint a real browser/phone actually
 * called, it drops a recipe the moment the edge refuses it, and it answers "not available" rather than inventing.
 */

const recipe = (over: Partial<EndpointRecipe> = {}): EndpointRecipe => ({
  id: 'devharvest:www.booking.com',
  host: 'www.booking.com',
  pageUrl: 'https://www.booking.com/searchresults.html?ss=Indore',
  capturedAt: Date.now(),
  cookies: { datadome: 'abc123', bkng: 'sid=1' },
  requests: [
    { url: 'https://www.booking.com/graphql', method: 'POST', status: 200, contentType: 'application/json', headers: { 'x-booking-context': 'x' }, postData: '{"operationName":"SearchQueries"}', bodyLen: 100, score: 5, sample: '', keys: ['data'] },
    { url: 'https://www.booking.com/robots.txt', method: 'GET', status: 200, contentType: 'text/plain', headers: {}, postData: '', bodyLen: 10, score: 0, sample: '', keys: [] },
  ],
  ...over,
});

test('the endpoint is the one the page itself called, not any URL', () => {
  const hit = endpointFor(recipe(), ['graphql']);
  assert.equal(hit?.url, 'https://www.booking.com/graphql');
  assert.equal(endpointFor(recipe(), ['nothing-matches']), null);
});

test('a banked recipe replays through curl_cffi with the cookies the edge accepted', async () => {
  bankRecipe(recipe());
  let seen: any = null;
  const out = await vaultReplay({
    id: 'devharvest:www.booking.com',
    pageUrl: 'https://www.booking.com/searchresults.html?ss=Indore',
    want: ['graphql'],
    must: ['graphql'],
    fetchImpl: (async (url: string, opts: any) => {
      seen = { url, opts };
      return { status: 200, body: '{"data":{"searchQueries":[]}}', headers: {} };
    }) as any,
  });
  assert.ok(out, 'a live endpoint replays');
  assert.equal(out?.via, 'device');
  assert.equal(seen.url, 'https://www.booking.com/graphql');
  assert.match(String(seen.opts.headers.cookie), /datadome=abc123/);
  assert.equal(seen.opts.method, 'POST');
  assert.equal(seen.opts.body, '{"operationName":"SearchQueries"}');
});

test('a refused replay drops the recipe instead of pretending', async () => {
  bankRecipe(recipe());
  const out = await vaultReplay({
    id: 'devharvest:www.booking.com',
    pageUrl: 'https://www.booking.com/searchresults.html?ss=Indore',
    want: ['graphql'],
    must: ['graphql'],
    fetchImpl: (async () => ({ status: 403, body: 'Access Denied', headers: {} })) as any,
  });
  assert.equal(out, null);
  // The dead token is gone, so the next search harvests again rather than replaying a refusal.
  assert.equal(vaultReady('https://www.booking.com/searchresults.html?ss=Indore'), false);
});

test('an empty body is a refusal, not an answer', async () => {
  bankRecipe(recipe());
  const out = await vaultReplay({
    id: 'devharvest:www.booking.com',
    pageUrl: 'https://www.booking.com/searchresults.html?ss=Indore',
    want: ['graphql'],
    must: ['graphql'],
    fetchImpl: (async () => ({ status: 200, body: '   ', headers: {} })) as any,
  });
  assert.equal(out, null);
});

test('no recipe and no phone means no answer — never a guess', async () => {
  const out = await vaultReplay({
    id: 'probe-none',
    pageUrl: 'https://www.makemytrip.com/hotels/hotel-listing/',
    want: ['graphql'],
    must: ['graphql'],
  });
  assert.equal(out, null);
});

test('a stale recipe is not replayed', async () => {
  bankRecipe(recipe({ capturedAt: Date.now() - 60 * 60_000, id: 'devharvest:www.agoda.com', host: 'www.agoda.com' }));
  let called = false;
  const out = await vaultReplay({
    id: 'devharvest:www.agoda.com',
    pageUrl: 'https://www.agoda.com/search?city=Indore',
    want: ['graphql'],
    must: ['graphql'],
    fetchImpl: (async () => { called = true; return { status: 200, body: '{}', headers: {} }; }) as any,
  });
  assert.equal(out, null);
  assert.equal(called, false, 'a 60-minute-old recipe must not be replayed');
});
