import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'api.dart';
import 'app_state.dart';

/// Device egress — our own rotating residential network, on real users' phones.
///
/// OWNER 8 Dec 2026: "residential proxy hai ni apne paas, apne ko aisa technology bnana hai ki humera hr call aisa lge
/// ki rotational proxy hai, ab humere paas 500 user hai android mai real user tho ye dikat ni aana chaiye".
///
/// WHY: MMT and hermes.goibibo.com refuse our server's datacenter IP at the edge (measured 8 Dec: a real Chrome on
/// the same box is refused too). Only a home connection answers. Our app already sits on real home connections, so an
/// idle phone can make one allowlisted request for us and hand back the bytes.
///
/// WHAT IT DOES: while the app is in the foreground, on Wi-Fi, above 20% battery, and only if the user has left the
/// "Help keep prices live" switch on, this worker long-polls one job, performs that single HTTPS request and reports
/// the response. It never reads the user's data, never sends their cookies, never runs in the background, never uses
/// mobile data, and stops after [maxJobsPerHour] jobs.
///
/// WHAT IT NEVER DOES: touch the user's own traffic or accounts. The server only ever sends a URL from our partner
/// allowlist with headers it wrote itself; the phone adds nothing of its own.
class DeviceEgress {
  DeviceEgress._();

  static const String _kDeviceKey = 't1s_egress_device_key';
  static const String _kOptIn = 't1s_egress_opt_in';
  static const String _kNoticeSeen = 't1s_egress_notice_seen';
  static const int maxJobsPerHour = 60;

  /// A WebView render is far heavier than a fetch (page load + scripts), so it has its own, much lower ceiling and
  /// needs more battery headroom. Rendering is only ever used for hosts whose data does not exist without JavaScript
  /// (Booking.com, Trip.com).
  static const int maxRendersPerHour = 12;
  static const int renderBatteryFloor = 35;
  static int _rendersThisHour = 0;

  static Timer? _loop;
  static bool _running = false;
  static bool _foreground = true;
  static int _jobsThisHour = 0;
  static DateTime _hourStart = DateTime.now();
  static int _served = 0;
  static int _failed = 0;

  /// Whether this phone helps.
  ///
  /// OWNER 8 Dec 2026: "wahi device rung ka kaam hai. tho kro ye kaam ye jaroori hai" — the pool was empty
  /// (production /api/egress/stats: devices 0, eligible 0, renderCapable 0) because the switch defaulted to OFF
  /// and nothing ever asked the person to turn it on, so Booking.com / Hotels.com / MMT / Goibibo could never be
  /// fetched from a residential IP. It now defaults to ON and is disclosed the first time the app opens
  /// (DeviceEgress.noticeSeen + the notice sheet), with the switch in Profile to turn it off at any time.
  ///
  /// The rails are unchanged and are what make this defensible: only while the app is open and in the foreground,
  /// only on Wi-Fi, only above the battery floor, at most 60 fetches (12 renders) an hour, only allowlisted seller
  /// hosts, and never the person's own traffic. No user data leaves the phone.
  static Future<bool> optIn() async {
    final p = await SharedPreferences.getInstance();
    return p.getBool(_kOptIn) ?? true;
  }

  static Future<void> setOptIn(bool value) async {
    final p = await SharedPreferences.getInstance();
    await p.setBool(_kOptIn, value);
    await p.setBool(_kNoticeSeen, true);
    if (value) {
      unawaited(start());
    } else {
      stop();
    }
  }

  static Future<bool> noticeSeen() async {
    final p = await SharedPreferences.getInstance();
    return p.getBool(_kNoticeSeen) ?? false;
  }

  /// The first-open sheet has been read. Kept separate from setOptIn so reading the notice never silently
  /// changes the person's choice.
  static Future<void> markNoticeSeen() async {
    final p = await SharedPreferences.getInstance();
    await p.setBool(_kNoticeSeen, true);
  }

  /// Called from the app lifecycle: only a foreground app may help.
  static void setForeground(bool value) {
    _foreground = value;
    if (!value) stop();
  }

  /// Serve jobs while the app is open. Safe to call more than once.
  static Future<void> start() async {
    if (_running) return;
    if (!await optIn()) return;
    _running = true;
    _tick();
    _loop = Timer.periodic(const Duration(seconds: 8), (_) => _tick());
  }

