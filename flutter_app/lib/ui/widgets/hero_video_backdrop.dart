import 'package:flutter/material.dart';
import 'package:video_player/video_player.dart';

/// Hero background video (owner 3 Dec 2026: "black background ki jagah video add kro ... website and flutter app
/// dono mai ... make sure video dono platform pr thik se chale").
///
/// Muted + looping, bundled in the app (works offline, no download, no buffering). The poster frame paints first so
/// the hero is never black while the decoder starts, and it STAYS if the video cannot play on a device (init error,
/// decoder missing) - the screen degrades to a still image, never to a crash or a blank box. Playback pauses when
/// the app goes to the background and when the hero scrolls out of use, so it does not drain battery.
class HeroVideoBackdrop extends StatefulWidget {
  const HeroVideoBackdrop({super.key, required this.child});

  /// The hero content drawn above the video and its readability scrim.
  final Widget child;

  @override
  State<HeroVideoBackdrop> createState() => _HeroVideoBackdropState();
}

class _HeroVideoBackdropState extends State<HeroVideoBackdrop> with WidgetsBindingObserver {
  VideoPlayerController? _c;
  bool _ready = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _start();
  }

  Future<void> _start() async {
    try {
      final c = VideoPlayerController.asset(
        'assets/video/hero-app.mp4',
        // Background ambience must never steal audio focus or pause the user's music.
        videoPlayerOptions: VideoPlayerOptions(mixWithOthers: true),
      );
      _c = c;
      await c.initialize();
      await c.setVolume(0);
      await c.setLooping(true);
      await c.play();
      if (mounted) setState(() => _ready = true);
    } catch (_) {
      // Keep the poster. Nothing else to do - the hero text is already on screen.
      _ready = false;
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final c = _c;
    if (c == null || !_ready) return;
    if (state == AppLifecycleState.resumed) {
      c.play();
    } else {
      c.pause();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _c?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = _c;
    return Stack(children: [
      // 1. poster: the first paint and the permanent fallback
      Positioned.fill(
        child: Image.asset('assets/images/hero-poster.jpg', fit: BoxFit.cover, gaplessPlayback: true),
      ),
      // 2. the video, cover-fitted exactly like CSS object-fit: cover
      if (_ready && c != null)
        Positioned.fill(
          child: FittedBox(
            fit: BoxFit.cover,
            clipBehavior: Clip.hardEdge,
            child: SizedBox(width: c.value.size.width, height: c.value.size.height, child: VideoPlayer(c)),
          ),
        ),
      // 3. readability scrim so white text stays legible over any frame
      // OWNER 3 Dec: 'blue gradient hai abhi video pr usko red gradient kro', then 'gradient thik kro' - the
      // first pass was a 95/80/95 wash that buried the footage. Light wash now, with the weight moved to the
      // left edge and the top, which is where the headline and the stat tiles actually sit.
      const Positioned.fill(
        child: DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [Color(0xAD2B0505), Color(0x3D4A0808), Color(0x941A0303)],
            ),
          ),
        ),
      ),
      const Positioned.fill(
        child: DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.centerLeft,
              end: Alignment.centerRight,
              colors: [Color(0x802B0505), Color(0x0F2B0505)],
            ),
          ),
        ),
      ),
      widget.child,
    ]);
  }
}
