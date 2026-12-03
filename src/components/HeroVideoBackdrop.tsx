import { useEffect, useRef, useState } from 'react';

/**
 * Hero background video (owner 3 Dec 2026: "black background ki jagah video add kro").
 *
 * Plays muted + looped + inline (the only combination browsers allow to autoplay, incl. iOS Safari).
 * The poster is the first paint, so the hero is never black while the file loads. The video is NOT loaded at all when
 * the visitor asked for reduced motion or turned on Data Saver / is on a 2G link, and it pauses when the tab or the
 * hero is off-screen so it never burns battery or bandwidth behind the content. A dark overlay keeps the white
 * headline and stat tiles readable over any frame.
 */
export default function HeroVideoBackdrop() {
  const ref = useRef<HTMLVideoElement | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const conn: any = (navigator as any).connection;
    const saver = Boolean(conn?.saveData) || /(^|-)2g$/.test(String(conn?.effectiveType || ''));
    setEnabled(!reduce && !saver);
  }, []);

  useEffect(() => {
    const v = ref.current;
    if (!enabled || !v) return;
    const play = () => { v.play().catch(() => { /* autoplay refused: the poster stays, nothing breaks */ }); };
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) play(); else v.pause(); }, { threshold: 0.05 });
    io.observe(v);
    const onVis = () => { if (document.hidden) v.pause(); else play(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { io.disconnect(); document.removeEventListener('visibilitychange', onVis); };
  }, [enabled]);

  return (
    <>
      <div
        aria-hidden
        className="absolute inset-0 bg-cover bg-center"
        style={{ backgroundImage: 'url(/hero-poster.jpg)' }}
      />
      {enabled && (
        <video
          ref={ref}
          aria-hidden
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-700 ${ready ? 'opacity-100' : 'opacity-0'}`}
          src="/hero-video.mp4"
          poster="/hero-poster.jpg"
          muted
          loop
          playsInline
          autoPlay
          preload="metadata"
          disablePictureInPicture
          onPlaying={() => setReady(true)}
        />
      )}
      {/* readability scrim (owner 3 Dec: 'blue gradient hai abhi video pr usko red gradient kro'; then
          'light gradient kro yaha kyunki dikh ni raha' - the first pass was so dense the footage never showed).
          Light wash now: still deepest behind the headline column on the left, but the frame reads through. */}
      <div aria-hidden className="absolute inset-0 bg-gradient-to-r from-[#2b0505]/70 via-[#4a0808]/40 to-[#7a1010]/15" />
      <div aria-hidden className="absolute inset-0 bg-gradient-to-b from-[#3d0707]/25 via-transparent to-[#1a0303]/55" />
      <div aria-hidden className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#1a0303]/80 to-transparent" />
    </>
  );
}