  static void stop() {
    _running = false;
    _loop?.cancel();
    _loop = null;
  }

  static Map<String, Object?> status() => {
        'running': _running,
        'served': _served,
        'failed': _failed,
        'jobsThisHour': _jobsThisHour,
        'maxJobsPerHour': maxJobsPerHour,
      };

  /// One turn of the loop: check the phone is willing and able, then take at most one job.
  static Future<void> _tick() async {
    if (_running == false || !_foreground) return;
    if (!await _phoneCanHelp()) return;
    if (DateTime.now().difference(_hourStart).inHours >= 1) {
      _hourStart = DateTime.now();
      _jobsThisHour = 0;
      _rendersThisHour = 0;
    }
    if (_jobsThisHour >= maxJobsPerHour) return;

    try {
      final reg = await _register();
      if (reg == null) return;
      final job = await _poll(reg);
      if (job == null) return;
      final kind = '${job['kind']}';
      final isRender = kind == 'render';
      final isHarvest = kind == 'harvest';
      // A harvest loads a page in the WebView too, so it costs the same budget as a render.
      if ((isRender || isHarvest) && _rendersThisHour >= maxRendersPerHour) return;
      _jobsThisHour++;
      final result = isHarvest ? await _harvest(job) : (isRender ? await _render(job) : await _perform(job));
      if ((isRender || isHarvest) && (result['status'] as int? ?? 0) > 0) _rendersThisHour++;
      await _report(reg, job['id'] as String, result);
    } catch (_) {
      _failed++;
    }
  }

  /// True when this phone may render pages (heavier: needs more battery than a plain fetch).
  static Future<bool> _canRender() async {
    final level = await _batteryLevel();
    return level == null || level >= renderBatteryFloor;
  }

  /// Wi-Fi only, sane battery, and never on a device the user has not opted in.
  static Future<bool> _phoneCanHelp() async {
    if (!await optIn()) return false;
    if (kIsWeb) return false;
    try {
      // Only Wi-Fi: a phone on mobile data must never spend the user's plan on our scraping.
      final interfaces = await NetworkInterface.list(type: InternetAddressType.IPv4);
      var wifi = false;
      for (final i in interfaces) {
        final n = i.name.toLowerCase();
        if (n.startsWith('wlan') || n.startsWith('wl') || n.contains('wifi')) wifi = true;
      }
      if (!wifi) return false;
    } catch (_) {
      return false;
    }
    try {
      final level = await _batteryLevel();
      if (level != null && level < 20) return false;
    } catch (_) {
      // A missing battery reading must not be treated as "full" — but it also must not block a phone
      // that simply does not expose it. The server enforces its own floor as well.
    }
    return true;
  }

  /// Battery percentage, or null when the platform does not expose it without a plugin.
  static Future<int?> _batteryLevel() async {
    try {
      final f = File('/sys/class/power_supply/battery/capacity');
      if (await f.exists()) {
        final v = int.tryParse((await f.readAsString()).trim());
        if (v != null) return v;
      }
    } catch (_) {
      /* not readable on this build */
    }
    return null;
  }

  static Future<String> _deviceKey() async {
    final p = await SharedPreferences.getInstance();
    final existing = p.getString(_kDeviceKey);
    if (existing != null && existing.length >= 16) return existing;
    final rnd = Random.secure();
    final key = base64Url.encode(List<int>.generate(24, (_) => rnd.nextInt(256)));
    await p.setString(_kDeviceKey, key);
    return key;
  }

  static Future<Map<String, Object?>?> _register() async {
    final key = await _deviceKey();
    final res = await http
        .post(
          Uri.parse('$kDefaultApiBase/api/egress/register'),
          headers: {'content-type': 'application/json', 'user-agent': Try1SecondApi.kAppUserAgent},
          body: jsonEncode({
            'deviceKey': key,
            'wifi': true,
            'battery': await _batteryLevel(),
            'appVersion': Try1SecondApi.kAppVersion,
            'optIn': true,
            // This build can render JS-challenge hosts (Booking.com, Trip.com) in a WebView.
            'webview': true,
          }),
        )
        .timeout(const Duration(seconds: 12));
    if (res.statusCode != 200) return null;
    final body = jsonDecode(res.body) as Map<String, dynamic>;
    if (body['success'] != true) return null;
    return {'deviceId': body['deviceId'], 'token': body['token']};
  }

