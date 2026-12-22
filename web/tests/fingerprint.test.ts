import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { readA11y } from '../src/fingerprint/a11y';
import { ANCHOR, guessAge, scoreFromMs, yearFromScore } from '../src/fingerprint/age';
import { confidentApps, MARKER_FONTS } from '../src/fingerprint/apps';
import { audioAltered, readAudioSig, type OfflineCtor } from '../src/fingerprint/audio';
import { components, hashId, type IdParts } from '../src/fingerprint/id';
import { detectIncognito, gb } from '../src/fingerprint/incognito';
import { EMPTY, type Fingerprint } from '../src/fingerprint/index';
import { readKeyboard } from '../src/fingerprint/keyboard';
import { MACHINES } from '../src/fingerprint/machines';
import { canvasAltered, compare } from '../src/fingerprint/noise';
import { checkLine, countedRows, noiseLine, printRows, rarityLines, sameRows } from '../src/fingerprint/print';
import { BITS, DATASET, estimateRarity } from '../src/fingerprint/rarity';
import { reveals } from '../src/fingerprint/reveals';
import { readVoiceList } from '../src/fingerprint/voices';
import { within } from '../src/fingerprint/within';
import type { Readout } from '../src/readout/types.gen';
import type { Signals } from '../src/signals';
import { FONT_LIST } from '../src/signals/fonts';

const parts: IdParts = {
  ja4: 't13d1516h2_8daaf6152771_02713d6af862', tcpOs: 'macOS', gpu: 'Apple M2', fonts: ['Menlo', 'Georgia'], fontsTried: 47,
  canvas: '1A2B3C4D', canvasNoisy: false, audio: '5E6F7A8B', audioNoisy: false, voices: ['Alex en-US', 'Amelie fr-CA'], cores: 8, mem: 8,
};
const id = (p: Partial<IdParts> = {}) => hashId(components({ ...parts, ...p }));

const signals: Signals = {
  tz: 'America/Chicago', city: 'Chicago', langs: ['en-US', 'en', 'fr-CA'], os: 'macOS', browser: 'Chrome 131', screen: '1440 × 900 at 2×',
  hdr: true, p3: true, cores: 8, mem: 8, gpu: 'Apple M2', fonts: ['Menlo'], canvas: '1A2B3C4D', touch: false, gpc: false, ref: null,
  benchMs: 22, age: 4, id: '4C72·235A·1172', seed: 1, voices: 0, battery: { level: .5, charging: false }, at: {},
};
const company: Readout = { v: 1, ms: 1, network: { owner: 'Example Corp', kind: 'company' } };
const fp = (over: Partial<Fingerprint> = {}): Fingerprint => ({ ...EMPTY, ...over });
const keys = (S: Signals, readout: Readout | null, f: Fingerprint, dns?: string) => reveals(S, readout, f, dns).map((s) => s[0]);

