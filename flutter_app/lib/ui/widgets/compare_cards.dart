import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/app_state.dart';
import '../../core/funnel.dart';
import '../../core/grocery_cart.dart';
import '../../core/compare.dart';
import '../../core/movie_venue.dart';
import '../../core/theme.dart';
import 'lead_sheet.dart';
import 'redirect_sheet.dart';
import 'hotel_detail.dart';
import '../../core/verticals.dart';
import '../screens/compare_screen.dart' show showTrackSheet;
import '../screens/product_screen.dart';
import 'kit.dart';

/// Grouped result cards (one product = one card, every site's real price inside,
/// cheapest site first) mirroring the website's TravelDealRow / HotelDealCard /
/// CreditCardCard / ComparisonCard.

/// Ecom 'Compare' button (web parity, owner rule: every e-commerce card carries
/// one). Opens the in-app product detail page seeded with THIS card's own
/// sellerQuotes so 100% of found sellers + gallery images show immediately.
/// Public entry to the e-commerce product page, so the retail grid's tile can keep the same in-site comparison
/// the ecom cards offer (owner 20 Nov: the grid must not drop a capability the old card had).
void openComparePage(BuildContext context, {required CompareItem it, required OfferGroup g}) =>
    _openComparePage(context, it: it, g: g);

void _openComparePage(BuildContext context, {required CompareItem it, required OfferGroup g}) {
  final heroImage = it.imageUrl;
  final seed = <Map<String, Object?>>[
    for (final r in g.rows)
      if (r.item.bestQuote != null && r.item.bestQuote!.url.isNotEmpty && r.priceAvailable && r.price > 0)
        {
          'seller': r.site.isNotEmpty ? r.site : 'Seller',
          'title': it.title,
          'price': r.price,
          'listPrice': r.item.bestQuote!.originalPrice > 0 ? r.item.bestQuote!.originalPrice : 0,
          'image': heroImage != null && heroImage.startsWith('https://') ? heroImage : null,
          'url': r.item.bestQuote!.url,
        },
  ];
  Navigator.of(context).push(
    MaterialPageRoute<void>(
      builder: (_) => ProductScreen(input: it.title, seed: seed, gallery: it.images),
    ),
  );
}

class _CompareButton extends StatelessWidget {
  const _CompareButton({required this.it, required this.g, required this.label});
  final CompareItem it;
  final OfferGroup g;
  final String label;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: () => _openComparePage(context, it: it, g: g),
      child: Container(
        height: 30,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          border: Border.all(color: T1SColors.red, width: 1.2),
          borderRadius: BorderRadius.circular(8),
          color: Colors.transparent,
        ),
        child: Text(label, style: tx(context, 10, w: FontWeight.w900, color: T1SColors.red)),
      ),
    );
  }
}

/// Owner 22 Oct: retail verticals (food, 10-min grocery, e-commerce) sell an
/// order, not a booking — every CTA that used to read 'Book' on those rows
/// now reads 'Order Now', matching the web buttons.
/// "checked 2h ago" -> "Checked 2h ago"; anything unexpected passes through untouched.
/// OWNER 8 Dec: the flight card used to claim "Available now" for a price captured hours earlier, so the seller
/// looked wrong against its own site. The server now sends when the price was checked; the card shows that.
String _checkedLabel(String raw) {
  final t = raw.trim();
  if (t.isEmpty) return '';
  return t[0].toUpperCase() + t.substring(1);
}

String ctaLabelFor(String vertical) {
  const retail = {'food', 'grocery', 'ecommerce'};
  return retail.contains(vertical) ? 'Order Now' : 'Book';
}

/// Owner 23 Oct: retail verticals (food / 10-min grocery / e-commerce) sell an
/// order, and their CTAs must stay SMALL pills — web card parity.
bool _isRetail(String vertical) => const {'food', 'grocery', 'ecommerce'}.contains(vertical);

/// The compact red CTA pill shared by row-level CTAs, the ecom card pair and
/// retail single-offer cards (owner 23 Oct size complaint): height 30, font 10,
/// radius 8 — never the full-size RedButton.
class _CompactCta extends StatelessWidget {
  const _CompactCta({required this.label, this.onTap});
  final String label;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) {
    // Owner 25 Oct (repeated complaint): the pill STILL rendered full card
    // width — Container(alignment: center) EXPANDS to the max loose width,
    // so the 23 Oct 'compact' fix only shrank the height, never the width.
    // Drop alignment, center the text via vertical padding -> the pill is
    // content-sized (h30, ~110dp wide) like the web card's small CTA.
    return GestureDetector(
      onTap: onTap,
      child: Container(
        height: 30,
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        decoration: BoxDecoration(color: T1SColors.red, borderRadius: BorderRadius.circular(8)),
        child: Text(label, style: tx(context, 10, w: FontWeight.w900, color: Colors.white)),
      ),
    );
  }
}

class _SiteRows extends StatelessWidget {
  const _SiteRows({required this.rows, required this.vertical});
  final List<OfferRow> rows;
  final String vertical;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (var i = 0; i < rows.length; i++)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: _SiteRow(
              row: rows[i],
              vertical: vertical,
              // OWNER 8 Dec: a fare-calendar row is a "from" price, not this flight's fare — never badge it BEST.
              isBest: i == 0 && rows[i].priceAvailable && rows[i].badge != 'FROM',
            ),
          ),
      ],
    );
  }
}

class _SiteRow extends StatelessWidget {
  const _SiteRow({required this.row, required this.vertical, required this.isBest});
  final OfferRow row;
  final String vertical;
  final bool isBest;

  @override
  Widget build(BuildContext context) {
    final domain = row.item.bestQuote?.sourceDomain ?? _domainOf(row.site);
    final sellerName = row.site.isNotEmpty ? row.site : 'Seller';
    final initial = sellerName.substring(0, 1).toUpperCase();

    return Row(
      children: [
        if (domain.isNotEmpty)
          SiteLogo(domain, size: 22)
        else
          Container(
            width: 22,
            height: 22,
            decoration: const BoxDecoration(
              color: T1SColors.red,
              shape: BoxShape.circle,
            ),
            alignment: Alignment.center,
            child: Text(
              initial,
              style: tx(context, 10, w: FontWeight.w900, color: Colors.white),
            ),
          ),
        const SizedBox(width: 8),
        Expanded(
          child: Text.rich(
            TextSpan(
              children: [
                TextSpan(text: sellerName, style: tx(context, 11.5, w: FontWeight.w800)),
                // Owner 22 Oct: cab rows must name the exact vehicle variant the
                // provider quoted — "Bharat Taxi · Swift Dzire ₹2,600" instead of
                // the same provider+price repeating with no visible difference.
                if (vertical == 'cab') ...[
                  if (cabVariantOf(row.item).isNotEmpty)
                    TextSpan(
                      text: ' · ${cabVariantOf(row.item)}',
                      style: tx(context, 10.5, w: FontWeight.w700, color: muted(context)),
                    ),
                ],
              ],
            ),
            overflow: TextOverflow.ellipsis,
          ),
        ),
        if (isBest) ...[
          const SizedBox(width: 6),
          Pill('BEST PRICE', bg: T1SColors.greenBg, fg: T1SColors.green, size: 8.5),
        ],
        const SizedBox(width: 8),
        // Owner 23 Oct: cab rows whose price is app-only (Uber/Rapido never
        // publish web fares) show the web-parity 'Fare on app' label instead of
        // a misleading 'Price on site' — the price exists, inside the provider
        // app (spec price_basis = app_only_fares, mirrors TravelDealRow.tsx).
        Builder(builder: (context) {
          final appOnlyFares =
              vertical == 'cab' && row.item.spec('price basis', 'price_basis') == 'app_only_fares';
          // Flight presence rows (gated seller, price_basis=live_fares_unreachable)
          // say the honest 'Fare on seller site' — mirrors TravelDealRow.tsx.
          final fareOnSellerSite = row.item.spec('price basis', 'price_basis') ==
              'live_fares_unavailable';
          return Text(
            !appOnlyFares && !fareOnSellerSite && row.priceAvailable
                ? formatPrice(vertical, row.price)
                : appOnlyFares
                    ? 'Fare on app'
                    : fareOnSellerSite
                        ? 'Fare on seller site'
                        : 'Price on site',
            style: tx(
              context,
              appOnlyFares ? 10.5 : 12.5,
              w: FontWeight.w900,
              color: appOnlyFares || !row.priceAvailable ? muted(context) : ink(context),
              mono: !appOnlyFares,
            ),
          );
        }),
        const SizedBox(width: 8),
        GestureDetector(
          onTap: row.item.bestQuote != null &&
                  (row.item.bestQuote!.url.isNotEmpty || (row.item.appBookUrl ?? '').isNotEmpty)
              ? () => _openRedirect(
                  context,
                  sellerName: sellerName,
                  title: row.item.title,
                  goUrl: row.item.bestQuote!.url,
                  appBookUrl: row.item.appBookUrl,
                  price: row.priceAvailable ? row.price : null,
                  image: row.item.imageUrl,
                  isLowest: isBest,
                  vertical: row.item.vertical,
                )
              : null,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
            decoration: BoxDecoration(color: T1SColors.red, borderRadius: BorderRadius.circular(8)),
            child: Text(ctaLabelFor(vertical), style: tx(context, 10, w: FontWeight.w900, color: Colors.white)),
          ),
        ),
      ],
    );
  }
}

