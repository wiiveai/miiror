import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cardStats, drawCard, type Stat } from '../src/share/card';
import { CARD_LABELS, safeStats } from '../src/share/guard';

// WII-6824: guardrails 1, 3, 4, 7 and 8, checked on the source. Each test here fails when its guardrail is broken.
// tests/hosts.test.ts owns the list of who may call fetch. e2e/built/guardrails.spec.ts watches a real visit.

const root = fileURLToPath(new URL('..', import.meta.url));
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(`${dir}/${d.name}`) : [`${dir}/${d.name}`]));
/** Source with comments taken out, so a rule can be explained next to the code it's about. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const sources = walk(`${root}src`).filter((f) => f.endsWith('.ts')).map((f) => [f.slice(root.length), code(readFileSync(f, 'utf8'))] as const);
const html = readFileSync(`${root}index.html`, 'utf8');
const naming = (re: RegExp, among = sources) => among.filter(([, text]) => re.test(text)).map(([file]) => file).sort();
const src = (file: string) => sources.find(([f]) => f === file)![1];
const imports = (file: string) => [...src(file).matchAll(/from '([^']+)'|import '([^']+)'/g)].map((m) => m[1] ?? m[2]).sort();

describe('guardrail 1: what the visitor generates stays in the browser', () => {
  it('reads the source', () => expect(sources.length).toBeGreaterThan(40));

  it('has no way to send beyond the ones tests/hosts.test.ts already forbids', () => {
    expect(naming(/WebTransport|fetchLater|\.sendBeacon|window\.open\(|\bopen\(\s*['"`]|document\.write|\.ping\s*=|formAction|\.action\s*=|RTCDataChannel|new Request\(/)).toEqual([]);
    // navigator.share hands the card to the visitor's own share sheet. It's the only caller.
    expect(naming(/navigator\.share\b|\.share\(/)).toEqual(['src/share/actions.ts']);
  });

  it('has no place to keep anything beyond the ones tests/hosts.test.ts already forbids', () => {
    expect(naming(/cookieStore|openDatabase|navigator\.storage|window\.name|showSaveFilePicker|getDirectory\(|requestFileSystem|\.persist\(/)).toEqual([]);
  });

  it('never writes to the address bar or the history', () => {
    expect(naming(/history\.(pushState|replaceState)|location\.(assign|replace)\(|location(\.(href|search|hash|pathname))?\s*=[^=]/)).toEqual([]);
    // The only object URL is the card's own PNG, and it's a blob: address that never leaves the tab.
    expect(naming(/\.href\s*=/)).toEqual(['src/share/actions.ts']);
    expect(src('src/share/actions.ts')).toMatch(/a\.href = URL\.createObjectURL\(b\)/);
  });

  it('has no form and no field a browser would submit or sync', () => {
    expect(html).not.toMatch(/<form\b|<input\b|<(textarea|select|button)\b[^>]*\sname="/i);
    expect(html.match(/<textarea\b[^>]*>/gi)).toEqual([expect.stringMatching(/id="secret"[^>]*autocomplete="off"/)]);
  });

  it('section 06: the typed words are read in one file, which can only put them back on the page', () => {
    expect(naming(/#secret\b/)).toEqual(['src/replay/typing.ts']);
    expect(naming(/\.value\b|\.textContent\b(?!\s*=)|\.innerText\b(?!\s*=)|getSelection\(/).filter((f) => f !== 'src/ui/asked.ts')).toEqual(['src/replay/recorder.ts', 'src/replay/typing.ts']);
    expect(imports('src/replay/typing.ts')).toEqual(['../dom']);
    // Every use of the textarea's text: shown back in the masked line, measured for its length, or cleared.
    const uses = [...src('src/replay/typing.ts').matchAll(/.{9}ta\.value.{0,8}/g)].map((m) => m[0]);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/shown \? ta\.value : |ta\.value\.length|ta\.value = ''/);
    // The recorder keeps the length of a copy and never the text.
    expect(src('src/replay/recorder.ts')).toMatch(/String\(getSelection\(\)\)\.length/);
    expect(src('src/replay/recorder.ts').match(/getSelection\(/g)).toHaveLength(1);
    expect(src('src/replay/recorder.ts')).not.toMatch(/\.value\b|key(down|up|press)|\.key\b|\.data\b|clipboardData/);
  });
});

describe('guardrail 3: a guess is labelled, a missing signal is hidden', () => {
  it('prints the hop count only with "a guess" beside it', () => {
    const s02 = src('src/sections/s02.ts');
    const shown = [...s02.matchAll(/\$\{hopCount\(tcp\.hops\)\}[^`]*`[^\n\]]*/g)].map((m) => m[0]);
    expect(shown).toHaveLength(2);
    for (const line of shown) expect(line).toMatch(/a guess/);
    // Those 2 are the only places the count is printed, here or anywhere.
    expect(s02.match(/\$\{[^}]*hops[^}]*\}/g)).toHaveLength(2);
    expect(naming(/\$\{[^}]*\bhops\b[^}]*\}/)).toEqual(['src/sections/s02.ts']);
  });
  it('prints the distance from timing only as approximate', () => {
    expect(src('src/sections/s02.ts')).toMatch(/\$\{km\(dist\)\} km\. That's approximate\./);
  });
  it('never fills a gap in the readout with a default', () => {
    // A fallback after a readout field would put a made-up value on the page.
    const fallbacks = sources.flatMap(([file, text]) => [...text.matchAll(/readout\??\.[\w?.]+\s*(\|\||\?\?)\s*(['"`\d][^;,)]*)/g)].map((m) => `${file}: ${m[0]}`));
    expect(fallbacks).toEqual([]);
  });
  it('starts "permissions asked" at 0 and counts the one prompt the page can raise', () => {
    expect(html).toMatch(/<b id="permN">0<\/b> permissions asked/);
    expect(src('src/sections/s02.ts')).toMatch(/asked\(\);[\s\S]*getCurrentPosition\(/);
  });
});

describe('guardrail 4: nothing that needs a prompt is read without a button press', () => {
  it('asks for location in one place, inside a click handler', () => {
    expect(naming(/getCurrentPosition|watchPosition|navigator\.geolocation/)).toEqual(['src/sections/s02.ts']);
    const s02 = src('src/sections/s02.ts');
    const click = s02.indexOf("btn.addEventListener('click'"), end = s02.indexOf('return {', click);
    expect(click).toBeGreaterThan(-1);
    const outside = s02.slice(0, click) + s02.slice(end);
    expect(outside).not.toMatch(/geolocation/);
    expect(s02).not.toMatch(/watchPosition/);
  });
  it('keeps only the accuracy of a position, never the coordinates', () => {
    expect(naming(/\.latitude|\.longitude|coords\.(?!accuracy)/)).toEqual([]);
  });
  it('has no camera, microphone, motion, clipboard, notification or device read at all', () => {
    expect(naming(/getUserMedia|getDisplayMedia|enumerateDevices|DeviceMotionEvent|DeviceOrientationEvent|devicemotion|deviceorientation|clipboard\.read|readText\(|clipboardData|Notification\b|permissions\.query|requestPermission|navigator\.(usb|bluetooth|hid|serial)|requestDevice/)).toEqual([]);
  });
});

/** A 2D context that records every call and every property set. */
function fakeCard() {
  const calls: string[] = [], texts: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_t, k) => (k === 'measureText' ? (t: string) => ({ width: t.length * 20 }) : (...a: unknown[]) => { calls.push(`${String(k)}(${a.join(',')})`); if (k === 'fillText' || k === 'strokeText') texts.push(String(a[0])); }),
    set: (_t, k, v) => { calls.push(`${String(k)}=${v}`); return true; },
  });
  return { card: { getContext: () => ctx } as unknown as HTMLCanvasElement, calls, texts };
}
const FIXED = ['miiror', 'Trackable', 'without a', 'single cookie.', 'See yours at miiror.com'];

describe('guardrail 7: the share card', () => {
  it('draws its fixed words, the counts it was handed, and nothing else', () => {
    const { card, texts } = fakeCard();
    drawCard(card, cardStats(31, '12'));
    expect(texts.sort()).toEqual([...FIXED, '31', 'signals read about me', '0', 'cookies used', '12 s', 'to find my street'].sort());
  });
  it("refuses a location, an employer, a device ID, typed text or a setting, whatever it's handed", () => {
    const hostile: Stat[] = [
      ['Dallas', 'signals read about me'], ['32.78,-96.8', 'to find my street'], ['12', 'works at Example Corp'], ['4C72·235A·1172', 'cookies used'],
      ['12', 'device 4C72·235A·1172'], ['what user-A typed', 'cookies used'], ['1', 'prefers reduced motion'], ['12 km', 'to find my street'], ['-1', 'cookies used'],
      ['123456', 'cookies used'], [12 as unknown as string, 'cookies used'],
    ];
    expect(safeStats(hostile)).toEqual([]);
    const { card, texts } = fakeCard();
    drawCard(card, [...hostile, ['7', 'cookies used']]);
    expect(texts.sort()).toEqual([...FIXED, '7', 'cookies used'].sort());
    for (const geoSecs of ['Dallas', '12 on Elm Street', '4C72', '1e3', ' 12']) {
      const drawn = fakeCard();
      drawCard(drawn.card, cardStats(31, geoSecs));
      expect(drawn.texts).not.toContain(`${geoSecs} s`);
      expect(drawn.texts).not.toContain('to find my street');
    }
    expect(CARD_LABELS).toEqual(['signals read about me', 'cookies used', 'to find my street']);
  });
  it('draws the same art for everyone: only the stat text differs between two visitors', () => {
    const a = fakeCard(), b = fakeCard();
    drawCard(a.card, cardStats(12));
    drawCard(b.card, cardStats(47, '9'));
    const art = (calls: string[]) => calls.slice(0, calls.findIndex((c) => c.startsWith('fillText(')));
    expect(art(a.calls).length).toBeGreaterThan(9000);
    expect(art(a.calls)).toEqual(art(b.calls));
  });
  it('is built from files that can reach no signal, no readout, no recording and no setting', () => {
    const share = sources.filter(([file]) => file.startsWith('src/share/'));
    expect(share.map(([f]) => f).sort()).toEqual(['src/share/actions.ts', 'src/share/card.ts', 'src/share/guard.ts']);
    expect(imports('src/share/card.ts')).toEqual(['../particles/rng', '../particles/shapes/figure', './guard']);
    expect(imports('src/share/guard.ts')).toEqual(['./card']);
    expect(imports('src/share/actions.ts')).toEqual(['../dom', '../ui/toast']);
    for (const dep of ['src/particles/rng.ts', 'src/particles/shapes/figure.ts']) expect(imports(dep).filter((i) => !/^\.\.?\/(rng|figure)$/.test(i)), dep).toEqual([]);
    expect(naming(/\bsignals\b(?! read)|readout|recorder|employer|matchMedia|navigator\.(?!canShare|share)|\bscreen\b|location\b|document\.(?!createElement)|#secret|#devid|\$\$?\('#(?!dlBtn|shareBtn)/, share)).toEqual([]);
    expect(src('src/share/card.ts')).toMatch(/safeStats\(stats\)\.forEach/);
    expect(src('src/share/card.ts')).toMatch(/mulberry\(2026\)/);
  });
  it('is handed a count and one duration by section 09, and nothing else', () => {
    expect(src('src/sections/s09.ts')).toMatch(/drawCard\(card, cardStats\(hud\.count\(\), S\.geoSecs\)\)/);
    expect(src('src/sections/s09.ts').match(/drawCard\(/g)).toHaveLength(1);
    expect(naming(/drawCard\(|wireShare\(/).filter((f) => !f.startsWith('src/share/'))).toEqual(['src/sections/s09.ts']);
  });
});

describe('guardrail 8: accessibility settings and the employer network stay on the page', () => {
  const A11Y = /prefers-reduced-motion|prefers-contrast|prefers-reduced-transparency|prefers-reduced-data|forced-colors|inverted-colors|prefers-color-scheme/;
  it('reads one accessibility setting, in one place, to decide how to draw', () => {
    expect(naming(A11Y)).toEqual(['src/dom.ts']);
    expect(naming(/reducedMotion\(/)).toEqual(['src/particles/index.ts', 'src/replay/player.ts', 'src/sections/s01.ts', 'src/sections/s02.ts']);
    // Never as a signal: it isn't in the device ID, a section's rows or the count on the card.
    expect(naming(/reducedMotion|matchMedia/, sources.filter(([f]) => /^src\/(share|readout|ui\/hud)/.test(f) || f === 'src/signals/deviceId.ts' || f === 'src/signals/hash.ts'))).toEqual([]);
    expect(src('src/signals/index.ts').match(/matchMedia\(/g)).toHaveLength(1);
    expect(src('src/signals/color.ts')).not.toMatch(/prefers|forced|inverted|contrast/);
  });
  it('names the employer only in the 2 sections that print it', () => {
    expect(naming(/\bemployer\(/)).toEqual(['src/sections/ctx.ts', 'src/sections/s03.ts', 'src/sections/s07.ts']);
    expect(naming(/network\??\.owner/)).toEqual(['src/sections/s01.ts']);
  });
  it('logs nothing: no console call in the client', () => {
    expect(naming(/console\.\w+\(/)).toEqual([]);
  });
});
