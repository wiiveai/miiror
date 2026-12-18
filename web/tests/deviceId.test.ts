import { describe, expect, it } from 'vitest';
import { deviceId, deviceSeed, type DeviceIdParts } from '../src/signals/deviceId';
import { cyrb, hex } from '../src/signals/hash';

const parts: DeviceIdParts = {
  gpu: 'Apple M2', cores: 8, mem: 8, screen: '1440 × 900 at 2×', tz: 'America/Chicago',
  langs: ['en-US', 'en'], canvas: '1A2B3C4D', fonts: ['Menlo', 'Georgia'], os: 'macOS',
};

describe('cyrb', () => {
  // Vectors computed with the hash exactly as written in prototype/index.html.
  it('matches the prototype hash', () => {
    expect(cyrb('')).toBe(3338908027751811);
    expect(cyrb('a')).toBe(7929297801672961);
    expect(cyrb('miiror', 11)).toBe(7476915128440742);
  });
  it('changes with the seed', () => expect(cyrb('a', 1)).not.toBe(cyrb('a')));
  it('stays inside 53 bits', () => expect(Number.isSafeInteger(cyrb('x'.repeat(5000), 9))).toBe(true));
  it('hex takes the last n digits, upper case', () => {
    expect(hex('miiror', 8, 7)).toBe('495096F3');
    expect(hex('miiror', 12, 3)).toMatch(/^[0-9A-F]{12}$/);
  });
});

describe('deviceId', () => {
  it('matches the prototype for the same inputs', () => expect(deviceId(parts)).toBe('4C72·235A·1172'));
  it('is the same every time, which is the point', () => expect(deviceId({ ...parts })).toBe(deviceId(parts)));
  it('still builds when the browser masks some signals', () => {
    expect(deviceId({ ...parts, gpu: null, mem: null, canvas: null })).toBe('682B·E7D1·2358');
  });
  it('changes when any one part changes', () => {
    const ids = new Set([
      deviceId(parts), deviceId({ ...parts, gpu: 'Apple M3' }), deviceId({ ...parts, cores: 10 }), deviceId({ ...parts, mem: 16 }),
      deviceId({ ...parts, screen: '1512 × 982 at 2×' }), deviceId({ ...parts, tz: 'Europe/Paris' }), deviceId({ ...parts, langs: ['fr-FR'] }),
      deviceId({ ...parts, canvas: 'FFFFFFFF' }), deviceId({ ...parts, fonts: ['Menlo'] }), deviceId({ ...parts, os: 'Windows' }),
    ]);
    expect(ids.size).toBe(10);
  });
  it('seeds the particle shapes from the ID', () => {
    expect(deviceSeed('4C72·235A·1172')).toBe(3989153175);
    expect(deviceSeed('4C72·235A·1173')).not.toBe(3989153175);
  });
});