String _domainOf(String site) {
  const map = {
    'Amazon': 'amazon.in',
    'Flipkart': 'flipkart.com',
    'Myntra': 'myntra.com',
    'Ajio': 'ajio.com',
    'Tata CLiQ': 'tatacliq.com',
    'Croma': 'croma.com',
    'Xiaomi': 'mi.com',
    'Oppo': 'oppo.com',
    'Realme': 'realme.com',
    'Lenovo': 'lenovo.com',
    'Shopsy': 'shopsy.in',
    'Blinkit': 'blinkit.com',
    'Zepto': 'zepto.com',
    'Instamart': 'swiggy.com',
    'BigBasket': 'bigbasket.com',
    'Zomato': 'zomato.com',
    'Swiggy': 'swiggy.com',
    "Domino's": 'dominos.co.in',
    'BookMyShow': 'bookmyshow.com',
    'District': 'zomato.com',
    'Paytm': 'paytm.com',
    'PVR INOX': 'pvrinox.com',
    'TicketNew': 'ticketnew.com',
    'Cinepolis': 'cinepolisindia.com',
    'MakeMyTrip': 'makemytrip.com',
    'Goibibo': 'goibibo.com',
    'Booking.com': 'booking.com',
    'Agoda': 'agoda.com',
    'Cleartrip': 'cleartrip.com',
    'Yatra': 'yatra.com',
    'Airbnb': 'airbnb.com',
    'EaseMyTrip': 'easemytrip.com',
    'Ixigo': 'ixigo.com',
    'redBus': 'redbus.in',
    'AbhiBus': 'abhibus.com',
    'Air India Express': 'airindiaexpress.in',
    'IndiGo': 'goindigo.in',
    'Akasa Air': 'akasaair.com',
    'Paisabazaar': 'paisabazaar.com',
    'BankBazaar': 'bankbazaar.com',
    'Policybazaar': 'policybazaar.com',
    'Money View': 'moneyview.in',
    'HDFC Bank': 'hdfcbank.com',
    'SBI': 'sbicard.com',
    'Axis Bank': 'axisbank.com',
    'ICICI Bank': 'icicibank.com',
    'Kotak': 'kotak.com',
    'Ola': 'olacabs.com',
    'Uber': 'uber.com',
    'Savaari': 'savaari.com',
    'Bharat Taxi': 'bharattaxi.com',
    'CardInsider': 'cardinsider.com',
    // Owner 17 Oct: sellers whose logos were missing/blank in the app.
    'TravelGuru': 'travelguru.com',
    'SaffronStays': 'saffronstays.com',
    'Kiwi': 'kiwi.com',
    'Expedia': 'expedia.com',
    'Via': 'via.com',
    'OYO': 'oyorooms.com',
    'Treebo': 'treebo.com',
    'Zingbus': 'zingbus.com',
    'InDrive': 'indrive.com',
    'QuickRide': 'quickride.in',
    'Rapido': 'rapido.bike',
    'Meru': 'meru.in',
    'Ditto': 'dittoinsurance.com',
    'InsuranceDekho': 'insurancedekho.com',
    'Coverfox': 'coverfox.com',
    'Acko': 'acko.com',
    'Digit': 'godigit.com',
    'KreditBee': 'kreditbee.in',
    'Navi': 'navi.com',
    'Nykaa': 'nykaa.com',
    'Snapdeal': 'snapdeal.com',
    'JioMart': 'jiomart.com',
    'Pizza Hut': 'pizzahut.co.in',
    'Oven Story': 'ovenstorypizzas.com',
    'EatSure': 'eatsure.com',
    'Air India': 'airindia.in',
    'SpiceJet': 'spicejet.com',
    'Vistara': 'airvistara.com',
  };
  for (final e in map.entries) {
    if (site.toLowerCase().contains(e.key.toLowerCase())) return e.value;
  }
  return '';
}


/// Finance verticals (loans / insurance / creditcards / account): the web card
/// ALWAYS shows the CTA when a quote exists — the lead form captures the
/// enquiry server-side even when the partner exposes no direct deep-link
/// (owner 22 Oct: "button ni aata jiss pr click kr ke form fill kr ke
/// redirect ho sake jaise web pr ho raha hai").
const kFinanceVerticals = ['loans', 'insurance', 'creditcards', 'account'];

bool _isFinance(String vertical) => kFinanceVerticals.contains(vertical);

/// Owner 22 Oct: web-parity CTA labels (ComparisonCard.tsx).
String _financeCtaLabel(String vertical, String sellerName) {
  switch (vertical) {
    case 'loans':
      return 'Check Eligibility & Match';
    case 'insurance':
      return 'Instant Policy Match';
    default:
      return 'Apply on $sellerName';
  }
}

/// Web-parity logo gate for finance tiles (ComparisonCard.tsx): the tile shows
/// the LENDER's logo, and aggregator favicons (bankbazaar/paisabazaar/
/// policybazaar) are never shown as a brand — the tile falls back to crisp
/// brand initials instead of a blurry wrong-logo icon.
final _aggregatorLogoRe = RegExp(r'bankbazaar|paisabazaar|policybazaar', caseSensitive: false);

String? _financeTileLogo(String? imageUrl) {
  final u = (imageUrl ?? '').trim();
  if (u.isEmpty) return null;
  return _aggregatorLogoRe.hasMatch(u) ? null : u;
}

/// Brand initials for the finance tile, exactly like the web tile's fallback
/// (brandLogo.ts initials()): 'Star Health health insurance' -> 'SH'.
String _brandInitials(String title, {String? provider}) {
  final cleaned = title
      .replaceAll(RegExp(r'(personal|home|car|auto|business|gold|education|two[- ]wheeler|used car|property|loan|loans|insurance|health|term|life|motor|travel|savings|current|demat|trading|zero[- ]balance|account)s?', caseSensitive: false), ' ')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();
  final src = cleaned.isNotEmpty ? cleaned : (provider ?? '');
  final parts = src.replaceAll(RegExp(r'[^A-Za-z0-9 ]'), ' ').split(RegExp(r'\s+')).where((x) => x.isNotEmpty).toList();
  if (parts.isEmpty) return '1S';
  return parts.length > 1 ? (parts[0][0] + parts[1][0]).toUpperCase() : parts[0].substring(0, parts[0].length >= 2 ? 2 : 1).toUpperCase();
}

/// White-tile finance logo with web parity: lender logo when the URL is the
/// lender's own, crisp brand initials when it is an aggregator favicon/none.
class FinanceLogoTile extends StatelessWidget {
  const FinanceLogoTile({super.key, required this.imageUrl, required this.title, this.provider, this.size = 88});
  final String? imageUrl;
  final String title;
  final String? provider;
  final double size;

  @override
  Widget build(BuildContext context) {
    final logo = _financeTileLogo(imageUrl);
    final b = Border.all(color: border(context));
    if (logo != null) {
      return Container(
        width: size, height: size,
        decoration: BoxDecoration(color: Colors.white, border: b),
        child: Center(
          child: NetImage(logo, fit: BoxFit.contain, width: size - 16, height: size - 16, bg: Colors.white),
        ),
      );
    }
    return Container(
      width: size, height: size,
      decoration: BoxDecoration(color: Colors.white, border: b),
      alignment: Alignment.center,
      child: Text(
        _brandInitials(title, provider: provider),
        style: tx(context, 26, w: FontWeight.w900, color: const Color(0xFF334155)),
      ),
    );
  }
}

/// Owner 23 Oct ("deeplink site pr le jaa raha hai, app pr jana tha"): the cab
/// Book button must open the NATIVE Uber/Ola app with the trip prefilled, not
/// a browser tab that ends on m.uber.com / book.olacabs.com. Ask
/// /api/cab/book?json=1 (click tracked server-side, same as the web flow) for
/// the provider's app scheme + tracked web fallback; launch the scheme when the
/// app is installed, honestly fall back to the web link when it is not.
Future<void> _launchCabAppBooking(String appBookUrl) async {
  final api = AppState.instance.api;
  var path = appBookUrl;
  if (path.startsWith('http')) path = path.replaceFirst(api.baseUrl, '');
  final sep = path.contains('?') ? '&' : '?';
  Map<String, dynamic> res;
  try {
    res = await api.getJson('$path${sep}json=1');
  } catch (_) {
    // Old server without the JSON mode: previous external launch, unchanged.
    final abs = appBookUrl.startsWith('http')
        ? appBookUrl
        : '${api.baseUrl}$appBookUrl';
    await launchUrl(Uri.parse(abs), mode: LaunchMode.externalApplication);
    return;
  }
  final appUrl = res['appUrl'];
  if (appUrl is String && appUrl.isNotEmpty) {
    final uri = Uri.parse(appUrl);
    try {
      if (await canLaunchUrl(uri)) {
        await launchUrl(uri, mode: LaunchMode.externalApplication);
        return;
      }
    } catch (_) {/* app missing: fall through to the web link */}
  }
  final webUrl = res['webUrl'];
  if (webUrl is String && webUrl.isNotEmpty) {
    await launchUrl(Uri.parse(webUrl), mode: LaunchMode.externalApplication);
  }
}

/// Every Book/Buy tap first opens the redirect sheet: it confirms the direct
/// price and surfaces the seller's real best offer/coupon before leaving.
/// Public entry to the same redirect flow the comparison cards use (owner 20 Nov: the grocery grid tiles must
/// leave through the SAME tracked exit as every other card — never a bare url_launcher hop).
void openPartnerExit(
  BuildContext context, {
  required String sellerName,
  required String title,
  required String goUrl,
  double? price,
  String? image,
  bool isLowest = false,
  bool appOnly = false,
  String vertical = '',
  String? appBookUrl,
}) =>
    _openRedirect(
      context,
      sellerName: sellerName,
      title: title,
      goUrl: goUrl,
      price: price,
      image: image,
      isLowest: isLowest,
      appOnly: appOnly,
      vertical: vertical,
      appBookUrl: appBookUrl,
    );

void _openRedirect(
  BuildContext context, {
  required String sellerName,
  required String title,
  required String goUrl,
  double? price,
  String? image,
  bool isLowest = false,
  bool appOnly = false,
  String vertical = '',
  String? appBookUrl,
}) {
  // Owner 22 Oct: Uber/Ola cab rows open the provider's OWN app with the trip
  // prefilled, so the user sees the real in-app fare and books directly there.
  // The link routes through /api/cab/book -> /api/out server-side: the admin-
  // configured affiliate params are injected and the click tracked there.
  // Owner 23 Oct fix: the server emits RELATIVE paths (/api/cab/book?...) —
  // fine on the web, but launchUrl() needs an ABSOLUTE url. Prefix the app's
  // API base so the cab Book button actually redirects from the app.
  // Funnel step (owner 19 Nov): the user picked this deal. The matching 'outbound_click' is recorded
  // server-side in /api/out, so card -> exit measures whether the redirect actually carried them to the
  // merchant - a gap there is a broken exit, not shy users.
  Funnel.track('card_click', vertical: vertical, seller: sellerName, query: title);
  if (appBookUrl != null && appBookUrl.isNotEmpty) {
    unawaited(_launchCabAppBooking(appBookUrl));
    return;
  }

  // Owner 21 Oct: finance verticals capture the lead FIRST (server-persisted,
  // MySQL) and hand off to the partner after submission — website parity.
  if (const ['loans', 'insurance', 'creditcards', 'account'].contains(vertical)) {
    showLeadSheet(
      context,
      vertical: vertical,
      serviceType: title,
      sellerName: sellerName,
      goUrl: goUrl,
    );
    return;
  }
  showRedirectSheet(
    context,
    sellerName: sellerName,
    title: title,
    goUrl: goUrl,
    price: price,
    image: image,
    isLowest: isLowest,
    appOnly: appOnly,
  );
}

// ---------------------------------------------------------------------------
// Travel card (flights / bus / cab) — compact row card with cab support
// ---------------------------------------------------------------------------


/// OWNER 9 Nov ("flights and bus mai card ke andar date show ka v option do jiss se maalum
/// chale ki iss date ka ye results hai"): the journey date printed ON the card.
///
/// Every travels seller publishes the day it priced somewhere in its specs, but under a
/// different name - the answer pipeline normalises them to "Date" for bus/AbhiBus rows and
/// "departure date" / "journey date" for others, and some rows carry the clock inside the
/// value ("2026-11-24 07:15"). Only a real yyyy-mm-dd is accepted, so a card never prints a
/// guessed date; when the row has none the label is empty and nothing is rendered.
const _monthShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

