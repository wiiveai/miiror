import { describe, expect, it } from 'vitest';
import { clipFor } from '../src/mobile/clip';
import { FLOOR, createQuality, pickCount } from '../src/mobile/quality';
import { axes, createTiltReader } from '../src/mobile/tilt';

describe('particle count', () => {
  it('keeps the desktop counts', () => {
    expect(pickCount({ width: 1440, cores: 12 })).toBe(30000);
    expect(pickCount({ width: 1440, cores: 4 })).toBe(18000);
  });
  it('starts a phone lower the less the browser says it has', () => {
    expect(pickCount({ width: 390, cores: 4, memory: 2 })).toBe(4500);
    expect(pickCount({ width: 390, cores: 6 })).toBe(7000);
    expect(pickCount({ width: 390, cores: 8, memory: 4 })).toBe(7000);
    expect(pickCount({ width: 390, cores: 8, memory: 8 })).toBe(11000);
  });
  it('cuts a fifth after 30 slow frames, down to a floor, and never raises it', () => {
    const seen: number[] = [], q = createQuality({ width: 390, cores: 6 }, (n) => seen.push(n));
    let now = 0;
    const run = (frames: number, ms: number) => { for (let i = 0; i < frames; i++) q.frame((now += ms)); };
    run(60, 16.7);
    expect(q.count()).toBe(7000);
    run(31, 25);
    expect(q.count()).toBe(5600);
    run(600, 25);
    expect(q.count()).toBe(FLOOR);
    run(300, 8);
    expect(q.count()).toBe(FLOOR);
    expect(seen[0]).toBe(5600);
  });
  it('ignores a long gap, such as a hidden tab', () => {
    const q = createQuality({ width: 390, cores: 6 });
    let now = 0;
    for (let i = 0; i < 29; i++) q.frame((now += 16));
    q.frame((now += 5000));
    for (let i = 0; i < 29; i++) q.frame((now += 16));
    expect(q.count()).toBe(7000);
  });
});

describe('tilt', () => {
  it('measures from where the phone was first held and clamps at 1', () => {
    const r = createTiltReader();
    expect(r.read(60, 0, 0)).toEqual({ x: 0, y: 0 });
    const t = r.read(75, 40, 0);
    expect(t.x).toBe(1);
    expect(t.y).toBeGreaterThan(.4);
    expect(t.y).toBeLessThan(.51);
  });
  it('drifts its neutral toward a held pose', () => {
    const r = createTiltReader();
    r.read(60, 0, 0);
    let x = 0;
    for (let i = 0; i < 2000; i++) x = r.read(60, 15, 0).x;
    expect(x).toBeLessThan(.01);
  });
  it('swaps the axes with the screen', () => {
    expect(axes(10, 20, 0)).toEqual({ h: 20, v: 10 });
    expect(axes(10, 20, 90)).toEqual({ h: 10, v: -20 });
    expect(axes(10, 20, -90)).toEqual({ h: -10, v: 20 });
    expect(axes(10, 20, 180)).toEqual({ h: -20, v: -10 });
  });
});

describe('clip', () => {
  it('draws nothing when there is no stage, or it is off screen', () => {
    expect(clipFor(null, 390, 844)).toBe('inset(0 0 100% 0)');
    expect(clipFor({ left: 0, top: -400, right: 390, bottom: -10 }, 390, 844)).toBe('inset(0 0 100% 0)');
    expect(clipFor({ left: 0, top: 900, right: 390, bottom: 1200 }, 390, 844)).toBe('inset(0 0 100% 0)');
  });
  it('draws only inside the stage, cut at the viewport', () => {
    expect(clipFor({ left: 0, top: 46, right: 390, bottom: 380 }, 390, 844)).toBe('inset(46.0px 0.0px 464.0px 0.0px)');
    expect(clipFor({ left: 0, top: 700, right: 390, bottom: 1000 }, 390, 844)).toBe('inset(700.0px 0.0px 0.0px 0.0px)');
  });
});
