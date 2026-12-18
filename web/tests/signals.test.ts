import { describe, expect, it } from 'vitest';
import { readBattery } from '../src/signals/battery';
import { ageGuess, runBench } from '../src/signals/bench';
import { readBrowser } from '../src/signals/browser';
import { readCanvasSig } from '../src/signals/canvas';
import { readColor } from '../src/signals/color';
import { FONT_LIST, detectFonts, hasAdobe, hasOffice, readFonts } from '../src/signals/fonts';
import { readGpc } from '../src/signals/gpc';
import { parseRenderer, readGpu } from '../src/signals/gpu';
import { readHardware } from '../src/signals/hardware';
import { hex } from '../src/signals/hash';
import { baseLanguages, readLanguages } from '../src/signals/languages';
import { readOs } from '../src/signals/os';
import { readReferrer } from '../src/signals/referrer';
import { readScreen } from '../src/signals/screen';
import { readTimeZone, tzCity } from '../src/signals/timezone';
import { readTouch } from '../src/signals/touch';
import { watchVoices } from '../src/signals/voices';

const UA = {
  chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  safariIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  firefoxWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  edgeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  linux: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
};
type Doc = Pick<Document, 'createElement'>;
const docWith = (canvas: unknown) => ({ createElement: () => canvas }) as unknown as Doc;
const throwingDoc = { createElement: () => { throw new Error('blocked'); } } as unknown as Doc;

describe('time zone', () => {
  it('reads the zone the browser resolved', () => {
    const intl = { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: 'America/Los_Angeles' }) }) } as unknown as typeof Intl;
    expect(readTimeZone(intl)).toBe('America/Los_Angeles');
  });
  it('falls back to UTC when there is none', () => {
    expect(readTimeZone({ DateTimeFormat: () => ({ resolvedOptions: () => ({}) }) } as unknown as typeof Intl)).toBe('UTC');
    expect(readTimeZone({ DateTimeFormat: () => { throw new Error('no'); } } as unknown as typeof Intl)).toBe('UTC');
  });
  it('names the city', () => {
    expect(tzCity('America/Los_Angeles')).toBe('Los Angeles');
    expect(tzCity('America/Argentina/Buenos_Aires')).toBe('Buenos Aires');
    expect(tzCity('UTC')).toBe('UTC');
  });
});

describe('languages', () => {
  it('keeps the order and at most 4', () => expect(readLanguages({ languages: ['en-US', 'en', 'fr-CA', 'fr', 'de'] })).toEqual(['en-US', 'en', 'fr-CA', 'fr']));
  it('falls back to the single language', () => expect(readLanguages({ languages: [], language: 'pt-BR' })).toEqual(['pt-BR']));
  it('is empty when the browser gives nothing', () => expect(readLanguages({})).toEqual([]));
  it('collapses regions', () => expect(baseLanguages(['en-US', 'en', 'fr-CA'])).toEqual(['en', 'fr']));
});

describe('system', () => {
  it('prefers the platform hint', () => expect(readOs(UA.chromeMac, { platform: 'Chrome OS' })).toBe('Chrome OS'));
  it('reads the user agent otherwise', () => {
    expect(readOs(UA.safariIphone)).toBe('iOS');
    expect(readOs(UA.chromeMac)).toBe('macOS');
    expect(readOs(UA.firefoxWin)).toBe('Windows');
    expect(readOs(UA.chromeAndroid)).toBe('Android');
    expect(readOs(UA.linux)).toBe('Linux');
  });
});

describe('browser', () => {
  it('prefers the brand hint and skips the decoys', () => {
    const brands = [{ brand: 'Not?A_Brand', version: '99' }, { brand: 'Chromium', version: '131' }, { brand: 'Google Chrome', version: '131' }];
    expect(readBrowser(UA.chromeMac, { brands })).toBe('Chrome 131');
  });
  it('reads the user agent otherwise', () => {
    expect(readBrowser(UA.chromeMac)).toBe('Chrome 131');
    expect(readBrowser(UA.safariIphone)).toBe('Safari 18');
    expect(readBrowser(UA.firefoxWin)).toBe('Firefox 133');
  });
  it("doesn't guess", () => expect(readBrowser('curl/8.0')).toBe('your browser'));
});

describe('screen and colour', () => {
  it('formats size and density', () => {
    expect(readScreen({ width: 1440, height: 900 }, 2)).toBe('1440 × 900 at 2×');
    expect(readScreen({ width: 390, height: 844 }, 2.625)).toBe('390 × 844 at 2.63×');
  });
  it('reads HDR and wide gamut from media queries', () => {
    const match = (q: string) => ({ matches: q.includes('p3') });
    expect(readColor(match)).toEqual({ hdr: false, p3: true });
  });
});

describe('hardware', () => {
  it('reads cores and memory class', () => expect(readHardware({ hardwareConcurrency: 8, deviceMemory: 8 })).toEqual({ cores: 8, mem: 8 }));
  it('is null where the browser hides them', () => expect(readHardware({})).toEqual({ cores: null, mem: null }));
  it('reads touch', () => {
    expect(readTouch({ maxTouchPoints: 5 })).toBe(true);
    expect(readTouch({ maxTouchPoints: 0 })).toBe(false);
    expect(readTouch({})).toBe(false);
  });
});

