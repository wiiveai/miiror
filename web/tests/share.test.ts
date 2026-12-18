import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cardStats, renderCard, type CardInput } from '../src/share/card';
import { inAppBrowser } from '../src/share/inapp';
import { dataUrlBlob, encodePng } from '../src/share/png';
import { SHARE_TEXT, SHARE_URL, shareData } from '../src/share/link';
import type { Signals } from '../src/signals';

const root = fileURLToPath(new URL('..', import.meta.url));

/** A canvas that remembers every piece of text drawn on it. */
function recordingCanvas() {
  const text: string[] = [];
  const ctx = { fillRect() {}, fillText(t: string) { text.push(t); }, measureText: (t: string) => ({ width: t.length * 20 }) };
  return { canvas: { getContext: () => ctx } as unknown as HTMLCanvasElement, text };
}

// Every signal the page can hold, each with a value that can't be mistaken for anything else.
const full: Signals = {
  tz: 'Zone/Tz-Sentinel', city: 'Cityville-Sentinel', langs: ['xx-LANG1', 'yy-LANG2'], os: 'OS-Sentinel 99', browser: 'Browser-Sentinel 77',
  screen: '7777 x 5555 @3x', hdr: true, p3: true, cores: 6464, mem: 3232, gpu: 'GPU-Sentinel 9000', fonts: ['Font-Sentinel-A', 'Font-Sentinel-B'],
  canvas: 'canvas-sig-c0ffee', touch: true, gpc: true, ref: 'referrer-sentinel.example', benchMs: 91.919, age: 2019,
  id: 'deadbeefcafe0123', seed: 987654321, voices: 5151, battery: { level: .4321, charging: true } as Signals['battery'],
  geoSecs: '12', at: { tz: 11111.5, id: 22222.5 },
};
// What only other parts of the page know: the readout, what was typed, where the visitor is, how their device is set up.
const elsewhere = [
  'Dallas', 'Texas', 'United States', '32.78', '-96.8', '203.0.113', 'Example Corp', 'host.example.net', 'Example DNS', '64496',
  'typed-secret-user-A', 'reduced motion', 'prefers-contrast', 'screen reader', 'forced colors',
];
const strings = (v: unknown): string[] => (v == null || typeof v === 'boolean' ? [] : typeof v === 'object' ? Object.values(v).flatMap(strings) : [String(v)]);

// The card's whole input, spelled out. Record<keyof CardInput, ...> stops compiling when CardInput gains or loses a field.
const ALLOWED: Record<keyof CardInput, true> = { signalsRead: true, geoSecs: true };
const SAFE_LINES = /^(miiror|Trackable|without a|single cookie\.|\d{1,3}|signals read about me|0|cookies used|\d{1,5} s|to find my street|See yours at miiror\.com)$/;