describe('the device ID', () => {
  it('shows every component it hashes, in the table', () => {
    expect(components(parts).map((c) => c.key)).toEqual([
      'handshake signature', 'system, from your packets', 'graphics chip', 'fonts found', 'drawing signature', 'audio signature', 'voices installed', 'processor and memory',
    ]);
    expect(components(parts).map((c) => c.shown)).toEqual([parts.ja4, 'macOS', 'Apple M2', '2 of 47', '1A2B3C4D', '5E6F7A8B', '2', '8 cores, 8 GB class']);
  });
  it('is the same every time for the same inputs', () => {
    expect(id()).toBe(id());
    expect(id()).toMatch(/^[0-9A-F]{4}·[0-9A-F]{4}·[0-9A-F]{4}$/);
  });
  it('changes when any one of the 9 signals changes', () => {
    const ids = new Set([
      id(), id({ ja4: 't13d1715h2_5b57614c22b0_3d5424432f57' }), id({ tcpOs: 'Windows' }), id({ gpu: 'Apple M3' }), id({ fonts: ['Menlo'] }),
      id({ canvas: 'FFFFFFFF' }), id({ audio: 'FFFFFFFF' }), id({ voices: ['Alex en-US'] }), id({ cores: 10 }), id({ mem: 16 }),
    ]);
    expect(ids.size).toBe(10);
  });
  it('hides the rows the edge fills when there is no edge, and still builds', () => {
    const rows = components({ ...parts, ja4: null, tcpOs: null });
    expect(rows.map((c) => c.key)).not.toContain('handshake signature');
    expect(rows.map((c) => c.key)).not.toContain('system, from your packets');
    expect(hashId(rows)).toMatch(/^[0-9A-F]{4}·/);
  });
  it('leaves a noisy signature out, so the ID holds still while the noise moves', () => {
    expect(id({ canvasNoisy: true, canvas: 'AAAAAAAA' })).toBe(id({ canvasNoisy: true, canvas: 'BBBBBBBB' }));
    expect(id({ audioNoisy: true, audio: 'AAAAAAAA' })).toBe(id({ audioNoisy: true, audio: null }));
    expect(id({ canvasNoisy: true })).not.toBe(id());
    const row = components({ ...parts, canvasNoisy: true }).find((c) => c.key === 'drawing signature');
    expect(row).toEqual({ key: 'drawing signature', shown: 'noise added by your browser, left out', hashed: null });
  });
  it('says masked or blocked when a signal is missing', () => {
    const rows = components({ ...parts, gpu: null, canvas: null, audio: null, voices: [], cores: null });
    expect(rows.map((c) => [c.key, c.shown])).toEqual([
      ['handshake signature', parts.ja4], ['system, from your packets', 'macOS'], ['graphics chip', 'not reported by your browser'],
      ['fonts found', '2 of 47'], ['drawing signature', 'blocked'], ['audio signature', 'blocked'],
    ]);
  });
});

describe('the rows that show the ID coming back', () => {
  it('claim a private window only where that was tested', () => {
    expect(sameRows({ chromium: true })).toEqual(['Normal window', 'Private window', 'After clearing cookies']);
    expect(sameRows({ chromium: false })).toEqual(['Normal window', 'After clearing cookies']);
    expect(checkLine({ chromium: true })).toContain('private window');
    expect(checkLine({ chromium: false })).toBe('Check us. Clear your cookies, reload and compare the ID.');
  });
});

describe('noise', () => {
  it('is detected when 2 reads differ', () => {
    expect(compare('AAAA', 'AAAA')).toEqual({ value: 'AAAA', noisy: false });
    expect(compare('AAAA', 'BBBB')).toEqual({ value: null, noisy: 'differs' });
  });
  it('is detected when plain squares come back changed, even if 2 reads agree', () => {
    expect(compare('AAAA', 'AAAA', true)).toEqual({ value: null, noisy: 'altered' });
  });
  it('is not claimed for a signal that is just blocked', () => {
    expect(compare(null, null)).toEqual({ value: null, noisy: false });
    expect(compare(null, null, true)).toEqual({ value: null, noisy: false });
  });

  /** A canvas that paints solid squares, and optionally flips the low bit of some pixels the way a farbling browser does. */
  const canvasDoc = (farble: boolean) => ({
    createElement: () => {
      const c = { width: 0, height: 0, getContext: () => ctx };
      const fills: [number, string][] = [];
      const ctx = {
        fillStyle: '',
        fillRect(x: number) { fills.push([x, this.fillStyle]); },
        getImageData(_x: number, _y: number, w: number, h: number) {
          const data = new Uint8ClampedArray(w * h * 4);
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const hexc = fills[Math.floor(x / 8)][1], o = (y * w + x) * 4;
            [1, 3, 5].forEach((at, ch) => { data[o + ch] = parseInt(hexc.slice(at, at + 2), 16); });
            data[o + 3] = 255;
            if (farble && (x + y) % 7 === 0) data[o] ^= 1;
          }
          return { data };
        },
      };
      return c;
    },
  }) as unknown as Document;

  it('reads 4 plain squares back to tell an honest canvas from a noisy one', () => {
    expect(canvasAltered(canvasDoc(false))).toBe(false);
    expect(canvasAltered(canvasDoc(true))).toBe(true);
    expect(canvasAltered({ createElement: () => { throw new Error('blocked'); } } as unknown as Document)).toBe(false);
  });
  it('tells the visitor, and says which check caught it', () => {
    expect(noiseLine(fp())).toBeNull();
    expect(noiseLine(fp({ audio: { value: null, noisy: 'differs' } }))).toBe("Your browser adds noise to its audio signature. We read it 2 times and got 2 answers. That's your browser protecting you, so we left it out of the ID.");
    expect(noiseLine(fp({ canvas: { value: null, noisy: 'altered' } }))).toContain('We drew 4 plain squares and they came back with the wrong colours.');
    expect(noiseLine(fp({ audio: { value: null, noisy: 'altered' } }))).toBe("Your browser adds noise to its audio signature. We rendered a flat signal and it came back changed. That's your browser protecting you, so we left it out of the ID.");
    expect(noiseLine(fp({ canvas: { value: null, noisy: 'differs' }, audio: { value: null, noisy: 'differs' } }))).toContain('its drawing and audio signatures. We read each 2 times and got 2 answers. ');
    // 2 signatures caught by 2 different checks: each check is named, and neither is credited with the other's catch.
    expect(noiseLine(fp({ canvas: { value: null, noisy: 'altered' }, audio: { value: null, noisy: 'differs' } })))
      .toContain('its drawing and audio signatures. We drew 4 plain squares and they came back with the wrong colours. We read the audio 2 times and got 2 answers. That');
  });
});

