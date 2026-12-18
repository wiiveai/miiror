import { ageGuess, runBench } from './bench';
import type { Battery } from './battery';
import { readBrowser } from './browser';
import { readCanvasSig } from './canvas';
import { readColor } from './color';
import { deviceId, deviceSeed } from './deviceId';
import { readFonts } from './fonts';
import { readGpc } from './gpc';
import { readGpu } from './gpu';
import { readHardware } from './hardware';
import { readLanguages } from './languages';
import { readOs, type UaData } from './os';
import { readReferrer } from './referrer';
import { readScreen } from './screen';
import { readTimeZone, tzCity } from './timezone';
import { readTouch } from './touch';

export interface Signals {
  tz: string;
  city: string;
  langs: string[];
  os: string;
  browser: string;
  screen: string;
  hdr: boolean;
  p3: boolean;
  cores: number | null;
  mem: number | null;
  gpu: string | null;
  fonts: string[];
  canvas: string | null;
  touch: boolean;
  gpc: boolean | undefined;
  ref: string | null;
  benchMs: number;
  age: number;
  id: string;
  seed: number;
  /** Filled in later, when the browser answers. */
  voices: number;
  battery: Battery | null;
  /** Seconds from page load to a granted location prompt. Set only after the visitor presses the button. */
  geoSecs?: string;
  /** Milliseconds after navigation start when each signal was read. */
  at: Record<string, number>;
}

type Nav = Navigator & { userAgentData?: UaData; deviceMemory?: number; globalPrivacyControl?: boolean };

/** Reads every signal that needs no permission. All of it stays in this tab. */
export function collectSignals(): Signals {
  const nav = navigator as Nav, at: Record<string, number> = {};
  const read = <T>(key: string, fn: () => T): T => { const v = fn(); at[key] = performance.now(); return v; };

  const tz = read('tz', () => readTimeZone());
  const langs = read('langs', () => readLanguages(nav));
  const os = read('os', () => readOs(nav.userAgent, nav.userAgentData));
  const browser = read('browser', () => readBrowser(nav.userAgent, nav.userAgentData));
  const scr = read('screen', () => readScreen(screen, devicePixelRatio));
  const { hdr, p3 } = read('color', () => readColor((q) => matchMedia(q)));
  const gpu = read('gpu', () => readGpu(document));
  const { cores, mem } = read('hardware', () => readHardware(nav));
  const touch = read('touch', () => readTouch(nav));
  const fonts = read('fonts', () => readFonts(document));
  const ref = read('ref', () => readReferrer(document.referrer, location.hostname));
  const canvas = read('canvas', () => readCanvasSig(document));
  const gpc = read('gpc', () => readGpc(nav));
  const benchMs = read('bench', () => runBench());
  const id = read('id', () => deviceId({ gpu, cores, mem, screen: scr, tz, langs, canvas, fonts, os }));

  return {
    tz, city: tzCity(tz), langs, os, browser, screen: scr, hdr, p3, cores, mem, gpu, fonts, canvas, touch, gpc, ref,
    benchMs, age: ageGuess(benchMs), id, seed: deviceSeed(id), voices: 0, battery: null, at,
  };
}
