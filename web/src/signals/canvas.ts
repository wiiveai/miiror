import { hex } from './hash';

/** Every graphics stack antialiases the same drawing a little differently. The hash of the pixels is the signature. */
export function readCanvasSig(doc: Pick<Document, 'createElement'>): string | null {
  try {
    const c = doc.createElement('canvas');
    c.width = 240; c.height = 60;
    const x = c.getContext('2d');
    if (!x) return null;
    x.textBaseline = 'top'; x.font = '16px Arial'; x.fillStyle = '#f60'; x.fillRect(100, 1, 62, 20);
    x.fillStyle = '#069'; x.fillText('miiror, <canvas> 1.0 \u{1F441}', 2, 15);
    x.fillStyle = 'rgba(102,204,0,.7)'; x.fillText('miiror', 4, 17);
    x.beginPath(); x.arc(50, 40, 18, 0, 7); x.stroke();
    return hex(c.toDataURL(), 8, 7);
  } catch { return null; }
}