describe('the audio signature', () => {
  const ctor = (jitter: () => number): OfflineCtor => class {
    destination = {};
    createOscillator() { return { type: '', frequency: { value: 0 }, connect() {}, start() {} }; }
    createDynamicsCompressor() { return { threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect() {} }; }
    async startRendering() { const d = Float32Array.from({ length: 5000 }, (_, i) => Math.sin(i) * .1 + jitter()); return { getChannelData: () => d }; }
  } as unknown as OfflineCtor;

  it('hashes the rendered samples, the same way each time', async () => {
    const a = await readAudioSig(ctor(() => 0));
    expect(a).toMatch(/^[0-9A-F]{8}$/);
    expect(await readAudioSig(ctor(() => 0))).toBe(a);
  });
  it('differs between 2 reads when the browser adds noise', async () => {
    let n = 0;
    const noisy = ctor(() => (n++ % 13) * 1e-7 * (n > 5000 ? 2 : 1));
    expect(compare(await readAudioSig(noisy), await readAudioSig(noisy)).noisy).toBe('differs');
  });
  /** An audio stack that renders a flat signal, and optionally scales it the same way on every read, as a farbling browser does. */
  const flat = (scale: number, hasSource = true): OfflineCtor => class {
    destination = {};
    createConstantSource = hasSource ? () => ({ offset: { value: 0 }, connect() {}, start() {} }) : undefined;
    async startRendering() { const d = new Float32Array(256).fill(scale); return { getChannelData: () => d }; }
  } as unknown as OfflineCtor;

  it('catches noise that is the same on every read, by rendering a flat signal', async () => {
    expect(await audioAltered(flat(1))).toBe(false);
    expect(await audioAltered(flat(.9993))).toBe(true);
    // 2 reads agree, so only the flat signal gives it away.
    expect(compare('AAAA', 'AAAA', await audioAltered(flat(.9993)))).toEqual({ value: null, noisy: 'altered' });
  });
  it('claims no noise when the flat-signal check cannot run', async () => {
    expect(await audioAltered(undefined)).toBe(false);
    expect(await audioAltered(flat(.5, false))).toBe(false);
    expect(await audioAltered(class { constructor() { throw new Error('blocked'); } } as unknown as OfflineCtor)).toBe(false);
  });
  it('is null when the browser has no offline audio, or blocks it', async () => {
    expect(await readAudioSig(undefined)).toBeNull();
    expect(await readAudioSig(class { constructor() { throw new Error('blocked'); } } as unknown as OfflineCtor)).toBeNull();
  });
});

describe('a read that breaks or hangs', () => {
  it('is given up on, so the page still gets built', async () => {
    vi.useFakeTimers();
    const hung = within(new Promise<string>(() => {}), 1500, 'missing');
    vi.advanceTimersByTime(1500);
    expect(await hung).toBe('missing');
    vi.useRealTimers();
    expect(await within(Promise.reject(new Error('blocked')), 1500, 'missing')).toBe('missing');
    expect(await within(Promise.resolve('read'), 1500, 'missing')).toBe('read');
  });
});