describe('graphics chip', () => {
  it('pulls the chip out of the ANGLE string', () => {
    expect(parseRenderer('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)')).toBe('Apple M2');
    expect(parseRenderer('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe('NVIDIA GeForce RTX 3060');
    expect(parseRenderer('Apple GPU')).toBe('Apple GPU');
  });
  it('reads the unmasked renderer when the extension is there', () => {
    const gl = { RENDERER: 1, getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 2 }), getParameter: (p: number) => (p === 2 ? 'ANGLE (Intel, Intel(R) UHD Graphics 630, OpenGL 4.1)' : 'WebKit WebGL') };
    expect(readGpu(docWith({ getContext: () => gl }))).toBe('Intel');
  });
  it('falls back to the masked name', () => {
    const gl = { RENDERER: 1, getExtension: () => null, getParameter: () => 'Mozilla' };
    expect(readGpu(docWith({ getContext: () => gl }))).toBe('Mozilla');
  });
  it('is null with no WebGL', () => {
    expect(readGpu(docWith({ getContext: () => null }))).toBeNull();
    expect(readGpu(throwingDoc)).toBeNull();
  });
});

describe('fonts', () => {
  const widths = (installed: string[]) => (family: string) => {
    const hit = installed.find((f) => family.startsWith(`"${f}"`));
    return hit ? 500 + hit.length : family.endsWith('monospace') ? 400 : 300;
  };
  it('checks 30 fonts', () => expect(FONT_LIST).toHaveLength(30));
  it('finds the ones that change the width', () => expect(detectFonts(widths(['Menlo', 'Calibri']))).toEqual(['Menlo', 'Calibri']));
  it('finds none when every font falls back', () => expect(detectFonts(widths([]))).toEqual([]));
  it('measures through a canvas', () => {
    let font = '';
    const ctx = { set font(f: string) { font = f; }, measureText: () => ({ width: widths(['Georgia'])(font.replace('72px ', '')) }) };
    expect(readFonts(docWith({ getContext: () => ctx }))).toEqual(['Georgia']);
  });
  it('is empty when the canvas is blocked', () => {
    expect(readFonts(docWith({ getContext: () => null }))).toEqual([]);
    expect(readFonts(throwingDoc)).toEqual([]);
  });
  it('spots the apps that ship fonts', () => {
    expect(hasOffice(['Menlo', 'Aptos'])).toBe(true);
    expect(hasOffice(['Menlo'])).toBe(false);
    expect(hasAdobe(['Myriad Pro'])).toBe(true);
    expect(hasAdobe(['Georgia'])).toBe(false);
  });
});

describe('drawing signature', () => {
  const canvas = (url: string) => {
    const noop = () => {};
    return { getContext: () => ({ fillRect: noop, fillText: noop, beginPath: noop, arc: noop, stroke: noop }), toDataURL: () => url };
  };
  it('hashes the pixels', () => expect(readCanvasSig(docWith(canvas('data:image/png;base64,AAAA')))).toBe(hex('data:image/png;base64,AAAA', 8, 7)));
  it('differs when the pixels differ', () => expect(readCanvasSig(docWith(canvas('a')))).not.toBe(readCanvasSig(docWith(canvas('b')))));
  it('is null when blocked', () => {
    expect(readCanvasSig(docWith({ getContext: () => null }))).toBeNull();
    expect(readCanvasSig(throwingDoc)).toBeNull();
  });
});

describe('privacy control', () => {
  it('reads on and off', () => {
    expect(readGpc({ globalPrivacyControl: true })).toBe(true);
    expect(readGpc({ globalPrivacyControl: false })).toBe(false);
  });
  it('is undefined where the browser has no such setting', () => expect(readGpc({})).toBeUndefined());
});

describe('referrer', () => {
  it('keeps the host and drops the path', () => expect(readReferrer('https://news.example.com/story?id=7')).toBe('news.example.com'));
  it('is null for a typed link', () => expect(readReferrer('')).toBeNull());
  it('is null when the page linked to itself', () => expect(readReferrer('https://miiror.com/', 'miiror.com')).toBeNull());
  it('is null for junk', () => expect(readReferrer('not a url')).toBeNull());
});

describe('voices', () => {
  it('reports now and again when the list loads', () => {
    let voices: unknown[] = [], fire = () => {};
    const seen: number[] = [];
    watchVoices({ getVoices: () => voices, addEventListener: (_t, cb) => { fire = cb; } }, (n) => seen.push(n));
    voices = [1, 2, 3]; fire();
    expect(seen).toEqual([0, 3]);
  });
  it('does nothing with no speech engine', () => {
    const seen: number[] = [];
    watchVoices(undefined, (n) => seen.push(n));
    expect(seen).toEqual([]);
  });
});

describe('battery', () => {
  it('reads level and charging', async () => {
    expect(await readBattery({ getBattery: async () => ({ level: .42, charging: true }) })).toEqual({ level: .42, charging: true });
  });
  it('is null where the browser took it away or refuses', async () => {
    expect(await readBattery({})).toBeNull();
    expect(await readBattery({ getBattery: () => Promise.reject(new Error('denied')) })).toBeNull();
  });
});

describe('speed test', () => {
  it('reports the elapsed time', () => {
    const ticks = [100, 112.5];
    expect(runBench(() => ticks.shift()!)).toBe(12.5);
  });
  it('turns it into an age between 1 and 9 years', () => {
    expect(ageGuess(2)).toBe(1);
    expect(ageGuess(15)).toBe(3);
    expect(ageGuess(400)).toBe(9);
  });
});
