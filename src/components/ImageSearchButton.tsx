import React, { useRef, useState } from 'react';
import { Camera, Loader2 } from 'lucide-react';

/**
 * IMAGE SEARCH (owner 12 Dec 2026: "home page pr jaha product link daal rahe hai, yaa product ke naam se search kr rahe
 * hai, waha image upload kr ke v product ko dhoonde. aur ask try1second ai ke andar v image upload kr ke dhoonde").
 *
 * One button, used in both places: the hero's product bar and the Ask Try1Second AI card. The photo is downscaled on the
 * device (long edge 1024 px, JPEG ~0.82) so a 4 MB camera shot leaves as ~150-250 KB, then POSTed to /api/scan/image,
 * which matches it against the photos we already show (fingerprint) or reads its text with our own OCR, then runs the
 * same live metasearch as a typed query.
 *
 * The callback receives the identified query AND the live rows, so the caller can show prices immediately instead of
 * making the user press search again.
 */

export interface ImageSearchResult {
  query: string;
  vertical?: string;
  brand?: string;
  model?: string;
  confidence?: number;
  results: any[];
}

interface Props {
  onIdentified: (result: ImageSearchResult) => void;
  onError?: (message: string) => void;
  /** Tailwind classes for the button; both call sites sit in different chrome. */
  className?: string;
  title?: string;
  disabled?: boolean;
}

async function downscale(file: File): Promise<{ dataUrl: string; mime: string }> {
  const readAsDataUrl = (f: File) => new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(new Error('Could not read that file.'));
    fr.readAsDataURL(f);
  });
  const original = await readAsDataUrl(file);
  // An animated GIF or an SVG cannot go through canvas usefully; send as-is and let the server refuse it honestly.
  if (!/^data:image\/(jpeg|png|webp|heic|heif);base64,/i.test(original)) {
    return { dataUrl: original, mime: file.type || 'image/jpeg' };
  }
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode that image.'));
      el.src = original;
    });
    const longEdge = Math.max(img.naturalWidth, img.naturalHeight);
    if (!longEdge) return { dataUrl: original, mime: 'image/jpeg' };
    const scale = Math.min(1, 1024 / longEdge);
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { dataUrl: original, mime: 'image/jpeg' };
    ctx.drawImage(img, 0, 0, w, h);
    return { dataUrl: canvas.toDataURL('image/jpeg', 0.82), mime: 'image/jpeg' };
  } catch {
    return { dataUrl: original, mime: file.type || 'image/jpeg' };
  }
}

// Fallbacks only: the server always sends its own honest message, and that one is shown first.
const MESSAGES: Record<string, string> = {
  no_match: 'We could not find that product in this photo. Try a clearer photo, or paste the link / type the name.',
  no_text: 'We could not read a product name in that photo. Try a screenshot that shows the product title.',
  ocr_unavailable: 'This photo is new to us and the text reader is not installed on the server yet. Paste the link or type the name.',
  bad_image: 'That image could not be used. Try a JPEG or PNG photo of the product.',
};

export const ImageSearchButton: React.FC<Props> = ({ onIdentified, onError, className, title, disabled }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const pick = () => {
    if (busy || disabled) return;
    inputRef.current?.click();
  };

  const handleFile = async (file: File | null) => {
    if (!file) return;
    setBusy(true);
    try {
      const { dataUrl, mime } = await downscale(file);
      const res = await fetch('/api/scan/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: dataUrl, mime }),
      });
      const data: any = await res.json().catch(() => ({}));
      if (data?.ok && data.query) {
        onIdentified({
          query: String(data.query),
          vertical: data.vertical,
          brand: data.brand,
          model: data.model,
          confidence: data.confidence,
          results: Array.isArray(data.results) ? data.results : [],
        });
        return;
      }
      const reason = String(data?.reason || 'no_match');
      onError?.(String(data?.message || MESSAGES[reason] || MESSAGES.no_match));
    } catch {
      onError?.('Could not read that image. Try a smaller photo or type the product name.');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        capture="environment"
        className="hidden"
        onChange={(e) => handleFile(e.target.files?.[0] || null)}
      />
      <button
        type="button"
        onClick={pick}
        disabled={busy || disabled}
        aria-label="Search by photo"
        title={title || 'Search by photo — upload or take a picture of the product'}
        className={className || 'shrink-0 inline-flex items-center justify-center w-10 h-10 sm:w-11 sm:h-11 rounded-xl border border-slate-200 bg-white text-slate-500 hover:text-red-600 hover:border-red-300 disabled:opacity-50 cursor-pointer transition-colors'}
      >
        {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Camera className="w-5 h-5" />}
      </button>
    </>
  );
};