describe('voices', () => {
  const voice = (name: string, lang: string) => ({ name, lang });
  it('lists them by name, sorted, when the browser answers at once', async () => {
    expect(await readVoiceList({ getVoices: () => [voice('Samantha', 'en-US'), voice('Alex', 'en-US')] })).toEqual(['Alex en-US', 'Samantha en-US']);
    expect(await readVoiceList(undefined)).toEqual([]);
  });
  it('waits for a late answer, but not forever', async () => {
    vi.useFakeTimers();
    let list: { name: string; lang: string }[] = [], fire = () => {};
    const synth = { getVoices: () => list, addEventListener: (_: 'voiceschanged', cb: () => void) => { fire = cb; } };
    const late = readVoiceList(synth, 400);
    list = [voice('Alex', 'en-US')]; fire();
    expect(await late).toEqual(['Alex en-US']);
    list = [];
    const never = readVoiceList(synth, 400);
    vi.advanceTimersByTime(400);
    expect(await never).toEqual([]);
    vi.useRealTimers();
  });
});

describe('the 6 reveals', () => {
  it('name the employer only when the network is a company or a university', () => {
    expect(keys(signals, company, fp())[0]).toBe('network owner');
    expect(keys(signals, { v: 1, ms: 1, network: { owner: 'Example University', kind: 'university' } }, fp())[0]).toBe('network owner');
    for (const kind of ['isp', 'hosting', 'mobile', 'unknown'] as const) {
      expect(keys(signals, { v: 1, ms: 1, network: { owner: 'Example Fibre', kind } }, fp())).not.toContain('network owner');
    }
    expect(keys(signals, { v: 1, ms: 1, network: { owner: 'Example Fibre' } }, fp())).not.toContain('network owner');
  });
  it('say "private window" only on a confident detection, else the fallback line', () => {
    const fallback = reveals(signals, null, fp()).find((s) => s[0] === 'incognito');
    expect(fallback?.[1]).toBe("Incognito wouldn't have hidden any of this.");
    const hit = reveals(signals, null, fp({ incognito: { quota: 1.5 * 2 ** 30 } }));
    expect(hit.map((s) => s[0])).not.toContain('incognito');
    expect(hit.find((s) => s[0] === 'private window')?.[1]).toBe("You're in a private window. It didn't hide any of this.");
    expect(hit.find((s) => s[0] === 'private window')?.[2]).toContain('Yours is 1.5 GB.');
    // A small disk gives a low number in a normal window too, so the line is labelled as a guess.
    expect(hit.find((s) => s[0] === 'private window')?.[3]).toBe('A GUESS');
  });
  it('name apps only on a confident font match', () => {
    expect(keys(signals, null, fp())).not.toContain('installed apps');
    expect(reveals(signals, null, fp({ apps: ['Office', 'Adobe apps'] })).find((s) => s[0] === 'installed apps')?.[1]).toBe('You have Office and Adobe apps installed.');
  });
  it('show the battery only in Chromium', () => {
    expect(keys(signals, null, fp({ chromium: true }))).toContain('battery');
    expect(keys(signals, null, fp({ chromium: false }))).not.toContain('battery');
    expect(keys({ ...signals, battery: null }, null, fp({ chromium: true }))).not.toContain('battery');
  });
  it('always show the age, and always tag it "A GUESS"', () => {
    for (const f of [fp(), fp({ age: { years: 4, from: 'chip', year: 2022 } }), fp({ age: { years: 7, from: 'speed', year: 2019 } })]) {
      const age = reveals(signals, company, f).find((s) => s[0] === 'speed test');
      expect(age?.[3]).toBe('A GUESS');
      expect(age?.[1]).toMatch(/^This laptop is about \d+ years? old\.$/);
    }
    expect(reveals(signals, null, fp({ age: { years: 4, from: 'chip', year: 2022 } })).find((s) => s[0] === 'speed test')?.[2]).toContain('first shipped in 2022');
    expect(reveals(signals, null, fp({ age: { years: 1, from: 'speed', year: 2026 } })).find((s) => s[0] === 'speed test')?.[1]).toBe('This laptop is about 1 year old.');
  });
  it('use no backup when all 6 qualify', () => {
    const all = fp({ chromium: true, apps: ['Office'], incognito: { quota: 2 ** 30 }, keyboard: 'QWERTY', adBlock: true });
    expect(keys(signals, company, all, 'Example DNS')).toEqual(['network owner', 'DNS provider', 'private window', 'installed apps', 'battery', 'speed test']);
  });
  it('fill the row from the backup pool, in order, when fewer than 6 qualify', () => {
    const pool = fp({ keyboard: 'AZERTY', adBlock: true });
    expect(keys(signals, null, pool)).toEqual(['incognito', 'speed test', 'languages', 'keyboard', 'screen', 'ad blocker']);
    expect(keys(signals, company, pool, 'Example DNS')).toEqual(['network owner', 'DNS provider', 'incognito', 'speed test', 'languages', 'keyboard']);
    expect(keys(signals, null, fp())).toEqual(['incognito', 'speed test', 'languages', 'screen', 'privacy control']);
    expect(keys({ ...signals, gpc: undefined, langs: [] }, null, fp())).toEqual(['incognito', 'speed test', 'screen']);
  });
  it('word the backups from what was read', () => {
    const says = Object.fromEntries(reveals(signals, null, fp({ keyboard: 'AZERTY', adBlock: true })).map((s) => [s[0], s]));
    expect(says.languages[1]).toBe('You read en, then fr.');
    expect(says.keyboard[1]).toBe('You type on an AZERTY keyboard.');
    expect(says.keyboard[3]).toBe('CHROME ONLY');
    expect(says.screen[1]).toBe('Your screen is 1440 × 900 at 2×, with HDR.');
    expect(says['ad blocker'][1]).toBe('You block ads.');
    expect(reveals({ ...signals, hdr: false }, null, fp()).find((s) => s[0] === 'screen')?.[1]).toBe('Your screen is 1440 × 900 at 2×.');
  });
});

