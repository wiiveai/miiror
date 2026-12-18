/** One signature, read 2 times. `noisy` is why it can't be trusted, when it can't. */
export interface Read2 {
  value: string | null;
  /** 'differs': 2 reads gave 2 answers. 'altered': a plain square, or a flat audio signal, came back changed. */
  noisy: false | 'differs' | 'altered';
}

/** Some browsers add random noise to drawing and audio so the signature changes. Reading 2 times shows it. */
export function compare(a: string | null, b: string | null, altered = false): Read2 {
  if (a === null || b === null) return { value: null, noisy: altered && (a ?? b) !== null ? 'altered' : false };
  if (a !== b) return { value: null, noisy: 'differs' };
  return altered ? { value: null, noisy: 'altered' } : { value: a, noisy: false };
}

const SQUARES: [fill: string, r: number, g: number, b: number][] = [['#ff6600', 255, 102, 0], ['#006699', 0, 102, 153], ['#ffffff', 255, 255, 255], ['#101214', 16, 18, 20]];

/**
 * Noise that's the same on every read of one visit hides from a 2-read check. So this also fills
 * 4 plain squares and reads them back. An honest canvas returns exactly the colours it was given.
 */
export function canvasAltered(doc: Pick<Document, 'createElement'>): boolean {
  try {
    const c = doc.createElement('canvas');
    c.width = SQUARES.length * 8; c.height = 8;
    const x = c.getContext('2d');
    if (!x) return false;
    SQUARES.forEach(([fill], i) => { x.fillStyle = fill; x.fillRect(i * 8, 0, 8, 8); });
    const px = x.getImageData(0, 0, c.width, c.height).data;
    return SQUARES.some(([, r, g, b], i) => {
      for (let y = 0; y < 8; y++) for (let xx = 0; xx < 8; xx++) {
        const o = (y * c.width + i * 8 + xx) * 4;
        if (px[o] !== r || px[o + 1] !== g || px[o + 2] !== b || px[o + 3] !== 255) return true;
      }
      return false;
    });
  } catch { return false; }
}
