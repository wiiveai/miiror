import './share.css';
import { $, el } from '../dom';
import type { Toast } from '../ui/toast';
import { inAppBrowser } from './inapp';
import { SHARE_FILE, shareData } from './link';

export const HOLD_HINT = 'Press and hold to save.';
const ALT = 'The miiror share card. It reads: Trackable without a single cookie.';

/**
 * Download and share. The image goes from the canvas to the visitor's own share sheet or disk, never to us.
 * Returns what to call after each redraw of the card.
 */
export function wireShare(card: HTMLCanvasElement, toast: Toast, ua: string = navigator.userAgent): () => void {
  card.setAttribute('role', 'img'); card.setAttribute('aria-label', ALT);
  const share = $('#shareBtn'), dl = $('#dlBtn');

  // Instagram, TikTok, Facebook and X: no downloads, and a share sheet that mostly isn't there. Swap the canvas for an image the visitor can press and hold.
  if (inAppBrowser(ua)) {
    const img = el('img'); img.id = 'cardImg'; img.alt = ALT; img.width = img.height = 1080;
    card.after(img); card.hidden = true;
    const hint = el('p', 'fine'); hint.id = 'holdHint'; hint.textContent = HOLD_HINT;
    const cta = share.parentElement!; cta.hidden = true; cta.after(hint);
    // A data: URL, built here from the canvas. The content policy allows it, and it's the form these browsers will save.
    return () => { img.src = card.toDataURL('image/png'); };
  }

  // The PNG is encoded after each redraw, not on the press. A share sheet opens only right after a press, and encoding can outlast that.
  let png: Promise<Blob | null> | undefined;
  const encode = () => new Promise<Blob | null>((res) => card.toBlob(res, 'image/png'));
  const blob = () => (png ??= encode());
  dl.addEventListener('click', async () => {
    const b = await blob(); if (!b) return;
    const a = el('a'); a.href = URL.createObjectURL(b); a.download = SHARE_FILE; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  share.addEventListener('click', async () => {
    const b = await blob(); if (!b) return;
    const data = shareData(navigator, new File([b], SHARE_FILE, { type: 'image/png' }));
    if (data) navigator.share(data).catch(() => {});
    else toast("This browser can't open a share sheet. Download the image instead.");
  });
  return () => { png = encode(); };
}