describe('installed apps', () => {
  it('are not read off fonts that Windows ships anyway', () => {
    for (const f of ['Calibri', 'Cambria', 'Candara', 'Consolas', 'Segoe UI']) expect(MARKER_FONTS).not.toContain(f);
    expect(confidentApps(['Calibri', 'Cambria', 'Candara', 'Aptos'])).toEqual([]);
  });
  it('need several of an app\'s own fonts, not 1', () => {
    expect(confidentApps(['Century Gothic'])).toEqual([]);
    expect(confidentApps(['Century Gothic', 'Book Antiqua'])).toEqual([]);
    expect(confidentApps(['Century Gothic', 'Book Antiqua', 'MS Outlook'])).toEqual(['Office']);
    expect(confidentApps(['Myriad Pro'])).toEqual([]);
    expect(confidentApps(['Myriad Pro', 'Minion Pro', 'Tw Cen MT', 'Gill Sans MT', 'Agency FB'])).toEqual(['Office', 'Adobe apps']);
  });
  it('probe no font twice', () => {
    expect(new Set([...FONT_LIST, ...MARKER_FONTS]).size).toBe(FONT_LIST.length + MARKER_FONTS.length);
    expect(MARKER_FONTS).toContain('Century Gothic');
  });
});

describe('incognito', () => {
  const GB = 2 ** 30, env = (quota: number | undefined, over = {}) => ({ chromium: true, heapLimit: 4 * GB, estimate: async () => ({ quota }), ...over });
  it('is called only when Chromium reports an allowance smaller than a normal window could have', async () => {
    expect(await detectIncognito(env(1.2 * GB))).toEqual({ quota: 1.2 * GB });
    expect(await detectIncognito(env(120 * GB))).toBeNull();
    expect(await detectIncognito(env(4 * GB))).toBeNull();
  });
  it('is never called without a clear answer', async () => {
    expect(await detectIncognito(env(1.2 * GB, { chromium: false }))).toBeNull();
    expect(await detectIncognito(env(1.2 * GB, { heapLimit: undefined }))).toBeNull();
    expect(await detectIncognito(env(undefined))).toBeNull();
    expect(await detectIncognito(env(0))).toBeNull();
    expect(await detectIncognito({ chromium: true, heapLimit: 4 * GB })).toBeNull();
    expect(await detectIncognito(env(1, { estimate: async () => { throw new Error('blocked'); } }))).toBeNull();
  });
  it('prints the allowance', () => {
    expect(gb(1.5 * GB)).toBe('1.5 GB');
    expect(gb(120 * 2 ** 20)).toBe('120 MB');
  });
});

