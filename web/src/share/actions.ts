import './share.css';
import { $, el } from '../dom';
import type { Toast } from '../ui/toast';
import { inAppBrowser } from './inapp';
import { SHARE_FILE, shareData } from './link';
import { encodePng } from './png';

export const HOLD_HINT = 'Press and hold to save.';
const NO_SHEET = "This browser can't open a share sheet. Download the image instead.";
const NO_IMAGE = "This browser can't save the card. Take a screenshot instead.";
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
    return () => { try { img.src = card.toDataURL('image/png'); } catch { /* the hint stays, the image doesn't */ } };
  }

  // The PNG is encoded after each redraw, not on the press. A share sheet opens only right after a press, and encoding can outlast that.
  let png: Promise<Blob | null> | undefined;
  const encode = () => encodePng(card);
  const blob = () => (png ??= encode());
  dl.addEventListener('click', async () => {
    const b = await blob(); if (!b) { toast(NO_IMAGE); return; }
    const a = el('a'); a.href = URL.createObjectURL(b); a.download = SHARE_FILE; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  share.addEventListener('click', async () => {
    const b = await blob();
    const data = shareData(navigator, b && typeof File === 'function' ? new File([b], SHARE_FILE, { type: 'image/png' }) : null);
    if (!data) { toast(b ? NO_SHEET : NO_IMAGE); return; }
    // Closing the sheet is an answer, not a failure. Anything else is: say so, and point to the other button.
    navigator.share(data).catch((e: unknown) => { if ((e as { name?: string } | null)?.name !== 'AbortError') toast(NO_SHEET); });
  });
  return () => { png = encode(); };
}