String journeyDateLabel(CompareItem it) {
  for (final key in const ['date', 'journey date', 'departure date', 'travel date', 'check in', 'checkin', 'show date']) {
    final v = it.spec(key);
    if (v.isEmpty) continue;
    final m = RegExp(r'(\d{4})-(\d{2})-(\d{2})').firstMatch(v);
    if (m == null) continue;
    final d = DateTime.tryParse('${m.group(1)}-${m.group(2)}-${m.group(3)}');
    if (d == null) continue;
    return '${d.day} ${_monthShort[d.month - 1]} ${d.year}';
  }
  return '';
}

class TravelTile extends StatelessWidget {
  const TravelTile({super.key, required this.g, required this.meta});
  final OfferGroup g;
  final VerticalMeta meta;

  CompareItem get it => g.lead;

  @override
  Widget build(BuildContext context) {
    final isCab = meta.id == 'cab' || it.vertical == 'cab';
    var durMin = (double.tryParse(it.spec('duration minutes')) ?? 0).round();
    // Owner bug 21 Oct (bus timings missing): mirror the web's fallbacks —
    // 1) '~06:00:00 h' style duration strings parse into minutes;
    final durStr = it.spec('duration');
    if (durMin == 0 && durStr.isNotEmpty) {
      final m = RegExp(r'(\d{1,2}):(\d{2})(?::(\d{2}))?').firstMatch(durStr);
      if (m != null) durMin = (int.tryParse(m.group(1)!) ?? 0) * 60 + (int.tryParse(m.group(2)!) ?? 0);
    }
    // '1h 45m' style duration strings also parse (web parity, 24 Oct).
    if (durMin == 0 && durStr.isNotEmpty) {
      final hm = RegExp(r'(\d{1,2})\s*h\s*(\d{1,2})?\s*m?', caseSensitive: false).firstMatch(durStr);
      if (hm != null) durMin = (int.tryParse(hm.group(1)!) ?? 0) * 60 + (int.tryParse(hm.group(2) ?? '0') ?? 0);
    }
    // 2) 'departure time' missing an arrival falls back to the 'departure' range
    //    ('02:30 AM → 08:30 AM' → dep 02:30, arr 08:30) exactly like the web card.
    // Some sellers publish '2026-10-31 07:15' — keep the clock only (web parity).
    String hm(String v) =>
        v.replaceFirst(RegExp(r'^\d{4}-\d{2}-\d{2}[T ]'), '').replaceFirst(RegExp(r':\d{2}\$'), '');
    var depTime = hm(it.spec('departure time'));
    var arrTime = hm(it.spec('arrival time'));
    if (depTime.isNotEmpty && arrTime.isEmpty) {
      final range = it.spec('departure');
      final arrow = range.contains('→') ? range.split('→') : null;
      if (arrow != null && arrow.length == 2) {
        String hhmm(String v) {
          final m = RegExp(r'(\d{1,2}):(\d{2})').firstMatch(v);
          return m == null ? v : '${m.group(1)!.padLeft(2, '0')}:${m.group(2)}';
        }
        depTime = hhmm(arrow[0]);
        arrTime = hhmm(arrow[1]);
      }
    }

    // Spec pills for cab and general travel
    final vehicleType = it.spec('vehicle type').isNotEmpty ? it.spec('vehicle type') : it.spec('vehicle_type');
    // Web parity (22 Oct): bus rows publish 'seats available' (underscore attrs are
    // space-normalized server-side) — check that key first, then generic fallbacks.
    final seats = it.spec('seats available', 'seats', 'capacity');
    final tripType = it.spec('trip type').isNotEmpty ? it.spec('trip type') : (it.spec('trip_type').isNotEmpty ? it.spec('trip_type') : '');

    // Owner 17 Oct: airline name visible on flight cards alongside the seller website.
    final airline = it.spec('airline');
    // Flights: fn/dep→arr/duration/stops render in the prominent timing strip
    // below the title — the pill row keeps only what the strip does not show.
    final isFlight = meta.id == 'flights' || it.vertical == 'flights';
    final stripOn = isFlight &&
        (it.spec('flight number').isNotEmpty || depTime.isNotEmpty);
    // The day this fare answers, printed first so it is the first thing read on the card.
    final dateLabel = (isFlight || meta.id == 'bus' || it.vertical == 'bus') ? journeyDateLabel(it) : '';
    final specs = [
      if (dateLabel.isNotEmpty) 'Date: $dateLabel',
      if (airline.isNotEmpty) airline,
      if (!stripOn && it.spec('flight number').isNotEmpty) it.spec('flight number'),
      if (!stripOn && durMin > 0) durMin < 60 ? '$durMin m' : '${durMin ~/ 60}h ${durMin % 60}m',
      if (!stripOn && depTime.isNotEmpty) '$depTime → $arrTime',
      if (!stripOn && it.spec('stops').isNotEmpty) (it.spec('stops') == '0' ? 'Non-stop' : '${it.spec('stops')} stop'),
      if (it.spec('operator').isNotEmpty) it.spec('operator'),
      if (vehicleType.isNotEmpty) vehicleType,
      if (seats.isNotEmpty) (seats.contains('Seat') ? seats : '$seats Seats'),
      if (tripType.isNotEmpty) tripType,
      if (it.spec('bus type').isNotEmpty) it.spec('bus type'),
      if (it.spec('fuel type').isNotEmpty) it.spec('fuel type'),
      if (it.spec('inclusion').isNotEmpty) it.spec('inclusion'),
    ];

    final fallbackIcon = isCab ? Icons.local_taxi_rounded : (meta.id == 'bus' ? Icons.directions_bus_rounded : Icons.flight_rounded);
    final sellerName = g.best.site.isNotEmpty ? g.best.site : 'Seller';
    final domain = _domainOf(sellerName);

    return Box(
      padding: const EdgeInsets.all(12),
      radius: 16,
      shadow: true,
      onTap: () => _expand(context),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Container(
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: border(context)),
                ),
                child: NetImage(
                  it.imageUrl,
                  width: 36,
                  height: 36,
                  radius: 9,
                  fit: BoxFit.cover,
                  fallbackIcon: fallbackIcon,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      it.title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: tx(context, 13, w: FontWeight.w900),
                    ),
                    const SizedBox(height: 2),
                    Row(
                      children: [
                        if (domain.isNotEmpty)
                          SiteLogo(domain, size: 14)
                        else
                          Icon(Icons.storefront_rounded, size: 14, color: muted(context)),
                        const SizedBox(width: 4),
                        Text(
                          sellerName,
                          style: tx(context, 10.5, w: FontWeight.w700, color: muted(context)),
                        ),
                        const SizedBox(width: 6),
                        Pill('BEST PRICE', bg: T1SColors.greenBg, fg: T1SColors.green, size: 8),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text(
                    formatPrice(it.vertical, g.best.price),
                    style: tx(context, 15, w: FontWeight.w900, mono: true),
                  ),
                  if (g.highest != null && g.highest! > g.best.price)
                    Text(
                      'save ${formatPrice(it.vertical, g.highest! - g.best.price)}',
                      style: tx(context, 9, w: FontWeight.w800, color: T1SColors.emerald600),
                    ),
                ],
              ),
            ],
          ),
          // Owner 24 Oct: flight timing strip (web FlightInfoStrip parity) —
          // flight-number chip + bold dep → arr clock + duration · stops. Renders
          // only when the source published them; fare-calendar rows show nothing.
          if (stripOn)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Row(
                children: [
                  if (it.spec('flight number').isNotEmpty)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                      decoration: BoxDecoration(
                        color: ink(context),
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.flight_takeoff_rounded, size: 10, color: Colors.white),
                          const SizedBox(width: 3),
                          Text(
                            it.spec('flight number'),
                            style: tx(context, 9, w: FontWeight.w900, color: Colors.white),
                          ),
                        ],
                      ),
                    ),
                  if (depTime.isNotEmpty) ...[
                    if (it.spec('flight number').isNotEmpty) const SizedBox(width: 6),
                    Text(
                      '$depTime → ${arrTime.isEmpty ? '--:--' : arrTime}',
                      style: tx(context, 12.5, w: FontWeight.w900),
                    ),
                  ],
                  if (durMin > 0 || it.spec('stops').isNotEmpty) ...[
                    const SizedBox(width: 6),
                    Text(
                      [
                        if (durMin > 0)
                          durMin < 60 ? '$durMin m' : '${durMin ~/ 60}h ${durMin % 60}m',
                        if (it.spec('stops').isNotEmpty)
                          it.spec('stops') == '0' ? 'Non-stop' : '${it.spec('stops')} stop',
                      ].join(' · '),
                      style: tx(context, 9.5, w: FontWeight.w700, color: muted(context)),
                    ),
                  ],
                ],
              ),
            ),
          if (specs.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Wrap(
                spacing: 6,
                runSpacing: 4,
                children: [
                  for (final s in specs)
                    Pill(
                      s,
                      bg: isDark(context) ? T1SColors.slate800 : T1SColors.slate50,
                      fg: muted(context),
                      size: 9,
                    ),
                ],
              ),
            ),
          const SizedBox(height: 8),
          Row(
            children: [
              // OWNER 8 Dec: "same date pr same airlines ka price alag bata raha hai" — the card used to say
              // "Available now" for a price captured hours earlier, which read as a live quote and made the
              // seller look wrong against its own site. When the row knows when it was checked, say that instead.
              Pill(
                g.rows.length > 1
                    ? 'Compare ${g.rows.length} sites'
                    : (g.best.item.spec('checked').isNotEmpty
                        ? _checkedLabel(g.best.item.spec('checked'))
                        : 'Available now'),
                fg: T1SColors.red,
                bg: T1SColors.red50,
                size: 9,
              ),
              const Spacer(),
              if (g.best.item.bestQuote?.url.isNotEmpty == true || (g.best.item.appBookUrl ?? '').isNotEmpty)
                GestureDetector(
                  onTap: () => _openRedirect(
                    context,
                    sellerName: sellerName,
                    title: g.best.item.title,
                    goUrl: g.best.item.bestQuote?.url ?? '',
                    appBookUrl: g.best.item.appBookUrl,
                    vertical: g.best.item.vertical,
                    price: g.best.priceAvailable ? g.best.price : null,
                    image: g.best.item.imageUrl,
                    isLowest: true,
                    appOnly: (g.best.item.bestQuote?.badge ?? '').toLowerCase().contains('app'),
                  ),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                    decoration: BoxDecoration(
                      color: T1SColors.red,
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Text(
                      g.best.item.vertical == 'grocery' ? 'Order on $sellerName' : ctaLabelFor(g.best.item.vertical),
                      style: tx(context, 10, w: FontWeight.w900, color: Colors.white),
                    ),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }

  void _expand(BuildContext context) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (c) => Container(
        margin: const EdgeInsets.all(12),
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: surface(c),
          borderRadius: BorderRadius.circular(18),
          border: Border.all(color: border(c)),
        ),
        child: DraggableScrollableSheet(
          expand: false,
          initialChildSize: .5,
          builder: (c, sc) => ListView(
            controller: sc,
            children: [
              Text('Every site, cheapest first', style: tx(context, 14, w: FontWeight.w900)),
              const SizedBox(height: 6),
              Text('Same trip, real prices — we never adjust them.', style: tx(context, 10.5, color: muted(context))),
              const SizedBox(height: 12),
              _SiteRows(rows: g.rows, vertical: it.vertical),
            ],
          ),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Hotel card (HotelDealCard)
// ---------------------------------------------------------------------------

class HotelCard extends StatelessWidget {
  const HotelCard({super.key, required this.g});
  final HotelGroup g;

  // Owner 22 Oct reference design: full-width photo header with a white photo
  // count badge, heart button and carousel dots; below it a clean info block
  // (title, Details & photos link, location, rating chip), a per-seller price
  // table, and a bottom bar with the savings capsule, best price and the big
  // orange View Deal button.
  @override
  Widget build(BuildContext context) {
    final bestSeller = g.best.site.isNotEmpty ? g.best.site : 'Hotel Partner';
    final sorted = [...g.rows]..sort((a, b) => a.price.compareTo(b.price));
    // Honest savings capsule: only when a second real seller price exists and
    // the best one is genuinely cheaper (never fabricate a percentage).
    int? savingsPct;
    if (sorted.length > 1 && sorted[0].price > 0 && sorted[1].price > sorted[0].price) {
      savingsPct = (((sorted[1].price - sorted[0].price) / sorted[1].price) * 100).round();
    }
    final dotCount = g.gallery.length.clamp(2, 5);

    return Box(
      padding: EdgeInsets.zero,
      radius: 16,
      shadow: true,
      clip: true,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // -- photo header ---------------------------------------------------
          GestureDetector(
            onTap: () => showHotelDetail(context, g),
            // Owner 23 Oct fix: StackFit.expand — portrait photos used to size
            // to their intrinsic aspect (a narrow ~25% column at the left)
            // leaving blank space to the right of the photo header.
            // REAL ROOT CAUSE of 'hotel results nahi aa rahe' (23 Oct): the
            // expand-fit Stack sat DIRECTLY in this Column, which a ListView
            // sizes with UNBOUNDED height — StackFit.expand then tried to be
            // infinitely tall and EVERY hotel card threw 'BoxConstraints
            // forces an infinite height', blanking the whole hotels feed in
            // the app (site kept working, so it looked like missing data).
            // Bounding the header in a fixed 155px box makes the expand fit
            // legal: photo fills edge-to-edge, cards never crash.
            child: SizedBox(
              height: 155,
              width: double.infinity,
              child: Stack(
                fit: StackFit.expand,
                children: [
                  NetImage(g.image ?? g.gallery.firstOrNull, fit: BoxFit.cover, fallbackIcon: Icons.hotel_rounded),
                // Top-left: white photo-count badge (reference image)
                Positioned(
                  top: 8,
                  left: 8,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(10)),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Icon(Icons.photo_library_rounded, size: 11, color: Color(0xFF2C3E50)),
                        const SizedBox(width: 3),
                        Text(
                          g.gallery.isNotEmpty ? '${g.gallery.length}' : '',
                          style: tx(context, 10.5, w: FontWeight.w900, color: const Color(0xFF2C3E50)),
                        ),
                      ],
                    ),
                  ),
                ),
                // Top-right: heart in a white circle -> opens the full gallery
                Positioned(
                  top: 8,
                  right: 8,
                  child: GestureDetector(
                    onTap: () => showHotelDetail(context, g),
                    child: Container(
                      width: 30,
                      height: 30,
                      decoration: const BoxDecoration(color: Colors.white, shape: BoxShape.circle),
                      child: const Icon(Icons.favorite_rounded, size: 15, color: Color(0xFFE11D48)),
                    ),
                  ),
                ),
                // Bottom-right: TOP RATED ribbon (only when honestly earned)
                if ((g.rating10 ?? 0) >= 8.5)
                  Positioned(
                    right: 8,
                    bottom: 10,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                      decoration: BoxDecoration(
                        color: T1SColors.red,
                        borderRadius: BorderRadius.circular(3),
                      ),
                      child: Text('TOP RATED', style: tx(context, 8, w: FontWeight.w900, color: Colors.white, ls: 0.6)),
                    ),
                  ),
                // Bottom-center: carousel dots
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 8,
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      for (var i = 0; i < dotCount; i++) ...[
                        Container(
                          width: 6,
                          height: 6,
                          decoration: BoxDecoration(
                            color: i == 0 ? Colors.white : Colors.white.withValues(alpha: 0.55),
                            shape: BoxShape.circle,
                          ),
                        ),
                        if (i < dotCount - 1) const SizedBox(width: 5),
                      ],
                    ],
                  ),
                ),
              ],
              ),
            ),
          ),
          // -- info block -----------------------------------------------------
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 11, 12, 0),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  g.name,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: tx(context, 13.5, w: FontWeight.w900, color: ink(context)),
                ),
                const SizedBox(height: 5),
                // Details & photos link (orange, opens the lightbox gallery)
                GestureDetector(
                  onTap: () => showHotelDetail(context, g),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(Icons.image_rounded, size: 11, color: Color(0xFFE67E22)),
                      const SizedBox(width: 3),
                      Text(
                        'Details & photos${g.gallery.isNotEmpty ? ' (${g.gallery.length})' : ''}',
                        style: tx(context, 10, w: FontWeight.w800, color: const Color(0xFFE67E22)),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 5),
                Row(
                  children: [
                    Icon(Icons.location_on_rounded, size: 11, color: muted(context)),
                    const SizedBox(width: 2),
                    Expanded(
                      child: Text(
                        [g.locality, g.city].whereType<String>().where((x) => x.isNotEmpty).join(', '),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: tx(context, 10, color: muted(context)),
                      ),
                    ),
                  ],
                ),
                if (g.rating10 != null) ...[
                  const SizedBox(height: 6),
                  Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2.5),
                        decoration: BoxDecoration(
                          color: const Color(0xFF27AE60),
                          borderRadius: BorderRadius.circular(6),
                        ),
                        child: Text(
                          g.rating10!.toStringAsFixed(1),
                          style: tx(context, 10.5, w: FontWeight.w900, color: Colors.white),
                        ),
                      ),
                      const SizedBox(width: 6),
                      if (g.ratingCount != null)
                        Text('(${g.ratingCount})', style: tx(context, 10, w: FontWeight.w600, color: muted(context))),
                    ],
                  ),
                ],
              ],
            ),
          ),
          // -- per-seller price table ----------------------------------------
          Container(
            margin: const EdgeInsets.fromLTRB(12, 10, 12, 0),
            decoration: BoxDecoration(
              color: isDark(context) ? T1SColors.slate800 : T1SColors.slate50,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Column(
              children: [
                for (var i = 0; i < sorted.length && i < 4; i++)
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 8),
                    child: _SellerPriceRow(
                      row: sorted[i],
                      isBest: i == 0,
                      isLast: i == (sorted.length.clamp(0, 4) - 1),
                    ),
                  ),
                if (sorted.length > 4)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 7),
                    child: Text('+${sorted.length - 4} more sites', style: tx(context, 9, w: FontWeight.w800, color: muted(context))),
                  ),
              ],
            ),
          ),
          // -- bottom action bar ---------------------------------------------
          Container(
            margin: const EdgeInsets.fromLTRB(12, 10, 12, 12),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
            decoration: BoxDecoration(
              color: const Color(0xFFD4EFDF),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (savingsPct != null && savingsPct > 0)
                        Text(
                          '$savingsPct% less than other sites',
                          style: tx(context, 9, w: FontWeight.w900, color: const Color(0xFF1E8449)),
                        ),
                      const SizedBox(height: 3),
                      Row(
                        children: [
                          if ((g.best.item.bestQuote?.sourceDomain ?? '').isNotEmpty) ...[
                            SiteLogo(g.best.item.bestQuote!.sourceDomain ?? '', size: 14),
                            const SizedBox(width: 4),
                          ],
                          Text(
                            '${formatPrice('hotels', g.best.price)} ',
                            style: tx(context, 15, w: FontWeight.w900, color: ink(context), mono: true),
                          ),
                          Text('per night', style: tx(context, 9, color: muted(context))),
                        ],
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                // View Deal: big orange CTA (reference image #F39C12)
                GestureDetector(
                  onTap: (g.best.item.bestQuote?.url.isNotEmpty == true || (g.best.item.appBookUrl ?? '').isNotEmpty)
                      ? () => _openRedirect(
                          context,
                          sellerName: bestSeller,
                          title: g.best.item.title,
                          goUrl: g.best.item.bestQuote?.url ?? '',
                          appBookUrl: g.best.item.appBookUrl,
                          vertical: g.best.item.vertical,
                          price: g.best.price > 0 ? g.best.price : null,
                          image: g.best.item.imageUrl,
                          isLowest: true,
                          appOnly: (g.best.item.bestQuote?.badge ?? '').toLowerCase().contains('app'),
                        )
                      : () => showHotelDetail(context, g),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                    decoration: BoxDecoration(
                      color: const Color(0xFFF39C12),
                      borderRadius: BorderRadius.circular(11),
                    ),
                    child: Row(
                      children: [
                        Text('View Deal', style: tx(context, 11.5, w: FontWeight.w900, color: Colors.white)),
                        const SizedBox(width: 4),
                        const Icon(Icons.arrow_forward_rounded, size: 13, color: Colors.white),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// One row of the hotel price table (reference design): seller logo + name,
/// "Standard rate" on the right of the name, price on the far right — green
/// for the cheapest seller, ink for the rest. The whole row exits to that
/// seller's site, same as the old per-row Book button.
class _SellerPriceRow extends StatelessWidget {
  const _SellerPriceRow({required this.row, required this.isBest, required this.isLast});
  final HotelRow row;
  final bool isBest;
  final bool isLast;

  @override
  Widget build(BuildContext context) {
    final domain = row.item.bestQuote?.sourceDomain ?? '';
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: (row.item.bestQuote?.url.isNotEmpty == true || (row.item.appBookUrl ?? '').isNotEmpty)
          ? () => _openRedirect(
              context,
              sellerName: row.site,
              title: row.item.title,
              goUrl: row.item.bestQuote?.url ?? '',
              appBookUrl: row.item.appBookUrl,
              vertical: row.item.vertical,
              price: row.price > 0 ? row.price : null,
              image: row.item.imageUrl,
              isLowest: isBest,
            )
          : null,
      child: Column(
        children: [
          Row(
            children: [
              if (domain.isNotEmpty) SiteLogo(domain, size: 20),
              if (domain.isNotEmpty) const SizedBox(width: 7),
              Text(row.site, style: tx(context, 11, w: FontWeight.w800, color: ink(context))),
              const SizedBox(width: 6),
              Expanded(
                child: Text('Standard rate', maxLines: 1, overflow: TextOverflow.ellipsis, style: tx(context, 9.5, color: muted(context))),
              ),
              Text(
                row.price > 0 ? formatPrice('hotels', row.price) : 'Price on site',
                style: tx(
                  context,
                  12.5,
                  w: FontWeight.w900,
                  color: row.price > 0 && isBest ? const Color(0xFF27AE60) : ink(context),
                  mono: true,
                ),
              ),
              const SizedBox(width: 8),
              // Owner 23 Oct: flight-parity small Book button on every hotel
              // seller row (the whole row still exits on tap).
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                decoration: BoxDecoration(color: T1SColors.red, borderRadius: BorderRadius.circular(8)),
                child: Text('Book', style: tx(context, 10, w: FontWeight.w900, color: Colors.white)),
              ),
            ],
          ),
          if (!isLast) Divider(height: 12, color: isDark(context) ? T1SColors.slate700 : T1SColors.slate200),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Credit card tile
// ---------------------------------------------------------------------------

class CreditCardTile extends StatelessWidget {
  const CreditCardTile({super.key, required this.g});
  final OfferGroup g;

  @override
  Widget build(BuildContext context) {
    final it = g.lead;
    final bank = it.spec('bank');
    final sellerName = g.best.site.isNotEmpty ? g.best.site : bank;
    final fees = [
      if (it.spec('joining fee').isNotEmpty) 'Join: ${it.spec('joining fee')}',
      if (it.spec('annual fee').isNotEmpty) 'Annual: ${it.spec('annual fee')}',
      if (it.spec('apr').isNotEmpty) 'APR ${it.spec('apr')}',
      if (it.spec('network').isNotEmpty) it.spec('network'),
    ];

    return Box(
      padding: EdgeInsets.zero,
      radius: 16,
      shadow: true,
      clip: true,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            decoration: BoxDecoration(
              border: Border(bottom: BorderSide(color: border(context))),
            ),
            child: NetImage(it.imageUrl, height: 170, fit: BoxFit.cover, fallbackIcon: Icons.credit_card_rounded),
          ),
          Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    if (bank.isNotEmpty)
                      Expanded(
                        child: Text(
                          bank,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: tx(context, 10.5, w: FontWeight.w800, color: muted(context)),
                        ),
                      )
                    else
                      const Spacer(),
                    if (it.rating > 0) Pill('${it.rating}★', fg: T1SColors.amber400, size: 9),
                  ],
                ),
                const SizedBox(height: 4),
                Text(it.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: tx(context, 13.5, w: FontWeight.w900)),
                if (fees.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Wrap(
                      spacing: 5,
                      runSpacing: 4,
                      children: [
                        for (final f in fees)
                          Pill(
                            f,
                            bg: isDark(context) ? T1SColors.slate800 : T1SColors.slate50,
                            fg: muted(context),
                            size: 8.5,
                          ),
                      ],
                    ),
                  ),
                // OWNER 18 Nov: the admin's credit-card fields publish `reward_rate`; the tile used to read
                // only the scraper's `reward rate text`, so a hand-entered card showed no reward line.
                if (it.spec('reward rate text', 'reward rate').isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(
                      it.spec('reward rate text', 'reward rate'),
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                      style: tx(context, 10.5, color: muted(context), h: 1.35),
                    ),
                  ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(it.unit.isEmpty ? 'Annual fee' : it.unit, style: tx(context, 9, w: FontWeight.w700, color: muted(context))),
                        Text(formatPrice('creditcards', g.best.price), style: tx(context, 15, w: FontWeight.w900, mono: true)),
                      ],
                    ),
                    const Spacer(),
                    if (g.best.item.bestQuote != null)
                      GestureDetector(
                        onTap: () => _openRedirect(
                    context,
                    sellerName: sellerName,
                    title: g.best.item.title,
                    goUrl: g.best.item.bestQuote!.url,
                    appBookUrl: g.best.item.appBookUrl,
                    vertical: g.best.item.vertical,
                    price: g.best.price > 0 ? g.best.price : null,
                    image: g.best.item.imageUrl,
                    isLowest: true,
                    appOnly: (g.best.item.bestQuote?.badge ?? '').toLowerCase().contains('app'),
                  ),
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                          decoration: BoxDecoration(color: T1SColors.red, borderRadius: BorderRadius.circular(10)),
                          child: Text('Apply on $sellerName', style: tx(context, 11, w: FontWeight.w900, color: Colors.white)),
                        ),
                      ),
                  ],
                ),
                if (g.rows.length > 1) ...[
                  const SizedBox(height: 10),
                  Text('Also listed on:', style: tx(context, 9.5, w: FontWeight.w800, color: muted(context))),
                  const SizedBox(height: 4),
                  _SiteRows(rows: g.rows, vertical: 'creditcards'),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Standard group card (ecommerce / grocery / food / movies / loans / insurance)
// ---------------------------------------------------------------------------

class GroupCard extends StatelessWidget {
  const GroupCard({super.key, required this.g, required this.vertical});
  final OfferGroup g;
  final String vertical;

  IconData _fallbackIconForVertical(String v) {
    switch (v) {
      case 'grocery':
        return Icons.shopping_basket_outlined;
      case 'food':
        return Icons.fastfood_outlined;
      case 'movie':
      case 'movies':
        return Icons.movie_outlined;
      case 'loans':
        return Icons.account_balance_outlined;
      case 'insurance':
        return Icons.health_and_safety_outlined;
      default:
        return Icons.shopping_bag_outlined;
    }
  }

  @override
  Widget build(BuildContext context) {
    final it = g.lead;
    final isMovie = it.isMovie;
    final wide = vertical == 'loans' || vertical == 'insurance' || isMovie || vertical == 'food';
    final fallbackIcon = _fallbackIconForVertical(vertical);
    final sellerName = g.best.site.isNotEmpty ? g.best.site : (it.provider.isNotEmpty ? it.provider : 'Seller');
    final domain = _domainOf(sellerName);

    return Box(
      padding: EdgeInsets.zero,
      radius: 16,
      shadow: true,
      clip: true,
      onTap: g.best.item.bestQuote != null &&
              (g.best.item.bestQuote!.url.isNotEmpty || _isFinance(vertical))
          ? () => _openRedirect(
              context,
              sellerName: sellerName,
              title: g.best.item.title,
              goUrl: g.best.item.bestQuote!.url,
              appBookUrl: g.best.item.appBookUrl,
                    vertical: g.best.item.vertical,
              price: g.best.priceAvailable ? g.best.price : null,
              image: g.best.item.imageUrl,
              isLowest: true,
            )
          : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                decoration: BoxDecoration(
                  border: Border(right: BorderSide(color: border(context))),
                ),
                child: _isFinance(vertical)
                    ? FinanceLogoTile(imageUrl: it.imageUrl, title: it.title, provider: it.provider)
                    : NetImage(
                  it.imageUrl,
                  width: isMovie ? 92 : 88,
                  height: isMovie ? 128 : 88,
                  fit: BoxFit.cover,
                  fallbackIcon: fallbackIcon,
                ),
              ),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.all(11),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          if (domain.isNotEmpty)
                            SiteLogo(domain, size: 16)
                          else
                            Icon(Icons.storefront_outlined, size: 16, color: muted(context)),
                          const SizedBox(width: 5),
                          Expanded(
                            child: Text(
                              sellerName,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: tx(context, 10, w: FontWeight.w800, color: muted(context)),
                            ),
                          ),
                          if (it.rating > 0) Pill('${it.rating}★', fg: T1SColors.amber500, size: 9),
                        ],
                      ),
                      const SizedBox(height: 4),
                      Text(
                        it.title,
                        maxLines: wide ? 3 : 2,
                        overflow: TextOverflow.ellipsis,
                        style: tx(context, 12.5, w: FontWeight.w800, h: 1.25),
                      ),
                      const SizedBox(height: 6),
                      Row(
                        children: [
                          Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              if (it.isRate) ...[
                                Text('from', style: tx(context, 9, color: muted(context))),
                                Text(formatPrice(vertical, g.best.price), style: tx(context, 16.5, w: FontWeight.w900, mono: true)),
                                Text(
                                  it.unit.isNotEmpty && it.vertical == 'account' ? it.unit : 'interest p.a. (starting)',
                                  style: tx(context, 8.5, color: muted(context)),
                                ),
                              ] else ...[
                                Row(
                                  children: [
                                    Text(
                                      g.best.priceAvailable
                                          ? formatPrice(vertical, g.best.price)
                                          // Owner 24 Oct: app-only groups (Uber/Rapido cab catalog,
                                          // price_basis=app_only_fares) show the honest 'Fare on
                                          // app' label, matching the row-level fix + web parity.
                                          : (it.spec('price basis', 'price_basis') == 'app_only_fares'
                                              ? 'Fare on app'
                                              : it.spec('price basis', 'price_basis') == 'live_fares_unavailable'
                                                  ? 'Fare on seller site'
                                                  : 'Price on site'),
                                      style: tx(
                                        context,
                                        16,
                                        w: FontWeight.w900,
                                        mono: true,
                                        color: g.best.priceAvailable ? ink(context) : muted(context),
                                      ),
                                    ),
                                    if (g.best.priceAvailable) ...[
                                      const SizedBox(width: 6),
                                      Pill('BEST PRICE', bg: T1SColors.greenBg, fg: T1SColors.green, size: 8),
                                    ],
                                  ],
                                ),
                                if (it.unit.isNotEmpty) Text(it.unit, style: tx(context, 8.5, color: muted(context))),
                                // OWNER 18 Nov ("best price yaa cheapest price movie mai jb bata rahe ho
                                // app mai tho movie theatre ka naam v batao"): the headline price comes from a
                                // SELLER row, so the cinema was nowhere on the card. `movieVenueLine` (shared
                                // with the web card, byte-for-byte) names the theatre that carries exactly that
                                // price; when no printed show carries it, it lists the real theatres the source
                                // reports instead of inventing a hall.
                                if (it.isMovie)
                                  Builder(builder: (context) {
                                    final line = movieVenueLine(
                                      showtimes: it.spec('showtimes'),
                                      cheapestShow: it.spec('cheapest show', 'cheapest_show'),
                                      theatres: it.spec('theatres'),
                                      best: g.best.priceAvailable ? g.best.price.toDouble() : 0,
                                    );
                                    if (line.isEmpty) return const SizedBox.shrink();
                                    return Padding(
                                      padding: const EdgeInsets.only(top: 1),
                                      child: Text(
                                        line,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: tx(context, 9, w: FontWeight.w700, color: muted(context)),
                                      ),
                                    );
                                  }),
                              ],
                            ],
                          ),
                          const Spacer(),
                          _ChipSpecs(it: it, vertical: vertical),
                        ],
                      ),
                      // SELLER COMPARISON STRIP (owner 2 Dec 2026: "flutter app mai ni aa raha district,
                      // ticketnew"): the web card has always printed "N Sellers Compared" and listed every
                      // shop it priced; the app card showed only the winner, so District by Zomato and
                      // TicketNew were invisible on the phone even when the server had them.
                      if (g.rows.length > 1)
                        _SellerStrip(
                          rows: g.rows,
                          onOpen: (row) => _openRedirect(
                            context,
                            sellerName: row.site,
                            title: it.title,
                            // main was broken here: CompareItem has no `url`; the link lives on the seller
                            // quote (/api/out masking pointer), with the app link beside it.
                            goUrl: row.item.bestQuote?.url ?? row.item.appBookUrl ?? '',
                            appBookUrl: row.item.appBookUrl,
                            vertical: it.vertical,
                          ),
                        ),
                      // MOVIE EXTRAS (owner 1 Dec 2026: "movie flutter app mai ye sb detail ni aa
                      // raha"). The web card has carried trailer / IMDb / critics / "N shows today" /
                      // the real theatre line since 22 Oct; the app card had only the price and the
                      // venue line, so the same search looked like a thinner product on the phone.
                      if (it.isMovie)
                        _MovieExtras(
                          it: it,
                          onOpen: (url) => _openRedirect(
                            context,
                            sellerName: 'YouTube',
                            title: it.title,
                            goUrl: url,
                            vertical: it.vertical,
                          ),
                        ),
                      if (it.isMovie)
                        _MovieShowtimes(
                          raw: it.spec('showtimes'),
                          linksRaw: it.spec('theatre links', 'theatre_links'),
                          cheapestRaw: it.spec('cheapest show', 'cheapest_show'),
                          theatreRowsRaw: it.spec('theatre rows', 'theatre_rows'),
                          bookPlatform: it.spec('book platform', 'book_platform'),
                          // OWNER 18 Nov: the CHEAPEST line must never contradict BEST PRICE ("₹100 best
                          // price" vs "cheapest ₹180"). The group's own best price + seller come along so
                          // the line can agree with it and name who owns that price.
                          groupBestPrice: g.best.price,
                          groupBestSeller: sellerName,
                          // Owner 28 Oct: tapping the cheapest show opens THAT show's seat
                          // map through the tracked redirect (never straight to the raw
                          // platform URL, so /api/out still records the click).
                          onOpenSeats: (url) => _openRedirect(
                            context,
                            sellerName: it.spec('book platform', 'book_platform').isEmpty
                                ? sellerName
                                : it.spec('book platform', 'book_platform'),
                            title: it.title,
                            goUrl: url,
                            vertical: it.vertical,
                            price: g.best.price > 0 ? g.best.price : null,
                            image: it.imageUrl,
                            isLowest: true,
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            ],
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(11, 0, 11, 11),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (vertical == 'ecommerce')
                  // Owner 23 Oct: BOTH buttons small, side by side — Compare
                  // (outlined) + Order Now (red) like the web card's pair.
                  Padding(
                    padding: const EdgeInsets.only(top: 7),
                    child: Row(children: [
                      Expanded(
                        child: _CompareButton(
                          it: it,
                          g: g,
                          label: g.rows.length > 1 ? 'Compare ${g.rows.length} sites' : 'Compare',
                        ),
                      ),
                      const SizedBox(width: 7),
                      Expanded(
                        child: GestureDetector(
                          onTap: g.best.item.bestQuote != null && g.best.item.bestQuote!.url.isNotEmpty
                              ? () => _openRedirect(
                                    context,
                                    sellerName: sellerName,
                                    title: g.best.item.title,
                                    goUrl: g.best.item.bestQuote!.url,
                                    vertical: g.best.item.vertical,
                                    price: g.best.price > 0 ? g.best.price : null,
                                    image: g.best.item.imageUrl,
                                    isLowest: true,
                                  )
                              : () => _openComparePage(context, it: it, g: g),
                          child: Container(
                            height: 30,
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              color: T1SColors.red,
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: Text('Order Now', style: tx(context, 10, w: FontWeight.w900, color: Colors.white)),
                          ),
                        ),
                      ),
                    ]),
                  ),
                if (g.rows.length > 1 && vertical != 'ecommerce') ...[
                  Text('Compare ${g.rows.length} websites', style: tx(context, 10, w: FontWeight.w900, color: T1SColors.red)),
                  const SizedBox(height: 4),
                  _SiteRows(rows: g.rows.take(4).toList(), vertical: vertical),
                  if (g.rows.length > 4)
                    Padding(
                      padding: const EdgeInsets.only(top: 5),
                      child: Text('+${g.rows.length - 4} more sites', style: tx(context, 9.5, w: FontWeight.w800, color: muted(context))),
                    ),
                ] else if (g.best.item.bestQuote == null) ...[
                  const SizedBox.shrink(),
                ] else if (!_isFinance(vertical) && g.best.item.bestQuote!.url.isEmpty) ...[
                  const SizedBox.shrink(),
                ] else if (vertical == 'ecommerce') ...[
                  // Owner 23 Oct (duplicate Order Now screenshot): the pair
                  // above already renders Compare + Order Now for EVERY ecom
                  // card — the generic single CTA must NOT repeat the button.
                  const SizedBox.shrink(),
                ] else if (_isRetail(vertical)) ...[
                  // Owner 23 Oct ('food/grocery ka Order Now bda hai, chota
                  // kro'): retail single-offer cards get the same compact pill
                  // as the row-level CTAs and the ecom pair — NOT the big
                  // full-size RedButton.
                  Align(
                    alignment: Alignment.centerLeft,
                    child: _CompactCta(
                      label: vertical == 'grocery' ? 'Order on $sellerName' : ctaLabelFor(vertical),
                      onTap: () => _openRedirect(
                        context,
                        sellerName: sellerName,
                        title: g.best.item.title,
                        goUrl: g.best.item.bestQuote!.url,
                        vertical: g.best.item.vertical,
                        price: g.best.price > 0 ? g.best.price : null,
                        image: g.best.item.imageUrl,
                        isLowest: true,
                        appOnly: (g.best.item.bestQuote?.badge ?? '').toLowerCase().contains('app'),
                      ),
                    ),
                  ),
                ] else ...[
                  RedButton(
                    it.isMovie
                        ? 'Book tickets on $sellerName'
                        : _isFinance(vertical)
                            ? _financeCtaLabel(vertical, sellerName)
                            : ctaLabelFor(vertical),
                    onTap: () => _openRedirect(
                    context,
                    sellerName: sellerName,
                    title: g.best.item.title,
                    goUrl: g.best.item.bestQuote!.url,
                    vertical: g.best.item.vertical,
                    price: g.best.price > 0 ? g.best.price : null,
                    image: g.best.item.imageUrl,
                    isLowest: true,
                    appOnly: (g.best.item.bestQuote?.badge ?? '').toLowerCase().contains('app'),
                  ),
                    trailing: Icons.open_in_new_rounded,
                    dense: true,
                  ),
                ],
                // Finance multi-row cards keep the seller table AND get the web-parity
                // CTA below it: the lead form opens even without a deep-link (22 Oct).
                if (_isFinance(vertical) && g.rows.length > 1 && g.best.item.bestQuote != null) ...[
                  const SizedBox(height: 8),
                  RedButton(
                    _financeCtaLabel(vertical, sellerName),
                    onTap: () => _openRedirect(
                      context,
                      sellerName: sellerName,
                      title: g.best.item.title,
                      goUrl: g.best.item.bestQuote!.url,
                      vertical: g.best.item.vertical,
                      price: g.best.price > 0 ? g.best.price : null,
                      image: g.best.item.imageUrl,
                      isLowest: true,
                    ),
                    trailing: Icons.open_in_new_rounded,
                    dense: true,
                  ),
                ],
                const SizedBox(height: 7),
                Row(
                  children: [
                    GestureDetector(
                      onTap: () => showTrackSheet(
                        context,
                        title: it.title,
                        query: it.title,
                        vertical: vertical,
                        price: g.best.price,
                        image: it.imageUrl,
                        sourceUrl: g.best.item.bestQuote?.url,
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.notifications_active_outlined, size: 13, color: muted(context)),
                          const SizedBox(width: 4),
                          Text('Track price', style: tx(context, 10, w: FontWeight.w800, color: muted(context))),
                        ],
                      ),
                    ),
                    // GROCERY (owner 20 Nov: "hr card pr partner website ka naam, order now button and add to
                    // cart functionality"): the partner this card orders from is named on the card, and ADD
                    // becomes a real stepper backed by the shared grocery basket (persisted, shows in the cart
                    // bar). Same rule as the web card.
                    if (vertical == 'grocery') ...[
                      const SizedBox(width: 10),
                      _GroceryAddControl(item: it, partner: sellerName, unit: it.unit, price: g.best.price),
                    ],
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// Movies (owner 22 Oct): per-showtime seat-class prices on the card.
/// specs['showtimes'] = [{"time","theatre","areas":[{"label","price"}]}]
/// from the District/TicketNew live sessions. District publishes ISO times
/// ("2026-10-23T06:30") — shown as a 12h clock; any other raw text passes through.
class _MovieShowtimes extends StatelessWidget {
  final String raw;
  /// specs['theatre links'] = [{"theatre","time","url"}] - each show's own seat map
  /// (sid/cid/mid/fid built server-side, owner 28 Oct).
  final String linksRaw;
  /// specs['cheapest show'] = {"theatre","time","seatClass","price","url","platform"}
  final String cheapestRaw;
  /// specs['theatre rows'] = [{"theatre","from","to","shows"}] — one row per cinema with its own
  /// live cheapest/dearest seat class for this film today (owner 30 Nov 2026).
  final String theatreRowsRaw;
  /// Group-level best price and the seller that owns it, so the cheapest line can never print a
  /// HIGHER number than the price the card advertises (owner 18 Nov).
  final double groupBestPrice;
  final String groupBestSeller;
  /// specs['book platform'] - who owns the seat link ('TicketNew' / 'District').
  final String bookPlatform;
  final void Function(String url)? onOpenSeats;
  const _MovieShowtimes({
    required this.raw,
    this.linksRaw = '',
    this.cheapestRaw = '',
    this.theatreRowsRaw = '',
    this.groupBestPrice = 0,
    this.groupBestSeller = '',
    this.bookPlatform = '',
    this.onOpenSeats,
  });

  /// Showtimes parsed from specs (all rows we printed), used to name the theatre that owns a price.
  List _shows() {
    try {
      final v = jsonDecode(raw.isEmpty ? '[]' : raw);
      return v is List ? v : const [];
    } catch (_) {
      return const [];
    }
  }

  /// The cheapest price the user can actually get, with the theatre named wherever we know it.
  ///
  /// OWNER 18 Nov ("best price 100 bolta hai, cheapest 180 bata raha hai … uske saamne theatre ka naam v ho"):
  /// the card advertised the provider's best price while this line showed the gateway's own seat minimum, so
  /// the two disagreed and the number the user clicked had no cinema next to it. The line now always agrees
  /// with the price the card shows, names the theatre when a printed show carries exactly that price, and
  /// otherwise says plainly who is selling it (never a theatre we cannot prove).
  Map<String, dynamic>? get _cheapest {
    Map<String, dynamic>? seat;
    try {
      final v = jsonDecode(cheapestRaw.isEmpty ? 'null' : cheapestRaw);
      seat = v is Map ? Map<String, dynamic>.from(v) : null;
    } catch (_) {
      seat = null;
    }
    final best = groupBestPrice;
    if (best <= 0) return seat;
    final seatPrice = double.tryParse('${seat?['price'] ?? ''}') ?? 0;
    if (seat != null && seatPrice > 0 && seatPrice <= best) return seat; // seat level is already the cheapest
    // A printed show at exactly the advertised price owns the theatre name for it.
    for (final sh in _shows()) {
      if (sh is! Map) continue;
      final areas = sh['areas'];
      if (areas is! List) continue;
      for (final a in areas) {
        if (a is! Map) continue;
        final p = double.tryParse('${a['price'] ?? ''}') ?? 0;
        if (p > 0 && p <= best) {
          return {
            'price': p,
            'theatre': '${sh['theatre'] ?? ''}',
            'time': sh['time'],
            'seatClass': '${a['label'] ?? ''}',
            'platform': bookPlatform,
            'url': '${seat?['url'] ?? ''}',
          };
        }
      }
    }
    // No printed show at that price: name the seller honestly instead of a theatre we cannot prove.
    return {
      'price': best,
      'theatre': groupBestSeller,
      'time': '',
      'seatClass': 'listing price',
      'platform': groupBestSeller,
      'url': '${seat?['url'] ?? ''}',
    };
  }

  List _links() {
    try {
      final v = jsonDecode(linksRaw.isEmpty ? '[]' : linksRaw);
      return v is List ? v : const [];
    } catch (_) {
      return const [];
    }
  }

  String _linkFor(dynamic sh, Map<String, dynamic>? cheapest) {
    if (sh is! Map) return '';
    for (final l in _links()) {
      if (l is Map &&
          '${l['theatre'] ?? ''}' == '${sh['theatre'] ?? ''}' &&
          '${l['time'] ?? ''}' == '${sh['time'] ?? ''}') {
        final u = '${l['url'] ?? ''}';
        if (u.isNotEmpty) return u;
      }
    }
    if (cheapest != null &&
        '${cheapest['theatre'] ?? ''}' == '${sh['theatre'] ?? ''}' &&
        '${cheapest['time'] ?? ''}' == '${sh['time'] ?? ''}') {
      return '${cheapest['url'] ?? ''}';
    }
    return '';
  }

  String _fmt(Object? t) {
    final s = '$t';
    final m = RegExp(r'^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})').firstMatch(s);
    if (m == null) return s;
    final h = int.parse(m.group(1)!);
    final ap = h >= 12 ? 'PM' : 'AM';
    final h12 = h % 12 == 0 ? 12 : h % 12;
    return '$h12:${m.group(2)} $ap';
  }

  @override
  Widget build(BuildContext context) {
    List shows;
    try {
      shows = jsonDecode(raw.isEmpty ? '[]' : raw) as List;
    } catch (_) {
      return const SizedBox.shrink();
    }
    // A hall table can still be published when no individual show is printed (the server's
    // theatre rows are aggregated from the same feed), so an empty show list must not take the
    // table down with it — that is exactly how the card looked "detail-less" on the phone.
    if (shows.isEmpty) {
      return Padding(
        padding: const EdgeInsets.only(top: 2),
        child: _MovieTheatreTable(
          raw: theatreRowsRaw,
          shows: shows,
          linkFor: (sh) => _linkFor(sh, null),
          onOpenSeats: onOpenSeats,
        ),
      );
    }
    // Owner 24 Oct EVENING revert (reference screenshot 3:44 AM): the card that
    // shipped BEFORE the grouped-by-theatre experiment — flat per-show rows:
    // [red time pill] theatre text [tier price boxes]. Both aliases
    // ('movie'/'movies') accepted; chips stay red-filled.
    final cheapest = _cheapest;
    final cheapUrl = '${cheapest?['url'] ?? ''}';
    return Padding(
      padding: const EdgeInsets.only(top: 7),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // Owner 28 Oct: name the cheapest hall up front and open ITS seat map, so the
          // price on the card is the price the user lands on (the cinema list hid it).
          if (cheapest != null && '${cheapest['price'] ?? ''}'.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: GestureDetector(
                onTap: cheapUrl.isNotEmpty && onOpenSeats != null ? () => onOpenSeats!(cheapUrl) : null,
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                  decoration: BoxDecoration(
                    color: T1SColors.greenBg,
                    borderRadius: BorderRadius.circular(7),
                    border: Border.all(color: T1SColors.greenBorder),
                  ),
                  child: Row(
                    children: [
                      Text('CHEAPEST', style: tx(context, 7.5, w: FontWeight.w900, color: T1SColors.green)),
                      const SizedBox(width: 5),
                      Text('₹${cheapest['price']}', style: tx(context, 10, w: FontWeight.w900)),
                      if ('${cheapest['seatClass'] ?? ''}'.isNotEmpty) ...[
                        const SizedBox(width: 4),
                        Text('${cheapest['seatClass']}', style: tx(context, 8.5, color: muted(context))),
                      ],
                      const SizedBox(width: 4),
                      Expanded(
                        child: Text(
                          '${cheapest['theatre'] ?? ''} · ${_fmt(cheapest['time'])}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: tx(context, 8.5, color: muted(context)),
                        ),
                      ),
                      if (cheapUrl.isNotEmpty) ...[
                        const SizedBox(width: 4),
                        Text('Seats ›', style: tx(context, 8.5, w: FontWeight.w900, color: T1SColors.green)),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          for (final sh in shows.take(3))
            if (sh is Map)
              Padding(
                padding: const EdgeInsets.only(bottom: 3),
                child: GestureDetector(
                  onTap: () {
                    final u = _linkFor(sh, cheapest);
                    if (u.isNotEmpty && onOpenSeats != null) onOpenSeats!(u);
                  },
                  child: Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                      decoration: BoxDecoration(color: T1SColors.red, borderRadius: BorderRadius.circular(5)),
                      child: Text(
                        _fmt(sh['time']),
                        style: tx(context, 9, w: FontWeight.w900, color: Colors.white),
                      ),
                    ),
                    const SizedBox(width: 5),
                    Expanded(
                      child: Text(
                        '${sh['theatre'] ?? ''}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: tx(context, 9, color: muted(context)),
                      ),
                    ),
                    for (final a in ((sh['areas'] as List?) ?? const []).take(2))
                      if (a is Map)
                        Padding(
                          padding: const EdgeInsets.only(left: 4),
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                            decoration: BoxDecoration(
                              color: Theme.of(context).cardColor,
                              borderRadius: BorderRadius.circular(5),
                              border: Border.all(color: border(context)),
                            ),
                            child: Text(
                              '${a['label'] ?? ''} ₹${a['price'] ?? ''}',
                              style: tx(context, 8.5, w: FontWeight.w800, color: ink(context)),
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
          _MovieTheatreTable(
            raw: theatreRowsRaw,
            shows: shows,
            linkFor: (sh) => _linkFor(sh, cheapest),
            onOpenSeats: onOpenSeats,
          ),
        ],
      ),
    );
  }
}

/// MOVIE EXTRAS — trailer / IMDb / critics / "N shows today" / the real theatre line.
///
/// Byte-for-byte parity with the web card (src/components/ComparisonCard.tsx, "Movie extras"),
/// same spec keys and same order, so the phone can never show less than the site for the same
/// search. Every chip renders ONLY when the source published that value: no rating is invented,
/// no show count is guessed, and the trailer opens through the tracked redirect like any other exit.

/// Every shop the server priced for this group, cheapest first — the phone equivalent of the web
/// card's "N Sellers Compared" line. A row with no live price still appears (named, "check price"),
/// because a seller that carries the item but publishes no fare is information, not noise.
class _SellerStrip extends StatelessWidget {
  const _SellerStrip({required this.rows, required this.onOpen});
  final List<OfferRow> rows;
  final void Function(OfferRow row) onOpen;

  @override
  Widget build(BuildContext context) {
    final sorted = [...rows]..sort((a, b) {
        if (a.priceAvailable != b.priceAvailable) return a.priceAvailable ? -1 : 1;
        return a.price.compareTo(b.price);
      });
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('${rows.length} sellers compared',
            style: tx(context, 8.5, w: FontWeight.w900, color: muted(context))),
        const SizedBox(height: 3),
        Wrap(
          spacing: 5,
          runSpacing: 4,
          children: sorted.take(4).map((r) {
            final price = r.priceAvailable ? '\u20B9${r.price.round()}' : 'check price';
            return GestureDetector(
              onTap: () => onOpen(r),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
                decoration: BoxDecoration(
                  color: r.priceAvailable ? T1SColors.greenBg : T1SColors.slate100,
                  borderRadius: BorderRadius.circular(6),
                  border: Border.all(color: border(context)),
                ),
                child: Text('${r.site} \u00B7 $price',
                    style: tx(context, 8.5,
                        w: FontWeight.w800,
                        color: r.priceAvailable ? T1SColors.green : muted(context))),
              ),
            );
          }).toList(),
        ),
      ]),
    );
  }
}

class _MovieExtras extends StatelessWidget {
  final CompareItem it;
  final void Function(String url) onOpen;
  const _MovieExtras({required this.it, required this.onOpen});

  @override
  Widget build(BuildContext context) {
    final trailer = it.spec('trailer url', 'trailer_url');
    final imdb = it.spec('imdb rating', 'imdb_rating');
    final critic = it.spec('critic rating', 'critic_rating');
    final shows = it.spec('shows today', 'shows_today');
    final all = it
        .spec('theatres')
        .split('|')
        .map((e) => e.trim())
        .where((e) => e.isNotEmpty)
        .toList();
    final criticHead = critic.isEmpty ? '' : critic.split('|').first.trim();
    if (trailer.isEmpty && imdb.isEmpty && criticHead.isEmpty && shows.isEmpty && all.isEmpty) {
      return const SizedBox.shrink();
    }
    return Padding(
      padding: const EdgeInsets.only(top: 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Wrap(
            spacing: 4,
            runSpacing: 4,
            children: [
              if (trailer.startsWith('http'))
                _ExtraChip(
                  icon: Icons.play_arrow_rounded,
                  label: 'Watch Trailer',
                  bg: T1SColors.red,
                  fg: Colors.white,
                  onTap: () => onOpen(trailer),
                ),
              if (imdb.isNotEmpty)
                _ExtraChip(
                  icon: Icons.star_rounded,
                  label: 'IMDb ${imdb.split(' ').first}',
                  bg: const Color(0xFFFFFBEB),
                  fg: const Color(0xFF78350F),
                ),
              if (criticHead.isNotEmpty)
                _ExtraChip(
                  icon: Icons.thumb_up_alt_rounded,
                  label: 'Critics ${criticHead.split(' (')[0]}',
                  bg: T1SColors.slate50,
                  fg: T1SColors.slate600,
                ),
              if (shows.isNotEmpty)
                _ExtraChip(
                  icon: Icons.schedule_rounded,
                  label: '$shows shows today',
                  bg: T1SColors.slate50,
                  fg: T1SColors.slate600,
                ),
            ],
          ),
          if (all.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 3),
              child: Row(
                children: [
                  const Icon(Icons.place_rounded, size: 10, color: T1SColors.red),
                  const SizedBox(width: 3),
                  Expanded(
                    child: Text(
                      all.take(3).join(' · ') + (all.length > 3 ? ' and more' : ''),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: tx(context, 8.5, color: muted(context)),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

/// One small labelled chip. Tappable only when a handler is given, so a trailer is a real exit
/// and a rating is plain text.
class _ExtraChip extends StatelessWidget {
  final IconData icon;
  final String label;
  final Color bg;
  final Color fg;
  final VoidCallback? onTap;
  const _ExtraChip({
    required this.icon,
    required this.label,
    required this.bg,
    required this.fg,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final body = Container(
      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 3),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(5),
        border: Border.all(color: onTap != null ? bg : border(context)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 10, color: fg),
          const SizedBox(width: 2),
          Text(label, style: tx(context, 8, w: FontWeight.w800, color: fg)),
        ],
      ),
    );
    if (onTap == null) return body;
    return InkWell(borderRadius: BorderRadius.circular(5), onTap: onTap, child: body);
  }
}

/// THEATRE TABLE (owner 30 Nov 2026: "data pura real time chahiye").
///
/// Hall-to-hall inside one city is where a ticket price actually moves: District and TicketNew
/// are one catalogue behind two domains, so a per-theatre cross-platform tie is the honest
/// finding. specs['theatre rows'] comes from the same live session feed that priced the card.
/// A hall with no published fare is dropped, never printed as zero.
class _MovieTheatreTable extends StatefulWidget {
  final String raw;
  /// OWNER 30 Nov 2026 ("make sure everything is deeplink"): a hall row opens THAT cinema's
  /// seat map through the tracked redirect, so the price just read is the price landed on.
  final void Function(String url)? onOpenSeats;
  /// FALLBACK source (owner 30 Nov 2026: "make sure everything is deeplink"): when the server has
  /// not published the table, build it from the showtimes the card already carries.
  final List? shows;
  final String Function(Map show)? linkFor;
  const _MovieTheatreTable({required this.raw, this.onOpenSeats, this.shows, this.linkFor});
  @override
  State<_MovieTheatreTable> createState() => _MovieTheatreTableState();
}

class _MovieTheatreTableState extends State<_MovieTheatreTable> {
  bool _open = false;

  List<Map> _rows() {
    final out = <Map>[];
    try {
      final v = jsonDecode(widget.raw.isEmpty ? '[]' : widget.raw);
      if (v is List) {
        for (final r in v.whereType<Map>()) {
          final from = double.tryParse('${r['from'] ?? ''}') ?? 0;
          if ('${r['theatre'] ?? ''}'.isNotEmpty && from > 0) out.add(r);
        }
      }
    } catch (_) {
      out.clear();
    }
    if (out.length >= 2) return out;
    // Derive from the showtimes already on the card: one row per hall, its cheapest priced class,
    // and that hall's own seat link.
    final shows = widget.shows;
    if (shows == null || shows.isEmpty) return out;
    final byHall = <String, Map>{};
    for (final sh in shows) {
      if (sh is! Map) continue;
      final theatre = '${sh['theatre'] ?? ''}'.trim();
      final areas = ((sh['areas'] as List?) ?? const [])
          .whereType<Map>()
          .where((a) => (double.tryParse('${a['price'] ?? ''}') ?? 0) > 0)
          .toList();
      if (theatre.isEmpty || areas.isEmpty) continue;
      var row = byHall[theatre];
      if (row == null) {
        row = {'theatre': theatre, 'from': 0.0, 'to': 0.0, 'shows': 0, 'url': ''};
        byHall[theatre] = row;
      }
      row['shows'] = (row['shows'] as int) + 1;
      for (final a in areas) {
        final price = double.tryParse('${a['price'] ?? ''}') ?? 0;
        final from = row['from'] as double;
        if (from == 0 || price < from) {
          row['from'] = price;
          final link = widget.linkFor?.call(sh) ?? '';
          if (link.isNotEmpty) row['url'] = link;
        }
        if (price > (row['to'] as double)) row['to'] = price;
      }
    }
    final derived = byHall.values.where((r) => (r['from'] as double) > 0).toList()
      ..sort((a, b) => (a['from'] as double).compareTo(b['from'] as double));
    return derived;
  }

  static String _inr(Object? v) {
    final n = (double.tryParse('$v') ?? 0).round();
    return n.toString().replaceAllMapped(RegExp(r'(\d)(?=(\d{3})+$)'), (m) => '${m[1]},');
  }

  @override
  Widget build(BuildContext context) {
    final rows = _rows();
    if (rows.length < 2) return const SizedBox.shrink();
    final shown = _open ? rows.take(40) : rows.take(4);
    return Padding(
      padding: const EdgeInsets.only(top: 5),
      child: Container(
        decoration: BoxDecoration(
          color: Theme.of(context).cardColor,
          borderRadius: BorderRadius.circular(7),
          border: Border.all(color: border(context)),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
              child: Row(children: [
                Text('THEATRES · TODAY', style: tx(context, 7.5, w: FontWeight.w900, color: muted(context))),
                const Spacer(),
                Text('${rows.length} halls', style: tx(context, 7.5, w: FontWeight.w700, color: muted(context))),
              ]),
            ),
            for (final r in shown)
              Builder(builder: (context) {
                final url = '${r['url'] ?? ''}';
                final row = Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                child: Row(children: [
                  Expanded(
                    child: Text(
                      '${r['theatre'] ?? ''}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: tx(context, 8.5, color: muted(context)),
                    ),
                  ),
                  const SizedBox(width: 4),
                  Text(
                    '${(double.tryParse('${r['shows'] ?? 0}') ?? 0).round()} shows',
                    style: tx(context, 8, w: FontWeight.w700, color: muted(context)),
                  ),
                  const SizedBox(width: 5),
                  Text(
                    (double.tryParse('${r['to'] ?? 0}') ?? 0) > (double.tryParse('${r['from'] ?? 0}') ?? 0)
                        ? '₹${_inr(r['from'])}–₹${_inr(r['to'])}'
                        : '₹${_inr(r['from'])}',
                    style: tx(context, 9, w: FontWeight.w900, color: ink(context)),
                  ),
                  if (url.isNotEmpty) ...[
                    const SizedBox(width: 4),
                    Text('Seats ›', style: tx(context, 8, w: FontWeight.w900, color: T1SColors.green)),
                  ],
                ]),
                );
                if (url.isEmpty || widget.onOpenSeats == null) return row;
                return GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => widget.onOpenSeats!(url),
                  child: row,
                );
              }),
            if (rows.length > 4)
              InkWell(
                onTap: () => setState(() => _open = !_open),
                child: Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
                  decoration: BoxDecoration(border: Border(top: BorderSide(color: border(context)))),
                  child: Text(
                    _open ? 'Show less' : 'Show all ${rows.length} theatres',
                    style: tx(context, 8, w: FontWeight.w900, color: T1SColors.red),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _ChipSpecs extends StatelessWidget {
  const _ChipSpecs({required this.it, required this.vertical});
  final CompareItem it;
  final String vertical;

  @override
  Widget build(BuildContext context) {
    final list = <String>[];
    if (vertical == 'food' && (it.spec('is_veg') == 'true' || it.spec('veg') == 'true')) {
      list.add('Veg');
    }
    if (it.spec('delivery').isNotEmpty) list.add(it.spec('delivery'));
    if (it.spec('tenure').isNotEmpty) list.add(it.spec('tenure'));
    if (it.spec('cover').isNotEmpty) list.add(it.spec('cover'));
    if (it.spec('language').isNotEmpty) list.add(it.spec('language'));

    // OWNER 18 Nov: the finance verticals each have their own field set now (server/marketing/
    // financeFields.ts). These are the facts those fields publish, so the app card shows the same
    // things the website card shows instead of silently dropping them.
    String tag(String label, String value) => value.isEmpty ? '' : '$label $value';
    switch (vertical) {
      case 'loans':
        list.addAll([
          tag('Fee', it.spec('processing fee')),
          it.spec('tenure or amount'),
          tag('Disbursal', it.spec('disbursal time')),
        ].where((e) => e.isNotEmpty));
        break;
      case 'insurance':
        list.addAll([
          tag('Cover', it.spec('sum insured')),
          it.spec('network'),
          tag('Waiting', it.spec('waiting period')),
        ].where((e) => e.isNotEmpty));
        break;
      case 'account':
        list.addAll([
          tag('MAB', it.spec('monthly average balance')),
          it.spec('debit card'),
          it.spec('charges'),
        ].where((e) => e.isNotEmpty));
        break;
      case 'creditcards':
        list.addAll([
          tag('Reward', it.spec('reward rate', 'reward rate text')),
          it.spec('best for'),
        ].where((e) => e.isNotEmpty));
        break;
    }

    if (list.isEmpty) return const SizedBox.shrink();

    return Wrap(
      spacing: 4,
      children: [
        for (final s in list.take(const ['loans', 'insurance', 'account', 'creditcards'].contains(vertical) ? 3 : 2))
          Pill(
            s,
            bg: s == 'Veg' ? T1SColors.greenBg : (isDark(context) ? T1SColors.slate800 : T1SColors.slate100),
            fg: s == 'Veg' ? T1SColors.green : muted(context),
            size: 8.5,
          ),
      ],
    );
  }
}


/// GROCERY ADD CONTROL (owner 20 Nov). One widget used by every grocery card: the partner name above, then ADD
/// which turns into  - 1 +  once the line is in the basket. The line keeps the pack size and the price the
/// shopper saw, so the cart total is honest about being a snapshot.
class _GroceryAddControl extends StatelessWidget {
  const _GroceryAddControl({required this.item, required this.partner, required this.unit, required this.price});
  final CompareItem item;
  final String partner;
  final String unit;
  final double price;

  @override
  Widget build(BuildContext context) {
    final cart = GroceryCart.instance;
    final key = groceryKey(item.title, unit, partner);
    return AnimatedBuilder(
      animation: cart,
      builder: (context, _) {
        final qty = cart.qtyOf(key);
        void add() => cart.add(GroceryLine(
              key: key,
              title: item.title,
              unit: unit,
              price: price > 0 ? price : item.primaryPrice,
              mrp: item.originalPrice > 0 ? item.originalPrice : price,
              partner: partner,
              image: item.imageUrl,
              url: item.bestQuote?.url,
            ));
        return Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Text(partner.isEmpty ? 'Partner' : partner,
                style: tx(context, 9, w: FontWeight.w900, color: muted(context))),
            const SizedBox(height: 3),
            qty == 0
                ? GestureDetector(
                    onTap: add,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                      decoration: BoxDecoration(
                        border: Border.all(color: T1SColors.emerald600, width: 1.6),
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Text('ADD', style: tx(context, 10.5, w: FontWeight.w900, color: T1SColors.emerald600)),
                    ),
                  )
                : Container(
                    decoration: BoxDecoration(
                      border: Border.all(color: T1SColors.emerald600, width: 1.6),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        InkWell(
                          onTap: () => cart.setQty(key, qty - 1),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                            child: Text('\u2212', style: tx(context, 12, w: FontWeight.w900, color: T1SColors.emerald600)),
                          ),
                        ),
                        Text('$qty', style: tx(context, 10.5, w: FontWeight.w900, color: T1SColors.emerald600)),
                        InkWell(
                          onTap: add,
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                            child: Text('+', style: tx(context, 12, w: FontWeight.w900, color: T1SColors.emerald600)),
                          ),
                        ),
                      ],
                    ),
                  ),
          ],
        );
      },
    );
  }
}