describe('the share card', () => {
  it('draws only the headline, the count, the cookie line and the seconds', () => {
    const { canvas, text } = recordingCanvas();
    const stats = renderCard(canvas, { signalsRead: 41, geoSecs: '12' });
    expect(text).toEqual([
      'miiror', 'Trackable', 'without a', 'single cookie.',
      '41', 'signals read about me', '0', 'cookies used', '12 s', 'to find my street',
      'See yours at miiror.com',
    ]);
    expect(stats).toHaveLength(3);
  });

  it('takes 2 fields and no more', () => {
    expect(Object.keys(ALLOWED).sort()).toEqual(['geoSecs', 'signalsRead']);
    // @ts-expect-error the page's signals are not a CardInput: the card can't be handed them.
    const refused: CardInput = full;
    void refused;
  });

  it('holds no location, employer, device ID, typed text or accessibility setting, even handed every signal', () => {
    const { canvas, text } = recordingCanvas();
    // A caller that defeats the type: every signal the page holds, plus the readout's and the page's other secrets as extra fields.
    const hostile = { ...full, signalsRead: 41, city2: 'Dallas', owner: 'Example Corp', typed: 'typed-secret-user-A', a11y: 'reduced motion' };
    renderCard(canvas, hostile as unknown as CardInput);
    const drawn = text.join('\n').toLowerCase();
    const { geoSecs: _allowed, ...rest } = full;
    const secrets = [...strings(rest), ...elsewhere];
    expect(secrets.length).toBeGreaterThan(30);
    expect(secrets.filter((s) => drawn.includes(s.toLowerCase()))).toEqual([]);
    for (const line of text) expect(line).toMatch(SAFE_LINES);
  });

  it.each([
    ['a city as the seconds', { signalsRead: 41, geoSecs: 'Cityville-Sentinel' }],
    ['coordinates as the seconds', { signalsRead: 41, geoSecs: '32.78,-96.8' }],
    ['a device ID as the count', { signalsRead: 'deadbeefcafe0123', geoSecs: '12' }],
    ['typed text as the count', { signalsRead: 'typed-secret-user-A' }],
    ['a fraction as the count', { signalsRead: 32.78 }],
    ['a number as the seconds', { signalsRead: 41, geoSecs: 203.0113 }],
  ])('drops a value that is not plain digits: %s', (_name, input) => {
    const { canvas, text } = recordingCanvas();
    renderCard(canvas, input as unknown as CardInput);
    for (const line of text) expect(line).toMatch(SAFE_LINES);
    expect(text.join('\n')).not.toMatch(/sentinel|deadbeef|secret|32\.78|203/i);
    expect(text).toContain('cookies used');
  });

  it('shows the street-level seconds only when the visitor allowed location', () => {
    const { canvas, text } = recordingCanvas();
    renderCard(canvas, { signalsRead: 41, geoSecs: undefined });
    expect(text.join('\n')).not.toMatch(/street|\d s\b/);
    expect(cardStats({ signalsRead: 41 })).toHaveLength(2);
    expect(cardStats({ signalsRead: 41, geoSecs: '12' })).toContainEqual(['12 s', 'to find my street']);
  });

  it('reads nothing from the page: no readout, recorder, document, window or navigator', () => {
    const src = readFileSync(`${root}src/share/card.ts`, 'utf8');
    expect(src).not.toMatch(/readout|recorder|document\.|window\.|navigator\.|location\.|signals'/);
    expect(src).not.toMatch(/export function drawCard/); // free text reaches the canvas only through cardStats
  });

  it('has a line beside it that counts its numbers instead of fixing them at 2', () => {
    const html = readFileSync(`${root}index.html`, 'utf8');
    expect(html).toMatch(/It carries <span id="cardNums">2<\/span> numbers/);
    expect(readFileSync(`${root}src/sections/s09.ts`, 'utf8')).toMatch(/nums\.textContent = String\(renderCard\(/);
  });
});

describe('in-app browsers', () => {
  const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36';
  it.each([
    ['instagram', `${IOS} Instagram 361.0.0.35.82 (iPhone16,1; iOS 18_1; en_US; en; scale=3.00; 1179x2556; 674117118)`],
    ['instagram', `${ANDROID} Instagram 361.0.0.46.88 Android (35/15; 420dpi; 1080x2424; Google/google; Pixel 9; tokay; tokay; en_US; 674675155)`],
    ['tiktok', `${IOS} musical_ly_37.5.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/en Region/US BytedanceWebview/d8a21c6`],
    ['tiktok', `${ANDROID} trill_370500 JsSdk/1.0 NetType/WIFI Channel/googleplay AppName/musical_ly app_version/37.5.0 ByteLocale/en BytedanceWebview/d8a21c6`],
    ['facebook', `${IOS} [FBAN/FBIOS;FBAV/488.0.0.69.103;FBBV/660000000;FBDV/iPhone16,1;FBMD/iPhone;FBSN/iOS;FBSV/18.1;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]`],
    ['facebook', `${ANDROID} [FB_IAB/FB4A;FBAV/488.0.0.61.79;]`],
    ['x', `${IOS} Twitter for iPhone/10.68`],
    ['x', `${ANDROID} TwitterAndroid`],
  ])('spots %s', (app, ua) => expect(inAppBrowser(ua)).toBe(app));

  it.each([
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
    '',
  ])('leaves a real browser alone: %s', (ua) => expect(inAppBrowser(ua)).toBeNull());
});

describe('shared links', () => {
  const image = {} as File;

  it('point at the home page with the one fixed query that counts a shared visit: no fragment, no path, no user', () => {
    const u = new URL(SHARE_URL);
    expect([u.origin, u.pathname, u.search, u.hash, u.username, u.password]).toEqual(['https://miiror.com', '/', '?from=share', '', '', '']);
    expect([...u.searchParams.keys()]).toEqual(['from']);
    expect(SHARE_TEXT).toBe('Trackable without a single cookie. https://miiror.com/?from=share');
  });

  it('share the image where the sheet takes files, and the same fixed link where it does not', () => {
    const share = async () => {};
    expect(shareData({ share, canShare: () => true }, image)).toEqual({ files: [image], text: SHARE_TEXT });
    expect(shareData({ share, canShare: () => false }, image)).toEqual({ title: 'miiror', text: 'Trackable without a single cookie.', url: SHARE_URL });
    expect(shareData({ share }, image)?.url).toBe(SHARE_URL);
    expect(shareData({}, image)).toBeNull();
    expect(shareData({ share, canShare: () => true }, null)).toEqual({ title: 'miiror', text: 'Trackable without a single cookie.', url: SHARE_URL });
  });

  it('are never built from anything: no code in src/share makes a URL or touches the address bar', () => {
    const files = readdirSync(`${root}src/share`).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const f of files) expect(readFileSync(`${root}src/share/${f}`, 'utf8'), f).not.toMatch(/new URL\(|URLSearchParams|encodeURI|\blocation\.\w|history\.|\$\{[^}]*\}[^`]*miiror\.com|miiror\.com[^`'"]*\$\{/);
  });
});

describe('encoding the card', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const made = new Blob(['x'], { type: 'image/png' });

  it('turns a data: URL into a blob of the same bytes', async () => {
    const b = dataUrlBlob(PNG)!;
    expect(b.type).toBe('image/png');
    expect([...new Uint8Array(await b.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(dataUrlBlob('data:,')).toBeNull();
  });

  it('uses toBlob where the browser has it', async () => {
    expect(await encodePng({ toBlob: (cb: BlobCallback) => cb(made), toDataURL: () => { throw new Error('unused'); } })).toBe(made);
  });

  it.each([
    ['is missing', undefined],
    ['answers null', (cb: BlobCallback) => cb(null)],
    ['throws', () => { throw new Error('no'); }],
  ])('falls back to toDataURL where toBlob %s', async (_name, toBlob) => {
    const b = await encodePng({ toBlob, toDataURL: () => PNG });
    expect(b?.size).toBe(8);
  });

  it('answers null, and does not reject, where the browser can do neither', async () => {
    expect(await encodePng({ toDataURL: () => { throw new Error('tainted'); } })).toBeNull();
    expect(await encodePng({ toDataURL: () => 'data:,' })).toBeNull();
  });
});

describe('link previews', () => {
  const html = readFileSync(`${root}index.html`, 'utf8');
  const metas = [...html.matchAll(/<meta\s+(?:property|name)="([^"]+)"\s+content="([^"]*)">/g)].map((m) => [m[1], m[2]] as const);
  const all = (key: string) => metas.filter(([k]) => k === key).map(([, v]) => v);

  it('use one generic image, the same for every link', () => {
    expect(all('og:image')).toEqual(['https://miiror.com/og.png']);
    expect(all('twitter:image')).toEqual([]); // X falls back to og:image, so there's only ever one.
    expect(all('twitter:card')).toEqual(['summary_large_image']);
    expect(all('og:url')).toEqual(['https://miiror.com/']);
    for (const [, v] of metas) expect(v).not.toMatch(/[?#]/);
  });

  it('ship that image as a 1200 x 630 PNG next to the page', () => {
    expect(existsSync(`${root}public/og.png`)).toBe(true);
    const png = readFileSync(`${root}public/og.png`);
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    expect(png.length).toBeLessThan(600_000);
  });
});