describe('keyboard layout', () => {
  const kb = (row: string) => ({ getLayoutMap: async () => new Map(['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY'].map((c, i) => [c, row[i]])) });
  it('is named from the top row of letters', async () => {
    expect(await readKeyboard(kb('qwerty'))).toBe('QWERTY');
    expect(await readKeyboard(kb('azerty'))).toBe('AZERTY');
    expect(await readKeyboard(kb('qwertz'))).toBe('QWERTZ');
    expect(await readKeyboard(kb("',.pyf"))).toBe('Dvorak');
  });
  it('is hidden when the browser will not say, or the layout is not one we know', async () => {
    expect(await readKeyboard(undefined)).toBeNull();
    expect(await readKeyboard({})).toBeNull();
    expect(await readKeyboard(kb('йцукен'))).toBeNull();
    expect(await readKeyboard({ getLayoutMap: async () => { throw new Error('blocked'); } })).toBeNull();
  });
});

describe('the laptop-age guess', () => {
  it('is calibrated against at least 12 known machines', () => {
    expect(MACHINES.length).toBeGreaterThanOrEqual(12);
    expect(new Set(MACHINES.map((m) => m.name)).size).toBe(MACHINES.length);
    for (const m of MACHINES) { expect(m.year).toBeGreaterThanOrEqual(2010); expect(m.score).toBeGreaterThan(0); }
  });
  it('puts every machine in the table within 3 years of its real age', () => {
    const off = MACHINES.map((m) => Math.abs(yearFromScore(m.score) - m.year));
    expect(Math.max(...off)).toBeLessThan(3);
    expect(off.reduce((s, x) => s + x, 0) / off.length).toBeLessThan(1.2);
  });
  it('reads a slower speed test as an older machine', () => {
    const ages = [10, 20, 30, 45, 70].map((ms) => guessAge(null, ms, 2026)!.years);
    expect([...ages].sort((a, b) => a - b)).toEqual(ages);
    expect(ages[0]).toBeLessThan(ages[4]);
    expect(scoreFromMs(ANCHOR.ms)).toBeCloseTo(ANCHOR.score);
  });
  it('stays between 1 and 10 years', () => {
    expect(guessAge(null, .5, 2026)).toMatchObject({ years: 1, from: 'speed' });
    expect(guessAge(null, 5000, 2026)).toMatchObject({ years: 10, from: 'speed' });
    expect(guessAge(null, 0, 2026)).toBeNull();
  });
  it('trusts a chip that names itself over the speed test', () => {
    expect(guessAge('Apple M2', 300, 2026)).toEqual({ years: 4, from: 'chip', year: 2022 });
    expect(guessAge('Apple M2 Pro', 300, 2026)?.year).toBe(2022);
    expect(guessAge('Intel(R) UHD Graphics 620', 5, 2026)).toEqual({ years: 8, from: 'chip', year: 2018 });
    expect(guessAge('Apple GPU', 22, 2026)?.from).toBe('speed');
    expect(guessAge('Apple M1', 22, 2020)?.years).toBe(1);
  });
});

describe('rarity', () => {
  it('reads from a named public dataset', () => {
    expect(DATASET).toEqual({ name: 'AmIUnique', year: 2016, browsers: 118934 });
    expect(Object.values(BITS).every((b) => b.bits > 0 && b.attribute)).toBe(true);
  });
  it('adds the bits of the signals that were read', () => {
    expect(estimateRarity(['gpu'])).toEqual({ oneIn: 11, capped: false, used: ['graphics chip'] });
    expect(estimateRarity(['os', 'gpu', 'fonts'])).toEqual({ oneIn: 17000, capped: false, used: ['operating system', 'graphics chip', 'fonts'] });
    expect(estimateRarity([])).toBeNull();
  });
  it('never claims anything rarer than the dataset can show', () => {
    expect(estimateRarity(['os', 'gpu', 'fonts', 'canvas'])).toMatchObject({ oneIn: 118934, capped: true });
  });
  it('is worded as an estimate and names its source', () => {
    const open = rarityLines({ rarity: estimateRarity(['gpu', 'fonts']) })!;
    expect(open.head).toBe('About 1 in 3,500 browsers look like yours.');
    expect(open.fine).toBe("An estimate, not a count. We read your graphics chip and fonts, but we can't look your values up. This is how far those signals narrowed a typical browser among the 118,934 in AmIUnique's 2016 public study, added up. Those signals overlap, so it runs high.");
    expect(rarityLines({ rarity: estimateRarity(['gpu']) })!.fine).toBe("An estimate, not a count. We read your graphics chip, but we can't look your values up. This is how far that signal narrowed a typical browser among the 118,934 in AmIUnique's 2016 public study.");
    const capped = rarityLines({ rarity: estimateRarity(['os', 'gpu', 'fonts', 'canvas']) })!;
    expect(capped.head).toBe('About 1 in 118,934 browsers look like yours, or fewer.');
    expect(capped.fine).toContain("that study can't show anything rarer");
    expect(rarityLines({ rarity: null })).toBeNull();
  });
});