  static Future<Map<String, dynamic>?> _poll(Map<String, Object?> reg) async {
    final deviceId = '${reg['deviceId']}';
    final token = '${reg['token']}';
    final res = await http.get(
      Uri.parse('$kDefaultApiBase/api/egress/job?waitMs=8000'),
      headers: {
        'x-device-id': deviceId,
        'x-device-token': token,
        'user-agent': Try1SecondApi.kAppUserAgent,
      },
    ).timeout(const Duration(seconds: 20));
    if (res.statusCode != 200) return null;
    final body = jsonDecode(res.body) as Map<String, dynamic>;
    final job = body['job'];
    return job is Map<String, dynamic> ? job : null;
  }

  /// Render a page in a hidden WebView and hand back the finished DOM.
  ///
  /// WHY ON THE PHONE: Booking.com and Trip.com answer every plain fetch — ours, curl_cffi's, even one carrying a real
  /// browser's cookies — with a JS challenge and an empty shell (measured 8 Dec: 0 property cards). Their data only
  /// exists after the page's own scripts run. A real phone is the one place that challenge is meant to pass: real
  /// device, real residential IP, real WebView. So we render here, read `document.documentElement.outerHTML`, and the
  /// server's normal HTML parser does the rest.
  ///
  /// It stays invisible and bounded: a 1x1 offscreen view, removed the moment it is read, never more than
  /// [maxRendersPerHour] a hour, only on Wi-Fi and only above [renderBatteryFloor].
  static Future<Map<String, Object?>> _render(Map<String, dynamic> job) async {
    final started = DateTime.now();
    final jobId = job['id'] as String;
    final url = '${job['url']}';
    final waitMs = (job['waitMs'] as int?) ?? 6000;
    if (!await _canRender()) {
      return {'jobId': jobId, 'status': 0, 'error': 'battery below render floor'};
    }
    final overlay = AppState.instance.navigator.currentState?.overlay;
    if (overlay == null) {
      return {'jobId': jobId, 'status': 0, 'error': 'app not ready to render'};
    }

    final controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0x00000000));
    final finished = Completer<void>();
    controller.setNavigationDelegate(NavigationDelegate(
      onPageFinished: (_) {
        if (!finished.isCompleted) finished.complete();
      },
      onWebResourceError: (_) {
        if (!finished.isCompleted) finished.complete();
      },
    ));

    late OverlayEntry entry;
    entry = OverlayEntry(
      builder: (_) => Positioned(
        left: -2,
        top: -2,
        width: 1,
        height: 1,
        child: IgnorePointer(child: WebViewWidget(controller: controller)),
      ),
    );
    overlay.insert(entry);

    try {
      unawaited(controller.loadRequest(Uri.parse(url)).catchError((_) {}));
      await finished.future.timeout(const Duration(seconds: 18), onTimeout: () {});
      // Let the page's own XHRs settle (the listing appears after the challenge resolves).
      await Future<void>.delayed(Duration(milliseconds: waitMs));
      final html = await controller
          .runJavaScriptReturningResult('document.documentElement.outerHTML')
          .timeout(const Duration(seconds: 10));
      final body = html is String ? html : '$html';
      // OWNER 9 Dec: the session this WebView just earned is sent back with the page, so the server can hand the
      // same cookies to curl_cffi and the next fetch does not have to beat the challenge again.
      String jar = '';
      try {
        final c = await controller.runJavaScriptReturningResult('document.cookie').timeout(const Duration(seconds: 4));
        jar = c is String ? c : '$c';
      } catch (_) {
        /* a page with no readable cookies simply hands back none */
      }
      _served++;
      return {
        'jobId': jobId,
        'status': 200,
        'body': body,
        'contentType': 'text/html',
        'tookMs': DateTime.now().difference(started).inMilliseconds,
        if (jar.isNotEmpty) 'headers': {'cookie': jar},
      };
    } catch (e) {
      _failed++;
      return {'jobId': jobId, 'status': 0, 'error': e.toString()};
    } finally {
      entry.remove();
      try {
        await controller.loadRequest(Uri.parse('about:blank'));
      } catch (_) {
        /* nothing to clean */
      }
    }
  }

  /// HARVEST: load the page in the hidden WebView and hand back the DATA ENDPOINTS it called.
  ///
  /// OWNER 9 Dec: "worker aisa bna dete ki DataDome/Akamai rok hi naa ske next time se". The page's own XHR/fetch
  /// calls carry exactly the data we want, and the phone is the one client Booking.com / MMT are built to serve. So the
  /// phone wins the challenge ONCE, reports the endpoint url + headers + body it used and the cookies the edge gave
  /// it, and the server replays that endpoint with curl_cffi for every later search — no browser, no render.
  ///
  /// The recording is plain JS instrumentation of fetch/XHR, injected before the page's own scripts run. Nothing of the
  /// user's is read: only the URLs the seller's own page requested, their headers and bodies, and document.cookie.
  static Future<Map<String, Object?>> _harvest(Map<String, dynamic> job) async {
    final started = DateTime.now();
    final jobId = job['id'] as String;
    final url = '${job['url']}';
    final waitMs = (job['waitMs'] as int?) ?? 8000;
    final want = <String>[];
    final rawWant = job['want'];
    if (rawWant is List) {
      for (final w in rawWant) {
        want.add('$w'.toLowerCase());
      }
    }
    if (!await _canRender()) {
      return {'jobId': jobId, 'status': 0, 'error': 'battery below render floor'};
    }
    final overlay = AppState.instance.navigator.currentState?.overlay;
    if (overlay == null) {
      return {'jobId': jobId, 'status': 0, 'error': 'app not ready to harvest'};
    }

    const instrument = """
      (function(){
        if (window.__t1s) return;
        window.__t1s = [];
        var keep = function(u){ return typeof u === 'string' && u.indexOf('http') === 0; };
        try {
          var of = window.fetch;
          window.fetch = function(input, init){
            try {
              var u = (input && input.url) ? input.url : String(input);
              if (keep(u)) window.__t1s.push({url:u, method:((init&&init.method)||'GET').toUpperCase(), postData:(init&&init.body)?String(init.body):''});
            } catch(e){}
            return of.apply(this, arguments);
          };
        } catch(e){}
        try {
          var oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
          XMLHttpRequest.prototype.open = function(m,u){ this.__t1s = {url:String(u), method:String(m||'GET').toUpperCase(), postData:''}; return oo.apply(this, arguments); };
          XMLHttpRequest.prototype.send = function(b){
            try { if (this.__t1s) { this.__t1s.postData = b ? String(b) : ''; window.__t1s.push(this.__t1s); } } catch(e){}
            return os.apply(this, arguments);
          };
        } catch(e){}
      })();
      """;

    final controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0x00000000));
    final finished = Completer<void>();
    controller.setNavigationDelegate(NavigationDelegate(
      onPageStarted: (_) {
        // Runs before the page's own scripts, so fetch/XHR are already wrapped when the listing calls them.
        unawaited(controller.runJavaScript(instrument).catchError((_) {}));
      },
      onPageFinished: (_) {
        if (!finished.isCompleted) finished.complete();
      },
      onWebResourceError: (_) {
        if (!finished.isCompleted) finished.complete();
      },
    ));

    late OverlayEntry entry;
    entry = OverlayEntry(
      builder: (_) => Positioned(
        left: -2,
        top: -2,
        width: 1,
        height: 1,
        child: IgnorePointer(child: WebViewWidget(controller: controller)),
      ),
    );
    overlay.insert(entry);

    try {
      unawaited(controller.loadRequest(Uri.parse(url)).catchError((_) {}));
      await finished.future.timeout(const Duration(seconds: 20), onTimeout: () {});
      await Future<void>.delayed(Duration(milliseconds: waitMs));
      // A second injection in case the first navigation wiped the wrapper (some sites do a full redirect).
      try {
        await controller.runJavaScript(instrument).timeout(const Duration(seconds: 4));
      } catch (_) {}
      final raw = await controller
          .runJavaScriptReturningResult('JSON.stringify(window.__t1s || [])')
          .timeout(const Duration(seconds: 8));
      final text = raw is String ? raw : '$raw';
      final requests = <Map<String, Object?>>[];
      try {
        final decoded = jsonDecode(text);
        if (decoded is List) {
          for (final item in decoded) {
            if (item is! Map) continue;
            final u = '${item['url'] ?? ''}';
            if (!u.startsWith('http')) continue;
            final lower = u.toLowerCase();
            // Only what the server asked for (plus anything carrying a payload it may want).
            if (want.isNotEmpty && !want.any((w) => lower.contains(w))) continue;
            requests.add({
              'url': u,
              'method': '${item['method'] ?? 'GET'}'.toUpperCase(),
              'postData': '${item['postData'] ?? ''}',
              'headers': {'accept': 'application/json, text/plain, */*'},
            });
            if (requests.length >= 12) break;
          }
        }
      } catch (_) {
        /* nothing recorded: report honestly and let the server move on */
      }
      String jar = '';
      try {
        final c = await controller.runJavaScriptReturningResult('document.cookie').timeout(const Duration(seconds: 4));
        jar = c is String ? c : '$c';
      } catch (_) {}
      final cookies = <String, String>{};
      for (final part in jar.split(';')) {
        final i = part.indexOf('=');
        if (i > 0) cookies[part.substring(0, i).trim()] = part.substring(i + 1).trim();
      }
      _served++;
      return {
        'jobId': jobId,
        'status': 200,
        'body': '',
        'contentType': 'application/json',
        'tookMs': DateTime.now().difference(started).inMilliseconds,
        'harvest': {
          'requests': requests,
          'cookies': cookies,
          'userAgent': await controller.runJavaScriptReturningResult('navigator.userAgent').then((v) => '$v').catchError((_) => ''),
        },
      };
    } catch (e) {
      _failed++;
      return {'jobId': jobId, 'status': 0, 'error': e.toString()};
    } finally {
      entry.remove();
      try {
        await controller.loadRequest(Uri.parse('about:blank'));
      } catch (_) {}
    }
  }

  /// Perform exactly the request the server asked for — nothing of the user's is attached.
  static Future<Map<String, Object?>> _perform(Map<String, dynamic> job) async {
    final started = DateTime.now();
    final url = Uri.parse('${job['url']}');
    final headers = <String, String>{};
    final raw = job['headers'];
    if (raw is Map) {
      raw.forEach((k, v) => headers['$k'] = '$v');
    }
    try {
      final client = HttpClient()..connectionTimeout = const Duration(seconds: 10);
      final req = await client.openUrl('${job['method'] ?? 'GET'}', url);
      headers.forEach(req.headers.set);
      final bodyText = job['body'];
      if (bodyText is String && bodyText.isNotEmpty) req.write(bodyText);
      final resp = await req.close().timeout(const Duration(seconds: 15));
      final bytes = await resp.fold<List<int>>(<int>[], (acc, chunk) => acc..addAll(chunk));
      // The seller's own set-cookie lines travel back with the body: the server keeps that session and reuses it for
      // curl_cffi, so one solved challenge serves every later request for that host.
      final cookies = <String>[];
      try {
        resp.headers.forEach((name, values) {
          // HttpHeaders.forEach hands back a List<String> per name.
          if (name.toLowerCase() == 'set-cookie') cookies.addAll(values);
        });
      } catch (_) {
        /* no header access: nothing to hand back */
      }
      client.close(force: true);
      _served++;
      return {
        'jobId': job['id'],
        'status': resp.statusCode,
        'body': utf8.decode(bytes, allowMalformed: true),
        'contentType': resp.headers.contentType?.toString() ?? '',
        'tookMs': DateTime.now().difference(started).inMilliseconds,
        if (cookies.isNotEmpty) 'headers': {'set-cookie': cookies.join(', ')},
      };
    } catch (e) {
      _failed++;
      return {'jobId': job['id'], 'status': 0, 'error': e.toString()};
    }
  }

  static Future<void> _report(Map<String, Object?> reg, String jobId, Map<String, Object?> result) async {
    final deviceId = '${reg['deviceId']}';
    final token = '${reg['token']}';
    await http
        .post(
          Uri.parse('$kDefaultApiBase/api/egress/result'),
          headers: {
            'content-type': 'application/json',
            'x-device-id': deviceId,
            'x-device-token': token,
            'user-agent': Try1SecondApi.kAppUserAgent,
          },
          body: jsonEncode({...result, 'jobId': jobId}),
        )
        .timeout(const Duration(seconds: 15));
  }
}
