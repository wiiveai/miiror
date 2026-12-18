import { $, el } from '../dom';
import type { Toast } from '../ui/toast';

/** Download and share. The image goes from the canvas to the visitor's own share sheet or disk, never to us. */
export function wireShare(card: HTMLCanvasElement, toast: Toast): void {
  const blob = () => new Promise<Blob | null>((res) => card.toBlob(res, 'image/png'));
  $('#dlBtn').addEventListener('click', async () => {
    const b = await blob(); if (!b) return;
    const a = el('a'); a.href = URL.createObjectURL(b); a.download = 'miiror.png'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  $('#shareBtn').addEventListener('click', async () => {
    const b = await blob(); if (!b) return;
    const f = new File([b], 'miiror.png', { type: 'image/png' });
    if (navigator.canShare?.({ files: [f] })) navigator.share({ files: [f], text: 'Trackable without a single cookie. https://miiror.com/?from=share' }).catch(() => {});
    else toast("This browser can't open a share sheet. Download the image instead.");
  });
}
