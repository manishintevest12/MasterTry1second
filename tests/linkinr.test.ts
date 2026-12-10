import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkinrCampaignFor, linkinrTrackingUrl, linkinrStats } from '../server/affiliate/linkinr';
import { bucketCategory } from '../server/marketing/partners';
import { buildSecureDeeplink } from '../server/affiliate/deeplink';

// Owner sheet (21 Oct 2026): 169 LinkInR campaigns, inventory_id dkNuid.
// Rule: LinkInR monetizes every merchant without a direct partner.

test('linkinr: sheet parses to a live registry', () => {
  const st = linkinrStats();
  assert.ok(st.campaigns >= 100, `expected many campaigns, got ${st.campaigns}`);
  assert.equal(st.enabled, true);
});

test('linkinr: inventory id + tracking link shape', () => {
  const url = linkinrTrackingUrl('https://www.agoda.com/hotels/search');
  assert.ok(url, 'agoda must have a campaign');
  assert.match(url!, /^https:\/\/linkinr\.com\?campaign_id=[A-Za-z0-9]+&inventory_id=dkNuid&sub_id1=/);
  assert.ok(url!.includes('sub_id1=try1second'), 'sub id carries our publisher marker');
});

test('linkinr: covers travel, ecommerce and finance merchants', () => {
  for (const d of ['https://www.agoda.com/', 'https://www.myntra.com/x', 'https://www.ajio.com/x',
                   'https://www.flipkart.com/x', 'https://www.jiomart.com/x', 'https://www.uber.com/',
                   'https://www.yatra.com/', 'https://www.cleartrip.com/flights']) {
    assert.ok(linkinrTrackingUrl(d), `${d} should be monetized by a LinkInR campaign`);
  }
});

test('linkinr: campaigns we cannot use stay unmatched (honest null)', () => {
  // Amazon's sheet row is Campaign Access = No -> never monetized here; the
  // Associates store tag (a direct partner) handles Amazon instead.
  assert.equal(linkinrCampaignFor('https://www.amazon.in/dp/B0X'), null);
  assert.equal(linkinrTrackingUrl('https://not-a-campaign.example.org/x'), null);
});

test('linkinr: duplicate domains resolve deterministically to the best payout', () => {
  const c = linkinrCampaignFor('https://www.sbicard.com/apply');
  assert.ok(c, 'sbicard has three campaigns in the sheet');
  assert.ok(c!.payoutScore >= 1800, `expected the highest payout row, got ${c!.payout}`);
});

test('linkinr: kill switch disables the layer without touching destinations', () => {
  process.env.LINKINR_ENABLED = '0';
  assert.equal(linkinrTrackingUrl('https://www.agoda.com/hotels'), null);
  delete process.env.LINKINR_ENABLED;
  assert.ok(linkinrTrackingUrl('https://www.agoda.com/hotels'));
});

test('deeplink priority: direct partners win, LinkInR covers the rest', async () => {
  // Amazon Associates (direct partner, deep product link) is untouched.
  const amz = await buildSecureDeeplink('https://www.amazon.in/dp/B0X');
  assert.equal(amz.matchedProfile, 'amazon_associates');
  assert.ok(amz.trackingUrl.includes('tag=try1second-21'));
  // MakeMyTrip/Goibibo stay on Cuelinks (joined direct partner, deep deeplink, flat payout per sale). Since
  // 10 Nov they are claimed by the APPROVED tier so LinkInR cannot take a confirmed payout away.
  const mmt = await buildSecureDeeplink('https://www.makemytrip.com/hotels/x');
  assert.equal(mmt.matchedProfile, 'cuelinks_approved');
  // Agoda is applied on Cuelinks (pending approval), so it is claimed by the APPLIED tier which keeps its deep
  // path - LinkInR would drop the destination and land the user on a generic campaign page.
  const agoda = await buildSecureDeeplink('https://www.agoda.com/hotels/x');
  assert.equal(agoda.matchedProfile, 'cuelinks_applied');
  assert.equal(agoda.network, 'cuelinks');
  // A merchant LinkInR actually holds (and Cuelinks does not) still earns through LinkInR when the destination is a
  // ROOT page: nothing deeper is lost, so the plain hop is free attribution.
  const yatraRoot = await buildSecureDeeplink('https://www.yatra.com/');
  assert.equal(yatraRoot.matchedProfile, 'linkinr');
  // OWNER 10 Dec ("indore search krta hoon, partner site pr redirect ho kr mumbai mai khulta hai"): for a DEEP
  // destination LinkInR's plain hop drops the city/route and lands on the partner's default page, so it is no longer
  // handed out - the exit keeps the real page instead of the click.
  const yatraDeep = await buildSecureDeeplink('https://hotel.yatra.com/nxt-ui/search?checkIn=2026-11-20&city=Indore');
  assert.notEqual(yatraDeep.matchedProfile, 'linkinr', 'a deep destination must not get a destination-less hop');
  // Unknown destination stays an honest direct hop.
  const other = await buildSecureDeeplink('https://unknown-merchant.example.com/p');
  assert.equal(other.matchedProfile, 'direct');
  assert.equal(other.network, null);
});

test('partners: inquiry category buckets map to directory filters', () => {
  assert.equal(bucketCategory('Travel agency'), 'travel');
  assert.equal(bucketCategory('Hotel booking'), 'travel');
  assert.equal(bucketCategory('Food delivery'), 'food');
  assert.equal(bucketCategory('cab aggregator'), 'cabs');
  assert.equal(bucketCategory('Bank / loans'), 'finance');
  assert.equal(bucketCategory('Demat & investments'), 'finance');
  assert.equal(bucketCategory('Electronics retail'), 'retail');
});