describe('accessibility settings (guardrail 8)', () => {
  const root = fileURLToPath(new URL('../src', import.meta.url));
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(`${dir}/${d.name}`) : [`${dir}/${d.name}`]));
  const src = (file: string) => readFileSync(`${root}/${file}`, 'utf8');
  const files = walk(root).map((f) => f.slice(root.length + 1));

  it('are read from media queries and the default text size', () => {
    const match = (on: string[]) => (q: string) => ({ matches: on.some((o) => q.includes(o)) });
    expect(readA11y(match([]), 16)).toEqual([]);
    expect(readA11y(match(['reduced-motion', 'forced-colors']), 20)).toEqual(['reduced motion', 'forced colours', 'larger text']);
    expect(readA11y(match([]), 13)).toEqual(['smaller text']);
    expect(readA11y(() => { throw new Error('blocked'); }, null)).toEqual([]);
  });
  it('show in the section 04 table, marked as outside the ID', () => {
    expect(printRows(fp()).map((r) => r[0])).not.toContain('accessibility settings');
    const row = printRows(fp({ a11y: ['reduced motion', 'larger text'] })).at(-1);
    expect(row).toEqual(['accessibility settings', 'reduced motion, larger text. Not in your ID. Shown here and sent nowhere.']);
  });
  it('add nothing to the signal count, which is printed on the share card', () => {
    const rows = printRows(fp({ components: components(parts), a11y: ['reduced motion'] }));
    expect(rows.map((r) => r[0])).toContain('accessibility settings');
    expect(countedRows(rows)).toEqual(countedRows(printRows(fp({ components: components(parts) }))));
    expect(countedRows(rows)).toContain('fonts');
  });
  it('are not an input to the device ID or the rarity estimate', () => {
    expect(Object.keys(parts).join(' ')).not.toMatch(/a11y|access|motion|contrast/i);
    for (const file of ['fingerprint/id.ts', 'fingerprint/rarity.ts', 'fingerprint/reveals.ts']) expect(src(file)).not.toMatch(/a11y|prefers-|forced-colors/);
    expect(src('signals/index.ts')).not.toMatch(/a11y|accessib/i);
  });
  it('are read in one file, and only section 04 and the fingerprint folder can reach them', () => {
    const readers = files.filter((f) => /prefers-contrast|forced-colors|prefers-reduced-transparency|inverted-colors/.test(src(f)));
    expect(readers).toEqual(['fingerprint/a11y.ts']);
    const reach = files.filter((f) => !f.startsWith('fingerprint/') && /from '\.\.?\/(?:\.\.\/)?fingerprint(?:\/[\w.]+)?'/.test(src(f)));
    expect(reach.sort()).toEqual(['main.ts', 'sections/s03.ts', 'sections/s04.ts']);
    expect(files.filter((f) => /^(share|readout|replay|ui)\//.test(f) && /fingerprint\//.test(src(f)))).toEqual([]);
  });
  it('never reach a request, a URL, storage or the share card from the fingerprint folder', () => {
    const OUT = /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|location\b|history\.|URLSearchParams|console\.|localStorage|sessionStorage|indexedDB|document\.cookie|share\//;
    expect(files.filter((f) => f.startsWith('fingerprint/') && OUT.test(src(f)))).toEqual([]);
  });
});
